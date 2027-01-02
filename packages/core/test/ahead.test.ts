import { describe, expect, it } from 'vitest'
import {
  assembleAutoEdit,
  createProject,
  evaluate,
  mainTrackLayout,
  meetGoal,
  projectDuration,
  READ_VERSION,
  validateProject,
  type Asset,
  type ConceptId,
  type MediaClip,
  type Project,
} from '../src/index.ts'
import { asset } from './helpers.ts'

const BEAT = 500_000
const beats = Array.from({ length: 80 }, (_, i) => i * BEAT)
const hex = ['#3366aa', '#aa3344', '#44aa55', '#ddaa33', '#885522']

/** Eleven shots in 15 seconds, the third and the seventh of them videos. */
const edit = (id: ConceptId, o: { fast?: boolean; face?: boolean } = {}) => {
  const pics: Asset[] = Array.from({ length: 11 }, (_, i) => {
    const video = i === 2 || i === 6
    return asset({
      kind: video ? 'video' : 'image',
      width: 1080,
      height: video ? 1920 : 1440,
      ...(video ? { duration: 9_000_000 } : {}),
      read: {
        v: READ_VERSION,
        seen: true,
        palette: [{ hex: hex[i % 5]!, share: 0.7 }],
        warmth: 0,
        contrast: 0.5,
        brightness: 0.5,
        colour: 0.5,
        light: i < 6 ? 'day' : 'golden',
        shot: 'medium',
        motion: 0.3,
        moods: {},
        subjects: ['food'],
        occasions: {},
        stages: {},
        quality: 0.5,
      },
      ...(o.face && !video
        ? {
            subject: {
              source: 'face',
              x: 0.3,
              y: 0.1,
              w: 0.4,
              h: 0.5,
              fx: 0.5,
              fy: 0.3,
              faces: 1,
              confidence: 1,
            },
          }
        : {}),
    } as Partial<Asset>)
  })
  const assets = Object.fromEntries(pics.map((a) => [a.id, a]))
  const p = createProject({ name: id })
  assembleAutoEdit(
    p,
    {
      moments: pics.map((a) =>
        a.kind === 'video'
          ? { assetId: a.id, start: 3_000_000, end: 6_000_000 }
          : { assetId: a.id, start: 0, end: 2_000_000 },
      ),
      music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
      creative: {
        style: 'natural',
        seed: 1,
        target: 15_000_000,
        ending: false,
        signature: { id, turns: [5], words: false, ...(o.fast ? { fast: true } : {}) },
        template: {
          slots: pics.map((_, i) => ({ duration: (i === 0 || i === 10 ? 5 : 2.2) * BEAT })),
        },
      },
    },
    assets,
  )
  meetGoal(p, { seconds: 15, atMost: false }, assets)
  expect(validateProject(p, assets)).toEqual([])
  expect(projectDuration(p)).toBe(15_000_000)
  return { p, assets }
}
const ahead = (p: Project): MediaClip[] =>
  p.tracks.flatMap((t) =>
    t.kind === 'overlay'
      ? (t.clips as MediaClip[]).filter((c) => c.name === 'Auto edit · Ahead')
      : [],
  )
const IDS = ['closer', 'chapters', 'daylight', 'colours', 'pulse'] as const

describe.each(IDS)('Between the forms of %s', (id) => {
  it('the next picture opens over the one before, and is where the cut leaves it', () => {
    const { p, assets } = edit(id)
    const layers = ahead(p)
    expect(layers.length).toBeGreaterThan(0)
    const shots = mainTrackLayout(p)
    for (const c of layers) {
      const end = c.start + c.duration
      const out = shots.find((s) => s.start <= c.start && s.end > c.start)!
      const into = shots[out.index + 1]!
      const clip = into.clip as MediaClip
      expect(c.assetId).toBe(clip.assetId)
      expect(end).toBeLessThanOrEqual(into.start + 1000)
      // The one before had time by itself.
      expect(c.start - out.start).toBeGreaterThanOrEqual(500_000)
      // What shows in the layer stands where it stands in the shot.
      const a = assets[c.assetId]!
      const k = Math.max(1080 / a.width!, 1920 / a.height!) * evaluate(clip.transform.scale, 0)
      const [w, h] = [a.width! * k, a.height! * k]
      const mid = {
        x: evaluate(clip.transform.x, 0) + ((1 + c.crop.left - c.crop.right) / 2 - 0.5) * w,
        y: evaluate(clip.transform.y, 0) + ((1 + c.crop.top - c.crop.bottom) / 2 - 0.5) * h,
      }
      expect(Math.abs(evaluate(c.transform.x, 0) - mid.x)).toBeLessThan(1)
      expect(Math.abs(evaluate(c.transform.y, 0) - mid.y)).toBeLessThan(1)
      // A video runs on through the cut.
      const late = c.type === 'video' ? c.in + (into.start - c.start) * c.speed - clip.in : 0
      expect(Math.abs(late)).toBeLessThan(2000)
    }
  })
})

it('a quick reel, which has its form on every shot, is left alone', () => {
  for (const id of IDS) expect(ahead(edit(id, { fast: true }).p)).toEqual([])
})

it('never cuts through a face', () => {
  for (const id of IDS) {
    const { p } = edit(id, { face: true })
    for (const c of ahead(p).filter((x) => x.type === 'image')) {
      // Of the photo: the head is in what shows, or none of it is.
      const [l, r, t, b] = [c.crop.left, 1 - c.crop.right, c.crop.top, 1 - c.crop.bottom]
      const head = { l: 0.376, r: 0.624, t: 0.135, b: 0.435 }
      const whole = l <= head.l && r >= head.r && t <= head.t && b >= head.b
      const none = r <= head.l || l >= head.r || b <= head.t || t >= head.b
      expect(whole || none).toBe(true)
    }
  }
})
