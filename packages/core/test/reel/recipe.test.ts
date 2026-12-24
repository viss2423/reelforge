import { describe, expect, it } from 'vitest'
import {
  RECIPE_LIFE,
  type FootageRead,
  TemplatePreset,
  TrendRecipe,
  footageOf,
  readRecipes,
  recipeHeat,
  recipeTemplate,
  suggestRecipes,
} from '../../src/index.ts'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-24T10:00:00Z')
const day = (ago: number): string => new Date(NOW - ago * DAY).toISOString()

const raw = (over: Record<string, unknown> = {}, suits: Record<string, unknown> = {}) => ({
  v: 1,
  id: 'zoom-loop',
  name: 'Zoom Loop',
  platforms: ['instagram'],
  firstSeen: day(5),
  lastSeen: day(1),
  rising: 0.4,
  bpm: [112, 128],
  pacing: [
    { part: 'open', share: 0.1, beats: [2] },
    { part: 'build', share: 0.8, beats: [2], techniques: ['zoom-through'] },
    { part: 'close', share: 0.1, beats: [4], techniques: ['zoom-through'] },
  ],
  text: 'none',
  suits: { kind: 'any', count: [6, 14], vibes: ['energetic'], ...suits },
  evidence: [{ source: 'New Engen', url: 'https://newengen.com/x/', date: day(1) }],
  ...over,
})
const make = (over?: Record<string, unknown>, suits?: Record<string, unknown>): TrendRecipe =>
  TrendRecipe.parse(raw(over, suits))

const ZOOM = make()
const SOFT = make(
  {
    id: 'soft-launch',
    name: 'Soft Launch',
    bpm: [84, 96],
    pacing: [
      { part: 'open', share: 0.2, beats: [5] },
      { part: 'build', share: 0.6, beats: [4, 3], techniques: ['dissolve'] },
      { part: 'close', share: 0.2, beats: [6], techniques: ['slow-fade'] },
    ],
  },
  { count: [4, 14], subjects: ['couple'], shots: ['close', 'detail'], vibes: ['chill'] },
)
const YEAR = make(
  { id: 'year-recap', name: 'Year Recap', pacing: [{ part: 'build', share: 1, beats: [2.5] }] },
  { count: [8, 16], mixed: true, ordered: true, vibes: ['story'] },
)
const REVEAL = make(
  {
    id: 'festive-reveal',
    name: 'Festive Reveal',
    pacing: [
      { part: 'open', share: 0.3, beats: [5] },
      { part: 'peak', share: 0.4, beats: [1, 1, 2] },
      { part: 'close', share: 0.3, beats: [6] },
    ],
  },
  { count: [2, 8], needs: ['christmas'] },
)
const PAIRS = make(
  { id: 'then-now', name: 'Then and Now', pacing: [{ part: 'build', share: 1, beats: [1] }] },
  { count: [4, 16], pairs: true, ordered: true },
)
const ALL = [ZOOM, SOFT, YEAR, REVEAL, PAIRS]

const pics = (n: number, f: Partial<FootageRead> | ((i: number) => Partial<FootageRead>)) =>
  Array.from({ length: n }, (_, i): FootageRead => ({
    kind: 'image',
    ...(typeof f === 'function' ? f(i) : f),
  }))
const ids = (
  footage: FootageRead[],
  wish: { topic?: string; vibe?: string; length?: number } = {},
) => suggestRecipes(ALL, footage, { now: NOW, ...wish }).map((p) => p.recipe.id)

