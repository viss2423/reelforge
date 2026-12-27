/**
 * Makes the paper pieces of photos (core reel/paper.ts) and keeps them as assets. Each is made
 * once; a photo gets its cut-out as soon as its matte is there.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import {
  cutId,
  hashSeed,
  PAPER_SHEETS,
  scrapId,
  sheetId,
  tornId,
  type Asset,
  type AssetPaper,
} from '@reelforge/core'
import { matteProxyFile } from '../../ai/matte/index.ts'
import type { DataPaths, Store } from '../../contracts.ts'
import { readFrame, streamFrames, type RgbFrame } from '../../ai/reframe/frames.ts'
import { assetDir, assetFile } from '../../paths.ts'
import { frameFile, paperWidth, photoFile } from '../photo.ts'
import { fitEven } from '../filters.ts'
import { POSTER_LONG_SIDE, TILE_WIDTH, thumbsLayout } from '../thumbnails.ts'
import { beside } from './beside.ts'

/** The copy of a photo it is made from. */
const SOURCE = 1440

export interface PaperDeps {
  paths: DataPaths
  store: Pick<Store, 'getAsset' | 'putAsset'>
  ffmpeg: string
  /** Told of every new piece. */
  onMade?: (asset: Asset) => void
  /** Nobody waits any longer: what has not been begun is left. */
  signal?: AbortSignal
}

const still = async (ffmpeg: string, file: string, width: number): Promise<RgbFrame> => {
  let frame: RgbFrame | undefined
  await streamFrames({ ffmpeg, file, fps: 0, width, onFrame: (f) => void (frame ??= f) })
  if (!frame) throw new Error('no picture decoded')
  return frame
}

/** Raw pixels to a WebP file, and to the small pictures of it that lists and the timeline show. */
const write = (
  ffmpeg: string,
  p: { data: Uint8Array; width: number; height: number },
  to: { file: string; poster: string; thumbs: string },
): Promise<void> => {
  const clear = p.data.length === p.width * p.height * 4
  const jpeg = (file: string, scale: string, quality: number): string[] => [
    '-vf',
    `scale=${scale},format=yuv420p`,
    '-frames:v',
    '1',
    '-q:v',
    String(quality),
    '-update',
    '1',
    '-f',
    'image2',
    file,
  ]
  return new Promise((resolve, reject) => {
    const args = ['-nostdin', '-v', 'error', '-y', '-f', 'rawvideo']
    args.push('-pix_fmt', clear ? 'rgba' : 'rgb24', '-s', `${p.width}x${p.height}`, '-i', 'pipe:0')
    args.push('-frames:v', '1', '-c:v', 'libwebp', '-quality', '86', '-compression_level', '2')
    args.push('-pix_fmt', clear ? 'yuva420p' : 'yuv420p', '-f', 'webp', to.file)
    args.push(...jpeg(to.poster, small(p), 3))
    args.push(...jpeg(to.thumbs, `${TILE_WIDTH}:${tileHeight(p)}`, 5))
    const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    let said = ''
    child.stderr.on('data', (d: Buffer) => (said = (said + d.toString()).slice(-400)))
    child.stdin.on('error', () => undefined)
    child.once('error', reject)
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`paper failed (${String(code)}): ${said}`)),
    )
    child.stdin.end(p.data)
  })
}
const small = (p: { width: number; height: number }): string => {
  const { width, height } = fitEven(p.width, p.height, POSTER_LONG_SIDE)
  return `${width}:${height}`
}
const tileHeight = (p: { width: number; height: number }): number =>
  thumbsLayout(1, p.width, p.height).tileHeight

const keep = async (
  d: PaperDeps,
  id: string,
  name: string,
  paper: AssetPaper,
  piece: { data: Uint8Array; width: number; height: number },
): Promise<Asset> => {
  const asset: Asset = {
    id,
    kind: 'image',
    name: `${name}.webp`,
    size: 0,
    mime: 'image/webp',
    createdAt: new Date().toISOString(),
    width: piece.width,
    height: piece.height,
    hasAudio: false,
    hasVideo: true,
    proxy: 'not-needed',
    thumbnails: 'ready',
    waveform: 'not-needed',
    paper,
  }
  const file = assetFile(d.paths, asset, 'original')
  await mkdir(assetDir(d.paths, id), { recursive: true })
  const [poster, thumbs] = [
    assetFile(d.paths, asset, 'poster'),
    assetFile(d.paths, asset, 'thumbs'),
  ]
  const part = (f: string): string => `${f}.part`
  await write(d.ffmpeg, piece, { file: part(file), poster: part(poster), thumbs: part(thumbs) })
  const layout = { ...thumbsLayout(1, piece.width, piece.height), count: 1, columns: 1, rows: 1 }
  await writeFile(assetFile(d.paths, asset, 'thumbsIndex'), JSON.stringify(layout))
  for (const f of [poster, thumbs, file]) await rename(part(f), f)
  asset.size = (await stat(file)).size
  // The photo may have been deleted in the meantime.
  if (paper.of && !d.store.getAsset(paper.of)) {
    await rm(assetDir(d.paths, id), { recursive: true, force: true })
    throw new Error('the photo is gone')
  }
  d.store.putAsset(asset)
  d.onMade?.(asset)
  return asset
}

