/** One, two or three photos, each seen several times: sharp, nobody's head cut off. */
import { describe, expect, it } from 'vitest'
import {
  applyConcept,
  assembleAutoEdit,
  createProject,
  inViews,
  makeConcepts,
  mainTrackLayout,
  READ_VERSION,
  readReel,
  reelOfParts,
  viewsOf,
  type Asset,
  type AutoEditMoment,
  type AutoEditPlan,
  type Crop,
  type MediaClip,
} from '../src/index.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000
type Box = { x: number; y: number; w: number; h: number }
const photo = (width: number, height: number, box: Box, subjects: string[], face = false): Asset =>
  asset({
    kind: 'image',
    width,
    height,
    subject: {
      ...box,
      fx: box.x + box.w / 2,
      fy: box.y + box.h * 0.35,
      source: face ? 'face' : 'saliency',
      faces: face ? 1 : 0,
      confidence: 0.9,
    },
    read: {
      v: READ_VERSION,
      seen: true,
      palette: [{ hex: '#c06a30', share: 0.7 }],
      warmth: 0.2,
      contrast: 0.5,
      brightness: 0.5,
      colour: 0.5,
      light: 'day',
      shot: 'medium',
      motion: 0.3,
      moods: { calm: 0.5 },
      subjects,
      occasions: {},
      stages: {},
      quality: 0.6,
      subject: box,
    },
  })
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h })
const PHOTOS: Record<string, Asset> = {
  selfie: photo(3024, 4032, box(0.3, 0.2, 0.35, 0.35), ['selfie'], true),
  dog: photo(4032, 3024, box(0.3, 0.3, 0.3, 0.5), ['dog']),
  'cat that fills it': photo(3000, 4000, box(0.25, 0.3, 0.5, 0.45), ['cat']),
  'dog standing': photo(3126, 4682, box(0.3, 0.25, 0.4, 0.65), ['dog']),
  landscape: photo(4032, 3024, box(0.4, 0.3, 0.3, 0.3), ['mountains']),
  group: photo(4032, 3024, box(0.1, 0.2, 0.8, 0.6), ['people'], true),
  'small cat': photo(768, 1024, box(0.25, 0.3, 0.5, 0.45), ['cat']),
  // Wider than the screen shows of it, and too small to go along it in full height.
  'small wide dog': photo(1024, 768, box(0.07, 0.03, 0.81, 0.58), ['dog']),
  'small landscape': photo(1024, 683, box(0.4, 0.3, 0.3, 0.3), ['beach']),
}
const NONE: Crop = { left: 0, top: 0, right: 0, bottom: 0 }
const moment = (a: Asset): AutoEditMoment => ({ assetId: a.id, start: 0, end: 2 * SEC })

it('reveals all three strips together and settles them in three beats', () => {
  const a = PHOTOS.landscape!
  const assets = { [a.id]: a }
  const target = 30 * SEC
  const parts = reelOfParts(inViews([moment(a)], assets, target), assets)!
  const beats = Array.from({ length: 65 }, (_, i) => i * 500_000)
  const seed = 2
  const concept = makeConcepts(parts.reel, { target, style: 'natural', seed }).find(
    (x) => x.id === 'pulse',
  )!
  const told = applyConcept(
    {
      moments: parts.moments,
      music: { beats },
      creative: { style: 'natural', seed, target, ending: false },
    },
    concept,
    parts.reel,
    parts.assets,
  )!
  const p = createProject({ name: 'Strips' })
  assembleAutoEdit(
    p,
    { ...told, moments: told.moments.map((m) => ({ ...m, assetId: a.id })) },
    assets,
  )
  const strips = p.tracks
    .flatMap((t) => t.clips)
    .filter((c) => c.name?.endsWith('Piece by piece')) as MediaClip[]
  expect(strips.length).toBeGreaterThanOrEqual(3)
  for (const start of new Set(strips.map((c) => c.start))) {
    const group = strips.filter((c) => c.start === start)
    expect(group).toHaveLength(3)
    expect(new Set(group.map((c) => c.duration)).size).toBe(1)
    expect(new Set(group.map((c) => c.transform.x.keyframes[1]?.t)).size).toBe(3)
  }
})
const width = (c: Crop): number => 1 - c.left - c.right
const height = (c: Crop): number => 1 - c.top - c.bottom

const isLiving = (a: Asset): boolean => !['mountains', 'beach'].includes(a.read!.subjects[0]!)
/** The head is at the top of whoever it is. */
const headIn = (a: Asset, c: Crop): 'whole' | 'cut' | 'none' => {
  const s = a.subject!
  if (c.top >= s.y + 0.4 * s.h) return 'none'
  return c.top <= s.y && 1 - c.bottom >= s.y + 0.4 * s.h ? 'whole' : 'cut'
}

