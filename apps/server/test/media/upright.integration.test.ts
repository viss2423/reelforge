/**
 * A photo keeps its shape however the phone stored it. A picture with a disc in it goes the whole
 * way: into the library, its poster, its copies, a paper print, a cut-out and an exported video.
 * The disc is round in all of them.
 */
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { newId, type Asset } from '@reelforge/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { matteProxyFile } from '../../src/ai/matte/index.ts'
import type { JobQueue } from '../../src/jobs/queue.ts'
import type { SqliteStore } from '../../src/db/store.ts'
import type { DataPaths } from '../../src/contracts.ts'
import { run } from '../../src/media/ffmpeg.ts'
import { platformJobs } from '../../src/media/jobs.ts'
import { piecesOf } from '../../src/media/paper/index.ts'
import { photoArgs, photoFile } from '../../src/media/photo.ts'
import { readMediaInfo, tiledSize, writeMediaInfo, type MediaInfo } from '../../src/media/probe.ts'
import { uprightPhotos, UPRIGHT_KEY } from '../../src/media/upright.ts'
import { assetDir, assetFile } from '../../src/paths.ts'
import { runExport } from '../../src/render/index.ts'
import { makeQueue, realToolchain, tempDir } from '../helpers.ts'
import { createEnv, fakeJob, frameAt, mainClips, makeProject, type Env } from '../render/harness.ts'

const tools = await realToolchain()

/** As it is seen: 600×800, a red disc left of and above the middle of a blue ground. */
const SEEN = { width: 600, height: 800, x: 230 / 600, y: 300 / 800 }
const DISC = `color=c=0x203080:s=600x800,format=gbrp,geq=r='if(lte(hypot(X+0.5-230\\,Y+0.5-300)\\,150)\\,230\\,32)':g='if(lte(hypot(X+0.5-230\\,Y+0.5-300)\\,150)\\,30\\,48)':b='if(lte(hypot(X+0.5-230\\,Y+0.5-300)\\,150)\\,30\\,128)'`
/** How a camera that writes this orientation has the picture in the file. */
const STORED: Record<number, string> = {
  1: 'null',
  2: 'hflip',
  3: 'hflip,vflip',
  4: 'vflip',
  5: 'transpose=0',
  6: 'transpose=2',
  7: 'transpose=3',
  8: 'transpose=1',
}

const tiff = (o: number): Buffer => {
  const b = Buffer.from('49492a00080000000100120103000100000000000000000000000000', 'hex')
  b.writeUInt16LE(o, 18)
  return b
}
const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const n = Buffer.alloc(4)
  const crc = Buffer.alloc(4)
  n.writeUInt32BE(data.length)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([n, body, crc])
}
const riff = (type: string, data: Buffer): Buffer => {
  const n = Buffer.alloc(4)
  n.writeUInt32LE(data.length)
  return Buffer.concat([Buffer.from(type, 'latin1'), n, data, Buffer.alloc(data.length % 2)])
}
/** The camera's note on how it was held, put into a file. */
const noted = (file: Buffer, o: number, w: number, h: number): Buffer => {
  if (file[0] === 0xff) {
    const data = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff(o)])
    const head = Buffer.from([0xff, 0xe1, 0, 0])
    head.writeUInt16BE(data.length + 2, 2)
    return Buffer.concat([file.subarray(0, 2), head, data, file.subarray(2)])
  }
  if (file[0] === 0x89)
    return Buffer.concat([file.subarray(0, 33), chunk('eXIf', tiff(o)), file.subarray(33)])
  const size = Buffer.alloc(10)
  size[0] = 8
  size.writeUIntLE(w - 1, 4, 3)
  size.writeUIntLE(h - 1, 7, 3)
  const note = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff(o)])
  const body = Buffer.concat([
    Buffer.from('WEBP'),
    riff('VP8X', size),
    file.subarray(12),
    riff('EXIF', note),
  ])
  return riff('RIFF', body)
}

