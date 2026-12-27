/** A photo with an edge that lies far larger than the canvas: saved, and in the right place. */
import { expect, it } from 'vitest'
import { ExportSettings } from '@reelforge/core'
import { runExport } from '../../src/render/index.ts'
import {
  addFixture,
  createEnv,
  fakeJob,
  ffmpegAvailable,
  frameAt,
  mainClips,
  makeProject,
  meanRgb,
} from './harness.ts'

const EACH = 400_000
const NAMES: Record<string, string> = { '000': 'black', 100: 'red', '001': 'blue', 111: 'white' }
const still = (value: number) => ({ value, keyframes: [] })
const to = (value: number, end: number) => ({
  value,
  keyframes: [
    { t: 0, value, easing: 'linear' },
    { t: EACH - 100_000, value: end, easing: 'linear' },
  ],
})

it.skipIf(!ffmpegAvailable())(
  'saves a photo with an edge at 20 times the canvas, held, growing smaller and tilted',
  { timeout: 120_000 },
  async () => {
    const env = await createEnv()
    try {
      // Red on the left, blue on the right.
      await addFixture(env, {
        id: 'photo',
        kind: 'image',
        name: 'photo.png',
        args: [
          ...[
            '-f',
            'lavfi',
            '-i',
            'color=red:s=400x600',
            '-f',
            'lavfi',
            '-i',
            'color=blue:s=400x600',
          ],
          ...['-filter_complex', 'hstack', '-frames:v', '1'],
        ],
        meta: { width: 800, height: 600, hasVideo: true },
      })
      await addFixture(env, {
        id: 'black',
        kind: 'image',
        name: 'black.png',
        args: ['-f', 'lavfi', '-i', 'color=black:s=108x192', '-frames:v', '1'],
        meta: { width: 108, height: 192, hasVideo: true },
      })
      // At its own size it is 1080x810; its upper edge lies at 600 when it is 20 times that.
      const near = 600 + (810 * 20) / 2
      const layers = [
        { x: still(540), y: still(near), scale: still(20) },
        { x: still(540), y: to(near, 960), scale: to(20, 1) },
        { x: still(540), y: still(960), scale: to(20, 19), rotation: still(90) },
      ].map((transform, i) => ({
        id: `large${i}`,
        type: 'image',
        assetId: 'photo',
        start: i * EACH,
        duration: EACH,
        fit: 'contain',
        border: { width: 16, color: '#FFFFFF' },
        transform,
      }))
      const project = makeProject([
        {
          kind: 'main',
          clips: mainClips([{ assetId: 'black', type: 'image', duration: EACH * 3 }]),
        },
        { kind: 'overlay', clips: layers },
      ])
      env.store.projects.set(project.id, project)
      const { file } = await runExport(
        fakeJob(env, 'export', {
          projectId: project.id,
          settings: ExportSettings.parse({ resolution: '1080p', quality: 'draft', fps: 30 }),
        }).ctx,
      )
      const at = async (time: number, points: [number, number][]): Promise<string[]> => {
        const frame = await frameAt(file, time, 1080, 1920)
        return points.map(([x, y]) => {
          const rect = { x0: x / 1080, y0: y / 1920, x1: (x + 4) / 1080, y1: (y + 4) / 1920 }
          const on = meanRgb(frame, rect).map((v) => (v > 170 ? 1 : v < 80 ? 0 : '?'))
          return NAMES[on.join('')] ?? on.join('')
        })
      }
      // Held: nothing above it, its edge, and both halves of it.
      expect(
        await at(0.2, [
          [540, 500],
          [540, 760],
          [270, 1300],
          [810, 1300],
        ]),
      ).toEqual(['black', 'white', 'red', 'blue'])
      // Come to rest at its own size: all of it, in the middle of the canvas.
      expect(
        await at(0.75, [
          [540, 500],
          [300, 563],
          [200, 960],
          [880, 960],
          [540, 1420],
        ]),
      ).toEqual(['black', 'white', 'red', 'blue', 'black'])
      // Lying on its side: what was on the left is above.
      expect(
        await at(1, [
          [540, 300],
          [540, 1600],
        ]),
      ).toEqual(['red', 'blue'])
    } finally {
      await env.dispose()
    }
  },
)