describe.each(Object.entries(PHOTOS))('%s', (name, a) => {
  const views = viewsOf(a)
  it('is shown in parts that are upright, inside the photo and sharp', () => {
    const all = Math.min(a.width!, (a.height! * 9) / 16)
    // Too small for the screen as it is: nothing nearer, only another part.
    const least = Math.min(all, 1080 / 1.35) - 2
    // Nor is there anything nearer of a group that is wider than the screen shows.
    expect(views.length).toBeGreaterThan(all < 800 || name === 'group' ? -1 : 0)
    for (const v of views) {
      for (const side of Object.values(v)) expect(side).toBeGreaterThanOrEqual(-0.0002)
      const px = width(v) * a.width!
      expect(px / (height(v) * a.height!)).toBeCloseTo(9 / 16, 1)
      expect(px).toBeGreaterThan(least)
    }
  })
  it('shows all of a head or none of it, and nothing that is empty', () => {
    const heads = views.map((v) => (isLiving(a) ? headIn(a, v) : 'whole'))
    // Paws and hands only of one who is upright: else it is a belly or a beard.
    const fine = name === 'dog standing' ? ['whole', 'none'] : ['whole']
    expect(heads.filter((h) => !fine.includes(h))).toEqual([])
  })
  it.each([5, 10, 15, 30])('is four to eight pictures for %i s, all of it first and last', (t) => {
    const out = inViews([moment(a)], { [a.id]: a }, t * SEC)
    expect(out.length).toBeGreaterThanOrEqual(4)
    expect(out.length).toBeLessThanOrEqual(8)
    expect([out[0]!.view, out.at(-1)!.view]).toEqual([NONE, NONE])
  })
})

it('leaves four photos, a video and a photo nobody has looked at as they are', () => {
  const all = Object.values(PHOTOS)
  const assets = Object.fromEntries(all.map((a) => [a.id, a]))
  const four = all.slice(0, 4).map(moment)
  expect(inViews(four, assets, 10 * SEC)).toEqual(four)
  const video = asset({ kind: 'video', duration: 9 * SEC })
  const two = [moment(all[0]!), moment(video)]
  expect(inViews(two, { ...assets, [video.id]: video }, 10 * SEC)).toEqual(two)
  const { read: _read, ...unseen } = all[0]!
  expect(inViews([moment(unseen)], { [unseen.id]: unseen }, 10 * SEC)).toHaveLength(1)
})

const inside = (c: Crop, v: Crop): boolean =>
  (['left', 'right', 'top', 'bottom'] as const).every((k) => c[k] >= v[k] - 0.002)

it('gives every idea its form, of the parts as they are shown', () => {
  const some = [PHOTOS.dog!, PHOTOS.landscape!]
  const assets = Object.fromEntries(some.map((a) => [a.id, a]))
  const moments = inViews(some.map(moment), assets, 12 * SEC)
  const parts = reelOfParts(moments, assets)!
  const concepts = makeConcepts(parts.reel, { target: 12 * SEC, style: 'natural', seed: 1 })
  expect(concepts.length).toBeGreaterThanOrEqual(3)
  const beats = Array.from({ length: 60 }, (_, i) => i * 500_000)
  for (const concept of concepts) {
    const plan: AutoEditPlan = {
      moments: parts.moments,
      music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
      creative: { style: 'natural', seed: 1, target: 12 * SEC, ending: false },
    }
    const told = applyConcept(plan, concept, parts.reel, parts.assets)!
    const named = told.moments.map((m) => ({ ...m, assetId: parts.assetOf(m.assetId) }))
    const p = createProject({ name: concept.id })
    assembleAutoEdit(p, { ...told, moments: named }, assets)
    const shots = mainTrackLayout(p).map((e) => e.clip as MediaClip)
    expect(shots).toHaveLength(moments.length)
    const layers = p.tracks
      .filter((t) => t.kind === 'overlay')
      .flatMap((t) => t.clips.filter((c): c is MediaClip => c.type === 'image'))
    expect(layers.length).toBeGreaterThan(0)
    for (const c of layers)
      expect(shots.some((s) => s.assetId === c.assetId && inside(c.crop, s.crop))).toBe(true)
    // The next edit starts from all of each photo again.
    assembleAutoEdit(p, { ...plan, moments: some.map(moment) }, assets)
    for (const { clip } of mainTrackLayout(p)) expect((clip as MediaClip).crop).toEqual(NONE)
  }
})