describe('TrendRecipe', () => {
  it('refuses what does not add up, and one bad recipe does not take the others along', () => {
    const bad: Array<Record<string, unknown>> = [
      raw({ evidence: [] }),
      raw({ evidence: [{ source: 'x y', url: 'http://plain.example/', date: day(1) }] }),
      raw({ firstSeen: day(0), lastSeen: day(3) }),
      raw({ bpm: [130, 90] }),
      raw({ pacing: [{ part: 'open', share: 0.4, beats: [2] }] }),
      raw({ script: 'alert(1)' }),
      raw({ v: 2 }),
      raw({ name: '' }),
      raw({}, { count: [9, 3] }),
    ]
    expect(bad.filter((b) => TrendRecipe.safeParse(b).success)).toEqual([])
    expect(readRecipes([...bad, raw()]).map((r) => r.id)).toEqual(['zoom-loop'])
    expect(readRecipes(undefined)).toEqual([])
    expect(readRecipes('nonsense')).toEqual([])
  })

  it('is hottest while it climbs, fades after three weeks and ends', () => {
    const at = (first: number, last: number, rising = 0) =>
      recipeHeat(make({ firstSeen: day(first), lastSeen: day(last), rising }), NOW)
    expect(at(2, 0, 0.8)).toBeGreaterThan(at(2, 0, 0))
    expect(at(2, 0)).toBeGreaterThan(at(28, 0))
    expect(at(28, 0)).toBeGreaterThan(0)
    expect(at(RECIPE_LIFE / DAY, 0)).toBe(0)
    // Off every list for two weeks: over, however young.
    expect(at(15, 14)).toBe(0)
  })
})

describe('recipeTemplate', () => {
  it('gives every picture one slot, for any recipe and count', () => {
    for (const r of ALL)
      for (const n of [1, 2, 3, 5, 12, 40]) {
        const t = recipeTemplate(r, n)
        expect([r.id, t.slots.length]).toEqual([r.id, n])
        expect(TemplatePreset.safeParse(t).success).toBe(true)
        expect(t.slots[0]!.transitionIn).toBeUndefined()
        // A join never eats more than half of either shot.
        const tooLong = t.slots.filter(
          (s, i) =>
            (s.transitionIn?.duration ?? 0) >
            Math.min(s.duration, t.slots[i - 1]?.duration ?? Infinity) / 2,
        )
        expect(tooLong).toEqual([])
      }
  })

  it('cuts to its own rhythm', () => {
    const t = recipeTemplate(REVEAL, 6)
    const beats = t.slots.map((s) => Math.round((s.duration * 120) / 60_000_000))
    expect(beats).toEqual([5, 1, 1, 2, 1, 6])
    expect(recipeTemplate(ZOOM, 4).slots[1]!.transitionIn?.type).toBe('zoomin')
  })

  it('leaves out a technique this app does not know', () => {
    const r = make({ pacing: [{ part: 'build', share: 1, beats: [2], techniques: ['from-2028'] }] })
    expect(recipeTemplate(r, 3).slots.every((s) => !s.transitionIn)).toBe(true)
  })
})

