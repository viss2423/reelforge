/** Paper pieces with real FFmpeg: decoded, cut and kept once as pictures with a clear ground. */
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  createProject,
  cutId,
  insertMediaClip,
  mainTrack,
  PAPER_SHEETS,
  papersOf,
  sheetId,
  sheetsOf,
  tornId,
  type Asset,
} from '@reelforge/core'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { matteProxyFile } from '../../src/ai/matte/index.ts'
import { decodeFrame } from '../../src/ai/subject.ts'
import type { DataPaths, Store } from '../../src/contracts.ts'
import { piecesOf, sheets } from '../../src/media/paper/index.ts'
import { assetDir, assetFile } from '../../src/paths.ts'
import { collectAssets, MissingAssetError } from '../../src/render/assets.ts'
import { lavfi, realToolchain, tempData } from '../helpers.ts'

const tools = await realToolchain()
let paths: DataPaths
let cleanup: () => Promise<void>
beforeAll(async () => {
  ;({ paths, cleanup } = await tempData())
})
afterAll(() => cleanup())

const photo: Asset = {
  id: 'aphoto',
  kind: 'image',
  name: 'p.jpg',
  size: 1,
  mime: 'image/jpeg',
  createdAt: '2026-01-01T00:00:00.000Z',
  width: 640,
  height: 800,
  hasAudio: false,
  hasVideo: true,
  proxy: 'not-needed',
  thumbnails: 'ready',
  waveform: 'not-needed',
}

it.skipIf(!tools)(
  'makes each piece once, the cut-out when the matte is there',
  async () => {
    const kept = new Map<string, Asset>([[photo.id, photo]])
    let made = 0
    const d = {
      paths,
      ffmpeg: tools!.ffmpeg,
      store: {
        getAsset: (id: string) => kept.get(id),
        putAsset: (a: Asset) => void kept.set(a.id, a),
      },
      onMade: () => void made++,
    }
    await mkdir(assetDir(paths, photo.id), { recursive: true })
    const one = ['-frames:v', '1']
    await lavfi(
      tools!,
      assetFile(paths, photo, 'original'),
      ['-f', 'lavfi', '-i', 'color=c=0x204060:s=640x800'],
      one,
    )
    const [print] = await piecesOf(d, photo)
    expect(print!.paper).toEqual({ as: 'torn', of: photo.id })
    // Two requests at the same time are one piece of work.
    const ready: Asset = { ...photo, matte: { status: 'ready', model: 'birefnet', version: 1 } }
    kept.set(photo.id, ready)
    await lavfi(
      tools!,
      matteProxyFile(paths, ready),
      [
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=640x800,drawbox=x=200:y=200:w=240:h=400:c=white:t=fill',
      ],
      [...one, '-pix_fmt', 'gray'],
    )
    const [a, b] = await Promise.all([piecesOf(d, ready), piecesOf(d, ready)])
    expect(a.map((x) => x.id)).toEqual(b.map((x) => x.id))
    expect(made).toBe(2)
    const has = papersOf(Object.fromEntries(kept)).get(photo.id)!
    expect(has.torn!.id).toBe(print!.id)
    expect((await stat(assetFile(paths, has.cut!, 'original'))).size).toBe(has.cut!.size)
    const frame = await decodeFrame(tools!.ffmpeg, assetFile(paths, has.cut!, 'original'))
    expect(frame.width).toBeGreaterThan(100)
    // Its small pictures come with it: no other work is needed for a list or the timeline.
    expect(has.cut!.thumbnails).toBe('ready')
    const poster = await decodeFrame(tools!.ffmpeg, assetFile(paths, has.cut!, 'poster'))
    expect(poster.width / poster.height).toBeCloseTo(has.cut!.width! / has.cut!.height!, 1)
    const index = JSON.parse(await readFile(assetFile(paths, has.cut!, 'thumbsIndex'), 'utf8'))
    expect(index).toMatchObject({ count: 1, tileWidth: 96 })
    expect((await stat(assetFile(paths, has.cut!, 'thumbs'))).size).toBeGreaterThan(100)

    await sheets(d)
    expect(sheetsOf(Object.fromEntries(kept))).toEqual(PAPER_SHEETS)
  },
  60_000,
)