interface Picture {
  width: number
  height: number
  rgb: Uint8Array
}

/** The red disc in a picture: where its middle is (0..1) and how wide it is for its height. */
const disc = (f: Picture) => {
  let [n, sx, sy, xx, yy] = [0, 0, 0, 0, 0]
  for (let y = 0, i = 0; y < f.height; y++)
    for (let x = 0; x < f.width; x++, i += 3) {
      if (f.rgb[i]! < 130 || f.rgb[i + 1]! > 110 || f.rgb[i + 2]! > 110) continue
      n++
      sx += x
      sy += y
      xx += x * x
      yy += y * y
    }
  const [mx, my] = [sx / n, sy / n]
  return {
    n,
    x: (mx + 0.5) / f.width,
    y: (my + 0.5) / f.height,
    shape: Math.sqrt((xx / n - mx * mx) / (yy / n - my * my)),
  }
}
const round = (f: Picture, what: string) => {
  const d = disc(f)
  expect(d.n, `${what}`).toBeGreaterThan(50)
  expect(Math.abs(d.shape - 1), `${what}: ${d.shape}`).toBeLessThan(0.01)
  return d
}
const inPlace = (d: { x: number; y: number }, what: string) => {
  expect(Math.abs(d.x - SEEN.x), `${what}`).toBeLessThan(0.01)
  expect(Math.abs(d.y - SEEN.y), `${what}`).toBeLessThan(0.01)
}

