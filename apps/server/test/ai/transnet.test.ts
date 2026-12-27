/**
 * TransNetV2 shot detection: windowing and post-processing with a fake network, then the
 * real model on generated video (hard cuts, a dissolve and a flash that is not a cut). The
 * real-model part is skipped when `models/shots/transnetv2.onnx` is absent.
 */
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GpuLock } from '../../src/ai/gpu.ts'
import { releaseIdleSessions } from '../../src/ai/onnx.ts'
import * as isolated from '../../src/ai/shots/isolated.ts'
import { scenesJob } from '../../src/ai/scenes.ts'
import {
  analysisFps,
  CONTEXT,
  defaultShotProvider,
  detectShots,
  endPadding,
  findShotModel,
  FRAME_H,
  FRAME_W,
  shotStarts,
  STEP,
  TransNetStream,
  WINDOW,
  type ShotProbs,
} from '../../src/ai/shots/transnet.ts'
import {
  addAssetFile,
  ffmpeg,
  FFMPEG_BIN,
  makeAsset,
  makeContext,
  makePaths,
  makeTempDir,
  MemoryStore,
  NO_FFMPEG,
  skipBecause,
} from './helpers.ts'

const FRAME = FRAME_W * FRAME_H * 3
const probs = (single: number[], many: number[] = single.map(() => 0)): ShotProbs => ({
  single: Float32Array.from(single),
  many: Float32Array.from(many),
})

describe('shotStarts', () => {
  it('starts the new shot on the frame after a cut-head peak', () => {
    expect(shotStarts(probs([0, 0, 0.9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0]))).toEqual([3, 13])
  })

  it('treats a transition-head plateau as one dissolve and cuts after it', () => {
    const many = [0, 0.6, 0.9, 0.95, 0.9, 0.7, 0, 0, 0]
    expect(
      shotStarts(
        probs(
          many.map(() => 0.1),
          many,
        ),
      ),
    ).toEqual([6])
  })

  it('merges a fade out and fade in through black into one transition', () => {
    const single = Array<number>(30).fill(0)
    single[5] = 0.6
    single[12] = 0.6
    expect(shotStarts(probs(single))).toEqual([13])
  })

  it('ignores a lone transition-head blip and weak peaks', () => {
    const many = Array<number>(20).fill(0)
    many[8] = 0.7
    expect(
      shotStarts(
        probs(
          many.map(() => 0.3),
          many,
        ),
      ),
    ).toEqual([])
  })

  it('never reports a cut after the last frame', () => {
    expect(shotStarts(probs([0, 0, 0, 0.99]))).toEqual([])
  })
})

describe('analysisFps / endPadding', () => {
  it('keeps rates up to 30 fps and halves high-speed footage', () => {
    expect(analysisFps(undefined)).toBe(25)
    expect(analysisFps(24)).toBe(24)
    expect(analysisFps(29.97)).toBe(29.97)
    expect(analysisFps(60)).toBe(30)
    expect(analysisFps(59.94)).toBe(29.97)
    expect(analysisFps(120)).toBe(30)
  })

  it('pads to a whole number of 50-frame steps plus 25 frames of context', () => {
    expect(endPadding(50)).toBe(25)
    expect(endPadding(51)).toBe(74)
    expect(endPadding(99)).toBe(26)
    for (const n of [1, 37, 100, 123]) expect((CONTEXT + n + endPadding(n) - WINDOW) % STEP).toBe(0)
  })

  it('defaults to DirectML on Windows and honours REELFORGE_SHOTS_PROVIDER', () => {
    expect(defaultShotProvider({ REELFORGE_SHOTS_PROVIDER: 'cpu' })).toBe('cpu')
    expect(defaultShotProvider({ CUDA_VISIBLE_DEVICES: '-1' })).toBe('cpu')
    expect(defaultShotProvider({})).toBe(process.platform === 'win32' ? 'dml' : 'cpu')
  })
})

describe('TransNetStream', () => {
  it('feeds 100-frame windows with 25 frames of context and keeps the middle 50', async () => {
    // Fake network: frame k of the clip has its own brightness k; the "probability" output is
    // that brightness / 1000, so the stitched result must equal k / 1000 for every frame.
    const windows: number[][] = []
    const stream = new TransNetStream(async (w) => {
      const ids = Array.from({ length: WINDOW }, (_, i) => w[i * FRAME]!)
      windows.push(ids)
      const v = Float32Array.from(ids, (x) => x / 1000)
      return { single: v, many: v }
    })
    const n = 123
    for (let k = 0; k < n; k++) await stream.push(new Uint8Array(FRAME).fill(k))
    const out = await stream.finish()
    expect(out.single).toHaveLength(n)
    for (let k = 0; k < n; k++) expect(out.single[k]).toBeCloseTo(k / 1000, 6)
    // Windows start with 25 copies of the first frame and end padded with the last.
    expect(windows[0]!.slice(0, CONTEXT + 1)).toEqual(Array<number>(CONTEXT + 1).fill(0))
    expect(windows.at(-1)!.at(-1)).toBe(n - 1)
    expect(windows).toHaveLength((CONTEXT + n + endPadding(n) - WINDOW) / STEP + 1)
  })

  it('rejects frames of the wrong size', async () => {
    const stream = new TransNetStream(() => Promise.reject(new Error('unused')))
    await expect(stream.push(new Uint8Array(10))).rejects.toThrow(/48x27/)
  })
})

