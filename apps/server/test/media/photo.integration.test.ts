/** Photos keep their colours and their detail, with real FFmpeg on made-up pictures. */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { newId, type Asset } from '@reelforge/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DataPaths } from '../../src/contracts.ts'
import { run } from '../../src/media/ffmpeg.ts'
import { readFrame } from '../../src/ai/reframe/frames.ts'
import {
  frameFile,
  photoArgs,
  photoCopies,
  photoFile,
  soonPaper,
  together,
} from '../../src/media/photo.ts'
import { probeFile, writeMediaInfo } from '../../src/media/probe.ts'
import { assetDir, assetFile } from '../../src/paths.ts'
import { realToolchain, tempDir } from '../helpers.ts'

const tools = await realToolchain()

/** A warm skin-like tone, and what a Display P3 file with these numbers means in sRGB. */
const TONE = [208, 128, 96] as const
const COLOUR = '0xD08060'
const P3_IN_SRGB = (() => {
  const line = (v: number) =>
    v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4
  const curve = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)
  const [r, g, b] = TONE.map(line) as [number, number, number]
  return [
    1.2249 * r - 0.2247 * g,
    -0.042 * r + 1.0419 * g,
    -0.0196 * r - 0.0786 * g + 1.0979 * b,
  ].map(curve)
})()

/** The least of a Display P3 profile: its header and the three primaries. */
const p3Profile = (): Buffer => {
  const xyz = [
    [0.5151, 0.2412, -0.0011],
    [0.292, 0.6922, 0.0419],
    [0.1571, 0.0666, 0.7841],
  ]
  const b = Buffer.alloc(132 + 3 * 12 + 3 * 20)
  b.writeUInt32BE(b.length, 0)
  b.write('mntrRGB XYZ ', 12, 'latin1')
  b.write('acsp', 36, 'latin1')
  b.writeUInt32BE(3, 128)
  for (const [i, v] of xyz.entries()) {
    const at = 168 + i * 20
    b.write(['rXYZ', 'gXYZ', 'bXYZ'][i]!, 132 + i * 12, 'latin1')
    b.writeUInt32BE(at, 136 + i * 12)
    b.writeUInt32BE(20, 140 + i * 12)
    b.write('XYZ ', at, 'latin1')
    for (const [k, n] of v.entries()) b.writeInt32BE(Math.round(n * 65_536), at + 8 + k * 4)
  }
  return b
}
/** A JPEG that says it is in Display P3. */
const asP3 = (jpeg: Buffer): Buffer => {
  const data = Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'), p3Profile()])
  const head = Buffer.from([0xff, 0xe2, 0, 0])
  head.writeUInt16BE(data.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), head, data, jpeg.subarray(2)])
}

