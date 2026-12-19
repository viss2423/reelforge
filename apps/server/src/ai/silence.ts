/**
 * Silence detection for "remove silences" / jump-cut editing.
 *
 * Instead of two FFmpeg passes (ebur128/astats to measure, then silencedetect), audio is
 * decoded ONCE to 16 kHz mono PCM and analysed in-process: 10 ms RMS frames give both the
 * speech level (for the adaptive threshold) and the silent runs. RMS windows are also more
 * robust than silencedetect's per-sample peak gate, which a single click can defeat.
 */
import type { Range } from '@reelforge/core'
import type { JobDefinition } from '../contracts.ts'
import { resolveAsset, streamPcm } from './media.ts'
import { parsePayload, SilencePayloadSchema } from './payloads.ts'

export const SILENCE_SAMPLE_RATE = 16_000
/** Analysis frame: 10 ms. */
export const FRAME_US = 10_000
/** Absolute gate below which frames never count towards the speech level (EBU R128 uses -70). */
const GATE_DB = -70

export interface SilenceOptions {
  /** Fixed threshold in dBFS; default adaptive: max(-50, speechLevel - 25), or just above a steady noise floor. */
  thresholdDb?: number
  /** Minimum silence length in us (default 350 ms). */
  minSilence?: number
  /** Breath kept on each side of a cut in us (default 100 ms). */
  padding?: number
  /** Non-silent blips shorter than this inside a silence are ignored (us, default 20 ms). */
  minNoise?: number
}

export interface SilenceResult {
  /** Silent ranges in source time (us), already shrunk by `padding`. */
  ranges: Range[]
  thresholdDb: number
  /** Estimated speech level in dBFS (undefined when the file is entirely silent). */
  speechDb?: number
}

/** Accumulates 10 ms RMS levels (dBFS) from a stream of mono samples. */
export class LevelMeter {
  readonly #frameLen: number
  #levels = new Float32Array(4096)
  #count = 0
  #acc = 0
  #n = 0

  constructor(sampleRate: number) {
    this.#frameLen = Math.round((sampleRate * FRAME_US) / 1_000_000)
  }

