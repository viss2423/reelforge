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
import { readMediaInfo } from './probe.ts'
import { POSTER_LONG_SIDE, thumbsLayout, type ThumbsIndex } from './thumbnails.ts'

/** Long sides kept. The first fills 1080×1920 with a 4:3 photo lying on its side, zoomed 1.25×. */
export const PHOTO_SIDES = [3240, 2160, 1440] as const
export type PhotoSide = (typeof PHOTO_SIDES)[number]

/** Changes when the pictures are made differently: earlier ones are then made again. */
const VERSION = 1

const CLEAR = /^(rgba|bgra|argb|abgr|ya|yuva|gbrap|pal8)/

/** Long side of the picture that the models look at. */
export const LOOK_SIDE = 640
/** A picture as the models look at it. */
export const lookScale = (side: number): string =>
  `scale='if(gte(iw,ih),${side},-2)':'if(gte(iw,ih),-2,${side})':flags=area`

/** A photo and all that is made of it in one go. */
export interface PhotoWork {
  input: string
  outputs: readonly { side: number; file: string }[]
  p3: boolean
  clear: boolean
  /** The group that makes the whole of a picture kept in tiles (HEIC). */
  tiles?: number | undefined
  /** JPEGs of an exact size beside them: what lists and the timeline show. */
  small?: readonly { width: number; height: number; quality: number; file: string }[]
  /**
   * The picture itself (PPM), for what works on it next: that needs no other read. Made of the
   * smallest copy, as when it is read from there: the models find the same things in it.
   */
  frames?: readonly { scale: string; file: string }[]
}

/** Never larger than it is; the longer side is the limit, however it is held. */
const fit = (side: number): string =>
  `scale=w='if(gte(iw,ih),min(iw,${side}),-2)':h='if(gte(iw,ih),-2,min(ih,${side}))':flags=lanczos`

/** One photo of a start: `k` is which. */
const oneOf = (x: PhotoWork, k: number): { graph: string[]; args: string[] } => {
  const planar = x.clear ? 'gbrap' : 'gbrp'
  const colours = x.p3
    ? [
        `format=${planar}`,
        // Display P3 has the curve of sRGB and wider primaries.
        'zscale=pin=smpte432:tin=iec61966-2-1:min=gbr:rin=pc:p=bt709:t=iec61966-2-1:m=gbr:r=pc',
      ]
    : []
  const full = 'scale=out_color_matrix=bt601:out_range=pc'
  const jpeg = (q: number): string[] => ['-c:v', 'mjpeg', '-q:v', String(q)]
  const made = [
    ...x.outputs.map(({ side, file }, i) => ({
      steps: [
        ...(i ? [fit(side)] : []),
        ...(x.clear ? ['format=rgba'] : [full, `format=${i ? 'yuvj420p' : 'yuvj444p'}`]),
      ],
      codec: x.clear ? ['-c:v', 'png'] : jpeg(i ? 3 : 2),
      file,
    })),
    ...(x.small ?? []).map((s) => ({
      steps: [
        `scale=${s.width}:${s.height}:out_color_matrix=bt601:out_range=pc`,
        'format=yuvj420p',
      ],
      codec: jpeg(s.quality),
      file: s.file,
    })),
  ]
  const frames = x.frames ?? []
  const last = x.outputs.length - 1
  const first = [fit(x.outputs[0]!.side), ...colours, `format=${planar}`, `split=${made.length}`]
  return {
    graph: [
      `${x.tiles === undefined ? `[${k}:v]` : `[${k}:g:${x.tiles}]`}${first.join(',')}${made.map((_, i) => `[s${k}_${i}]`).join('')}`,
      ...made.map(({ steps }, i) => {
        const all = i === last && frames.length ? [...steps, `split=${frames.length + 1}`] : steps
        const more = i === last ? frames.map((_, n) => `[c${k}_${n}]`).join('') : ''
        return `[s${k}_${i}]${all.join(',')}[o${k}_${i}]${more}`
      }),
      ...frames.map((f, n) => `[c${k}_${n}]${f.scale},format=rgb24[o${k}_${made.length + n}]`),
    ],
    args: [...made, ...frames.map(({ file }) => ({ codec: ['-c:v', 'ppm'], file }))].flatMap(
      ({ codec, file }, i) =>
        [
          `-map [o${k}_${i}] -map_metadata -1 -frames:v 1`.split(' '),
          // Else room for one picture per core, for the one there is: 3.6 GB for a photo.
          ['-threads', '1', ...codec, '-update', '1', '-f', 'image2', file],
        ].flat(),
    ),
  }
}

