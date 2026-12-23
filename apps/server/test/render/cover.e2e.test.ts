/**
 * Cover render through the real export pipeline: the frame at `cover.t` (not the first one)
 * and the title drawn by libass, written as a 1080×1920 JPEG plus a 360-px thumbnail.
 */
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCover } from '../../src/render/cover.ts'
import { coverFile } from '../../src/paths.ts'
import {
  FIXTURES,
  addFixture,
  createEnv,
  fakeJob,
  ffmpeg,
  ffmpegAvailable,
  makeProject,
  meanRgb,
  probe,
  videoStream,
  type Env,
} from './harness.ts'

const HAVE_FFMPEG = ffmpegAvailable()

/** A JPEG decoded to a small RGB image (no seek: `-ss` on a still yields no frame). */
const pixels = async (file: string, w = 54, h = 96) => ({
  w,
  h,
  data: await ffmpeg([
    '-i',
    file,
    '-frames:v',
    '1',
    '-vf',
    `scale=${w}:${h}:flags=area`,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ]),
})

describe.skipIf(!HAVE_FFMPEG)('cover render', { timeout: 120_000 }, () => {
  let env: Env
  beforeAll(async () => {
    env = await createEnv()
    // A solid blue clip, then the colour test pattern: the cover time decides which shows.
    await Promise.all(
      FIXTURES.filter((f) => f.id === 'solid' || f.id === 'port').map((f) => addFixture(env, f)),
    )
  })
  afterAll(() => env?.dispose())

  const project = (cover: Record<string, unknown>) =>
    makeProject(
      [
        {
          kind: 'main',
          clips: [
            { id: 'a', type: 'video', assetId: 'solid', start: 0, duration: 2_000_000 },
            { id: 'b', type: 'video', assetId: 'port', start: 2_000_000, duration: 2_000_000 },
          ],
        },
      ],
      { cover },
    )

  it('renders the chosen frame with the boxed title, atomically', async () => {
    const p = project({ t: 1_000_000, title: 'My cover', style: 'box', position: 'middle' })
    env.store.saveProject(p, 0)
    const job = fakeJob(env, 'cover', { projectId: p.id })
    const r = await runCover(job.ctx)
    expect(r.t).toBe(1_000_000)
    const full = coverFile(env.paths, p.id)
    const thumb = coverFile(env.paths, p.id, true)
    expect(existsSync(full) && existsSync(thumb)).toBe(true)
    const v = videoStream(await probe(full))
    expect([v.width, v.height]).toEqual([1080, 1920])
    expect(videoStream(await probe(thumb)).width).toBe(360)
    const f = await pixels(full)
    // Solid blue frame (0x3060A0) away from the title …
    const [r0, g0, b0] = meanRgb(f, { x0: 0.05, y0: 0.05, x1: 0.95, y1: 0.2 })
    expect(b0).toBeGreaterThan(r0 + 60)
    expect(g0).toBeGreaterThan(60)
    // … and the white title box in the middle.
    const [rm, gm, bm] = meanRgb(f, { x0: 0.3, y0: 0.47, x1: 0.7, y1: 0.53 })
    expect(Math.min(rm, gm, bm)).toBeGreaterThan(170)
    expect(await readdir(env.paths.tmp)).toEqual([])
    expect((await readdir(path.dirname(full))).filter((n) => n.endsWith('.part'))).toEqual([])
  })

  it('draws the title on frames between two hundredths of a second', async () => {
    const p = project({ t: 666_667, title: 'My cover', style: 'box', position: 'middle' })
    env.store.saveProject(p, 0)
    await runCover(fakeJob(env, 'cover', { projectId: p.id }).ctx)
    const f = await pixels(coverFile(env.paths, p.id))
    const [r, g, b] = meanRgb(f, { x0: 0.3, y0: 0.47, x1: 0.7, y1: 0.53 })
    expect(Math.min(r, g, b)).toBeGreaterThan(170)
  })

  it('without a title shows just the frame at the cover time', async () => {
    const p = project({ t: 3_000_000, style: 'bold', position: 'top' })
    env.store.saveProject(p, 0)
    await runCover(fakeJob(env, 'cover', { projectId: p.id }).ctx)
    const f = await pixels(coverFile(env.paths, p.id))
    // The test pattern, not the solid blue clip: its colour bars are far from uniform.
    const [r, , b] = meanRgb(f, { x0: 0.05, y0: 0.05, x1: 0.95, y1: 0.95 })
    expect(Math.abs(b - r)).toBeLessThan(60)
  })
})