it.skipIf(!tools)(
  'every print is begun before any cut-out, and nothing is begun for nobody',
  async () => {
    const kept = new Map<string, Asset>()
    const made: string[] = []
    const left = new AbortController()
    const d = {
      paths,
      ffmpeg: tools!.ffmpeg,
      store: {
        getAsset: (id: string) => kept.get(id),
        putAsset: (a: Asset) => void kept.set(a.id, a),
      },
      onMade: (a: Asset) => {
        made.push(a.paper!.as)
        if (made.length === 8) left.abort()
      },
      signal: left.signal,
    }
    const photos = Array.from({ length: 7 }, (_, i): Asset => ({
      ...photo,
      id: `many${i}`,
      matte: { status: 'ready', model: 'birefnet', version: 1 },
    }))
    for (const p of photos) {
      kept.set(p.id, p)
      await mkdir(assetDir(paths, p.id), { recursive: true })
      const one = ['-frames:v', '1']
      const from = (graph: string) => ['-f', 'lavfi', '-i', graph]
      await lavfi(tools!, assetFile(paths, p, 'original'), from('color=c=0x204060:s=640x800'), one)
      const body = 'color=c=black:s=640x800,drawbox=x=200:y=200:w=240:h=400:c=white:t=fill'
      await lavfi(tools!, matteProxyFile(paths, p), from(body), [...one, '-pix_fmt', 'gray'])
    }
    await Promise.allSettled(photos.map((p) => piecesOf(d, p)))
    // Three are worked on at once: the first cut-out begins when all seven prints have begun, and
    // may be written before the last two of them.
    const prints = made.slice(0, made.indexOf('cut'))
    expect(prints.length).toBeGreaterThanOrEqual(7 - 2)
    // Of the others only those that are being written still get there.
    expect(made.length).toBeLessThanOrEqual(8 + 2)
  },
  60_000,
)

it.skipIf(!tools)(
  'one that two reels want is made when one of them is given up',
  async () => {
    const kept = new Map<string, Asset>()
    const d = {
      paths,
      ffmpeg: tools!.ffmpeg,
      store: {
        getAsset: (id: string) => kept.get(id),
        putAsset: (a: Asset) => void kept.set(a.id, a),
      },
    }
    const photos = Array.from({ length: 4 }, (_, i): Asset => ({ ...photo, id: `both${i}` }))
    const picture = path.join(paths.media, 'both.jpg')
    const one = ['-frames:v', '1']
    await lavfi(tools!, picture, ['-f', 'lavfi', '-i', 'color=c=0x204060:s=640x800'], one)
    for (const p of photos) {
      kept.set(p.id, p)
      await mkdir(assetDir(paths, p.id), { recursive: true })
      await copyFile(picture, assetFile(paths, p, 'original'))
    }
    // The last of them has to wait for its turn.
    const left = new AbortController()
    const first = Promise.allSettled(photos.map((p) => piecesOf({ ...d, signal: left.signal }, p)))
    const second = piecesOf(d, photos[3]!)
    left.abort()
    expect(await second).toHaveLength(1)
    await first
  },
  60_000,
)

it.skipIf(!tools)(
  'a reel whose paper is gone is saved with paper made again, or says what is missing',
  async () => {
    const kept = new Map<string, Asset>()
    const store = {
      getAsset: (id: string) => kept.get(id),
      putAsset: (a: Asset) => void kept.set(a.id, a),
    } as unknown as Store
    const o = { store, paths, ffmpeg: tools!.ffmpeg, ffprobe: tools!.ffprobe }
    const p: Asset = {
      ...photo,
      id: 'gone',
      matte: { status: 'ready', model: 'birefnet', version: 1 },
    }
    kept.set(p.id, p)
    await mkdir(assetDir(paths, p.id), { recursive: true })
    const one = ['-frames:v', '1']
    const from = (graph: string) => ['-f', 'lavfi', '-i', graph]
    await lavfi(tools!, assetFile(paths, p, 'original'), from('testsrc2=s=640x800'), one)
    const body = 'color=c=black:s=640x800,drawbox=x=200:y=200:w=240:h=400:c=white:t=fill'
    await lavfi(tools!, matteProxyFile(paths, p), from(body), [...one, '-pix_fmt', 'gray'])
    const made = [...(await piecesOf(o, p)), ...(await sheets(o, ['kraft']))]
    const before = await readFile(assetFile(paths, kept.get(tornId(p.id))!, 'original'))

    const reel = createProject({ name: 'Paper' })
    for (const id of [p.id, tornId(p.id), cutId(p.id, 1), sheetId('kraft')])
      insertMediaClip(reel, { trackId: mainTrack(reel).id, asset: kept.get(id)! })
    // One is no longer known, of another only the file is gone.
    for (const a of made) await rm(assetDir(paths, a.id), { recursive: true, force: true })
    kept.delete(tornId(p.id))
    const all = await collectAssets(reel, o)
    expect(Object.keys(all).toSorted()).toEqual(
      [p.id, tornId(p.id), cutId(p.id, 1), sheetId('kraft')].toSorted(),
    )
    expect(await readFile(all[tornId(p.id)]!.path)).toEqual(before)

    // Without the photo there is nothing to make it of.
    kept.delete(tornId(p.id))
    kept.delete(p.id)
    const err = await collectAssets(reel, o).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(MissingAssetError)
    expect((err as Error).message).toBe('Some pictures of this reel are missing')
  },
  60_000,
)