/**
 * FFmpeg argv that makes all of several photos at once: starting it takes longer than the work
 * on a computer that is busy. Pure (unit-tested).
 */
export const photoArgs = (photos: readonly PhotoWork[]): string[] => {
  const all = photos.map(oneOf)
  return [
    ...FFMPEG_BASE,
    // More make it slower: the threads wait for each other.
    '-filter_complex_threads',
    '4',
    ...photos.flatMap((x) => ['-i', x.input]),
    '-filter_complex',
    all.flatMap((x) => x.graph).join(';'),
    ...all.flatMap((x) => x.args),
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

/** Starts at once: each takes a third of a second a photo on two or three cores. */
const AT_ONCE = 3
let busy = 0
const waiting: (() => void)[] = []
/** What is being made, so that a photo asked for twice is made once. */
const making = new Map<string, Promise<void>>()

/** Files are written beside where they belong, and are there at once. */
interface Order {
  work: PhotoWork
  /** From where to where, the one that says that all are there last. */
  moves: { from: string; to: string }[]
}

const orderOf = async (d: PhotoDeps, asset: Asset, wants: Wants = {}): Promise<Order> => {
  const input = assetFile(d.paths, asset, 'original')
  const info = await readMediaInfo(d.paths, asset.id).catch(() => undefined)
  const clear = info ? CLEAR.test(info.pixFmt ?? '') : asset.mime !== 'image/jpeg'
  const moves: Order['moves'] = []
  const part = <T extends { file: string }>(x: T): T => {
    const from = `${x.file}.part`
    moves.unshift({ from, to: x.file })
    return { ...x, file: from }
  }
  const work = {
    input,
    outputs: PHOTO_SIDES.map((side) =>
      part({ side, file: fileOf(d.paths, asset.id, side, clear ? 'png' : 'jpg') }),
    ),
    small: (wants.sizes ?? []).map(part),
    frames: (wants.frames ?? []).map(part),
    p3: await inDisplayP3(input),
    clear,
    tiles: info?.tiles,
  }
  return { work, moves }
}

const make = async (d: PhotoDeps, orders: readonly Order[]): Promise<void> => {
  if (busy >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
  else busy++
  const moves = orders.flatMap((o) => o.moves)
  try {
    await run(d.ffmpeg, photoArgs(orders.map((o) => o.work)), { timeoutMs: 60_000 })
    for (const { from, to } of moves) await rename(from, to)
  } finally {
    const next = waiting.shift()
    if (next) next()
    else busy--
    await Promise.all(moves.map(({ from }) => rm(from, { force: true })))
  }
}

export interface PhotoDeps {
  paths: DataPaths
  ffmpeg: string
}

/** The pieces made here (paper, cut-outs) have their colours already. */
const isPhoto = (a: Asset): boolean => a.kind === 'image' && !a.paper && a.mime !== 'image/svg+xml'

/** What is made beside the copies. */
interface Wants {
  sizes?: { width: number; height: number; quality: number; file: string }[]
  frames?: { scale: string; file: string }[]
}

/** Photos that may become paper: their picture is kept for that when it is read. */
export const soonPaper = new Set<string>()
/** Long side of the photo of a piece of paper: a print is never larger than the canvas is wide. */
export const PAPER_SIDE = 1100
/** The picture of a photo as something works on it next, for as long as it is needed. */
export const frameFile = (paths: DataPaths, id: string, what: 'look' | 'paper'): string =>
  path.join(paths.tmp, `${what}-${id}.ppm`)
/** Its width as a piece of paper is made of it. */
export const paperWidth = (w: number, h: number): number =>
  Math.max(2, Math.round((w * Math.min(1, PAPER_SIDE / Math.max(w, h))) / 2) * 2)

/** Photos in one start: four of 12 megapixels take 0.7 GB, and larger ones no more than that. */
export const PER_START = 4
const PIXELS_PER_START = 52_000_000
/** As many of them, in their order, as go together. Pure (unit-tested). */
export const together = <T extends Pick<Asset, 'width' | 'height'>>(photos: readonly T[]): T[] => {
  let sum = 0
  const fit = photos.slice(0, PER_START).findIndex((a, i) => {
    sum += (a.width ?? 0) * (a.height ?? 0)
    return i > 0 && sum > PIXELS_PER_START
  })
  return photos.slice(0, fit < 0 ? PER_START : fit)
}
/** Made together with one before them, until they are asked for. */
const ahead = new Map<string, Promise<ThumbsIndex | undefined>>()

interface Needed {
  id: string
  order: Order
  done: () => Promise<ThumbsIndex>
}

/** Everything a new photo needs, or undefined when it has it or is not a photo. */
const everything = async (d: PhotoDeps, asset: Asset): Promise<Needed | undefined> => {
  const { width, height } = asset
  if (!isPhoto(asset) || !width || !height) return undefined
  if (made(d.paths, asset.id, PHOTO_SIDES[0]) || making.has(asset.id)) return undefined
  const layout = { ...thumbsLayout(1, width, height), count: 1, columns: 1, rows: 1 }
  const file = (v: 'poster' | 'thumbs' | 'thumbsIndex') => assetFile(d.paths, asset, v)
  const order = await orderOf(d, asset, {
    sizes: [
      { ...fitEven(width, height, POSTER_LONG_SIDE), quality: 3, file: file('poster') },
      { width: layout.tileWidth, height: layout.tileHeight, quality: 5, file: file('thumbs') },
    ],
    frames: [
      { scale: lookScale(LOOK_SIDE), file: frameFile(d.paths, asset.id, 'look') },
      ...(soonPaper.has(asset.id)
        ? [
            {
              scale: `scale=${paperWidth(width, height)}:-2:flags=area`,
              file: frameFile(d.paths, asset.id, 'paper'),
            },
          ]
        : []),
    ],
  })
  const done = async () => {
    await writeFile(file('thumbsIndex'), JSON.stringify(layout))
    return layout
  }
  return { id: asset.id, order, done }
}

/**
 * All copies of a new photo in one go, with its poster, its picture in the timeline and what
 * looks at it: it is read once, and what follows reads those. Undefined when they are there
 * already or it is not a photo; the small ones are then made by themselves (thumbnails.ts).
 */
export const photoCopies = async (
  d: PhotoDeps,
  asset: Asset,
  /** Those that come next are made in the same start. */
  next: () => readonly Asset[] = () => [],
): Promise<ThumbsIndex | undefined> => {
  const before = ahead.get(asset.id)
  if (before) {
    ahead.delete(asset.id)
    return before
  }
  // Taken before anything is waited for: two of them never make the same photo.
  const all = together([asset, ...next().filter((a) => !ahead.has(a.id))])
  const work = Promise.all(all.map((a) => everything(d, a).catch(() => undefined))).then(
    async (found) => {
      const orders = found.flatMap((x) => x ?? [])
      if (!orders.length) return new Map<string, ThumbsIndex>()
      const start = make(
        d,
        orders.map((x) => x.order),
      )
      // One that cannot be read takes none of the others along.
      const each = orders.map(async (x) => {
        const alone = orders.length > 1 ? start.catch(() => make(d, [x.order])) : start
        making.set(x.id, alone)
        try {
          await alone
          return [[x.id, await x.done()] as const]
        } catch {
          return []
        } finally {
          making.delete(x.id)
        }
      })
      return new Map((await Promise.all(each)).flat())
    },
  )
  for (const a of all.slice(1))
    ahead.set(
      a.id,
      work.then((m) => m.get(a.id)),
    )
  return (await work).get(asset.id)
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
      work = orderOf(d, asset)
        .then((o) => make(d, [o]))
        .finally(() => making.delete(asset.id))
      making.set(asset.id, work)
    }
    await work.catch(() => undefined)
  }
  return made(d.paths, asset.id, side) ?? original
}