it('cancels an isolated job without starting a CPU retry', async () => {
  const ac = new AbortController()
  const gpu = new GpuLock()
  const job = detectShots({
    ffmpeg: 'unused',
    file: 'unused',
    model: 'unused',
    provider: 'dml',
    signal: ac.signal,
    gpu,
  })
  ac.abort()
  await expect(job).rejects.toThrow(/cancel/i)
  expect(gpu.sharedHolders).toBe(0)
})

const tmp = makeTempDir('transnet')
const paths = makePaths(tmp.dir)
const model = findShotModel(paths)
afterAll(() => {
  releaseIdleSessions()
  tmp.cleanup()
})

describe.skipIf(skipBecause(NO_FFMPEG || (!model && 'TransNetV2 missing (run `pnpm bootstrap`)')))(
  'TransNetV2 (real model)',
  () => {
    const file = path.join(tmp.dir, 'shots.mp4')
    beforeAll(() => {
      // 4 shots at 25 fps: hard cut at 2 s, a 0.6 s dissolve ending at 4.6 s, hard cut at 6.6 s.
      // A two-frame white flash at 1 s inside the first shot is not a cut.
      const s = 's=320x180:r=25:d=2.6'
      ffmpeg([
        '-filter_complex',
        `testsrc2=s=320x180:r=25:d=2,eq=brightness=0.8:enable='between(n,25,26)',settb=AVTB[a];` +
          `mandelbrot=s=320x180:r=25,trim=duration=2.6,setpts=PTS-STARTPTS,settb=AVTB[b];` +
          `smptebars=${s},settb=AVTB[c];` +
          `testsrc=s=320x180:r=25:d=2,settb=AVTB[d];` +
          `[a][b]concat=n=2:v=1:a=0[ab];[ab][c]xfade=transition=fade:duration=0.6:offset=4[abc];` +
          `[abc][d]concat=n=2:v=1:a=0,format=yuv420p`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        file,
      ])
    })

    it('finds the hard cuts and the dissolve, not the flash', async () => {
      const r = await detectShots({
        ffmpeg: FFMPEG_BIN,
        file,
        model: model!,
        fps: 25,
        provider: 'cpu',
      })
      expect(r.provider).toBe('cpu')
      expect(r.frames).toBeGreaterThan(200)
      const s = r.cuts.map((c) => c / 1e6)
      expect(s).toHaveLength(3)
      expect(Math.abs(s[0]! - 2)).toBeLessThanOrEqual(0.08)
      // Dissolve 4.0–4.6 s: the new shot starts within the transition (±2 frames).
      expect(s[1]!).toBeGreaterThanOrEqual(3.92)
      expect(s[1]!).toBeLessThanOrEqual(4.68)
      expect(Math.abs(s[2]! - 6.6)).toBeLessThanOrEqual(0.08)
    })

    it('finishes on CPU when a native GPU process exits without a result', async () => {
      const child = vi
        .spyOn(isolated, 'isolatedShots')
        .mockRejectedValueOnce(new isolated.ShotProcessError('driver stopped'))
      try {
        const r = await detectShots({
          ffmpeg: FFMPEG_BIN,
          file,
          model: model!,
          fps: 25,
          provider: 'dml',
        })
        expect(child).toHaveBeenCalledOnce()
        expect(r.provider).toBe('cpu')
        expect(r.cuts).toHaveLength(3)
      } finally {
        child.mockRestore()
      }
    })

    it('runs on DirectML under a shared GPU lease (waits for an exclusive holder)', async () => {
      const gpu = new GpuLock()
      let released = false
      let release!: () => void
      const exclusive = gpu.exclusive(() => new Promise<void>((r) => (release = r)))
      const p = detectShots({ ffmpeg: FFMPEG_BIN, file, model: model!, fps: 25, gpu }).then((r) => {
        expect(released).toBe(true)
        return r
      })
      await new Promise((r) => setTimeout(r, 50))
      released = true
      release()
      await exclusive
      const r = await p
      expect(r.cuts).toHaveLength(3)
    })

    it('a short clip does not wait for whoever has the GPU alone', async () => {
      const gpu = new GpuLock()
      let release!: () => void
      const exclusive = gpu.exclusive(() => new Promise<void>((r) => (release = r)))
      const o = { ffmpeg: FFMPEG_BIN, file, model: model!, fps: 25, provider: 'dml' as const, gpu }
      try {
        const r = await detectShots({ ...o, seconds: 8.6 })
        expect(r.provider).toBe('cpu')
        expect(r.cuts).toHaveLength(3)
      } finally {
        release()
        await exclusive
      }
    })

    it('the scenes job uses TransNetV2 by default and caches the cuts', async () => {
      const store = new MemoryStore()
      addAssetFile(
        paths,
        store,
        makeAsset('v1', 'shots.mp4', { duration: 8_600_000, fps: 25 }),
        file,
      )
      const ctx = makeContext('scenes', { assetId: 'v1', provider: 'cpu' }, paths, store)
      const r = (await scenesJob.handler(ctx)) as { scenes: number[]; engine: string }
      expect(r.engine).toBe('transnet')
      expect(r.scenes).toHaveLength(3)
      expect(store.getAsset('v1')?.scenes).toEqual(r.scenes)
    })
  },
)