describe.skipIf(!tools)('photos keep their shape (FFmpeg)', { timeout: 120_000 }, () => {
  const t = tools!
  let dir: string
  let clean: () => Promise<void>
  let ctx: { cleanup: () => Promise<void> }
  let store: SqliteStore
  let queue: JobQueue
  let paths: DataPaths

  beforeAll(async () => {
    ;({ dir, cleanup: clean } = await tempDir('rf-upright-'))
    const made = await makeQueue([...platformJobs], { tools: t })
    ;({ store, queue, paths } = made)
    ctx = made
    queue.start()
  }, 60_000)
  afterAll(async () => {
    await ctx?.cleanup()
    await clean?.()
  })

  /** The picture itself, in its own size. */
  const frame = async (file: string): Promise<Picture> => {
    const args = ['-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'rgb24']
    const { stdout } = await run(t.ffmpeg, [...args, '-c:v', 'ppm', '-f', 'image2pipe', '-'], {
      captureStdout: true,
    })
    const [, w, h] = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(stdout.toString('latin1', 0, 40))!
    const [width, height] = [Number(w), Number(h)]
    return { width, height, rgb: stdout.subarray(stdout.length - width * height * 3) }
  }

  const stored = async (o: number, ext = 'jpg'): Promise<string> => {
    const plain = path.join(dir, `plain-${o}.${ext}`)
    const jpeg = ext === 'jpg' ? ['-q:v', '2', '-pix_fmt', 'yuvj444p'] : []
    const picture = ['-f', 'lavfi', '-i', DISC, '-frames:v', '1', '-vf', STORED[o]!]
    await run(t.ffmpeg, ['-v', 'error', '-y', ...picture, ...jpeg, plain])
    const file = path.join(dir, `held-${o}.${ext}`)
    const [w, h] = o >= 5 ? [800, 600] : [600, 800]
    await writeFile(file, noted(await readFile(plain), o, w, h))
    return file
  }

  /** Comes in as an upload does, and is looked at by the jobs that run for one. */
  const added = async (file: string, mime = 'image/jpeg'): Promise<Asset> => {
    const id = newId('a')
    const asset = { id, kind: 'image', name: path.basename(file), size: 1, mime } as Asset
    store.putAsset({
      ...asset,
      createdAt: new Date().toISOString(),
      hasAudio: false,
      hasVideo: false,
      proxy: 'pending',
      thumbnails: 'pending',
      waveform: 'pending',
    })
    await mkdir(assetDir(paths, id), { recursive: true })
    await copyFile(file, assetFile(paths, asset, 'original'))
    queue.enqueue('probe', { assetId: id }, { assetId: id })
    await expect
      .poll(() => store.getAsset(id)!.thumbnails, { timeout: 60_000, interval: 100 })
      .toBe('ready')
    return store.getAsset(id)!
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('however it was held: %i', async (o) => {
    const a = await added(await stored(o))
    expect(a).toMatchObject({ width: SEEN.width, height: SEEN.height, rotation: 0 })
    const poster = await frame(assetFile(paths, a, 'poster'))
    expect([poster.width, poster.height]).toEqual([540, 720])
    inPlace(round(poster, 'poster'), 'poster')
    const tile = JSON.parse(await readFile(assetFile(paths, a, 'thumbsIndex'), 'utf8'))
    expect(tile).toMatchObject({ tileWidth: 96, tileHeight: 128 })
    inPlace(disc(await frame(assetFile(paths, a, 'thumbs'))), 'timeline')
    const copy = await frame(await photoFile({ paths, ffmpeg: t.ffmpeg }, a, 1440))
    inPlace(round(copy, 'copy'), 'copy')
  })

  it.each([
    ['png', 'image/png'],
    ['webp', 'image/webp'],
  ])('a %s with such a note', async (ext, mime) => {
    const a = await added(await stored(6, ext), mime)
    const copy = await frame(await photoFile({ paths, ffmpeg: t.ffmpeg }, a, 1440))
    // Whether FFmpeg turns these is up to its version; the library says what it does.
    expect([a.width, a.height]).toEqual([copy.width, copy.height])
    round(copy, 'copy')
    round(await frame(assetFile(paths, a, 'poster')), 'poster')
  })

  it('as a paper print, as a cut-out and in the exported video', async () => {
    const photos = await Promise.all([5, 6, 7, 8].map(async (o) => added(await stored(o))))
    for (const p of photos) {
      const ready = store.patchAsset(p.id, {
        matte: { status: 'ready', model: 'birefnet', version: 1 },
      })
      const mask = "geq=lum='if(lte(hypot(X+0.5-230\\,Y+0.5-300)\\,150)\\,255\\,0)'"
      const input = ['-f', 'lavfi', '-i', `color=c=black:s=600x800,format=gray,${mask}`]
      // oxlint-disable-next-line no-await-in-loop
      await run(t.ffmpeg, [
        '-v',
        'error',
        '-y',
        ...input,
        '-frames:v',
        '1',
        '-pix_fmt',
        'gray',
        matteProxyFile(paths, ready),
      ])
      // oxlint-disable-next-line no-await-in-loop
      const pieces = await piecesOf(
        { paths, ffmpeg: t.ffmpeg, store, onMade: () => undefined },
        ready,
      )
      expect(new Set(pieces.map((x) => x.paper?.as))).toEqual(new Set(['cut', 'torn']))
      for (const piece of pieces)
        // oxlint-disable-next-line no-await-in-loop
        round(await frame(assetFile(paths, piece, 'original')), piece.paper!.as)
    }
    const p = makeProject([
      {
        kind: 'main',
        clips: mainClips(
          photos.map((a) => ({
            type: 'image',
            assetId: a.id,
            duration: 500_000,
            fit: 'cover',
          })),
        ),
      },
    ])
    store.saveProject(p, 0)
    const env = { paths, store, tools: t } as unknown as Env
    const settings = { resolution: '720p', fps: 30, quality: 'standard' }
    const job = fakeJob(env, 'export', { projectId: p.id, settings } as never)
    const { file } = await runExport(job.ctx as never)
    for (const i of photos.keys()) {
      // oxlint-disable-next-line no-await-in-loop
      const f = await frameAt(file, i * 0.5 + 0.25, 540, 960)
      const d = round({ width: f.w, height: f.h, rgb: f.data }, `shot ${i + 1}`)
      // 600×800 covering 1080×1920: 1440 wide, 180 lost on each side.
      expect(Math.abs(d.x - (SEEN.x * 1440 - 180) / 1080)).toBeLessThan(0.01)
      expect(Math.abs(d.y - SEEN.y)).toBeLessThan(0.01)
    }
  })

  it('a video taken upright, too', async () => {
    const flat = path.join(dir, 'flat.mp4')
    const video = path.join(dir, 'held.mp4')
    const lying = ['-f', 'lavfi', '-i', `${DISC},transpose=2`, '-t', '1', '-r', '30']
    const x264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']
    await run(t.ffmpeg, ['-v', 'error', '-y', ...lying, ...x264, flat])
    const turn = ['-display_rotation', '-90', '-i', flat, '-c', 'copy', video]
    await run(t.ffmpeg, ['-v', 'error', '-y', ...turn])
    const a = await added(video, 'video/mp4')
    expect(a).toMatchObject({ kind: 'video', width: 600, height: 800, rotation: 0 })
    inPlace(round(await frame(assetFile(paths, a, 'poster')), 'poster'), 'poster')
    const clips = mainClips([{ type: 'video', assetId: a.id, duration: 500_000, fit: 'cover' }])
    const p = makeProject([{ kind: 'main', clips }])
    store.saveProject(p, 0)
    const env = { paths, store, tools: t } as unknown as Env
    const settings = { resolution: '720p', fps: 30, quality: 'standard' }
    const { file } = await runExport(
      fakeJob(env, 'export', { projectId: p.id, settings } as never).ctx as never,
    )
    const f = await frameAt(file, 0.25, 540, 960)
    const d = round({ width: f.w, height: f.h, rgb: f.data }, 'export')
    expect(Math.abs(d.x - (SEEN.x * 1440 - 180) / 1080)).toBeLessThan(0.01)
  })

  it('puts right what is there already, once, and the reels made with it', async () => {
    const a = await added(await stored(6))
    const before = await readFile(assetFile(paths, a, 'original'))
    // As it was kept until now: the size in the file.
    store.patchAsset(a.id, { width: 800, height: 600 })
    await writeMediaInfo(paths, a.id, {
      ...(await readMediaInfo(paths, a.id)),
      width: 800,
      height: 600,
    })
    const by = { by: 'autoedit' as const, run: 'r1' }
    const still = { type: 'image', assetId: a.id, duration: 1_000_000, fit: 'cover' }
    const right = { x: { value: 1280 }, y: { value: 960 }, scale: { value: 1 } }
    const clips = mainClips([{ ...still, transform: right, motionOrigin: by }])
    const p = makeProject([{ kind: 'main', clips }])
    // Of other days, and saved in another order than they were worked on.
    for (const [i, day] of ['2026-02-03', '2026-02-01', '2026-02-02'].entries())
      store.saveProject({ ...p, id: `p_day${i}`, updatedAt: `${day}T10:00:00.000Z` }, 0)
    store.saveProject({ ...p, updatedAt: '2026-01-01T10:00:00.000Z' }, 0)
    const listed = () => store.listProjects().map((x) => [x.id, x.updatedAt])
    const order = listed()
    store.setSetting(UPRIGHT_KEY, 0)
    const [remade, saved]: [string[], string[]] = [[], []]
    const once = () =>
      uprightPhotos({
        store,
        paths,
        ffprobe: t.ffprobe,
        remake: (id) => remade.push(id),
        onProject: (id) => saved.push(id),
        warn: (err) => expect.unreachable(String(err)),
      })
    expect(await once()).toBe(1)
    expect(store.getAsset(a.id)).toMatchObject({ width: 600, height: 800, thumbnails: 'pending' })
    expect(await readMediaInfo(paths, a.id)).toMatchObject({ width: 600, height: 800 })
    expect(remade).toEqual([a.id])
    expect(new Set(saved)).toEqual(new Set([p.id, 'p_day0', 'p_day1', 'p_day2']))
    // Nobody has worked on them: the latest reel is still the latest.
    expect(listed()).toEqual(order)
    const now = store.getProject(p.id)!
    expect(now.revision).toBe(2)
    // At the right edge of the photo, as before, and not past it.
    const [c] = now.tracks[0]!.clips
    expect(c).toMatchObject({ transform: { x: { value: 720 }, y: { value: 960 } } })
    expect(await readFile(assetFile(paths, a, 'original'))).toEqual(before)
    expect(await once()).toBe(0)
    store.setSetting(UPRIGHT_KEY, 0)
    expect(await once()).toBe(0)
    queue.enqueue('thumbnails', { assetId: a.id, pictureOnly: true }, { assetId: a.id })
    await expect.poll(() => store.getAsset(a.id)!.thumbnails, { timeout: 60_000 }).toBe('ready')
    round(await frame(assetFile(paths, a, 'poster')), 'poster')
  })
})

describe.skipIf(!tools)('a photo that cannot be read just then', () => {
  it('is tried again at the next start, and a broken one not forever', async () => {
    const env = await createEnv()
    try {
      const add = async (id: string) => {
        const a = { id, kind: 'image', name: 'x.jpg', mime: 'image/jpeg', width: 800, height: 600 }
        env.store.putAsset(a as Asset)
        await mkdir(assetDir(env.paths, id), { recursive: true })
        await writeMediaInfo(env.paths, id, {
          kind: 'image',
          rotation: 0,
          videoCodec: 'mjpeg',
          codedWidth: 800,
          codedHeight: 600,
          width: 800,
          height: 600,
        } as MediaInfo)
        return assetFile(env.paths, a as Asset, 'original')
      }
      const photo = Buffer.concat([
        Buffer.from('ffd8ffe10024', 'hex'),
        Buffer.from('Exif\0\0', 'latin1'),
        tiff(6),
      ])
      await writeFile(await add('good'), photo)
      const late = await add('late')
      await add('gone')
      const failed: string[] = []
      const start = () =>
        uprightPhotos({
          store: Object.assign(env.store, { transaction: <T>(f: () => T) => f() }),
          paths: env.paths,
          ffprobe: tools!.ffprobe,
          remake: () => undefined,
          onProject: () => undefined,
          warn: (_, id) => failed.push(id),
        })
      expect(await start()).toBe(1)
      expect(failed).toEqual(['late', 'gone'])
      await writeFile(late, photo)
      failed.length = 0
      expect(await start()).toBe(1)
      expect(env.store.getAsset('late')).toMatchObject({ width: 600, height: 800 })
      for (let i = 0; i < 6; i++) await start() // oxlint-disable-line no-await-in-loop
      expect(failed).toEqual(Array.from({ length: 4 }, () => 'gone'))
    } finally {
      await env.dispose()
    }
  })
})

describe('a photo in tiles (HEIC)', () => {
  const grid = (rotation: number, rest = {}) => ({
    index: 1,
    type: 'Tile Grid',
    components: [{ width: 4032, height: 3024, side_data_list: [{ rotation }] }],
    ...rest,
  })
  it('is measured as a whole and as it is seen', () => {
    expect(tiledSize([grid(-90)])).toMatchObject({ width: 3024, height: 4032, tiles: 1 })
    expect(tiledSize([grid(180)])).toMatchObject({ width: 4032, height: 3024 })
    const light = { ...grid(0), index: 0, components: [{ width: 2016, height: 1512 }] }
    expect(tiledSize([light, grid(0, { disposition: { default: 1 } })]).tiles).toBe(1)
    expect(tiledSize([])).toEqual({})
  })
  it('is read as a whole, not its first tile', () => {
    const out = [{ side: 1440, file: 'o' }]
    const read = (tiles?: number) =>
      photoArgs([{ input: 'in', outputs: out, p3: false, clear: false, tiles }]).join(' ')
    expect(read(1)).toContain('[0:g:1]')
    expect(read()).toContain('[0:v]')
  })
})