describe('suggestRecipes', () => {
  const couple = pics(8, { subjects: ['couple'], shot: 'close', light: 'golden' })
  const camera = pics(12, (i) => ({
    subjects: [['food', 'pets', 'city', 'nature', 'sport'][i % 5]!],
  }))
  const tree = pics(5, { subjects: ['christmas tree', 'people'] })
  const beach = pics(9, { subjects: ['landscape', 'beach'], shot: 'wide' })

  it('puts the trend made for these pictures first', () => {
    expect(ids(couple)[0]).toBe('soft-launch')
    expect(ids(camera)[0]).toBe('year-recap')
    expect(ids(tree)[0]).toBe('festive-reveal')
    expect(ids(beach)[0]).toBe('zoom-loop')
  })

  it('does not take one occasion for a year, or food for a couple', () => {
    const wedding = pics(10, (i) => ({
      subjects: [['cake', 'couple', 'flowers', 'people', 'room'][i % 5]!, 'wedding'],
    }))
    expect(ids(wedding, { vibe: 'story' })).not.toContain('year-recap')
    const food = pics(10, { subjects: ['food'], shot: 'close' })
    expect(ids(food, { vibe: 'chill' })).not.toContain('soft-launch')
  })

  it('believes the cameras on whether it was a year', () => {
    const over = (months: number) =>
      camera.map((f, i) => ({
        ...f,
        taken: `2026-${String((i % months) + 1).padStart(2, '0')}-10T12:00:00`,
      }))
    expect(ids(over(1))).not.toContain('year-recap')
    const [first] = suggestRecipes([YEAR], over(9), { now: NOW })
    expect(first?.reason).toBe('Across 9 months')
    // One picture without a time: the cameras do not settle it.
    expect(ids([...over(1).slice(1), camera[0]!])).toContain('year-recap')
  })

  it('never offers one the pictures cannot make', () => {
    expect(ids(beach)).not.toContain('festive-reveal')
    expect(ids(beach)).not.toContain('soft-launch')
    // Which picture is the "before" is only known when the person says so.
    expect(ids(beach.slice(0, 8))).not.toContain('then-now')
    expect(ids(beach.slice(0, 8), { topic: 'then and now' })).toContain('then-now')
    expect(ids(beach, { topic: 'then and now' })).not.toContain('then-now')
    expect(ids(pics(1, {}))).toEqual([])
    expect(ids(pics(90, {}))).toEqual([])
    // Twelve pictures in three seconds would only flicker.
    expect(ids(camera, { length: 3 })).toEqual([])
  })

  it('follows the wanted style, and what the person wrote', () => {
    const plain = pics(9, {})
    const score = (vibe: string, id: string) =>
      suggestRecipes(ALL, plain, { now: NOW, vibe }, 9).find((p) => p.recipe.id === id)?.score ?? 0
    expect(score('energetic', 'zoom-loop')).toBeGreaterThan(score('chill', 'zoom-loop'))
    expect(ids(pics(5, {}), { topic: 'Our Christmas morning' })[0]).toBe('festive-reveal')
  })

  it('prefers the faster riser between two that fit, and drops one that is over', () => {
    const slow = make({ id: 'slow', rising: -0.5, bpm: [100, 110] })
    const fast = make({
      id: 'fast',
      rising: 0.9,
      pacing: [{ part: 'build', share: 1, beats: [3] }],
    })
    const over = make({ id: 'over', firstSeen: day(40), lastSeen: day(15) })
    const got = suggestRecipes([slow, over, fast], beach, { now: NOW })
    expect(got.map((p) => p.recipe.id)).toEqual(['fast', 'slow'])
  })

  it('shows two names for the same edit once', () => {
    const again = make({ id: 'zoom-loop-again', name: 'Again', rising: 0 })
    expect(suggestRecipes([again, ZOOM], beach, { now: NOW }).map((p) => p.recipe.id)).toEqual([
      'zoom-loop',
    ])
  })

  it('gives a reason only when the pictures decided it', () => {
    const [first] = suggestRecipes(ALL, couple, { now: NOW })
    expect(first!.reason).toBe('Mostly the two of you')
    expect(suggestRecipes(ALL, beach, { now: NOW })[0]!.reason).toBeUndefined()
  })
})

describe('footageOf', () => {
  it('reads what the older analysis left on the asset', () => {
    const subject = {
      x: 0.2, y: 0.1, w: 0.6, h: 0.5, fx: 0.5, fy: 0.3,
      source: 'face' as const, faces: 2, confidence: 0.9, labels: ['2 people'],
    } // prettier-ignore
    expect(footageOf({ kind: 'image', subject })).toEqual({
      kind: 'image',
      shot: 'close',
      subjects: ['people', 'couple', '2 people'],
    })
    expect(footageOf({ kind: 'video', sceneHint: 'food' })).toEqual({
      kind: 'video',
      subjects: ['food'],
    })
    expect(footageOf({ kind: 'image', sceneHint: 'other' })).toEqual({ kind: 'image' })
  })

  it('believes the picture model over the older guess', () => {
    const read = {
      seen: true,
      shot: 'close',
      light: 'indoor',
      moods: { cosy: 0.7 },
      subjects: ['cake', 'table', 'dog'],
      occasions: { wedding: 0.8, beach: 0.2 },
    } as unknown as NonNullable<Parameters<typeof footageOf>[0]['read']>
    const f = footageOf({ kind: 'image', sceneHint: 'pets', read, taken: '2026-10-14T18:22:01' })
    expect(f).toMatchObject({ shot: 'close', light: 'indoor', taken: '2026-10-14T18:22:01' })
    // A dog under the table does not make it a picture of pets.
    expect(f.subjects).toEqual(['food', 'wedding', 'cake', 'table'])
    // Without the model only light and colour are known: the older guess stays.
    expect(footageOf({ kind: 'image', sceneHint: 'pets', read: { ...read, seen: false } })).toEqual(
      {
        kind: 'image',
        subjects: ['pets'],
      },
    )
  })
})
