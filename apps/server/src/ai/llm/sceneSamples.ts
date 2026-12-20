/** Sample the existing filmstrip once, regardless of how many moments need a score. */
import { readFileSync, statSync } from 'node:fs'
import type { Asset } from '@reelforge/core'
import { z } from 'zod'
import type { DataPaths } from '../../contracts.ts'
import { MAX_TILES, type ThumbsIndex } from '../../media/thumbnails.ts'
import { assetFile } from '../../paths.ts'
import { run } from '../proc.ts'
import { sceneModel, inferSceneSample } from '../sceneHint.ts'

export interface SceneSample {
  t: number
  hint: NonNullable<Asset['sceneHint']>
  embedding: number[]
}

// ~1 MiB of vectors. Keep neither the decoded sprite nor any source frames.
const recent = new Map<string, SceneSample>()
const maxEntries = 256
const positive = z.number().int().positive()
const layout = z.object({
  interval: positive,
  count: positive.max(MAX_TILES),
  columns: positive.max(MAX_TILES),
  rows: positive.max(MAX_TILES),
  tileWidth: positive,
  tileHeight: positive,
})

const stamp = (file: string) => {
  const s = statSync(file)
  return [file, s.ino, s.ctimeMs, s.mtimeMs, s.size].join(':')
}

function tile(rgb: Uint8Array, ix: ThumbsIndex, k: number) {
  const { tileWidth: width, tileHeight: height, columns } = ix
  const stride = width * 3
  const data = new Uint8Array(stride * height)
  let from = (Math.floor(k / columns) * height * columns + (k % columns)) * stride
  for (let y = 0; y < height; y++) {
    data.set(rgb.subarray(from, from + stride), y * stride)
    from += columns * stride
  }
  return { data, width, height, index: k }
}

async function decode(ffmpeg: string, jpg: string, ix: ThumbsIndex, signal?: AbortSignal) {
  const w = ix.columns * ix.tileWidth
  const h = ix.rows * ix.tileHeight
  const bytes = w * h * 3
  // Even a full 200-tile 9:16 sprite only occupies 10 MB in RGB.
  if (bytes > 16 * 1024 * 1024) return undefined
  const rgb = new Uint8Array(bytes)
  let cursor = 0
  const r = await run(
    ffmpeg,
    [
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'error',
      '-threads',
      '1',
      '-filter_threads',
      '1',
      '-i',
      jpg,
      '-vf',
      `crop=${w}:${h}:0:0`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-threads',
      '1',
      '-',
    ],
    {
      ...(signal ? { signal } : {}),
      onStdoutData(chunk) {
        if (cursor + chunk.length <= bytes) rgb.set(chunk, cursor)
        cursor += chunk.length
      },
    },
  )
  return r.code === 0 && cursor === bytes ? rgb : undefined
}

/** Optional enrichment. The caller sets the inference budget. Only the nearest
 * real tile is eligible per target. Return its timestamp so the caller can reject
 * samples that landed outside a very short shot. */
export async function sceneSamples(
  ffmpeg: string,
  paths: DataPaths,
  asset: Asset,
  targets: readonly number[],
  signal?: AbortSignal,
): Promise<SceneSample[]> {
  if (asset.kind !== 'video' || !targets.length || signal?.aborted) return []
  try {
    const file = sceneModel(paths)
    if (!file) return []
    const jpg = assetFile(paths, asset, 'thumbs')
    const json = assetFile(paths, asset, 'thumbsIndex')
    const version = [file, jpg, json].map(stamp).join('|')
    const ix = layout.parse(JSON.parse(readFileSync(json, 'utf8')))
    if (ix.count < 2 || ix.columns * ix.rows < ix.count) return []
    const indices = new Set(
      targets
        .filter((t) => Number.isFinite(t) && t >= 0)
        .map((t) => Math.min(ix.count - 1, Math.round(t / ix.interval))),
    )
    const needsPixels = [...indices].some((k) => !recent.has(version + ':' + k))
    const rgb = needsPixels ? await decode(ffmpeg, jpg, ix, signal) : undefined
    const out: SceneSample[] = []
    for (const k of [...indices].toSorted((a, b) => a - b)) {
      if (signal?.aborted) return []
      const key = version + ':' + k
      let sample = recent.get(key)
      if (!sample) {
        if (!rgb) return []
        // One model session on two cores. Do not queue stale work after an abort.
        // oxlint-disable-next-line no-await-in-loop
        sample = { t: k * ix.interval, ...(await inferSceneSample(file, tile(rgb, ix, k))) }
        if (signal?.aborted) return []
      }
      recent.delete(key)
      recent.set(key, sample)
      if (recent.size > maxEntries) recent.delete(recent.keys().next().value!)
      out.push(sample)
    }
    return out
  } catch {
    // Missing, partially generated or damaged optional media/model.
    return []
  }
}