  push(samples: Float32Array): void {
    const len = this.#frameLen
    let acc = this.#acc
    let n = this.#n
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i] ?? 0
      acc += s * s
      if (++n === len) {
        this.#append(acc / len)
        acc = 0
        n = 0
      }
    }
    this.#acc = acc
    this.#n = n
  }

  /** Levels per frame; a trailing partial frame is included. */
  finish(): Float32Array {
    if (this.#n > 0) this.#append(this.#acc / this.#n)
    this.#n = 0
    this.#acc = 0
    return this.#levels.subarray(0, this.#count)
  }

  #append(meanSquare: number): void {
    if (this.#count === this.#levels.length) {
      const next = new Float32Array(this.#levels.length * 2)
      next.set(this.#levels)
      this.#levels = next
    }
    this.#levels[this.#count++] = 10 * Math.log10(meanSquare + 1e-12)
  }
}

/** Robust speech level: 80th percentile of frames above the absolute gate. */
export const speechLevel = (levels: Float32Array): number | undefined => {
  const gated = levels.filter((v) => v > GATE_DB).sort()
  if (gated.length === 0) return undefined
  return gated[Math.min(gated.length - 1, Math.floor(gated.length * 0.8))]
}

/** Pauses in a noisy recording are at least this much quieter than the speech (dB). */
const NOISE_MARGIN_DB = 8
/** 90 % of a pause's frames stay within this span: room noise is steady, music and speech move. */
const STEADY_DB = 6

/**
 * Sound kept after speech in a noisy recording. A soft last consonant ("makes", "milk") is no
 * louder than the noise, so the pause seems to start before the word is over.
 */
const NOISY_TAIL_US = 250_000

/** Background level: 10th percentile of frames above the absolute gate. */
export const noiseFloor = (levels: Float32Array): number | undefined => {
  const gated = levels.filter((v) => v > GATE_DB).sort()
  return gated.length ? gated[Math.floor(gated.length * 0.1)] : undefined
}

/** Threshold just above a steady background noise, when it hides the usual one (`quiet`). */
export const noisyThreshold = (levels: Float32Array, quiet: number): number | undefined => {
  const floor = noiseFloor(levels)
  const speechDb = speechLevel(levels)
  if (floor === undefined || speechDb === undefined) return undefined
  if (floor + 3 <= quiet || speechDb - floor < NOISE_MARGIN_DB) return undefined
  return floor + (speechDb - floor) * 0.45
}

const isSteady = (levels: Float32Array): boolean => {
  const s = levels.slice().sort()
  const at = (q: number): number => s[Math.floor((s.length - 1) * q)] ?? 0
  return at(0.95) - at(0.05) <= STEADY_DB
}

/**
 * Find silent ranges from per-frame levels.
 * @param durationUs exact media duration, used to close a trailing silence.
 */
export const detectSilence = (
  levels: Float32Array,
  durationUs: number,
  opts: SilenceOptions = {},
): SilenceResult => {
  const speechDb = speechLevel(levels)
  const quiet = Math.max(-50, (speechDb ?? -50) - 25)
  // A fan, traffic or hiss keeps every pause above the usual threshold: raise it to just over
  // that floor, and then accept only steady stretches, so quiet music is never cut.
  const above = opts.thresholdDb === undefined ? noisyThreshold(levels, quiet) : undefined
  const noisy = above !== undefined
  const thresholdDb = opts.thresholdDb ?? above ?? quiet
  const minSilence = opts.minSilence ?? 350_000
  const pad = opts.padding ?? 100_000
  const tail = noisy && opts.padding === undefined ? NOISY_TAIL_US : pad
  const minNoiseFrames = Math.round((opts.minNoise ?? 20_000) / FRAME_US)
  const n = levels.length

  const ranges: Range[] = []
  // A speech recording can contain digital silence. Those frames do not enter
  // the noise-floor estimate, so soft consonants can look like room noise.
  // If the candidate isn't steady, keep its edges and recheck only the very
  // quiet interior. Never lower the bar for music or override a manual gate.
  const scan = (from: number, until: number, threshold: number, checkNoise: boolean): void => {
    let start = -1
    let last = -1
    const finish = () => {
      if (start < 0) return
      const end = last + 1
      const a = start * FRAME_US
      const b = end >= n ? durationUs : Math.min(durationUs, end * FRAME_US)
      if (b - a >= minSilence) {
        if (checkNoise && !isSteady(levels.subarray(start, end))) {
          scan(start, end, Math.min(quiet, -60), false)
        } else {
          const lo = start === 0 ? 0 : a + (checkNoise ? tail : pad)
          const hi = end >= n ? durationUs : b - pad
          if (hi > lo) ranges.push({ start: Math.round(lo), end: Math.round(hi) })
        }
      }
      start = -1
    }
    for (let i = from; i < until; i++) {
      if (levels[i]! < threshold) {
        if (start < 0) start = i
        last = i
      } else if (start >= 0 && i - last > minNoiseFrames) finish()
    }
    finish()
  }
  scan(0, n, thresholdDb, noisy)
  return speechDb === undefined ? { ranges, thresholdDb } : { ranges, thresholdDb, speechDb }
}

export const silenceJob: JobDefinition = {
  kind: 'silence',
  resource: 'cpu',
  defaultPriority: 20,
  handler: async (ctx) => {
    const opts = parsePayload(SilencePayloadSchema, ctx.payload)
    const { asset, file } = resolveAsset(ctx, opts.assetId)
    if (asset.kind === 'image') throw new Error('images have no audio')
    const total = asset.duration ?? 0
    const meter = new LevelMeter(SILENCE_SAMPLE_RATE)
    ctx.progress(0, 'Analysing audio levels')
    const samples = await streamPcm({
      ffmpeg: ctx.tools.ffmpeg,
      file,
      sampleRate: SILENCE_SAMPLE_RATE,
      signal: ctx.signal,
      onSamples: (s) => meter.push(s),
      onTime: (t) => {
        if (total > 0) ctx.progress(Math.min(0.99, t / total), 'Analysing audio levels')
      },
    })
    const durationUs = Math.round((samples * 1_000_000) / SILENCE_SAMPLE_RATE)
    const result = detectSilence(meter.finish(), durationUs, opts)
    ctx.progress(1, `${result.ranges.length} silences found`)
    return result
  },
}
