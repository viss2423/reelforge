import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Asset } from '@reelforge/core'
import { expect, it, vi } from 'vitest'
import { sceneSamples } from '../../src/ai/llm/sceneSamples.ts'
import * as proc from '../../src/ai/proc.ts'
import * as scene from '../../src/ai/sceneHint.ts'
import { assetDir, assetFile } from '../../src/paths.ts'
import { tempData } from '../helpers.ts'

const asset = Asset.parse({
  id: 'travel',
  kind: 'video',
  name: 'v.mp4',
  size: 10,
  mime: 'video/mp4',
  createdAt: new Date().toISOString(),
})
const layout = { columns: 2, rows: 2, tileWidth: 2, tileHeight: 2, count: 3, interval: 500_000 }

it('uses the nearest unique filmstrip tiles, decodes once, and invalidates on either file changing', async () => {
  const { paths, cleanup } = await tempData()
  const jpg = assetFile(paths, asset, 'thumbs')
  const json = assetFile(paths, asset, 'thumbsIndex')
  const scan = (targets: number[], signal?: AbortSignal) =>
    sceneSamples('ffmpeg', paths, asset, targets, signal)
  const infer = vi.spyOn(scene, 'inferSceneSample').mockImplementation(async (_model, frame) => ({
    hint: 'other',
    embedding: Array.from(frame.data),
  }))
  const decode = vi.spyOn(proc, 'run').mockImplementation(async (_ffmpeg, args, opts) => {
    expect(args).toContain(jpg)
    const sprite = Buffer.from(Array.from({ length: 48 }, (_, i) => i))
    await opts?.onStdoutData?.(sprite.subarray(0, 9))
    await opts?.onStdoutData?.(sprite.subarray(9))
    return { code: 0, stderrTail: [] }
  })
  try {
    await mkdir(assetDir(paths, asset.id))
    await writeFile(jpg, 'a')
    await writeFile(json, JSON.stringify(layout))
    expect(await scan([0])).toEqual([])
    await mkdir(path.join(paths.models, 'scene'), { recursive: true })
    await writeFile(path.join(paths.models, 'scene', 'tinyclip-int8.onnx'), 'stub')
    const result = await scan([2e6, 470000, 550000, Number.NaN, -1])
    expect(result.map((r) => r.t)).toEqual([500000, 1e6])
    expect(result[0]?.embedding).toEqual([6, 7, 8, 9, 10, 11, 18, 19, 20, 21, 22, 23])
    expect(result[1]?.embedding).toEqual([24, 25, 26, 27, 28, 29, 36, 37, 38, 39, 40, 41])
    expect(await scan([510000])).toEqual(result.slice(0, 1))
    expect(await scan([510000], AbortSignal.abort())).toEqual([])
    expect(decode).toHaveBeenCalledTimes(1)
    expect(infer).toHaveBeenCalledTimes(2)
    await scan([0, 500000])
    expect(infer).toHaveBeenCalledTimes(3)
    await writeFile(json, JSON.stringify({ ...layout, interval: 1e6 }))
    expect((await scan([960000]))[0]?.t).toBe(1e6)
    await writeFile(jpg, 'changed')
    await scan([1e6])
    expect(infer).toHaveBeenCalledTimes(5)
    const controller = new AbortController()
    infer.mockImplementationOnce(async () => {
      controller.abort()
      return { hint: 'other', embedding: [] }
    })
    expect(await scan([0, 2e6], controller.signal)).toEqual([])
    expect(infer).toHaveBeenCalledTimes(6)
    await writeFile(json, JSON.stringify({ ...layout, tileWidth: 10000000 }))
    expect(await scan([0])).toEqual([])
    await rm(jpg)
    expect(await scan([0])).toEqual([])
    expect(decode).toHaveBeenCalledTimes(5)
  } finally {
    decode.mockRestore()
    infer.mockRestore()
    await cleanup()
  }
})

it('interpolates a low-resolution filmstrip rather than amplifying block edges', () => {
  const lookup = scene.scenePixels({
    index: 0,
    width: 2,
    height: 2,
    data: Uint8Array.from([0, 0, 0, 255, 0, 0, 0, 0, 0, 255, 0, 0]),
  })
  expect(lookup[112]).toBeCloseTo((0.5 + 0.5 / 112 - 0.48145466) / 0.26862954, 4)
})
