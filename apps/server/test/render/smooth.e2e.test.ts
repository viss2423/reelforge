/**
 * Whatever glides must move a little in every frame. The numbers are read from the finished film:
 * how much each frame differs from the one before. A piece that is placed on whole pixels stands
 * still in some frames and jumps in others.
 */
import { expect, it } from 'vitest'
import { ExportSettings } from '@reelforge/core'
import { runExport } from '../../src/render/index.ts'
import {
  addFixture,
  createEnv,
  fakeJob,
  ffmpeg,
  ffmpegAvailable,
  mainClips,
  makeProject,
} from './harness.ts'

const EACH = 600_000

const from = (value: number, to: number) => ({
  value,
  keyframes: [
    { t: 0, value, easing: 'linear' },
    { t: EACH, value: to, easing: 'linear' },
  ],
})
/** A straight way from `from`, at `speed` canvas px per second. */
const way = (value: number, speed: number) => from(value, value + (speed * EACH) / 1e6)
const held = (...values: number[]) => ({
  value: values[0],
  keyframes: values.map((value, i) => ({
    t: Math.round((i * EACH) / values.length / 1000) * 1000,
    value,
    easing: 'hold',
  })),
})
const still = (value: number) => ({ value, keyframes: [] })

/** What glides, each for `EACH`. The slow ones cross a pixel in two or three frames. */
const GLIDES: Record<string, object> = {
  across: { x: way(500, 72) },
  down: { y: way(900, 72) },
  'both ways': { x: way(500, 72), y: way(900, -31) },
  slowly: { x: way(500, 26), y: way(900, 17) },
  tilted: { x: way(500, 72), y: way(900, 40), rotation: still(-7) },
  growing: { x: way(500, 72), y: way(900, 40), scale: from(0.6, 0.62) },
  // Turns in steps, as in stop motion: one warp serves several frames.
  'turning in steps': { x: way(500, 72), y: way(900, 40), rotation: held(0, 3, 1, 4) },
  turning: { x: way(500, 72), y: way(900, 40), rotation: from(3, 4) },
}

/** The mean difference of each frame of a film to the one before (nothing for the first). */
async function differences(file: string): Promise<number[]> {
  const out = await ffmpeg(
    `-i|${file}|-an|-vf|tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-|-f|null|-`.split(
      '|',
    ),
  )
  return [0, ...[...out.toString().matchAll(/YAVG=([\d.]+)/g)].map((m) => Number(m[1]))]
}

/** Frames with far less, or far more, movement than the ones around them. */
function uneven(d: readonly number[]): string[] {
  return d.flatMap((v, i) => {
    const near = [...d.slice(Math.max(0, i - 4), i), ...d.slice(i + 1, i + 5)]
    const median = near.toSorted((a, b) => a - b)[near.length >> 1]!
    return v < Math.max(0.02, median / 3) || v > median * 3 ? [`${i}: ${v} among ${median}`] : []
  })
}

const cases = (['1080p', '2160p'] as const).flatMap((resolution) =>
  [60, 30].map((fps) => ({ resolution, fps })),
)

it.skipIf(!ffmpegAvailable()).each(cases)(
  'moves whatever glides in every frame, $resolution at $fps',
  { timeout: 300_000 },
  async ({ resolution, fps }) => {
    const env = await createEnv()
    try {
      // Soft grain: as rich in detail as a photo, in all directions.
      await addFixture(env, {
        id: 'photo',
        kind: 'image',
        name: 'photo.png',
        args: [
          '-f',
          'lavfi',
          '-i',
          'color=gray:s=600x800,noise=alls=100:all_seed=7,gblur=2.5,eq=contrast=4',
          '-frames:v',
          '1',
        ],
        meta: { width: 600, height: 800, hasVideo: true },
      })
      await addFixture(env, {
        id: 'black',
        kind: 'image',
        name: 'black.png',
        args: ['-f', 'lavfi', '-i', 'color=black:s=108x192', '-frames:v', '1'],
        meta: { width: 108, height: 192, hasVideo: true },
      })
      const names = Object.keys(GLIDES)
      const transform = (over: object) => ({ scale: still(0.6), ...over })
      const layers = names.map((name, i) => ({
        id: `glide${i}`,
        type: 'image',
        assetId: 'photo',
        start: i * EACH,
        duration: EACH,
        fit: 'contain',
        transform: transform(GLIDES[name]!),
      }))
      const project = makeProject([
        {
          kind: 'main',
          clips: mainClips([
            { assetId: 'black', type: 'image', duration: EACH * names.length },
            // The same as the reel's own photo, smaller than the canvas.
            {
              assetId: 'photo',
              type: 'image',
              duration: EACH,
              fit: 'contain',
              transform: transform(GLIDES['both ways']!),
            },
          ]),
        },
        { kind: 'overlay', clips: layers },
      ])
      env.store.projects.set(project.id, project)
      const { file } = await runExport(
        fakeJob(env, 'export', {
          projectId: project.id,
          settings: ExportSettings.parse({ resolution, quality: 'draft', fps }),
        }).ctx,
      )
      const d = await differences(file)
      const frames = (EACH * fps) / 1e6
      expect(d).toHaveLength(frames * (names.length + 1))
      const wrong = [...names, 'main photo'].flatMap((name, i) => {
        // (The first frame differs from another picture.)
        const own = d.slice(i * frames + 2, (i + 1) * frames)
        return uneven(own).map((text) => `${name} ${text}`)
      })
      expect(wrong).toEqual([])
    } finally {
      await env.dispose()
    }
  },
)
