/** Photos keep their colours and their detail, with real FFmpeg on made-up pictures. */
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { newId, type Asset } from '@reelforge/core'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { decodeFrame } from '../../src/ai/subject.ts'
import type { RgbFrame } from '../../src/ai/reframe/frames.ts'
import type { DataPaths } from '../../src/contracts.ts'
import * as ffmpeg from '../../src/media/ffmpeg.ts'
import { run } from '../../src/media/ffmpeg.ts'
import { photoArgs, photoCopies, photoFile } from '../../src/media/photo.ts'
import { probeFile, readMediaInfo, writeMediaInfo } from '../../src/media/probe.ts'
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
    paths = { root, media: path.join(root, 'media') } as DataPaths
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
    const args = photoArgs('in', outputs, { p3: false, clear })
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

  const compareAnalysis = async (a: Asset) => {
    let analysis: RgbFrame | undefined
    const layout = await photoCopies(deps(), a, await readMediaInfo(paths, a.id), (frame) => {
      analysis = frame
    })
    const saved = await decodeFrame(t.ffmpeg, await photoFile(deps(), a, 1440))
    expect(analysis).toMatchObject({ width: saved.width, height: saved.height })
    expect(Buffer.from(analysis!.data).equals(saved.data)).toBe(true)
    return layout
  }

  it('feeds the models exactly the saved JPEG pixels without a second FFmpeg process', async () => {
    const f = path.join(root, 'detail.jpg')
    await still('', { out: f, source: 'testsrc2=s=2048x1350' })
    const a = await added(f, 'image/jpeg')
    await compareAnalysis(a)
    const old = await added(f, 'image/jpeg')
    await photoCopies(deps(), old, await readMediaInfo(paths, old.id))
    for (const side of [1440, 2160, 3240] as const) {
      const original = await readFile(await photoFile(deps(), old, side))
      const updated = await readFile(await photoFile(deps(), a, side))
      expect(updated.equals(original)).toBe(true)
    }
  })

  it('makes all copies normally when FFmpeg lacks a loopback decoder', async () => {
    const f = path.join(root, 'legacy.jpg')
    await still('640x480', { out: f })
    const a = await added(f, 'image/jpeg')
    const onAnalysis = vi.fn<(frame: RgbFrame) => void>()
    const spawned = vi
      .spyOn(ffmpeg, 'run')
      .mockRejectedValueOnce(
        new ffmpeg.FfmpegError('not available', 1, "Unrecognized option 'dec'."),
      )
    try {
      const layout = await photoCopies(deps(), a, await readMediaInfo(paths, a.id), onAnalysis)
      expect(layout?.count).toBe(1)
      expect(onAnalysis).not.toHaveBeenCalled()
      expect(spawned.mock.calls[0]?.[1]).toContain('-dec')
      expect(spawned.mock.calls[1]?.[1]).not.toContain('-dec')
      expect(await sizeOf(await photoFile(deps(), a, 1440))).toEqual([640, 480])
    } finally {
      spawned.mockRestore()
    }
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
    const layout = await compareAnalysis(a)
    expect(layout).toMatchObject({ count: 1, tileWidth: 96, tileHeight: 128 })
    expect(JSON.parse(await readFile(assetFile(paths, a, 'thumbsIndex'), 'utf8'))).toEqual(layout)
    expect(await sizeOf(assetFile(paths, a, 'poster'))).toEqual([540, 720])
    expect(await sizeOf(assetFile(paths, a, 'thumbs'))).toEqual([96, 128])
    near(await pixels(assetFile(paths, a, 'poster'), 'crop=2:2:300:300'), P3_IN_SRGB)
    expect(await sizeOf(await photoFile(deps(), a, 1440))).toEqual([1080, 1440])
    // They are there: nothing is made twice.
    expect(await photoCopies(deps(), a, await readMediaInfo(paths, a.id))).toBeUndefined()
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
    await compareAnalysis(a)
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
