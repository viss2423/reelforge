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
import { rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Asset } from '@reelforge/core'
import type { DataPaths } from '../contracts.ts'
import { assetDir, assetFile } from '../paths.ts'
import { FFMPEG_BASE, run } from './ffmpeg.ts'
import { inDisplayP3 } from './icc.ts'
import { fitEven } from './filters.ts'
import { readMediaInfo, type MediaInfo } from './probe.ts'
import { POSTER_LONG_SIDE, thumbsLayout, type ThumbsIndex } from './thumbnails.ts'

/** Long sides kept. The first fills 1080×1920 with a 4:3 photo lying on its side, zoomed 1.25×. */
export const PHOTO_SIDES = [3240, 2160, 1440] as const
export type PhotoSide = (typeof PHOTO_SIDES)[number]

/** Changes when the pictures are made differently: earlier ones are then made again. */
const VERSION = 1

const CLEAR = /^(rgba|bgra|argb|abgr|ya|yuva|gbrap|pal8)/

/** A picture as the models look at it. */
export const lookScale = (side: number): string =>
  `scale='if(gte(iw,ih),${side},-2)':'if(gte(iw,ih),-2,${side})':flags=area,format=rgb24`

/** FFmpeg argv that makes all sizes at once. Pure (unit-tested). */
export const photoArgs = (
  input: string,
  outputs: readonly { side: number; file: string }[],
  o: {
    p3: boolean
    clear: boolean
    /** The group that makes the whole of a picture kept in tiles (HEIC). */
    tiles?: number | undefined
    /** JPEGs of an exact size beside them: what lists and the timeline show. */
    small?: readonly { width: number; height: number; quality: number; file: string }[]
    /** Also gives the picture out, as RGB of this long side: what looks at it needs no other read. */
    look?: number | undefined
  },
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
  const extra = o.small ?? []
  const all = outputs.length + extra.length + (o.look ? 1 : 0)
  const seen = all - 1
  const names = Array.from({ length: all }, (_, i) => `[s${i}]`)
  const graph = [
    `${o.tiles === undefined ? '[0:v]' : `[0:g:${o.tiles}]`}${[fit(largest!.side), ...colours, `format=${planar}`, `split=${all}`].join(',')}${names.join('')}`,
    ...outputs.map(
      (x, i) => `[s${i}]${[...(i ? [fit(x.side)] : []), ...(i ? small : out)].join(',')}[o${i}]`,
    ),
    ...extra.map(
      (x, i) =>
        `[s${outputs.length + i}]scale=${x.width}:${x.height}:out_color_matrix=bt601:out_range=pc,format=yuvj420p[o${outputs.length + i}]`,
    ),
    ...(o.look ? [`[s${seen}]${lookScale(o.look)}[o${seen}]`] : []),
  ].join(';')
  const output = (i: number, codec: readonly string[], file: string): string[] => [
    '-map',
    `[o${i}]`,
    '-map_metadata',
    '-1',
    '-frames:v',
    '1',
    // Else room for one picture per core, for the one there is: 3.6 GB for a photo.
    '-threads',
    '1',
    ...codec,
    '-update',
    '1',
    '-f',
    'image2',
    file,
  ]
  const jpeg = (q: number): string[] => ['-c:v', 'mjpeg', '-q:v', String(q)]
  return [
    ...FFMPEG_BASE,
    // More make it slower: the threads wait for each other.
    '-filter_complex_threads',
    '4',
    '-i',
    input,
    '-filter_complex',
    graph,
    ...outputs.flatMap((x, i) => output(i, o.clear ? ['-c:v', 'png'] : jpeg(i ? 3 : 2), x.file)),
    ...extra.flatMap((x, i) => output(outputs.length + i, jpeg(x.quality), x.file)),
    ...(o.look
      ? `-map [o${seen}] -frames:v 1 -threads 1 -c:v ppm -f image2pipe pipe:1`.split(' ')
      : []),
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

const make = async (d: PhotoDeps, asset: Asset, small?: SmallPictures): Promise<void> => {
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
    const little = small?.sizes.map((x) => ({ ...x, to: x.file, file: `${x.file}.part` })) ?? []
    parts.push(...[...outputs, ...little].map((x) => x.file))
    const p3 = await inDisplayP3(input)
    await run(
      d.ffmpeg,
      photoArgs(input, outputs, {
        p3,
        clear,
        small: little,
        tiles: info?.tiles,
        look: small?.look?.side,
      }),
      {
        timeoutMs: 60_000,
        ...(small?.look ? { onStdout: small.look.data } : {}),
      },
    )
    for (const x of little) await rename(x.file, x.to)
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

interface SmallPictures {
  sizes: { width: number; height: number; quality: number; file: string }[]
  look?: { side: number; data: (chunk: Buffer) => void } | undefined
}

/**
 * All copies of a new photo in one go, with its poster and its picture in the timeline: it is
 * read once, and what follows reads the copies. Undefined when they are there already or it is
 * not a photo; the small ones are then made by themselves (thumbnails.ts).
 */
export const photoCopies = async (
  d: PhotoDeps,
  asset: Asset,
  info: MediaInfo,
  /** Gets the picture as the models look at it (PPM). */
  look?: SmallPictures['look'],
): Promise<ThumbsIndex | undefined> => {
  if (!isPhoto(asset) || !info.width || !info.height) return undefined
  if (made(d.paths, asset.id, PHOTO_SIDES[0]) || making.has(asset.id)) return undefined
  const layout = { ...thumbsLayout(1, info.width, info.height), count: 1, columns: 1, rows: 1 }
  const file = (v: 'poster' | 'thumbs' | 'thumbsIndex') => assetFile(d.paths, asset, v)
  const work = make(d, asset, {
    look,
    sizes: [
      { ...fitEven(info.width, info.height, POSTER_LONG_SIDE), quality: 3, file: file('poster') },
      {
        width: layout.tileWidth,
        height: layout.tileHeight,
        quality: 5,
        file: file('thumbs'),
      },
    ],
  }).finally(() => making.delete(asset.id))
  making.set(asset.id, work)
  try {
    await work
  } catch {
    return undefined
  }
  await writeFile(file('thumbsIndex'), JSON.stringify(layout))
  return layout
}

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