/** A piece that is there with its file. */
export const known = (d: PaperDeps, id: string): Asset | undefined => {
  const a = d.store.getAsset(id)
  return a && existsSync(assetFile(d.paths, a, 'original')) ? a : undefined
}

/** Photos worked on at once: most of the time goes to FFmpeg reading and writing them. */
const AT_ONCE = 3
let busy = 0
const waiting: (() => void)[] = []
/** What is being made, so that two requests for one photo make it once. */
const making = new Map<string, { made: Promise<Asset[]>; asked: (AbortSignal | undefined)[] }>()
const once = (
  key: string,
  signal: AbortSignal | undefined,
  /** `needed` ends it between two steps when nobody waits for it any longer. */
  work: (needed: () => void) => Promise<Asset[]>,
): Promise<Asset[]> => {
  const there = making.get(key)
  if (there) {
    there.asked.push(signal)
    return there.made
  }
  const asked = [signal]
  const needed = (): void => {
    if (asked.every((s) => s?.aborted)) throw new DOMException('Not needed', 'AbortError')
  }
  const go = async (): Promise<Asset[]> => {
    if (busy >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
    else busy++
    try {
      needed()
      return await work(needed)
    } finally {
      // The place goes straight to the next in line.
      const next = waiting.shift()
      if (next) next()
      else busy--
      making.delete(key)
    }
  }
  const made = go()
  making.set(key, { made, asked })
  return made
}

/** What the pieces are laid on: made once on a computer, for all reels. */
export const sheets = async (d: PaperDeps, names = PAPER_SHEETS): Promise<Asset[]> => {
  const [width, height] = [1080, 1920]
  const made = names.map((name) =>
    once(name, d.signal, async () => {
      const [sheet, scrap] = [sheetId(name), scrapId(name)]
      const whole = async () => ({
        data: await beside('sheet', name, width, height),
        width,
        height,
      })
      return [
        known(d, sheet) ?? (await keep(d, sheet, 'Paper', { as: 'sheet' }, await whole())),
        known(d, scrap) ??
          (await keep(
            d,
            scrap,
            'Torn paper',
            { as: 'scrap' },
            await beside('scrap', name, 1100, 620),
          )),
      ]
    }),
  )
  return (await Promise.all(made)).flat()
}

/** Its picture as a piece is made of it, as it was held. */
const pictureOf = async (d: PaperDeps, photo: Asset): Promise<RgbFrame> => {
  const turned = Math.round((photo.rotation ?? 0) / 90) % 2 !== 0
  const [w, h] = turned ? [photo.height!, photo.width!] : [photo.width!, photo.height!]
  const width = paperWidth(w, h)
  // Put aside when the photo was read.
  const aside = await readFrame(frameFile(d.paths, photo.id, 'paper')).catch(() => undefined)
  if (aside?.width === width) return aside
  return still(d.ffmpeg, await photoFile(d, photo, SOURCE), width)
}

/** Its id with ours around it has to fit where ids go. */
const canBePaper = (a: Asset): boolean =>
  a.kind === 'image' && !a.paper && a.id.length <= 48 && !!a.width && !!a.height

const printOf = (d: PaperDeps, photo: Asset): Promise<Asset[]> =>
  once(`${photo.id} print`, d.signal, async (needed) => {
    const id = tornId(photo.id)
    const there = known(d, id)
    if (there) return [there]
    const f = await pictureOf(d, photo)
    needed()
    const focus = { x: photo.subject?.fx ?? 0.5, y: photo.subject?.fy ?? 0.45 }
    const piece = await beside('torn', f.data, f.width, f.height, focus, hashSeed(photo.id))
    needed()
    return [await keep(d, id, 'Torn print', { as: 'torn', of: photo.id }, piece)]
  })

const cutOf = (d: PaperDeps, photo: Asset, version: number): Promise<Asset[]> =>
  once(`${photo.id} cut`, d.signal, async (needed) => {
    const id = cutId(photo.id, version)
    const there = known(d, id)
    if (there) return [there]
    const mask = matteProxyFile(d.paths, photo)
    if (!existsSync(mask)) return []
    const f = await pictureOf(d, photo)
    const alpha = planeOf(await still(d.ffmpeg, mask, f.width), f.width, f.height)
    needed()
    const piece = await beside('cut', f.data, alpha, f.width, f.height, hashSeed(photo.id))
    needed()
    return piece
      ? [await keep(d, id, 'Cut-out', { as: 'cut', of: photo.id, box: piece.box }, piece)]
      : []
  })

/**
 * The pieces of a photo: its print, and its cut-out when its subject is separated. A handmade
 * reel needs a print of every photo and is only richer with cut-outs, so of several photos asked
 * for together all prints come first.
 */
export const piecesOf = async (d: PaperDeps, photo: Asset): Promise<Asset[]> => {
  if (!canBePaper(photo)) return []
  const print = await printOf(d, photo)
  const { status, version } = photo.matte ?? {}
  return status === 'ready' && version !== undefined
    ? [...print, ...(await cutOf(d, photo, version))]
    : print
}

/** One channel of a gray frame at another height (rounding may differ by a line or two). */
const planeOf = (m: RgbFrame, w: number, h: number): Uint8Array => {
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const from = Math.min(m.height - 1, Math.floor(((y + 0.5) * m.height) / h)) * m.width
    for (let x = 0; x < w; x++) out[y * w + x] = m.data[(from + Math.min(m.width - 1, x)) * 3]!
  }
  return out
}