describe.skipIf(!tools)('photos (FFmpeg)', () => {
  const t = tools!
  let root: string
  let cleanup: () => Promise<void>
  let paths: DataPaths

  beforeAll(async () => {
    ;({ dir: root, cleanup } = await tempDir('rf-photo-'))
    paths = { root, media: path.join(root, 'media'), tmp: root } as DataPaths
  })
  afterAll(() => cleanup())

  const still = async (
    size: string,
    o: { p3?: boolean; out: string; source?: string },
  ): Promise<void> => {
    const jpg = o.out.endsWith('.jpg')
    const vf = jpg ? ['scale=out_color_matrix=bt601:out_range=pc', 'format=yuvj444p'] : []
    const source = o.source ?? `color=c=${COLOUR}:s=${size},format=gbrp`
    await run(t.ffmpeg, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      source,
      '-frames:v',
      '1',
      ...(vf.length ? ['-vf', vf.join(',')] : []),
      ...(jpg ? ['-q:v', '1'] : []),
      '-update',
      '1',
      o.out,
    ])
    if (o.p3) await writeFile(o.out, asP3(await readFile(o.out)))
  }

  /** Puts a file into the library the way an upload does. */
  const added = async (file: string, mime: string): Promise<Asset> => {
    const id = newId('a_')
    const asset = { id, kind: 'image', name: path.basename(file), mime } as Asset
    await mkdir(assetDir(paths, id), { recursive: true })
    await copyFile(file, assetFile(paths, asset, 'original'))
    const info = await probeFile(t.ffprobe, assetFile(paths, asset, 'original'), { mime })
    await writeMediaInfo(paths, id, info)
    return { ...asset, width: info.width!, height: info.height! }
  }

  const pixels = async (file: string, vf: string, fmt = 'rgb24'): Promise<number[]> => {
    const out = ['-frames:v', '1', '-vf', vf, '-pix_fmt', fmt, '-f', 'rawvideo', '-']
    const { stdout } = await run(t.ffmpeg, ['-v', 'error', '-i', file, ...out], {
      captureStdout: true,
    })
    return [...stdout]
  }
  const sizeOf = async (file: string): Promise<[number, number]> => {
    const i = await probeFile(t.ffprobe, file, { mime: 'image/jpeg' })
    return [i.width!, i.height!]
  }
  const deps = () => ({ paths, ffmpeg: t.ffmpeg })
  const near = (got: number[], want: number[], by = 5): void =>
    want.forEach((w, i) =>
      expect(Math.abs(got[i]! - w), `${got.join()} for ${want.join()}`).toBeLessThan(by),
    )

  it('tells the two apart', () => {
    expect(P3_IN_SRGB[0]! - TONE[0]).toBeGreaterThan(8)
  })

  it('gives a Display P3 photo the colours it was taken in', async () => {
    const f = path.join(root, 'p3.jpg')
    await still('800x600', { p3: true, out: f })
    const a = await added(f, 'image/jpeg')
    const before = await readFile(assetFile(paths, a, 'original'))
    for (const side of [3240, 2160, 1440] as const)
      near(await pixels(await photoFile(deps(), a, side), 'crop=2:2:300:300'), P3_IN_SRGB)
    // What was uploaded is what stays.
    expect(await readFile(assetFile(paths, a, 'original'))).toEqual(before)
  })

  it('leaves the colours of an ordinary photo alone', async () => {
    const f = path.join(root, 'srgb.jpg')
    await still('800x600', { out: f })
    const file = await photoFile(deps(), await added(f, 'image/jpeg'), 1440)
    expect(path.basename(file)).toMatch(/^photo-/)
    near(await pixels(file, 'crop=2:2:300:300'), [...TONE])
  })

  // With a thread per core each size kept room for a picture per core: 3.6 GB for one photo.
  it.each([false, true])('takes the memory of one picture for each size (clear: %s)', (clear) => {
    const outputs = [3240, 2160, 1440].map((side) => ({ side, file: `${side}` }))
    const args = photoArgs([{ input: 'in', outputs, p3: false, clear }])
    let from = 0
    for (const { file } of outputs) {
      const its = args.slice(from, args.indexOf(file))
      expect(its.join(' ')).toContain('-threads 1 -c:v')
      from = args.indexOf(file) + 1
    }
  })

  it('has the sizes the preview and the export need, and never blows a photo up', async () => {
    const f = path.join(root, 'big.jpg')
    await still('', { p3: true, out: f, source: 'testsrc2=s=4032x3024' })
    const a = await added(f, 'image/jpeg')
    expect(await sizeOf(await photoFile(deps(), a))).toEqual([3240, 2430])
    expect(await sizeOf(await photoFile(deps(), a, 2160))).toEqual([2160, 1620])
    expect(await sizeOf(await photoFile(deps(), a, 1440))).toEqual([1440, 1080])
    const small = path.join(root, 'small.jpg')
    await still('800x600', { out: small })
    const b = await added(small, 'image/jpeg')
    expect(await sizeOf(await photoFile(deps(), b))).toEqual([800, 600])
  })

  it('stands a photo upright that the phone stored on its side', async () => {
    const f = path.join(root, 'side.jpg')
    await still('', { p3: true, out: f, source: 'testsrc2=s=2400x1800' })
    // EXIF orientation 6, as phones write it.
    const exif = Buffer.from(
      'ffe1002245786966000049492a0008000000010012010300010000000600000000000000',
      'hex',
    )
    const j = await readFile(f)
    await writeFile(f, Buffer.concat([j.subarray(0, 2), exif, j.subarray(2)]))
    const a = await added(f, 'image/jpeg')
    expect(await sizeOf(await photoFile(deps(), a, 1440))).toEqual([1080, 1440])
  })

  it('makes the poster and the picture in the timeline in the same go, upright and in colour', async () => {
    const f = path.join(root, 'once.jpg')
    await still('2400x1800', { p3: true, out: f })
    const exif = Buffer.from(
      'ffe1002245786966000049492a0008000000010012010300010000000600000000000000',
      'hex',
    )
    const j = await readFile(f)
    await writeFile(f, Buffer.concat([j.subarray(0, 2), exif, j.subarray(2)]))
    const a = await added(f, 'image/jpeg')
    const layout = await photoCopies(deps(), a)
    expect(layout).toMatchObject({ count: 1, tileWidth: 96, tileHeight: 128 })
    expect(JSON.parse(await readFile(assetFile(paths, a, 'thumbsIndex'), 'utf8'))).toEqual(layout)
    expect(await sizeOf(assetFile(paths, a, 'poster'))).toEqual([540, 720])
    expect(await sizeOf(assetFile(paths, a, 'thumbs'))).toEqual([96, 128])
    near(await pixels(assetFile(paths, a, 'poster'), 'crop=2:2:300:300'), P3_IN_SRGB)
    expect(await sizeOf(await photoFile(deps(), a, 1440))).toEqual([1080, 1440])
    // They are there: nothing is made twice.
    expect(await photoCopies(deps(), a)).toBeUndefined()
  })

  it('puts aside what works on it next in the same go, upright and in colour', async () => {
    const f = path.join(root, 'seen.jpg')
    await still('2400x1800', { p3: true, out: f })
    const a = await added(f, 'image/jpeg')
    soonPaper.add(a.id)
    await photoCopies(deps(), a)
    const copy = await photoFile(deps(), a, 1440)
    const near = async (what: 'look' | 'paper', width: number) => {
      const seen = await readFrame(frameFile(paths, a.id, what))
      expect([seen.width, seen.height]).toEqual([width, Math.ceil((width * 3) / 8) * 2])
      // The same as when it is read from the copy.
      const { stdout } = await run(
        t.ffmpeg,
        ['-v', 'error', '-i', copy, '-vf', `scale=${width}:-2:flags=area`, '-f', 'rawvideo'].concat(
          ['-pix_fmt', 'rgb24', 'pipe:1'],
        ),
        { captureStdout: true },
      )
      const off = seen.data.reduce((n, v, i) => n + Math.abs(v - stdout[i]!), 0)
      expect(off / stdout.length).toBeLessThan(2)
    }
    await near('look', 640)
    await near('paper', 1100)
  })

  it('puts aside the picture that a read of the copy gives, in fine detail too', async () => {
    const f = path.join(root, 'detail.jpg')
    const busy = 'testsrc2=s=3000x2000,noise=alls=40'
    await run(t.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', busy, '-frames:v', '1', f])
    const a = await added(f, 'image/jpeg')
    await photoCopies(deps(), a)
    const aside = await readFrame(frameFile(paths, a.id, 'look'))
    const read = await pixels(await photoFile(deps(), a, 1440), 'scale=640:-2:flags=area')
    // Straight from the photo, single pixels are up to 130 away: the models then find other things.
    const most = aside.data.reduce((m, v, i) => Math.max(m, Math.abs(v - read[i]!)), 0)
    expect(aside.data).toHaveLength(read.length)
    expect(most).toBeLessThan(40)
  })

  it('takes only so many large photos together', () => {
    const of = (...mp: number[]) => together(mp.map((x) => ({ width: 1000, height: x * 1000 })))
    expect(of(12, 12, 12, 12, 12)).toHaveLength(4)
    expect(of(48, 48, 12)).toHaveLength(1)
    expect(of(12, 24, 24)).toHaveLength(2)
    expect(of(108)).toHaveLength(1)
  })

  it('makes several photos in one start, and one that is broken takes none along', async () => {
    const all = await Promise.all(
      [0, 1, 2, 3, 4, 5].map(async (i) => {
        const f = path.join(root, `many-${i}.jpg`)
        await still(`${800 + i * 40}x600`, { out: f })
        return added(f, 'image/jpeg')
      }),
    )
    const [first, second, broken, fourth, fifth] = all as [Asset, Asset, Asset, Asset, Asset]
    await writeFile(assetFile(paths, broken, 'original'), 'not a photo')
    const layout = await photoCopies(deps(), first, () => all.slice(1))
    expect(layout).toMatchObject({ count: 1 })
    // Three more came with it; those that follow are made when it is their turn.
    for (const a of [first, second, fourth])
      expect((await sizeOf(assetFile(paths, a, 'poster')))[0]).toBe(720)
    expect(existsSync(assetFile(paths, fifth, 'poster'))).toBe(false)
    expect(existsSync(assetFile(paths, broken, 'poster'))).toBe(false)
    const none = { ...deps(), ffmpeg: 'no such program' }
    expect(await photoCopies(none, second)).toMatchObject({ count: 1 })
    expect(await photoCopies(none, broken)).toBeUndefined()
    expect(await photoCopies(none, fourth)).toMatchObject({ count: 1 })
  })

  it('keeps what is see-through, and corrects its colours too', async () => {
    const f = path.join(root, 'clear.png')
    await run(t.ffmpeg, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${COLOUR}@0.5:s=400x300,format=gbrap`,
      '-frames:v',
      '1',
      '-vf',
      'format=rgba',
      '-update',
      '1',
      f,
    ])
    // After the header (33 bytes): length, name, "p" and two zeros, the profile packed, checksum.
    const packed = Buffer.concat([Buffer.from('iCCPp\0\0', 'latin1'), deflateSync(p3Profile())])
    const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(packed.length - 4)
    check.writeUInt32BE(crc32(packed))
    const png = await readFile(f)
    const parts = [png.subarray(0, 33), length, packed, check, png.subarray(33)]
    await writeFile(f, Buffer.concat(parts))
    const a = await added(f, 'image/png')
    const [r, g, b, alpha] = await pixels(await photoFile(deps(), a, 1440), 'crop=2:2:8:8', 'rgba')
    near([r!, g!, b!], P3_IN_SRGB)
    expect(Math.abs(alpha! - 128)).toBeLessThan(3)
  })

  it('makes a photo once, however many ask at the same time', async () => {
    const f = path.join(root, 'once.jpg')
    await still('800x600', { out: f })
    const a = await added(f, 'image/jpeg')
    const files = await Promise.all(Array.from({ length: 8 }, () => photoFile(deps(), a, 2160)))
    expect(new Set(files).size).toBe(1)
    expect(files[0]).not.toBe(assetFile(paths, a, 'original'))
  })

  it('falls back to the original of a photo that cannot be read', async () => {
    const f = path.join(root, 'broken.jpg')
    await still('80x60', { out: f })
    const a = await added(f, 'image/jpeg')
    await writeFile(assetFile(paths, a, 'original'), 'not a photo')
    expect(await photoFile(deps(), a, 1440)).toBe(assetFile(paths, a, 'original'))
  })
})
