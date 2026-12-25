/** Paper pieces with real FFmpeg: decoded, cut and kept once as pictures with a clear ground. */
import { mkdir, stat } from 'node:fs/promises'
import { PAPER_SHEETS, papersOf, sheetsOf, type Asset } from '@reelforge/core'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { matteProxyFile } from '../../src/ai/matte/index.ts'
import { decodeFrame } from '../../src/ai/subject.ts'
import type { DataPaths } from '../../src/contracts.ts'
import { piecesOf, sheets } from '../../src/media/paper/index.ts'
import { assetDir, assetFile } from '../../src/paths.ts'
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

    await sheets(d)
    expect(sheetsOf(Object.fromEntries(kept))).toEqual(PAPER_SHEETS)
  },
  60_000,
)
