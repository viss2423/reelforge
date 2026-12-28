/**
 * TransNetV2 shot-boundary detection (Souček & Lokoč 2020; code and weights MIT). The network
 * sees 100-frame windows of 48×27 RGB thumbnails and gives, per frame, the probability that
 * it is the last frame of a shot. Unlike FFmpeg `scdet` (a frame-difference threshold), it
 * finds dissolves and fades and ignores flashes, fast pans and strobes.
 *
 * Inference follows the reference `predict_frames`: the clip is padded with 25 copies of the
 * first frame and 25–74 copies of the last, windows of 100 frames advance by 50, and only
 * each window's middle 50 predictions are kept. Frames stream from FFmpeg (the editing proxy
 * when there is one: 640 px decodes far faster than 4K) at most 30 fps, so memory stays at
 * one window and decode overlaps inference.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import * as ort from 'onnxruntime-node'
import type { DataPaths } from '../../contracts.ts'
import { analysisHwaccelArgs, withHwDecodeFallback } from '../../media/hwdecode.ts'
import { FF_PROGRESS, parseProgressLine } from '../media.ts'
import { isolatedShots, ShotProcessError } from './isolated.ts'
import { gpuLock, type GpuLock } from '../gpu.ts'
import { resolveProvider, withSession, type ExecutionProvider } from '../onnx.ts'
import { CancelledError, runChecked } from '../proc.ts'
import { type Session } from '../session.ts'

export const TRANSNET_FILE = 'transnetv2.onnx'
export const FRAME_W = 48
export const FRAME_H = 27
const FRAME_BYTES = FRAME_W * FRAME_H * 3
export const WINDOW = 100
export const STEP = 50
export const CONTEXT = 25
/** Reference threshold on the single-frame head. */
export const THRESHOLD = 0.5
/** Analysis frame rate cap: the network was trained on ~25 fps footage. */
export const MAX_FPS = 30

/** Installed model file (`models/shots/transnetv2.onnx`), or undefined → scdet fallback. */
export const findShotModel = (paths: Pick<DataPaths, 'models'>): string | undefined => {
  const f = path.join(paths.models, 'shots', TRANSNET_FILE)
  return existsSync(f) ? f : undefined
}

/** Analysis rate for a source: its own rate up to 30 fps, halved (or more) above that. */
export const analysisFps = (fps: number | undefined): number => {
  if (!fps || !Number.isFinite(fps) || fps <= 0) return 25
  if (fps <= MAX_FPS + 0.5) return Math.round(fps * 1000) / 1000
  return Math.round((fps / Math.ceil(fps / MAX_FPS)) * 1000) / 1000
}

/** Number of trailing pad frames so that `frames` + padding is a whole number of steps. */
export const endPadding = (frames: number): number =>
  CONTEXT + STEP - (frames % STEP === 0 ? STEP : frames % STEP)

/** Per-frame outputs of the two heads. */
export interface ShotProbs {
  /** P(frame is the last frame of a shot) — the reference cut head. */
  single: Float32Array
  /** P(frame lies inside a transition) — dissolves and fades show up here as plateaus. */
  many: Float32Array
}

/** Frames between two transition runs that still make them one (fade out → black → fade in). */
export const MERGE_GAP = 8

/**
 * Turns per-frame probabilities into shot starts (frame indices). A frame belongs to a
 * transition when the cut head is above the threshold (the reference rule) or the transition
 * head is (dissolves, which the cut head often scores below 0.5). Runs closer than
 * {@link MERGE_GAP} frames merge, so a fade through black is one transition. A run counts
 * when the cut head fired or the transition head held for two frames or more (a lone
 * transition-head blip is noise). The new shot starts on the first frame after the run: after
 * a dissolve, its first clean frame.
 */
export const shotStarts = (p: ShotProbs, threshold = THRESHOLD): number[] => {
  const n = p.single.length
  const runs: Array<{ from: number; to: number; cut: boolean; many: number }> = []
  for (let i = 0; i < n; i++) {
    const cut = (p.single[i] ?? 0) > threshold
    const many = (p.many[i] ?? 0) > threshold
    if (!cut && !many) continue
    const last = runs.at(-1)
    if (last && i - last.to <= MERGE_GAP) {
      last.to = i
      last.cut ||= cut
      if (many) last.many++
    } else runs.push({ from: i, to: i, cut, many: many ? 1 : 0 })
  }
  return runs
    .filter((r) => r.cut || r.many >= 2)
    .map((r) => r.to + 1)
    .filter((i) => i < n)
}

