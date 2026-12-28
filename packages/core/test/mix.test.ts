import { describe, expect, it } from 'vitest'
import {
  applyConcept,
  assembleAutoEdit,
  besideEachOther,
  createProject,
  evaluate,
  looksOf,
  mainTrackLayout,
  makeConcepts,
  meetGoal,
  MIXES,
  planMixes,
  projectDuration,
  READ_VERSION,
  readReel,
  validateProject,
  type Asset,
  type AutoEditPlan,
  type MediaClip,
  type MixAsk,
  type MixPlan,
  type PictureRead,
} from '../src/index.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000
const beats = Array.from({ length: 400 }, (_, i) => Math.round(i * 535_714))
const colours = ['#3366aa', '#aa3344', '#44aa55', '#ddaa33', '#885522']

const read = (i: number, r: Partial<PictureRead> = {}): PictureRead => ({
  v: READ_VERSION,
  seen: true,
  palette: [{ hex: colours[i % 5]!, share: 0.7 }],
  warmth: 0,
  contrast: 0.5,
  brightness: 0.5,
  colour: 0.5,
  light: i % 2 ? 'day' : 'golden',
  shot: 'medium',
  motion: 0.3,
  moods: {},
  subjects: ['dog'],
  occasions: {},
  stages: {},
  quality: 0.5,
  subject: { x: 0.3, y: 0.2 + (i % 3) * 0.05, w: 0.35, h: 0.3 },
  ...r,
})
const photos = (n: number): Asset[] =>
  Array.from({ length: n }, (_, i) =>
    asset({
      id: `m${i}`,
      kind: 'image',
      width: i % 3 ? 4032 : 3024,
      height: i % 3 ? 3024 : 4032,
      read: read(i),
    }),
  )
const video = (id: string): Asset =>
  asset({ id, kind: 'video', width: 1920, height: 1080, duration: 9 * SEC, read: read(3) })

const ask = (n: number, seconds: number, o: Partial<MixAsk> = {}): MixAsk => ({
  target: seconds * SEC,
  shots: Array.from({ length: n }, () => ({ moving: false, lies: 0, turn: false, peak: false })),
  fits: { chapters: 0.7, daylight: 0.6, colours: 0.5, closer: 0.6, match: 0.5, pulse: 0.5 },
  seed: 0,
  beat: 535_714,
  ...o,
})

/** A reel of these pictures in this mix. */
const make = (media: Asset[], plan: MixPlan, seconds: number, title?: string) => {
  const assets = Object.fromEntries(media.map((a) => [a.id, a]))
  const p = createProject({ name: 'mix' })
  const edit: AutoEditPlan = {
    moments: media.map((a) => ({ assetId: a.id, start: 0, end: 4 * SEC })),
    music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
    ...(title ? { hookText: { text: title, onOpening: true } } : {}),
    creative: {
      style: 'natural',
      seed: 1,
      target: seconds * SEC,
      ending: false,
      signature: { id: 'mix', turns: [], fast: true, mix: plan.parts },
      template: { slots: plan.seconds.map((s) => ({ duration: Math.round(s * SEC) })) },
    },
  }
  assembleAutoEdit(p, edit, assets)
  meetGoal(p, { seconds, atMost: false }, assets)
  const layers = p.tracks.flatMap((t) => (t.kind === 'overlay' ? (t.clips as MediaClip[]) : []))
  return { p, assets, layers, shots: mainTrackLayout(p) }
}
const during = (layers: readonly MediaClip[], t: number): MediaClip[] =>
  layers.filter((c) => c.start <= t && c.start + c.duration > t)
const end = (c: MediaClip) => ({
  x: evaluate(c.transform.x, c.duration),
  y: evaluate(c.transform.y, c.duration),
  s: evaluate(c.transform.scale, c.duration),
})
const begin = (c: MediaClip) => ({
  x: evaluate(c.transform.x, 0),
  y: evaluate(c.transform.y, 0),
  s: evaluate(c.transform.scale, 0),
})

const SIZES = [
  [8, 10],
  [14, 15],
  [10, 15],
  [20, 30],
  [31, 60],
] as const

