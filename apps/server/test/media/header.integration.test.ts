/** What the header of a photo says is what ffprobe says, for every way a photo is written. */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { run } from '../../src/media/ffmpeg.ts'
import { photoFromHeader } from '../../src/media/header.ts'
import { probeFile } from '../../src/media/probe.ts'
import { realToolchain, tempDir } from '../helpers.ts'

const tools = await realToolchain()

const { dir, cleanup } = await tempDir()
afterAll(cleanup)

describe.skipIf(!tools)('the header of a photo', () => {
  const t = tools!
  const make = async (name: string, args: readonly string[], size = '642x482') => {
    const file = path.join(dir, name)
    const from = ['-f', 'lavfi', '-i', `testsrc2=s=${size}`, '-frames:v', '1']
    await run(t.ffmpeg, ['-v', 'error', '-y', ...from, ...args, '-update', '1', file])
    return file
  }
  /** Without the kind ffprobe is asked. */
  const asked = (file: string) => probeFile(t.ffprobe, file)
  const noted = async (file: string, o: number) => {
    const b = await readFile(file)
    const note = Buffer.from(
      'ffe1002245786966000049492a0008000000010012010300010000000600000000000000',
      'hex',
    )
    note.writeUInt16LE(o, 28)
    await writeFile(file, Buffer.concat([b.subarray(0, 2), note, b.subarray(2)]))
    return file
  }

  it('is as good as ffprobe for JPEG and PNG', async () => {
    const files = [
      await make('420.jpg', ['-pix_fmt', 'yuvj420p']),
      await make('422.jpg', ['-pix_fmt', 'yuvj422p']),
      await make('444.jpg', ['-pix_fmt', 'yuvj444p']),
      await noted(await make('side.jpg', ['-pix_fmt', 'yuvj420p']), 6),
      await noted(await make('head.jpg', ['-pix_fmt', 'yuvj420p']), 3),
      await noted(await make('mirror.jpg', ['-pix_fmt', 'yuvj420p']), 7),
      await make('plain.png', ['-pix_fmt', 'rgb24']),
      await make('clear.png', ['-pix_fmt', 'rgba']),
      await make('gray.png', ['-pix_fmt', 'gray']),
    ]
    for (const file of files) {
      // oxlint-disable-next-line no-await-in-loop
      const [own, theirs] = [photoFromHeader(await readFile(file)), await asked(file)]
      const {
        colorSpace: _s,
        colorRange: _r,
        colorTransfer: _t,
        colorPrimaries: _p,
        ...rest
      } = theirs
      expect({ file, ...own }).toEqual({ file, ...rest })
    }
  })

  it('leaves to ffprobe what it does not know', async () => {
    // Only light, no colours. (Not every FFmpeg writes one.)
    const gray = Buffer.from('ffd8ffc0000b080010001001011100ffda0008', 'hex')
    expect(photoFromHeader(gray)).toBeUndefined()
    const deep = await make('deep.png', ['-pix_fmt', 'rgb48be'])
    expect(photoFromHeader(await readFile(deep))).toBeUndefined()
    const webp = await make('a.webp', [])
    expect(photoFromHeader(await readFile(webp))).toBeUndefined()
    expect(await probeFile(t.ffprobe, webp, { mime: 'image/webp' })).toMatchObject({ width: 642 })
    // Four colours for print (CMYK), and three that are red, green and blue.
    const four = Buffer.from('ffd8ffc00014080010001004011100021100031100041100ffda0008', 'hex')
    expect(photoFromHeader(four)).toBeUndefined()
    const plain = 'ffc00011080010001003011100021100031100ffda0008'
    expect(photoFromHeader(Buffer.from(`ffd8${plain}`, 'hex'))).toMatchObject({ width: 16 })
    const rgb = Buffer.from(`ffd8ffee000e41646f626500640000000000${plain}`, 'hex')
    expect(photoFromHeader(rgb)).toBeUndefined()
    const half = (await readFile(await make('half.jpg', ['-pix_fmt', 'yuvj420p']))).subarray(0, 200)
    expect(photoFromHeader(half)).toBeUndefined()
    expect(photoFromHeader(Buffer.from('ffd8ffe0', 'hex'))).toBeUndefined()
    expect(photoFromHeader(Buffer.alloc(0))).toBeUndefined()
  })
})
