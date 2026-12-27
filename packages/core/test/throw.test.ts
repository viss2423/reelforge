/** Thrown off (reel/throw.ts): every photo whole, the next one behind it, nothing bare. */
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
const make = (
  n: number,
  seconds: number,
  shape: Shape,
  take = 0,
  over: (a: Asset) => Asset = (a) => a,
) => {
  const images = Array.from({ length: n }, (_, i) => over(photo(i, shape)))
  const assets = Object.fromEntries(images.map((a) => [a.id, a]))
  const reel = readReel(images)!
  const o = { target: seconds * SEC, style: 'aesthetic' as const, seed: 1 }
  const concept = makeConcepts(reel, o).find((c) => c.id === 'throw')!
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
  const p = createProject({ name: 'throw' })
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
  [4, 5, 'mixed'],
  [8, 15, 'wide'],
  [12, 10, 'mixed'],
  [21, 10, 'upright'],
  [21, 5, 'mixed'],
  [40, 30, 'wide'],
]

describe.each(CASES)('%d photos in %d s, %s', (n, seconds, shape) => {
  const { p, assets, shots, held } = make(n, seconds, shape)
  const end = shots.at(-1)!.end
  const upright = (id: string): boolean => assets[id]!.height! > assets[id]!.width!

  it('is as long as asked, with every photo once', () => {
    expect(Math.abs(end - seconds * SEC)).toBeLessThan(34_000)
    expect(new Set(shots.map((e) => e.clip.assetId)).size).toBe(n)
  })

  it('shows each of them whole, except the two that have all of the canvas', () => {
    for (const [i, e] of shots.entries()) {
      const own = at(p, e.end - 1000).find((c) => c.assetId === e.clip.assetId)!
      const b = box(own, assets, e.end - 1000)
      const alone = (i === held || i === n - 1) && upright(e.clip.assetId)
      expect(b.w > W).toBe(alone)
      if (alone) continue
      expect(b.w).toBeGreaterThan(0.8 * W)
      expect(Math.min(b.x0, b.y0, W - b.x1, H - b.y1)).toBeGreaterThan(-2)
    }
  })

  it('leaves nothing bare, with three pictures at once at most', () => {
    for (let t = 0; t < end; t += 50_000) {
      const on = at(p, t)
      expect(on.length).toBeLessThan(4)
      const low = box(on[0]!, assets, t)
      expect(Math.max(low.x0, low.y0, W - low.x1, H - low.y1)).toBeLessThan(1)
    }
  })

  it('has the next one behind it, which is where it is over the cut', () => {
    for (const [i, e] of shots.entries()) {
      if (!i || i - 1 === held) continue
      const find = (t: number) => at(p, t).find((c) => c.assetId === e.clip.assetId)!
      const [a, b] = [e.start - 1, e.start].map((t) => box(find(t), assets, t))
      expect(Math.abs(a!.x0 - b!.x0) + Math.abs(a!.y0 - b!.y0)).toBeLessThan(6)
    }
  })

  it('throws each one off the canvas', () => {
    for (const e of shots.slice(1)) {
      const off = at(p, e.start + 40_000).at(-1)!
      expect(off.assetId).not.toBe(e.clip.assetId)
      const b = box(off, assets, off.start + off.duration - 1000)
      expect(b.x1 < 0 || b.x0 > W || b.y1 < 0 || b.y0 > H).toBe(true)
    }
  })
})

it('lets nobody look out under a print without a head', () => {
  // Wide ones over upright ones of somebody standing in the middle.
  const who = { x: 0.35, y: 0.38, w: 0.3, h: 0.55 }
  const { p, assets, shots } = make(12, 10, 'mixed', 0, (a) => ({
    ...a,
    read: { ...a.read!, subject: who },
  }))
  let pages = 0
  for (const e of shots) {
    if (assets[e.clip.assetId]!.width! < 4000 || e.end - e.start < 500_000) continue
    const t = e.end - 60_000
    const on = at(p, t)
    const mine = on.findIndex((c) => c.assetId === e.clip.assetId)
    const under = on[0]!
    if (mine < 1 || assets[under.assetId]!.width! > 4000) continue
    pages++
    const [card, back] = [box(on[mine]!, assets, t), box(under, assets, t)]
    const [top, foot] = [back.y0 + who.y * back.h, back.y0 + (who.y + who.h) * back.h]
    const neck = top + 0.3 * (foot - top)
    const covered = Math.max(0, Math.min(neck, card.y1) - Math.max(top, card.y0)) / (neck - top)
    const out = Math.max(0, foot - Math.max(card.y1, neck)) / (foot - top)
    expect(covered < 0.35 || out < 0.2).toBe(true)
  }
  expect(pages).toBeGreaterThan(1)
})
