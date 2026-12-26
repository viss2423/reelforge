/**
 * The picture everything works with: a photo as it was taken, in the colours every screen and
 * every video understands.
 *
 * Phones save photos in Display P3 with a profile that says so. FFmpeg passes the numbers on
 * without reading it, and the preview does the same to match it, so every photo came out paler
 * than in the photo library. Here the profile is applied once and the result kept: one large
 * picture for exports, cut-outs and analysis, and two smaller ones for the preview, which used to
 * fetch and decode the original of up to 48 megapixels. The original stays as it was uploaded.
 */
import { existsSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import path from 'node:path'
import type { Asset } from '@reelforge/core'
import type { DataPaths } from '../contracts.ts'
import { assetDir, assetFile } from '../paths.ts'
import { FFMPEG_BASE, run } from './ffmpeg.ts'
import { inDisplayP3 } from './icc.ts'
import { readMediaInfo } from './probe.ts'

/** Long sides kept. The first fills 1080×1920 with a 4:3 photo lying on its side, zoomed 1.25×. */
export const PHOTO_SIDES = [3240, 2160, 1440] as const
export type PhotoSide = (typeof PHOTO_SIDES)[number]

/** Changes when the pictures are made differently: earlier ones are then made again. */
const VERSION = 1

const CLEAR = /^(rgba|bgra|argb|abgr|ya|yuva|gbrap|pal8)/

/** FFmpeg argv that makes all sizes at once. Pure (unit-tested). */
export const photoArgs = (
  input: string,
  outputs: readonly { side: number; file: string }[],
  o: { p3: boolean; clear: boolean; tiles?: number | undefined },
): string[] => {
  const planar = o.clear ? 'gbrap' : 'gbrp'
  // Never larger than it is; the longer side is the limit, however it is held.
  const fit = (side: number): string =>
    `scale=w='if(gte(iw,ih),min(iw,${side}),-2)':h='if(gte(iw,ih),-2,min(ih,${side}))':flags=lanczos`
  const colours = o.p3
    ? [
        `format=${planar}`,
        // Display P3 has the curve of sRGB and wider primaries.
        'zscale=pin=smpte432:tin=iec61966-2-1:min=gbr:rin=pc:p=bt709:t=iec61966-2-1:m=gbr:r=pc',
      ]
    : []
  const out = o.clear
    ? ['format=rgba']
    : ['scale=out_color_matrix=bt601:out_range=pc', 'format=yuvj444p']
  const small = o.clear ? out : [out[0]!, 'format=yuvj420p']
  const [largest] = outputs
  const names = outputs.map((_, i) => `[s${i}]`)
  const graph = [
    `${o.tiles === undefined ? '[0:v]' : `[0:g:${o.tiles}]`}${[fit(largest!.side), ...colours, `format=${planar}`, `split=${outputs.length}`].join(',')}${names.join('')}`,
    ...outputs.map(
      (x, i) => `[s${i}]${[...(i ? [fit(x.side)] : []), ...(i ? small : out)].join(',')}[o${i}]`,
    ),
  ].join(';')
  return [
    ...FFMPEG_BASE,
    // More make it slower: the threads wait for each other.
    '-filter_complex_threads',
    '4',
    '-i',
    input,
    '-filter_complex',
    graph,
    ...outputs.flatMap((x, i) => [
      '-map',
      `[o${i}]`,
      '-map_metadata',
      '-1',
      '-frames:v',
      '1',
      // Else room for one picture per core, for the one there is: 3.6 GB for a photo.
      '-threads',
      '1',
      ...(o.clear ? ['-c:v', 'png'] : ['-c:v', 'mjpeg', '-q:v', i ? '3' : '2']),
      '-update',
      '1',
      '-f',
      'image2',
      x.file,
    ]),
  ]
}

const fileOf = (paths: DataPaths, id: string, side: PhotoSide, ext: string): string =>
  path.join(assetDir(paths, id), `photo-v${VERSION}-${side}.${ext}`)

const made = (paths: DataPaths, id: string, side: PhotoSide): string | undefined =>
  ['jpg', 'png'].map((ext) => fileOf(paths, id, side, ext)).find((f) => existsSync(f))

/** Takes the copies away, for photos of which they show something else. */
export const forgetCopies = (paths: DataPaths, id: string): Promise<unknown> =>
  Promise.all(
    PHOTO_SIDES.flatMap((side) =>
      ['jpg', 'png'].map((ext) => rm(fileOf(paths, id, side, ext), { force: true })),
    ),
  )

/** Photos worked on at once: each takes a third of a second on two or three cores. */
const AT_ONCE = 3
let busy = 0
const waiting: (() => void)[] = []
/** What is being made, so that a photo asked for twice is made once. */
const making = new Map<string, Promise<void>>()

const make = async (d: PhotoDeps, asset: Asset): Promise<void> => {
  if (busy >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
  else busy++
  const input = assetFile(d.paths, asset, 'original')
  const parts: string[] = []
  try {
    const info = await readMediaInfo(d.paths, asset.id).catch(() => undefined)
    const clear = info ? CLEAR.test(info.pixFmt ?? '') : asset.mime !== 'image/jpeg'
    const outputs = PHOTO_SIDES.map((side) => {
      const file = fileOf(d.paths, asset.id, side, clear ? 'png' : 'jpg')
      return { side, to: file, file: `${file}.part` }
    })
    parts.push(...outputs.map((x) => x.file))
    const p3 = await inDisplayP3(input)
    await run(d.ffmpeg, photoArgs(input, outputs, { p3, clear, tiles: info?.tiles }), {
      timeoutMs: 60_000,
    })
    // The large one last: where it is, all are.
    for (const x of outputs.toReversed()) await rename(x.file, x.to)
  } finally {
    const next = waiting.shift()
    if (next) next()
    else busy--
    await Promise.all(parts.map((f) => rm(f, { force: true })))
  }
}

export interface PhotoDeps {
  paths: DataPaths
  ffmpeg: string
}

/** The pieces made here (paper, cut-outs) have their colours already. */
const isPhoto = (a: Asset): boolean => a.kind === 'image' && !a.paper && a.mime !== 'image/svg+xml'

/**
 * The file to read a picture from, made when it is not there yet. Where that fails, and for
 * everything that is not a photo, the original.
 */
export const photoFile = async (
  d: PhotoDeps,
  asset: Asset,
  side: PhotoSide = PHOTO_SIDES[0],
): Promise<string> => {
  const original = assetFile(d.paths, asset, 'original')
  if (!isPhoto(asset)) return original
  if (!made(d.paths, asset.id, PHOTO_SIDES[0])) {
    let work = making.get(asset.id)
    if (!work) {
      work = make(d, asset).finally(() => making.delete(asset.id))
      making.set(asset.id, work)
    }
    await work.catch(() => undefined)
  }
  return made(d.paths, asset.id, side) ?? original
}
