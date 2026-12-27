/** Over the table (reel/table.ts): one flight, every photo whole, and all of them from above. */
import { describe, expect, it } from 'vitest'
import {
  applyConcept,
  assembleAutoEdit,
  createProject,
  evaluate,
  mainTrackLayout,
  makeConcepts,
  meetGoal,
  READ_VERSION,
  readReel,
  validateProject,
  type Asset,
  type MediaClip,
  type Project,
} from '../src/index.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000
const [W, H] = [1080, 1920]
type Shape = 'upright' | 'wide' | 'mixed'
const photo = (i: number, shape: Shape): Asset => {
  const wide = shape === 'wide' || (shape === 'mixed' && i % 2 === 0)
  return asset({
    id: `p${i}`,
    kind: 'image',
    width: wide ? 4032 : 3024,
    height: wide ? 3024 : 4032,
    read: {
      v: READ_VERSION,
      seen: true,
      palette: [{ hex: '#3366aa', share: 0.7 }],
      warmth: (i % 3) / 3,
      contrast: 0.5,
      brightness: 0.2 + ((i * 7) % 10) / 14,
      colour: 0.5,
      light: 'day',
      shot: 'medium',
      motion: 0.3,
      moods: {},
      subjects: ['tree'],
      occasions: {},
      stages: {},
      quality: 0.5,
      subject: { x: 0.35, y: 0.3, w: 0.3, h: 0.4 },
    },
  })
}
const make = (n: number, seconds: number, shape: Shape, take = 0) => {
  const images = Array.from({ length: n }, (_, i) => photo(i, shape))
  const assets = Object.fromEntries(images.map((a) => [a.id, a]))
  const reel = readReel(images)!
  const o = { target: seconds * SEC, style: 'aesthetic' as const, seed: 1 }
  const concept = makeConcepts(reel, o).find((c) => c.id === 'table')!
  const beats = Array.from({ length: 200 }, (_, i) => i * 0.5 * SEC)
  const plan = applyConcept(
    {
      moments: images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
      music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
      creative: { ...o, seed: 1 + take, ending: false },
    },
    concept,
    reel,
    assets,
  )!
  const p = createProject({ name: 'table' })
  assembleAutoEdit(p, plan, assets)
  meetGoal(p, { seconds, atMost: false }, assets)
  expect(validateProject(p, assets)).toEqual([])
  const shots = mainTrackLayout(p).map((e) => ({ ...e, clip: e.clip as MediaClip }))
  return { p, assets, shots, held: concept.shots.findIndex((s) => s.part === 'peak') }
}
/** From the lowest up. */
const layers = (p: Project): MediaClip[] =>
  p.tracks.flatMap((t) => (t.kind === 'overlay' ? (t.clips as MediaClip[]) : []))
const at = (p: Project, t: number): MediaClip[] =>
  layers(p).filter((c) => c.start <= t && c.start + c.duration > t)
const box = (c: MediaClip, assets: Record<string, Asset>, t: number) => {
  const a = assets[c.assetId]!
  const [x, y, s] = (['x', 'y', 'scale'] as const).map((k) => evaluate(c.transform[k], t - c.start))
  const fit = Math.min(W / a.width!, H / a.height!) * s!
  const [w, h] = [a.width! * fit, a.height! * fit]
  return { x0: x! - w / 2, x1: x! + w / 2, y0: y! - h / 2, y1: y! + h / 2, w, h }
}

const CASES: [number, number, Shape][] = [
  [5, 5, 'mixed'],
  [8, 15, 'wide'],
  [12, 10, 'mixed'],
  [21, 10, 'upright'],
  [21, 5, 'mixed'],
  [40, 30, 'wide'],
]

describe.each(CASES)('%d photos in %d s, %s', (n, seconds, shape) => {
  const { p, assets, shots, held } = make(n, seconds, shape)
  const end = shots.at(-1)!.end

  it('is as long as asked, with every photo in turn', () => {
    expect(Math.abs(end - seconds * SEC)).toBeLessThan(34_000)
    expect(new Set(shots.map((e) => e.clip.assetId)).size).toBe(n)
  })

  it('shows each of them whole, over nearly all of the width', () => {
    for (const [i, e] of shots.entries()) {
      if (i === held) continue
      const best = Math.max(
        ...Array.from({ length: 40 }, (_, k) => e.start + ((e.end - e.start - 1000) * k) / 39).map(
          (t) => {
            const own = at(p, t).find((c) => c.assetId === e.clip.assetId)
            if (!own) return 0
            const b = box(own, assets, t)
            return Math.min(b.x0, b.y0, W - b.x1, H - b.y1) > -2 ? b.w : 0
          },
        ),
      )
      expect(best).toBeGreaterThan(0.9 * W)
    }
  })

  it('is one move: over a cut everything stays where it is', () => {
    let seen = 0
    for (const e of shots.slice(1)) {
      const [a, b] = [at(p, e.start - 1), at(p, e.start)]
      for (const c of a) {
        const next = b.find((x) => x.assetId === c.assetId)
        if (!next) continue
        const [was, is] = [box(c, assets, e.start - 1), box(next, assets, e.start)]
        expect(Math.max(Math.abs(was.x0 - is.x0), Math.abs(was.y0 - is.y0))).toBeLessThan(6)
        seen++
      }
    }
    expect(seen).toBeGreaterThanOrEqual(n - 1)
  })

  it('has no picture lie on another', () => {
    for (let t = 0; t < end; t += 100_000) {
      const on = at(p, t).map((c) => box(c, assets, t))
      for (const [i, a] of on.entries())
        for (const b of on.slice(i + 1)) {
          const x = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
          const y = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
          expect(Math.min(x, y)).toBeLessThan(2)
        }
    }
  })

  it('has few pictures at once, except from above', () => {
    for (let t = 0; t < end; t += 100_000) {
      const on = at(p, t)
      expect(on.length).toBeGreaterThan(0)
      expect(on.length).toBeLessThanOrEqual(20)
    }
  })

  it('rises where the song does and at the end, and each can still be recognised', () => {
    const least = (t: number): number => Math.min(...at(p, t).map((c) => box(c, assets, t).w))
    const many = Array.from({ length: Math.floor(end / 50_000) }, (_, k) => k * 50_000).filter(
      (t) => least(t) < 0.6 * W,
    )
    for (const t of many) expect(least(t)).toBeGreaterThan(0.2 * W)
    const last = shots.at(-1)!
    // Without the time for it, it ends on the last photo.
    expect(many.some((t) => t > last.start)).toBe(last.end - last.start >= 1.4 * SEC)
  })
})