/** Runs the network on one window ([100, 27, 48, 3] RGB bytes) → both heads. */
export type WindowInfer = (window: Uint8Array) => Promise<ShotProbs>

/**
 * Streaming predictor: push 48×27 RGB frames as they decode; windows run as soon as they
 * are complete. `finish()` pads the tail and returns one probability per pushed frame.
 */
export class TransNetStream {
  readonly #infer: WindowInfer
  /** Frames of the current window (padded start included), as one contiguous buffer. */
  readonly #buf = new Uint8Array(WINDOW * FRAME_BYTES)
  #filled = 0
  #frames = 0
  readonly #single: number[] = []
  readonly #many: number[] = []
  #last: Uint8Array | undefined
  #pending: Promise<void> = Promise.resolve()

  constructor(infer: WindowInfer) {
    this.#infer = infer
  }

  get frames(): number {
    return this.#frames
  }

  #append(frame: Uint8Array): Promise<void> | undefined {
    this.#buf.set(frame, this.#filled * FRAME_BYTES)
    this.#filled++
    if (this.#filled < WINDOW) return undefined
    const window = this.#buf.slice()
    // Keep the last 50 frames: they are the first half of the next window.
    this.#buf.copyWithin(0, STEP * FRAME_BYTES)
    this.#filled = WINDOW - STEP
    const prev = this.#pending
    const result = this.#infer(window)
    // Keep a rejection from surfacing as unhandled before the chain below awaits it.
    result.catch(() => undefined)
    this.#pending = (async () => {
      await prev
      const probs = await result
      for (let i = CONTEXT; i < CONTEXT + STEP; i++) {
        this.#single.push(probs.single[i] ?? 0)
        this.#many.push(probs.many[i] ?? 0)
      }
    })()
    // One window may infer while the decoder fills the next; a second full window waits for
    // the first (backpressure on the decoder, bounded memory).
    return prev
  }

  /** Adds one frame (exactly 48·27·3 bytes). Await the result to bound memory. */
  async push(frame: Uint8Array): Promise<void> {
    if (frame.length !== FRAME_BYTES) throw new Error(`expected a ${FRAME_W}x${FRAME_H} RGB frame`)
    if (this.#frames === 0) for (let i = 0; i < CONTEXT; i++) void this.#append(frame)
    this.#frames++
    this.#last = frame
    await this.#append(frame)
  }

  /** Pads the end, runs the remaining windows and returns both heads for every frame. */
  async finish(): Promise<ShotProbs> {
    const last = this.#last
    if (last) for (let i = endPadding(this.#frames); i > 0; i--) await this.#append(last)
    await this.#pending
    return {
      single: Float32Array.from(this.#single.slice(0, this.#frames)),
      many: Float32Array.from(this.#many.slice(0, this.#frames)),
    }
  }
}

/** Window inference through the shared session pool. */
export const transnetInfer =
  (session: Session): WindowInfer =>
  async (window) => {
    const input = new Float32Array(window.length)
    for (let i = 0; i < window.length; i++) input[i] = window[i]!
    const name = session.inputNames[0] ?? 'input'
    const r = await session.run({
      [name]: new ort.Tensor('float32', input, [1, WINDOW, FRAME_H, FRAME_W, 3]),
    })
    // Two heads: single-frame (cut frame) first, then many-hot (inside a transition).
    const single = r[session.outputNames[0]!]?.data
    const many = r[session.outputNames[1]!]?.data
    if (
      !(single instanceof Float32Array) ||
      !(many instanceof Float32Array) ||
      single.length !== WINDOW ||
      many.length !== WINDOW
    ) {
      throw new Error('TransNetV2 returned unexpected outputs')
    }
    const copy = { single: single.slice(), many: many.slice() }
    for (const t of Object.values(r)) t.dispose()
    return copy
  }

export interface ShotDetectOptions {
  ffmpeg: string
  /** Video to analyse (the editing proxy when available). */
  file: string
  model: string
  /** Source frame rate (sets the analysis rate). */
  fps?: number
  /** Length of the video. A short one does not wait for the GPU (see `SHORT_SECONDS`). */
  seconds?: number
  threshold?: number
  /**
   * `dml` runs the network on the iGPU (≈8× faster than this CPU) under a *shared* GPU lease:
   * it overlaps LLM requests (31 MB of weights, no unload) but waits for exclusive jobs
   * (matting, whisper on the GPU). Falls back to the CPU when DirectML cannot load.
   */
  provider?: ExecutionProvider
  /** GPU arbitration (default: the process-wide lock). */
  gpu?: GpuLock
  signal?: AbortSignal
  onTime?: (us: number) => void
}

/** Default provider: DirectML on Windows (the CPU path is ~1× realtime on the 8840U). */
export const defaultShotProvider = (env: NodeJS.ProcessEnv = process.env): ExecutionProvider => {
  const v = env.REELFORGE_SHOTS_PROVIDER?.trim().toLowerCase()
  if (v === 'cpu' || v === 'dml') return resolveProvider(v)
  // A hidden CUDA adapter can crash the native Windows provider during setup.
  if (env.CUDA_VISIBLE_DEVICES?.trim() === '-1') return 'cpu'
  return resolveProvider('dml')
}

export interface ShotDetection {
  /** Shot starts in µs (source time). */
  cuts: number[]
  /** Frames analysed and the analysis rate. */
  frames: number
  fps: number
  provider: ExecutionProvider
}

/**
 * Up to here the processor is done sooner than a GPU that something else has to itself: cutting
 * out three photos kept the shots of a 7 s clip waiting for a minute and a half.
 */
export const SHORT_SECONDS = 30

/** Decode → TransNetV2 → shot starts. */
export const detectShots = async (o: ShotDetectOptions): Promise<ShotDetection> => {
  const provider = o.provider ?? defaultShotProvider()
  if (provider !== 'dml') return runShots(o, provider)
  const short = o.seconds !== undefined && o.seconds <= SHORT_SECONDS
  if (short && (o.gpu ?? gpuLock).contended) return runShots(o, 'cpu')
  return (o.gpu ?? gpuLock).shared(async () => {
    try {
      return await isolatedShots(o)
    } catch (err) {
      if (o.signal?.aborted) throw new CancelledError()
      if (!(err instanceof ShotProcessError)) throw err
      // A native driver crash must never take the editor down with it.
      return runShots(o, 'cpu')
    }
  }, o.signal)
}

export const runShots = (
  o: ShotDetectOptions,
  wanted: ExecutionProvider,
): Promise<ShotDetection> => {
  const fps = analysisFps(o.fps)
  return withSession(o.model, { provider: wanted }, async (session, provider) => {
    const hw = await analysisHwaccelArgs(o.ffmpeg)
    let stream = new TransNetStream(transnetInfer(session))
    await withHwDecodeFallback(hw, (hwArgs) => {
      stream = new TransNetStream(transnetInfer(session))
      let carry = new Uint8Array(0)
      return runChecked(
        'ffmpeg (shot frames)',
        o.ffmpeg,
        [
          '-hide_banner',
          '-nostdin',
          '-nostats',
          '-loglevel',
          'error',
          ...FF_PROGRESS,
          ...hwArgs,
          '-i',
          o.file,
          '-map',
          '0:v:0',
          '-an',
          '-sn',
          '-dn',
          '-vf',
          `fps=${fps},scale=${FRAME_W}:${FRAME_H}:flags=bilinear,format=rgb24`,
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        {
          ...(o.signal ? { signal: o.signal } : {}),
          onStderrLine: (line) => {
            const t = parseProgressLine(line)
            if (t !== undefined) o.onTime?.(t)
          },
          onStdoutData: async (chunk) => {
            const bytes = new Uint8Array(carry.length + chunk.length)
            bytes.set(carry)
            bytes.set(chunk, carry.length)
            let pos = 0
            for (; pos + FRAME_BYTES <= bytes.length; pos += FRAME_BYTES) {
              await stream.push(bytes.slice(pos, pos + FRAME_BYTES))
            }
            carry = bytes.slice(pos)
          },
        },
      )
    })
    if (o.signal?.aborted) throw new CancelledError()
    const probs = await stream.finish()
    const cuts = shotStarts(probs, o.threshold ?? THRESHOLD).map((i) => Math.round((i * 1e6) / fps))
    return { cuts, frames: probs.single.length, fps, provider }
  })
}