describe('Several looks in one reel', () => {
  it('has two looks in a short reel, three in a long one, and none that say the same side by side', () => {
    for (const [n, seconds] of SIZES)
      for (let seed = 0; seed < 8; seed++) {
        const [plan] = planMixes(ask(n, seconds, { seed }))
        expect(plan, `${n} in ${seconds} s`).toBeDefined()
        const looks = plan!.parts.map((x) => x.look)
        expect(new Set(looks).size).toBeGreaterThanOrEqual(2)
        expect(new Set(looks).size).toBeLessThanOrEqual(seconds >= 24 ? 3 : 2)
        const beside = looks.slice(1).map((x, i) => besideEachOther(looks[i]!, x))
        expect(beside).not.toContain(false)
        // Never over each other, always inside the reel.
        for (const [i, x] of plan!.parts.entries()) {
          expect(x.to).toBeGreaterThan(x.from)
          expect(x.from).toBeGreaterThanOrEqual(plan!.parts[i - 1]?.to ?? 0)
          expect(x.to).toBeLessThanOrEqual(n)
        }
        expect(plan!.seconds.reduce((a, b) => a + b, 0)).toBeCloseTo(seconds, 1)
      }
  })

  it('leaves a very short reel, a few pictures and long looks at each of them to one look', () => {
    expect(planMixes(ask(8, 5))).toEqual([])
    expect(planMixes(ask(5, 10))).toEqual([])
    expect(planMixes(ask(8, 30))).toEqual([])
  })

  it('gives another mix for another number', () => {
    const ids = [0, 1, 2, 3].map((seed) => planMixes(ask(14, 15, { seed }))[0]!.id)
    expect(new Set(ids).size).toBeGreaterThanOrEqual(3)
  })

  it('takes bands for pictures that lie down, prints for those that stand, and changes in between', () => {
    const shots = Array.from({ length: 14 }, (_, i) => ({
      moving: false,
      lies: i < 7 ? 1 : -1,
      turn: false,
      peak: false,
    }))
    const [plan] = planMixes(ask(14, 15, { shots, recipe: 'bands-pile' }))
    const [bands, pile] = plan!.parts
    expect([bands!.look, pile!.look]).toEqual(['bands', 'pile'])
    expect(bands!.to).toBeLessThanOrEqual(7)
    expect(pile!.from).toBeGreaterThanOrEqual(7)
  })

  it('changes where something new begins', () => {
    const at = (turn: number): MixPlan => {
      const { shots } = ask(20, 30)
      return planMixes(
        ask(20, 30, {
          recipe: 'field-bands-wall',
          shots: shots.map((s, i) => ({ ...s, turn: i === turn })),
        }),
      )[0]!
    }
    for (const turn of [6, 7, 8]) {
      const edges = at(turn).parts.flatMap((x) => [x.from, x.to])
      expect(edges, `turn at ${turn}`).toContain(turn)
    }
  })

  describe.each(MIXES.map((m) => [m.id, m] as const))('%s', (id, recipe) => {
    it('keeps every picture in its order, the length and one title', () => {
      for (const [n, seconds] of SIZES) {
        const [plan] = planMixes(ask(n, seconds, { recipe: id }))
        if (!plan) continue
        const media = photos(n)
        const { p, shots, assets, layers } = make(media, plan, seconds, 'our weekend')
        expect(validateProject(p, assets)).toEqual([])
        expect(projectDuration(p)).toBe(seconds * SEC)
        expect(shots.map((e) => (e.clip as MediaClip).assetId)).toEqual(media.map((a) => a.id))
        const said = p.tracks.flatMap((t) =>
          t.kind === 'text' ? t.clips.flatMap((c) => (c.type === 'text' ? [c.text] : [])) : [],
        )
        expect(said.join(' ').split(/\s+/).toSorted()).toEqual(['our', 'weekend'])
        // Each of its looks is there, and no page is more than a phone can draw.
        for (const x of plan.parts)
          expect(
            layers.some(
              (c) => c.start >= shots[x.from]!.start - 1000 && c.start < shots[x.to - 1]!.end,
            ),
            `${id}: ${x.look} at ${x.from} of ${n}`,
          ).toBe(true)
        for (const e of shots)
          expect(during(layers, e.start + 50_000).length).toBeLessThanOrEqual(
            recipe.end === 'all' ? 16 : 11,
          )
      }
    })

    it('goes from one look to the next without a jump', () => {
      const [plan] = planMixes(ask(20, 30, { recipe: id })) ?? []
      if (!plan) return
      const { shots, layers } = make(photos(20), plan, 30)
      for (const x of plan.parts) {
        const [last, next] = [shots[x.to - 1]!, shots[x.to]]
        if (x.to - x.from < 2 || !next) continue
        const page = during(layers, last.end - 20_000)
        const pass = during(layers, next.start + 1000)
        // What lay there is still there on the next picture, exactly where it was, and leaves.
        const kept = pass.filter((c) =>
          page.some((k) => {
            const [a, b] = [end(k), begin(c)]
            return (
              k.assetId === c.assetId &&
              Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 3 &&
              Math.abs(a.s - b.s) < 0.01
            )
          }),
        )
        expect(kept.length, `${x.look} until ${x.to}`).toBeGreaterThanOrEqual(3)
        // Then the picture has the canvas to itself for most of its time.
        for (const c of pass)
          expect(c.start + c.duration).toBeLessThan(next.start + 0.6 * (next.end - next.start))
      }
    })
  })

  it('keeps videos and shows them moving', () => {
    const media = photos(8)
    media.splice(2, 0, video('v0'))
    media.splice(6, 0, video('v1'))
    const shots = media.map((a) => ({
      moving: a.kind === 'video',
      lies: 0,
      turn: false,
      peak: false,
    }))
    for (const plan of planMixes(ask(10, 15, { shots }))) {
      const { p, assets, layers, shots: row } = make(media, plan, 15)
      expect(validateProject(p, assets)).toEqual([])
      expect(row.map((e) => (e.clip as MediaClip).assetId)).toEqual(media.map((a) => a.id))
      for (const e of row)
        expect(
          during(layers, e.start + 1000).filter((c) => c.type === 'video').length,
        ).toBeLessThanOrEqual(1)
    }
  })

  it('is a choice of its own: asked for in words, never twice running, and never in place of a look by name', () => {
    const reel = readReel(photos(14))!
    const o = { target: 15 * SEC, style: 'natural' as const, seed: 1 }
    const ids = (more: object = {}) => makeConcepts(reel, { ...o, ...more }).map((c) => c.id)
    expect(ids()).toContain('mix')
    for (const words of [
      'use several looks',
      'a variety of templates',
      'mix the styles',
      'different looks together',
    ])
      expect(ids({ words })[0], `asked: ${words}`).toBe('mix')
    expect(ids({ recent: ['mix'] })[0]).not.toBe('mix')
    for (const [words, id] of [
      ['colours', 'colours'],
      ['rhythm', 'pulse'],
    ]) {
      const [first] = makeConcepts(reel, { ...o, words: words! })
      expect(first!.id).toBe(id)
    }
  })

  it('moves every picture that fills the frame for longer than a moment', () => {
    for (const [n, seconds] of SIZES) {
      const media = photos(n)
      const assets = Object.fromEntries(media.map((a) => [a.id, a]))
      const reel = readReel(media)!
      const concept = makeConcepts(reel, { target: seconds * SEC, style: 'natural', seed: 1 }).find(
        (c) => c.id === 'mix',
      )!
      const plan = applyConcept(
        {
          moments: media.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
          music: { beats },
          creative: { style: 'natural', seed: 1, target: seconds * SEC, ending: false },
        },
        concept,
        reel,
        assets,
      )!
      expect(plan.creative!.signature!.mix!.length).toBeGreaterThan(1)
      const p = createProject({ name: 'mix' })
      assembleAutoEdit(p, plan, assets)
      const layers = p.tracks.flatMap((t) => (t.kind === 'overlay' ? (t.clips as MediaClip[]) : []))
      for (const e of mainTrackLayout(p)) {
        const c = e.clip as MediaClip
        const bare = !layers.some((x) => x.start < e.end - 1000 && x.start + x.duration > e.start)
        if (!bare || e.end - e.start < 1.2 * SEC) continue
        const { x, y, scale } = c.transform
        expect(
          [x, y, scale].some((a) => a.keyframes.length > 1),
          `${c.assetId} of ${n} in ${seconds} s`,
        ).toBe(true)
      }
    }
  })

  it('knows looks by what they are made of', () => {
    for (const m of MIXES) expect(looksOf(m).length).toBeLessThanOrEqual(3)
  })
})
