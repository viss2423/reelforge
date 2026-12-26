import { copyFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  clearMontage,
  cleanCuts,
  detectScenes,
  MIN_SHOT_US,
  parseScdetLine,
  scenesJob,
} from '../../src/ai/scenes.ts'
import { assetFile } from '../../src/paths.ts'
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

describe('parseScdetLine', () => {
  it('extracts the cut time in us', () => {
    expect(
      parseScdetLine('[Parsed_scdet_1 @ 000001] lavfi.scd.score: 22.564, lavfi.scd.time: 2.002'),
    ).toBe(2_002_000)
    expect(parseScdetLine('lavfi.scd.time: 0')).toBeUndefined()
    expect(parseScdetLine('frame=  100 fps=0.0')).toBeUndefined()
    expect(parseScdetLine('lavfi.scd.time: nan')).toBeUndefined()
  })
})

describe('cleanCuts', () => {
  it('sorts, de-duplicates and drops flashes closer than the minimum shot length', () => {
    expect(cleanCuts([4_000_000, 2_000_000, 2_000_000, 2_100_000, 100_000, 6_000_000])).toEqual([
      2_000_000, 4_000_000, 6_000_000,
    ])
    expect(cleanCuts([], MIN_SHOT_US)).toEqual([])
  })
})

describe.skipIf(skipBecause(NO_FFMPEG))('scene detection (FFmpeg scdet)', () => {
  let tmp: ReturnType<typeof makeTempDir>
  let file: string
  beforeAll(() => {
    tmp = makeTempDir('scenes')
    file = path.join(tmp.dir, 'cuts.mp4')
    const s = 's=640x360:r=25:d=2'
    ffmpeg([
      '-filter_complex',
      `color=c=red:${s}[a];testsrc2=${s}[b];color=c=blue:${s}[c];smptebars=${s}[d];` +
        `mandelbrot=${s.replace('d=2', '')},trim=duration=2[e];[a][b][c][d][e]concat=n=5:v=1:a=0,format=yuv420p`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-g',
      '250',
      file,
    ])
  })
  afterAll(() => tmp.cleanup())

  it('marks sustained black frames during the quick scan and protects both sides', async () => {
    const clip = path.join(tmp.dir, 'gap.mp4')
    const s = 's=320x180:r=25:d=1'
    ffmpeg([
      '-filter_complex',
      `color=c=red:${s}[a];color=c=black:${s}[b];color=c=blue:${s}[c];[a][b][c]concat=n=3:v=1:a=0,format=yuv420p`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      clip,
    ])
    const paths = makePaths(tmp.dir)
    const store = new MemoryStore()
    addAssetFile(paths, store, makeAsset('fade', 'gap.mp4', { duration: 3_000_000, fps: 25 }), clip)
    await scenesJob.handler(
      makeContext('scenes', { assetId: 'fade', quick: true, engine: 'scdet' }, paths, store),
    )
    const asset = store.getAsset('fade')
    expect(asset?.blackRanges).toEqual([{ start: 960000, end: 2040000 }])
    expect(asset?.scenes).toEqual([960000, 2040000])
  })

  it('finds every cut within one frame', async () => {
    const cuts = await detectScenes({ ffmpeg: FFMPEG_BIN, file })
    const expected = [2, 4, 6, 8]
    expect(cuts).toHaveLength(expected.length)
    cuts.forEach((c, i) =>
      expect(Math.abs(c - (expected[i] ?? 0) * 1e6)).toBeLessThanOrEqual(40_000),
    )
  })

  it('caches cuts on the asset via the job (scdet engine)', async () => {
    const paths = makePaths(tmp.dir)
    const store = new MemoryStore()
    addAssetFile(paths, store, makeAsset('v1', 'cuts.mp4', { duration: 10_000_000 }), file)
    const ctx = makeContext('scenes', { assetId: 'v1', engine: 'scdet' }, paths, store)
    const r = (await scenesJob.handler(ctx)) as { scenes: number[]; engine: string }
    expect(r.engine).toBe('scdet')
    expect(r.scenes).toHaveLength(4)
    expect(store.getAsset('v1')?.scenes).toEqual(r.scenes)
    expect(ctx.events).toHaveLength(1)
    expect(ctx.progressLog.some((p) => p.p > 0 && p.p < 1)).toBe(true)
  })

  it('falls back to scdet when the shot model is not installed', async () => {
    const paths = { ...makePaths(tmp.dir), models: path.join(tmp.dir, 'no-models') }
    const store = new MemoryStore()
    addAssetFile(paths, store, makeAsset('v2', 'cuts.mp4', { duration: 10_000_000 }), file)
    const r = (await scenesJob.handler(makeContext('scenes', { assetId: 'v2' }, paths, store))) as {
      engine: string
      scenes: number[]
    }
    expect(r.engine).toBe('scdet')
    expect(r.scenes).toHaveLength(4)
    await expect(
      scenesJob.handler(makeContext('scenes', { assetId: 'v2', engine: 'transnet' }, paths, store)),
    ).rejects.toThrow(/not installed/)
  })

  it('reads the light copy when there is one, with and without the model', async () => {
    const paths = { ...makePaths(tmp.dir), models: path.join(tmp.dir, 'no-models') }
    const store = new MemoryStore()
    const asset = makeAsset('v3', 'large.mp4', { duration: 10_000_000, proxy: 'ready' })
    // Nothing that could be read: the large file has to be left alone.
    writeFileSync(path.join(tmp.dir, 'large.mp4'), 'large')
    addAssetFile(paths, store, asset, path.join(tmp.dir, 'large.mp4'))
    copyFileSync(file, assetFile(paths, asset, 'proxy'))
    const r = (await scenesJob.handler(
      makeContext('scenes', { assetId: 'v3', quick: true }, paths, store),
    )) as { scenes: number[] }
    expect(r.scenes).toHaveLength(4)
  })

  it('a high threshold suppresses weak cuts', async () => {
    const cuts = await detectScenes({ ffmpeg: FFMPEG_BIN, file, threshold: 100 })
    expect(cuts).toEqual([])
  })

  it('rejects audio-only assets and honours cancellation', async () => {
    const paths = makePaths(tmp.dir)
    const store = new MemoryStore()
    store.putAsset(makeAsset('a1', 'x.wav', { kind: 'audio' }))
    addAssetFile(paths, store, makeAsset('a1', 'x.wav', { kind: 'audio' }), file)
    await expect(
      scenesJob.handler(makeContext('scenes', { assetId: 'a1' }, paths, store)),
    ).rejects.toThrow(/video/)
    const ac = new AbortController()
    const p = detectScenes({ ffmpeg: FFMPEG_BIN, file, signal: ac.signal })
    ac.abort()
    await expect(p).rejects.toThrow(/cancel/i)
  })
})

it('accepts clear montage cuts while routing flashes, sparse cuts and long gaps to the model', () => {
  expect(clearMontage([8e6, 12e6, 16e6, 20e6, 24e6, 28e6], 32e6)).toBe(true)
  expect(clearMontage([2e6], 4e6)).toBe(false)
  expect(clearMontage([1e6, 1.25e6], 3e6)).toBe(false)
  expect(clearMontage([1e6, 5e6], 17e6)).toBe(false)
})