it.each(['dog', 'dog standing', 'small cat', 'small wide dog', 'selfie', 'small landscape'])(
  'makes other reels of one photo with every seed, none of it soft (%s)',
  (name) => {
    const a = PHOTOS[name]!
    const assets = { [a.id]: a }
    const target = 10 * SEC
    const parts = reelOfParts(inViews([moment(a)], assets, target), assets)!
    const beats = Array.from({ length: 60 }, (_, i) => i * 500_000)
    const seen = new Set<string>()
    let [made, pairs] = [0, 0]
    const most = Math.max(1.4, 1080 / Math.min(a.width!, (a.height! * 9) / 16))
    for (const seed of [1, 2])
      for (const concept of makeConcepts(parts.reel, { target, style: 'natural', seed })) {
        const told = applyConcept(
          {
            moments: parts.moments,
            music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
            creative: { style: 'natural', seed, target, ending: false },
          },
          concept,
          parts.reel,
          parts.assets,
        )!
        const p = createProject({ name: concept.id })
        const moments = told.moments.map((m) => ({ ...m, assetId: a.id }))
        assembleAutoEdit(p, { ...told, moments }, assets)
        made++
        const clips = p.tracks
          .flatMap((t) => t.clips)
          .filter((c): c is MediaClip => c.type === 'image')
        // It is there in full screen too, and not only small on a ground.
        const end = mainTrackLayout(p).at(-1)!
        const over = clips.filter(
          (c) =>
            c.backdrop && !c.name?.endsWith('Along it') && c.start + c.duration > end.start + 1000,
        )
        expect([concept.id, over.length]).toEqual([concept.id, 0])
        seen.add(JSON.stringify(clips.map((c) => [c.start, c.duration, c.crop, c.transform])))
        expect(clips.some((c) => c.name?.startsWith('Auto edit'))).toBe(true)
        // A pile of one and the same photo looks like a mistake.
        expect(concept.id).not.toBe('collage')
        const cut = clips.filter((c) => isLiving(a) && headIn(a, c.crop) === 'cut')
        expect(cut.map((c) => [concept.id, c.name, c.crop])).toEqual([])
        // Two parts, one above the other: with ground between them, or they grow together.
        const two = clips.filter((c) => c.name?.endsWith('Two parts'))
        for (const c of two) {
          const y = c.transform.y.value
          const below = two.find((o) => o.start === c.start && o.transform.y.value > y)
          if (!below) continue
          const tall = (x: MediaClip): number =>
            height(x.crop) *
            a.height! *
            Math.min(1080 / (width(x.crop) * a.width!), 1920 / (height(x.crop) * a.height!)) *
            x.transform.scale.value
          expect(below.transform.y.value - tall(below) / 2 - (y + tall(c) / 2)).toBeGreaterThan(20)
          pairs++
        }
        for (const c of clips) {
          const [w, h] = [width(c.crop) * a.width!, height(c.crop) * a.height!]
          const fill =
            c.fit === 'cover' ? Math.max(1080 / w, 1920 / h) : Math.min(1080 / w, 1920 / h)
          const scale = Math.max(
            c.transform.scale.value,
            ...c.transform.scale.keyframes.map((k) => k.value),
          )
          // Beside the ground around them never past 1.35; one that fills the screen is as it was.
          const framed = /Print of it|Part of it|Two parts/.test(c.name ?? '')
          expect(fill * scale).toBeLessThan(framed ? 1.35 * 1.04 : most * 1.22)
        }
      }
    expect(pairs).toBeGreaterThanOrEqual(name === 'landscape' ? 1 : 0)
    expect(made).toBeGreaterThanOrEqual(8)
    expect(seen.size).toBe(made)
  },
)

it('stays longer on a photo in which there is not much to see', () => {
  const { group, landscape } = PHOTOS
  const long = (a: Asset): number => inViews([moment(a)], { [a.id]: a }, 15 * SEC).length
  expect(long(group!)).toBe(5)
  expect(long(landscape!)).toBeGreaterThan(6)
})

