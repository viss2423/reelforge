/** Photos and a video that lie on each other under one camera: saved in one piece, each in its place. */
import { expect, it } from 'vitest'
import { evaluate, ExportSettings, type MediaClip } from '@reelforge/core'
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

const LONG = 800_000
const [W, H] = [1080, 1920]
const NAMES: Record<string, string> = { 100: 'red', '010': 'green', '001': 'blue', 111: 'white' }

/** The camera goes from the inner print out to the one it lies on. */
const PATH = [
  { t: 0, x: 300, y: 500, k: 2.4 },
  { t: 300_000, x: 100, y: 180, k: 1.3 },
  { t: LONG, x: 0, y: 0, k: 1 },
]
const layer = (id: string, type: string, at: { x: number; y: number; w: number }) => {
  const of = (get: (p: (typeof PATH)[number]) => number) => ({
    value: get(PATH[0]!),
    keyframes: PATH.map((p) => ({ t: p.t, value: get(p), easing: 'linear' })),
  })
  return {
    id: `l-${id}`,
    type,
    assetId: id,
    start: 0,
    duration: LONG,
    fit: 'contain',
    border: { width: 16, color: '#FFFFFF' },
    transform: {
      x: of((p) => W / 2 + (at.x - p.x) * p.k),
      y: of((p) => H / 2 + (at.y - p.y) * p.k),
      scale: of((p) => (at.w * p.k) / W),
    },
  }
}

it.skipIf(!ffmpegAvailable()).each(['image', 'video'] as const)(
  'a %s on a photo on a photo is where the camera sees it in every frame',
  { timeout: 120_000 },
  async (kind) => {
    const env = await createEnv()
    try {
      const plain = async (id: string, color: string, of: 'image' | 'video') =>
        addFixture(env, {
          id,
          kind: of,
          name: `${id}.${of === 'image' ? 'jpg' : 'mp4'}`,
          args: `-f lavfi -i color=${color}:s=600x800:r=30 ${of === 'image' ? '-frames:v 1' : '-t 2 -c:v libx264 -pix_fmt yuv420p'}`.split(
            ' ',
          ),
          meta: {
            width: 600,
            height: 800,
            hasVideo: true,
            ...(of === 'image' ? { mime: 'image/jpeg' } : { duration: 2_000_000, fps: 30 }),
          },
        })
      await plain('under', 'blue', 'image')
      await plain('photo', 'red', 'image')
      await plain('print', 'lime', kind)
      const layers = [
        layer('under', 'image', { x: 40, y: 60, w: 2600 }),
        layer('photo', 'image', { x: 0, y: 0, w: 1000 }),
        layer('print', kind, { x: 260, y: 420, w: 400 }),
      ]
      const project = makeProject([
        { kind: 'main', clips: mainClips([{ assetId: 'under', type: 'image', duration: LONG }]) },
        ...layers.map((c) => ({ kind: 'overlay' as const, clips: [c] })),
      ])
      env.store.projects.set(project.id, project)
      const { file } = await runExport(
        fakeJob(env, 'export', {
          projectId: project.id,
          settings: ExportSettings.parse({ resolution: '1080p', quality: 'draft', fps: 30 }),
        }).ctx,
      )
      for (const n of [0, 4, 9, 14, 23]) {
        // frameAt seeks to milliseconds. Rounding up would skip frame 14 (466.67 ms).
        // oxlint-disable-next-line no-await-in-loop -- one frame after the other
        const frame = await frameAt(file, Math.floor((n * 1000) / 30) / 1000, W, H)
        const boxes = project.tracks.slice(1).map((track) => {
          const c = track.clips[0] as MediaClip
          const [x, y, s] = (['x', 'y', 'scale'] as const).map((k) =>
            evaluate(c.transform[k], (n / 30) * 1e6),
          ) as [number, number, number]
          const [w, h] = [W * s, (W * s * 4) / 3]
          return { x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2, edge: 16 * s }
        })
        /** What is there: the highest one that reaches it, or its edge. Nothing close to a line. */
        const want = (x: number, y: number): string | undefined => {
          for (const [i, b] of [...boxes.entries()].toReversed()) {
            const inside = Math.min(x - b.x0, b.x1 - x, y - b.y0, b.y1 - y)
            if (Math.abs(inside) < 4 || Math.abs(inside - b.edge) < 4) return undefined
            if (inside > 0) return inside < b.edge ? 'white' : ['blue', 'red', 'green'][i]
          }
          return 'nothing'
        }
        const wrong: string[] = []
        const seen = new Set<string>()
        for (let x = 6; x < W - 4; x += 9)
          for (let y = 7; y < H - 4; y += 71) {
            const name = want(x, y)
            if (!name) continue
            const rect = { x0: (x - 1) / W, y0: (y - 1) / H, x1: (x + 1) / W, y1: (y + 1) / H }
            const rgb = meanRgb(frame, rect).map((v) => (v > 128 ? 1 : 0))
            seen.add(name)
            if (NAMES[rgb.join('')] !== name)
              wrong.push(`${n}: ${x},${y} ${rgb.join('')}, not ${name}`)
          }
        expect(wrong).toEqual([])
        expect(seen.has('green')).toBe(true)
        expect(seen.has('red')).toBe(true)
      }
    } finally {
      await env.dispose()
    }
  },
)
