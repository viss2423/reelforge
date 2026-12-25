/**
 * Makes the paper pieces of photos (core reel/paper.ts) and keeps them as assets. Each is made
 * once; a photo gets its cut-out as soon as its matte is there.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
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
import { streamFrames, type RgbFrame } from '../../ai/reframe/frames.ts'
import { assetDir, assetFile } from '../../paths.ts'
import { photoFile } from '../photo.ts'
import { cutPiece, scrapOf, sheetOf, tornPiece } from './pixels.ts'

/** Long side of a piece's photo: a print is never larger than the canvas is wide. */
const LONG = 1100

export interface PaperDeps {
  paths: DataPaths
  store: Pick<Store, 'getAsset' | 'putAsset'>
  ffmpeg: string
  /** Told of every new piece. */
  onMade?: (asset: Asset) => void
}

const still = async (ffmpeg: string, file: string, width: number): Promise<RgbFrame> => {
  let frame: RgbFrame | undefined
  await streamFrames({ ffmpeg, file, fps: 0, width, onFrame: (f) => void (frame ??= f) })
  if (!frame) throw new Error('no picture decoded')
  return frame
}

/** Raw pixels to a WebP file. */
const webp = (
  ffmpeg: string,
  p: { data: Uint8Array; width: number; height: number },
  file: string,
): Promise<void> => {
  const clear = p.data.length === p.width * p.height * 4
  return new Promise((resolve, reject) => {
    const args = ['-nostdin', '-v', 'error', '-y', '-f', 'rawvideo']
    args.push('-pix_fmt', clear ? 'rgba' : 'rgb24', '-s', `${p.width}x${p.height}`, '-i', 'pipe:0')
    args.push('-frames:v', '1', '-c:v', 'libwebp', '-quality', '86', '-compression_level', '4')
    args.push('-pix_fmt', clear ? 'yuva420p' : 'yuv420p', '-f', 'webp', file)
    const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    let said = ''
    child.stderr.on('data', (d: Buffer) => (said = (said + d.toString()).slice(-400)))
    child.stdin.on('error', () => undefined)
    child.once('error', reject)
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`webp failed (${String(code)}): ${said}`)),
    )
    child.stdin.end(p.data)
  })
}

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
    thumbnails: 'pending',
    waveform: 'not-needed',
    paper,
  }
  const file = assetFile(d.paths, asset, 'original')
  await mkdir(assetDir(d.paths, id), { recursive: true })
  await webp(d.ffmpeg, piece, `${file}.part`)
  await rename(`${file}.part`, file)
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
const known = (d: PaperDeps, id: string): Asset | undefined => {
  const a = d.store.getAsset(id)
  return a && existsSync(assetFile(d.paths, a, 'original')) ? a : undefined
}

/** Photos worked on at once: most of the time goes to FFmpeg reading and writing them. */
const AT_ONCE = 4
let busy = 0
const waiting: (() => void)[] = []
/** What is being made, so that two requests for one photo make it once. */
const making = new Map<string, Promise<Asset[]>>()
const once = (key: string, work: () => Promise<Asset[]>): Promise<Asset[]> => {
  const there = making.get(key)
  if (there) return there
  const go = async (): Promise<Asset[]> => {
    if (busy >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
    else busy++
    try {
      return await work()
    } finally {
      // The place goes straight to the next in line.
      const next = waiting.shift()
      if (next) next()
      else busy--
      making.delete(key)
    }
  }
  const made = go()
  making.set(key, made)
  return made
}

export const sheets = (d: PaperDeps): Promise<Asset[]> =>
  once('sheets', async () => {
    const out: Asset[] = []
    for (const name of PAPER_SHEETS) {
      const [sheet, scrap] = [sheetId(name), scrapId(name)]
      const [width, height] = [1080, 1920]
      const whole = () => ({ data: sheetOf(name, width, height), width, height })
      out.push(
        known(d, sheet) ?? (await keep(d, sheet, 'Paper', { as: 'sheet' }, whole())),
        known(d, scrap) ??
          (await keep(d, scrap, 'Torn paper', { as: 'scrap' }, scrapOf(name, 1100, 620))),
      )
    }
    return out
  })

/** The pieces of a photo: its print, and its cut-out when its subject is separated. */
export const piecesOf = (d: PaperDeps, photo: Asset): Promise<Asset[]> =>
  once(photo.id, async () => {
    // Its id with ours around it has to fit where ids go.
    if (photo.kind !== 'image' || photo.paper || photo.id.length > 48) return []
    if (!photo.width || !photo.height) return []
    const matte = photo.matte?.status === 'ready' ? photo.matte : undefined
    const [torn, cut] = [tornId(photo.id), matte && cutId(photo.id, matte.version)]
    const out = [known(d, torn), cut ? known(d, cut) : undefined]
    const seed = hashSeed(photo.id)
    const turned = Math.round((photo.rotation ?? 0) / 90) % 2 !== 0
    const [w, h] = turned ? [photo.height, photo.width] : [photo.width, photo.height]
    const width = Math.max(2, Math.round((w * Math.min(1, LONG / Math.max(w, h))) / 2) * 2)
    let frame: RgbFrame | undefined
    const picture = async (): Promise<RgbFrame> =>
      (frame ??= await still(d.ffmpeg, await photoFile(d, photo), width))
    if (!out[0]) {
      const f = await picture()
      const focus = { x: photo.subject?.fx ?? 0.5, y: photo.subject?.fy ?? 0.45 }
      const piece = tornPiece(f.data, f.width, f.height, focus, seed)
      out[0] = await keep(d, torn, 'Torn print', { as: 'torn', of: photo.id }, piece)
    }
    const mask = matteProxyFile(d.paths, photo)
    if (cut && !out[1] && existsSync(mask)) {
      const f = await picture()
      const m = await still(d.ffmpeg, mask, f.width)
      const piece = cutPiece(f.data, planeOf(m, f.width, f.height), f.width, f.height, seed)
      if (piece)
        out[1] = await keep(d, cut, 'Cut-out', { as: 'cut', of: photo.id, box: piece.box }, piece)
    }
    return out.flatMap((a) => a ?? [])
  })

/** One channel of a gray frame at another height (rounding may differ by a line or two). */
const planeOf = (m: RgbFrame, w: number, h: number): Uint8Array => {
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const from = Math.min(m.height - 1, Math.floor(((y + 0.5) * m.height) / h)) * m.width
    for (let x = 0; x < w; x++) out[y * w + x] = m.data[(from + Math.min(m.width - 1, x)) * 3]!
  }
  return out
}