/** The shots of a reel of these few photos, each with how much of the screen is picture. */
const shownOf = (some: Asset[], target: number, words?: string) => {
  const assets = Object.fromEntries(some.map((a) => [a.id, a]))
  const parts = reelOfParts(inViews(some.map(moment), assets, target), assets)!
  const beats = Array.from({ length: 140 }, (_, i) => i * 500_000)
  return [1, 2, 3, 4].flatMap((seed) =>
    makeConcepts(parts.reel, { target, style: 'natural', seed, ...(words ? { words } : {}) })
      .filter((c) => c.id !== 'collage')
      .map((concept) => {
        const plan: AutoEditPlan = {
          moments: parts.moments,
          music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
          creative: { style: 'natural', seed, target, ending: false },
        }
        const told = applyConcept(plan, concept, parts.reel, parts.assets)!
        const p = createProject({ name: concept.id })
        const moments = told.moments.map((m) => ({ ...m, assetId: parts.assetOf(m.assetId) }))
        assembleAutoEdit(p, { ...told, moments }, assets)
        const layers = p.tracks
          .filter((t) => t.kind === 'overlay')
          .flatMap((t) => t.clips.filter((c): c is MediaClip => c.type === 'image'))
        const area = (c: MediaClip): number => {
          const a = assets[c.assetId]!
          const [w, h] = [width(c.crop) * a.width!, height(c.crop) * a.height!]
          const k = Math.min(1080 / w, 1920 / h) * c.transform.scale.value
          return (Math.min(1080, w * k) * Math.min(1920, h * k)) / (1080 * 1920)
        }
        return mainTrackLayout(p).map((e) => {
          const on = layers.filter(
            (c) => c.start >= e.start - 1000 && c.start + c.duration <= e.end + 1000,
          )
          const page = on.some((c) => /Print of it|Part of it|Two parts/.test(c.name ?? ''))
          return {
            pans: on.filter((c) => c.name?.endsWith('Along it')),
            page,
            long: e.end - e.start,
            filled: page ? on.reduce((sum, c) => sum + area(c), 0) : 1,
          }
        })
      }),
  )
}

it('small photos in a long reel: large pages, full screen in between, none up for long', () => {
  // As they come out of a chat.
  const some = [
    photo(768, 1024, box(0.28, 0.15, 0.38, 0.33), ['neon']),
    photo(960, 1280, box(0.3, 0.3, 0.3, 0.3), ['beach']),
    photo(958, 1024, box(0.4, 0.3, 0.2, 0.3), ['mountains']),
  ]
  for (const shots of shownOf(some, 60 * SEC)) {
    expect(shots.length).toBeGreaterThanOrEqual(10)
    expect(Math.max(...shots.map((s) => s.long))).toBeLessThan(9.5 * SEC)
    expect(shots.filter((s) => s.filled < 0.45)).toEqual([])
    const before = shots.slice(0, -2)
    expect(before.filter((s, i) => s.page && before[i + 1]?.page)).toEqual([])
  }
})

it('a panorama is never a thin strip on an empty page', () => {
  const some = [
    photo(3850, 1040, box(0.17, 0, 0.69, 0.99), ['dog']),
    photo(3126, 1202, box(0.3, 0, 0.4, 0.99), ['dog']),
    photo(3072, 1023, box(0.05, 0.2, 0.45, 0.15), ['sea']),
  ]
  for (const target of [5, 15])
    for (const shots of shownOf(some, target * SEC))
      expect(shots.filter((s) => s.filled < 0.4)).toEqual([])
})

it('gives the look that is asked for by name, also when others suit the photos more', () => {
  const grey = Array.from({ length: 15 }, (_, i) => {
    const a = photo(3024, 4032, box(0.3, 0.3, 0.3, 0.4), ['street'])
    const palette = [{ hex: '#80807e' as const, share: 0.9 }]
    return { ...a, read: { ...a.read!, colour: 0.05, brightness: 0.45 + i / 500, palette } }
  })
  const reel = readReel(grey)!
  const first = (words?: string) =>
    makeConcepts(reel, { target: 5 * SEC, style: 'natural', seed: 1, ...(words ? { words } : {}) })
  expect(first().map((c) => c.id)).not.toContain('colours')
  expect(first('colours')[0]!.id).toBe('colours')
  expect(first('details')[0]!.id).toBe('closer')
  // Day to night cannot be made of one light: the chat says so.
  expect(first('sunset').map((c) => c.id)).not.toContain('daylight')
})

it('keeps a wide animal on screen throughout the pan, including the first and last frames', () => {
  const dog = box(0.292, 0.054, 0.552, 0.756)
  const some = [photo(1024, 683, dog, ['dog'])]
  const shots = shownOf(some, 60 * SEC).flat()
  const pans = shots.flatMap((s) => s.pans)
  expect(pans.length).toBeGreaterThan(0)
  for (const { transform } of pans) {
    const w = 1080 * transform.scale.value
    expect((w * 683) / 1024).toBeGreaterThan(0.55 * 1920)
    for (const x of transform.x.keyframes) {
      expect(x.value + (dog.x - 0.5) * w).toBeGreaterThanOrEqual(0)
      expect(x.value + (dog.x + dog.w - 0.5) * w).toBeLessThanOrEqual(1080)
    }
  }
})
