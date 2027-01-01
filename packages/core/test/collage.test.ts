import { describe, expect, it } from 'vitest'
import {
  applyConcept,
  evaluate,
  applyLook,
  assembleAutoEdit,
  clipTargets,
  createProject,
  cutId,
  isMade,
  keepToPicture,
  LOOK_IDS,
  mainTrack,
  mainTrackLayout,
  makeConcepts,
  meetGoal,
  origin,
  PAPER_SHEETS,
  parseChatRequest,
  readPlain,
  reconcile,
  runStep,
  reelLength,
  removeMainClip,
  Project,
  projectDuration,
  readReel,
  reelOfParts,
  READ_VERSION,
  scoreReel,
  scrapId,
  sheetId,
  SOUND_KIT_ID,
  textRect,
  tornId,
  validateProject,
  type Asset,
  type AutoEditPlan,
  type MediaClip,
  type TextClip,
} from '../src/index.ts'
import { asset } from './helpers.ts'

import { oneThing } from '../src/reel/collage.ts'

const SEC = 1_000_000
const photo = (i: number, over: Partial<Asset> = {}): Asset =>
  asset({
    id: `p${i}`,
    kind: 'image',
    width: i % 2 ? 3024 : 4032,
    height: i % 2 ? 4032 : 3024,
    read: {
      v: READ_VERSION,
      seen: true,
      palette: [{ hex: '#3366aa', share: 0.7 }],
      warmth: 0,
      contrast: 0.5,
      brightness: 0.5,
      colour: 0.5,
      light: 'day',
      shot: 'medium',
      motion: 0.3,
      moods: { playful: 0.6 },
      subjects: ['dog'],
      occasions: {},
      stages: {},
      quality: 0.5,
      subject: { x: 0.3, y: 0.2, w: 0.35, h: 0.5 },
    },
    ...over,
  })
const made = (id: string, paper: NonNullable<Asset['paper']>, width: number, height: number) =>
  asset({ id, kind: 'image', width, height, paper })
/** The paper of these photos, with cut-outs of those that `cut` says. */
const paperOf = (
  images: readonly Asset[],
  cut: (i: number) => boolean,
  high?: (photo: Asset) => number,
): Asset[] => [
  ...PAPER_SHEETS.flatMap((n) => [
    made(sheetId(n), { as: 'sheet' }, 1080, 1920),
    made(scrapId(n), { as: 'scrap' }, 1152, 672),
  ]),
  ...images.flatMap((a, i) =>
    a.kind !== 'image'
      ? []
      : [
          made(tornId(a.id), { as: 'torn', of: a.id }, 1000, i % 2 ? 1250 : 820),
          ...(cut(i)
            ? [
                made(
                  cutId(a.id, 1),
                  { as: 'cut', of: a.id, box: { x: 0.28, y: 0.18, w: 0.39, h: 0.54 } },
                  700,
                  high?.(a) ?? (i % 3 ? 900 : 500),
                ),
              ]
            : []),
        ],
  ),
]

const make = (
  o: {
    n?: number
    seconds?: number
    cut?: (i: number) => boolean
    images?: Asset[]
    beat?: number
    title?: string
    asked?: boolean
    paper?: (all: Asset[]) => Asset[]
  } = {},
) => {
  const { n = 8, seconds = 10, cut = () => true, beat = 0.6 * SEC } = o
  const images = o.images ?? Array.from({ length: n }, (_, i) => photo(i))
  const paper = paperOf(images, cut)
  const assets = Object.fromEntries(
    [...images, ...(o.paper?.(paper) ?? paper)].map((a) => [a.id, a]),
  )
  const beats = Array.from({ length: 200 }, (_, i) => Math.round(i * beat))
  const plan: AutoEditPlan = {
    moments: images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
    music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
    ...(o.title ? { hookText: { text: o.title, ...(o.asked ? {} : { onOpening: true }) } } : {}),
    creative: {
      style: 'natural',
      seed: 1,
      target: seconds * SEC,
      ending: false,
      signature: { id: 'collage', turns: [] },
      // As the idea gives them: the last one longer (reel/concept.ts).
      template: {
        slots: images.map((_, i) => ({ duration: i === images.length - 1 ? 2.4 * SEC : SEC })),
      },
    },
  }
  const p = createProject({ name: 'by hand' })
  assembleAutoEdit(p, plan, assets)
  meetGoal(p, { seconds, atMost: false }, assets)
  return { p, assets, images }
}
const layers = (p: Project): MediaClip[] =>
  p.tracks.flatMap((t) => (t.kind === 'overlay' ? (t.clips as MediaClip[]) : []))
const texts = (p: Project): TextClip[] =>
  p.tracks.flatMap((t) => (t.kind === 'text' ? (t.clips as TextClip[]) : []))

describe('A reel made by hand', () => {
  it('leaves screenshots intact even when torn copies are available', () => {
    const images = Array.from({ length: 12 }, (_, i) => photo(i))
    const screen = images[4]!
    screen.read = { ...screen.read!, subjects: ['screen'] }
    const { p, assets } = make({ images, n: images.length, seconds: 15 })
    const shot = mainTrackLayout(p).find((e) => e.clip.assetId === screen.id)!
    expect(shot.clip.fit).toBe('contain')
    expect(layers(p).some((c) => assets[c.assetId]?.paper?.as === 'torn')).toBe(true)
    expect(layers(p).some((c) => assets[c.assetId]?.paper?.of === screen.id)).toBe(false)
    expect(
      layers(p).filter((c) => c.start < shot.end && c.start + c.duration > shot.start),
    ).toEqual([])
    expect(validateProject(p, assets)).toEqual([])
  })
  it.each([
    [5, 5],
    [8, 10],
    [15, 5],
    [24, 15],
    [6, 30],
  ])('%i photos in %i s: every photo, the exact length, a valid project', (n, seconds) => {
    const { p, assets, images } = make({ n, seconds })
    expect(validateProject(p, assets)).toEqual([])
    expect(() => Project.parse(p)).not.toThrow()
    expect(projectDuration(p)).toBe(seconds * SEC)
    const shots = mainTrackLayout(p)
    expect(shots.map((e) => (e.clip as MediaClip).assetId).toSorted()).toEqual(
      images.map((a) => a.id).toSorted(),
    )
    const over = layers(p)
    // Paper from the first frame on, and never over a cut.
    expect(over.some((c) => c.start === 0)).toBe(true)
    for (const c of over)
      expect(
        shots.some((e) => c.start >= e.start - 1000 && c.start + c.duration <= e.end + 34_000),
      ).toBe(true)
  })

  it('lands in one go and drifts on, by its place alone', () => {
    const pieces = layers(make().p).filter((c) => c.name?.endsWith('Paper'))
    expect(pieces.length).toBeGreaterThan(8)
    const landing = pieces.filter((c) => c.transform.scale.keyframes.length)
    expect(landing.length).toBeGreaterThan(3)
    for (const c of pieces) {
      const { x, y, scale, rotation } = c.transform
      for (const k of [x, y, scale, rotation].flatMap((v) => v.keyframes))
        expect(k.easing).not.toBe('hold')
      // It moves until the cut.
      const at = (t: number): number => evaluate(x, t) + evaluate(y, t)
      expect(at(c.duration)).not.toBe(at(c.duration - 200_000))
      // A save works a layer that turns or grows out anew for every frame.
      for (const v of [scale, rotation]) {
        const end = v.keyframes.at(-1)?.t ?? 0
        expect(end).toBeLessThanOrEqual(270_000)
        expect(end).toBeLessThan(0.65 * c.duration)
      }
    }
  })

  it('never stands for a quarter of a second, on a long page neither', () => {
    const pages = (n: number, seconds: number): MediaClip[] =>
      layers(make({ n, seconds }).p).filter((c) => c.name?.endsWith('Paper'))
    for (const c of [...pages(5, 10), ...pages(15, 10), ...pages(15, 5)]) {
      const at = (t: number): number => evaluate(c.transform.x, t) + evaluate(c.transform.y, t)
      const long = Math.min(c.duration, 5_000_000)
      // A save places it on every second pixel.
      const lies = c.transform.scale.keyframes.at(-1)?.t ?? 0
      for (let t = lies + 250_000; t <= long; t += 50_000)
        expect(Math.abs(at(t) - at(t - 250_000))).toBeGreaterThanOrEqual(2)
    }
  })

  it('gathers every photo on one page and ends on one of them by itself', () => {
    const { p, assets, images } = make({ cut: () => false })
    const last = mainTrackLayout(p).at(-1)!
    const of = layers(p)
      .filter((c) => c.start >= last.start - 1000)
      .flatMap((c) => assets[c.assetId]?.paper?.of ?? [])
    expect(new Set(of).size).toBe(images.length)
    // And then the last one has all of the canvas.
    const over = Math.max(...layers(p).map((c) => c.start + c.duration))
    expect(last.end - over).toBeGreaterThan(0.45 * SEC)
  })

  it.each([4, 5, 6, 8])('lays nothing on the others on the page of all %i', (n) => {
    const { p, assets } = make({ n, cut: () => false })
    const last = mainTrackLayout(p).at(-1)!
    const page = layers(p).filter(
      (c) => c.start >= last.start - 1000 && assets[c.assetId]?.paper?.of !== undefined,
    )
    const boxes = page.map((c) => {
      const a = assets[c.assetId]!
      const at = (x: { value: number; keyframes: { value: number }[] }): number =>
        x.keyframes.at(-1)?.value ?? x.value
      const fit = Math.min(1080 / a.width!, 1920 / a.height!) * at(c.transform.scale)
      const [w, h] = [a.width! * fit, a.height! * fit]
      const [x, y] = [at(c.transform.x), at(c.transform.y)]
      return { x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2, area: w * h }
    })
    const front = boxes.at(-1)!
    for (const b of boxes.slice(0, -1)) {
      const w = Math.min(b.x1, front.x1) - Math.max(b.x0, front.x0)
      const h = Math.min(b.y1, front.y1) - Math.max(b.y0, front.y0)
      expect(Math.max(0, w) * Math.max(0, h)).toBeLessThan(0.35 * b.area)
    }
  })

  it('begins that page with the last one in the middle, and never with an empty one', () => {
    for (const cut of [() => true, () => false]) {
      const { p, assets, images } = make({ n: 8, seconds: 15, cut })
      const last = mainTrackLayout(p).at(-1)!
      const page = layers(p).filter(
        (c) => assets[c.assetId]?.paper?.of && c.start >= last.start - 1000,
      )
      const there = page.filter((c) => c.start < last.start + 1000)
      // Two guests around a cut-out or three prints around the last print.
      expect(there.length).toBe(cut() ? 3 : 4)
      const front = there.find((c) => assets[c.assetId]!.paper!.of === images.at(-1)!.id)!
      const a = assets[front.assetId]!
      const wide = Math.min(1080, (1920 * a.width!) / a.height!) * front.transform.scale.value
      expect(wide).toBeGreaterThan(0.55 * 1080)
      // At least a group round it.
      expect(new Set(page.map((c) => assets[c.assetId]!.paper!.of)).size).toBeGreaterThanOrEqual(4)
    }
  })

  it('does without cut-outs, with the prints alone', () => {
    const { p, assets } = make({ cut: () => false })
    expect(validateProject(p, assets)).toEqual([])
    expect(layers(p).filter((c) => assets[c.assetId]?.paper?.as === 'torn').length).toBeGreaterThan(
      8,
    )
  })

  it('keeps videos playing by themselves, with pieces at the edges', () => {
    const images = Array.from({ length: 8 }, (_, i) =>
      i === 2 || i === 5 ? photo(i, { kind: 'video', duration: 20 * SEC }) : photo(i),
    )
    const { p, assets } = make({ images })
    expect(validateProject(p, assets)).toEqual([])
    expect(layers(p).every((c) => c.type === 'image')).toBe(true)
    const shot = mainTrackLayout(p)[2]!
    const over = layers(p).filter((c) => c.start >= shot.start && c.start < shot.end)
    expect(over.length).toBeGreaterThan(0)
    expect(over.some((c) => assets[c.assetId]?.paper?.as === 'sheet')).toBe(false)
  })

  it('shows a photo without a print whole, between the others', () => {
    const { p, assets, images } = make({
      paper: (all) => all.filter((a) => a.paper?.of !== 'p3'),
    })
    expect(validateProject(p, assets)).toEqual([])
    const i = images.findIndex((a) => a.id === 'p3')
    const shot = mainTrackLayout(p)[i]!
    const over = layers(p).filter((c) => c.start >= shot.start && c.start < shot.end)
    expect(over.some((c) => assets[c.assetId]?.paper?.as === 'sheet')).toBe(false)
    expect(layers(p).some((c) => assets[c.assetId]?.paper?.as === 'sheet')).toBe(true)
  })

  it('has another form when much of the paper is missing', () => {
    const { p, assets } = make({
      paper: (all) => all.filter((a) => !/^p[345]$/.test(a.paper?.of ?? '')),
    })
    expect(layers(p).length).toBeGreaterThan(0)
    expect(layers(p).some((c) => assets[c.assetId]?.paper)).toBe(false)
  })

  it('leaves a date in one piece', () => {
    const strips = texts(make({ title: '28 October – 3 November' }).p)
    expect(strips.map((c) => c.text)).toEqual(['28 October – 3 November'])
  })
  it('sets its own title on strips and leaves one that was asked for whole', () => {
    const strips = texts(make({ title: 'mostly dogs, some cats' }).p)
    expect(strips.map((c) => c.text).join(' ')).toBe('mostly dogs, some cats')
    expect(strips.length).toBe(2)
    for (const c of strips) {
      const r = textRect(c.text, c.style, c.transform.x.value, c.transform.y.value)
      expect(r.y0).toBeGreaterThanOrEqual(110)
      expect(r.y1).toBeLessThanOrEqual(1700)
      expect(r.x0).toBeGreaterThanOrEqual(20)
      expect(r.x1).toBeLessThanOrEqual(1060)
    }
    const asked = texts(make({ title: 'mostly dogs, some cats', asked: true }).p)
    expect(asked.map((c) => c.text)).toEqual(['mostly dogs, some cats'])
  })

  it('is heard: paper for what is laid down', () => {
    const { p, assets } = make()
    assets[SOUND_KIT_ID] = asset({ id: SOUND_KIT_ID, kind: 'audio', duration: 5 * SEC })
    expect(scoreReel(p, assets, { origin: origin('autoedit') })).toBeGreaterThan(5)
  })
})

/** As the idea itself is made: 15 photos in 10 s, a cut-out of each. */
const whole = (
  over: (i: number) => Partial<Asset> = () => ({}),
  {
    n = 15,
    take = 0,
    seconds = 10,
    cut = () => true,
    high,
    rise,
  }: {
    n?: number
    take?: number
    seconds?: number
    cut?: (i: number) => boolean
    high?: (photo: Asset) => number
    /** Where the song opens up, in the time of the song. */
    rise?: number
  } = {},
) => {
  const images = Array.from({ length: n }, (_, i) => photo(i, over(i)))
  const assets = Object.fromEntries(
    [...images, ...paperOf(images, cut, high)].map((a) => [a.id, a]),
  )
  const moments = images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC }))
  const parts = reelOfParts(moments, assets)!
  const concept = makeConcepts(parts.reel, {
    target: seconds * SEC,
    style: 'aesthetic',
    seed: 1,
    paper: { torn: n, cut: images.filter((_, i) => cut(i)).length },
  }).find((c) => c.id === 'collage')!
  const beats = Array.from({ length: 200 }, (_, i) => i * 0.5 * SEC)
  const song = asset({
    id: 'song',
    kind: 'audio',
    hasAudio: true,
    duration: 100 * SEC,
    beats,
    music: {
      source: 'generated',
      trackId: 'generated:1',
      title: 'Song',
      artist: '',
      licence: { code: 'generated', name: 'Made here', attributionRequired: false },
      section: { start: 20 * SEC, end: 60 * SEC, ...(rise === undefined ? {} : { rise }) },
    },
  })
  assets[song.id] = song
  const plan = applyConcept(
    {
      moments: parts.moments,
      music: { asset: song, beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
      creative: { style: 'aesthetic', seed: 1 + take, target: seconds * SEC, ending: false },
    },
    concept,
    parts.reel,
    parts.assets,
  )!
  const p = createProject({ name: 'by hand' })
  assembleAutoEdit(p, plan, assets)
  meetGoal(p, { seconds, atMost: false }, assets)
  expect(validateProject(p, assets)).toEqual([])
  return { p, assets, concept, shots: mainTrackLayout(p) }
}
/** Prints of nothing in common, so that none is taken for another. */
const print = (i: number): string =>
  btoa(String.fromCharCode(...Array.from({ length: 128 }, (_, k) => (k % 41 === i ? 100 : 3))))

/** For how much of a reel after its opening (0..1) more than 55 % of the canvas is bare paper. */
const bareTime = (p: Project, assets: Record<string, Asset>): number => {
  const shots = mainTrackLayout(p)
  const end = shots.at(-1)!.end
  let bare = 0
  const step = 50_000
  for (let t = shots[0]!.end + step / 2; t < end; t += step) {
    const on = layers(p).filter((c) => c.start <= t && c.start + c.duration > t)
    // A cut-out can rise out of a full-screen photo. Only a sheet or an
    // opaque backdrop replaces the photo with empty paper.
    if (!on.some((c) => c.backdrop || assets[c.assetId]?.paper?.as === 'sheet')) continue
    const boxes = on
      .filter((c) => !assets[c.assetId]!.paper || assets[c.assetId]!.paper!.of)
      .map((c) => {
        const a = assets[c.assetId]!
        const fit = c.fit === 'cover' ? Math.max : Math.min
        const s = fit(1080 / a.width!, 1920 / a.height!) * evaluate(c.transform.scale, t - c.start)
        const [x, y] = [evaluate(c.transform.x, t - c.start), evaluate(c.transform.y, t - c.start)]
        const [w, h] = [(a.width! * s) / 2, (a.height! * s) / 2]
        return { x0: x - w, x1: x + w, y0: y - h, y1: y + h }
      })
    let n = 0
    for (let x = 30; x < 1080; x += 60)
      for (let y = 30; y < 1920; y += 60)
        if (!boxes.some((b) => x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1)) n++
    if (n / (18 * 32) > 0.55) bare += step / end
  }
  return bare
}

it('counts an empty ground behind a cut-out, but not the photo it rises from', () => {
  const { p, assets, shots } = whole()
  const cut = layers(p).find((c) => assets[c.assetId]?.paper?.as === 'cut')!
  for (const t of p.tracks) {
    if (t.kind === 'overlay') t.clips = t.clips.filter((c) => c.id === cut.id)
  }
  cut.start = shots[1]!.start
  cut.duration = SEC
  cut.transform.scale = { value: 0.2, keyframes: [] }
  delete cut.backdrop
  expect(bareTime(p, assets)).toBe(0)
  cut.backdrop = '#FFFFFF'
  expect(bareTime(p, assets)).toBeCloseTo(0.1)
})

it.each([
  [5, 10],
  [8, 10],
  [14, 10],
  [14, 15],
  [40, 10],
  [40, 20],
])('no page of wide photos is half empty: %i photos in %i s', (n, seconds) => {
  for (const cut of [() => true, () => false])
    for (const take of [0, 1, 2]) {
      const { p, assets } = whole(
        (i) => (i ? { width: 4032, height: 3024 } : { width: 3024, height: 4032 }),
        {
          n,
          seconds,
          take,
          cut,
        },
      )
      expect(bareTime(p, assets)).toBeLessThan(0.03)
    }
})

describe('A longer one builds up to something', () => {
  it.each([15, 30, 60])(
    'gives 30 photos fresh spreads with continuous motion in %i seconds',
    (seconds) => {
      const { p, shots } = whole(
        (i) => ({ width: i % 3 ? 3024 : 4032, height: i % 3 ? 4032 : 3024 }),
        { n: 30, seconds, cut: () => false },
      )
      const bands = layers(p).filter((c) => c.name?.endsWith('Band'))
      expect(projectDuration(p)).toBe(seconds * SEC)
      expect(new Set(shots.map((s) => s.clip.assetId)).size).toBe(30)
      const groups = new Set<string>()
      for (const e of shots) {
        const on = bands.filter((c) => c.start >= e.start && c.start < e.end)
        if (!on.length) continue
        const ids = on.map((c) => c.assetId)
        expect(ids).toContain(e.clip.assetId)
        expect(new Set(ids).size).toBe(ids.length)
        const group = ids.join(',')
        groups.add(group)
        for (const c of on) {
          const after = bands.find((x) => x.start === e.end && x.assetId === c.assetId)
          if (!after) continue
          expect(evaluate(c.transform.x, c.duration)).toBeCloseTo(evaluate(after.transform.x, 0), 1)
          expect(evaluate(c.transform.y, c.duration)).toBeCloseTo(evaluate(after.transform.y, 0), 1)
        }
      }
      expect(groups.size).toBeGreaterThanOrEqual(2)
      const all = [...groups].flatMap((g) => g.split(','))
      expect(new Set(all).size).toBe(all.length)
    },
  )
  const { p, assets, concept, shots } = whole()
  const held = concept.shots.findIndex((s) => s.part === 'peak')
  const over = (i: number): MediaClip[] =>
    layers(p).filter((c) => c.start >= shots[i]!.start - 1000 && c.start < shots[i]!.end - 1000)

  it('holds one photo with nothing on it, longer than the others', () => {
    expect(held).toBeGreaterThan(4)
    expect(held).toBeLessThan(11)
    expect(over(held)).toEqual([])
    const long = shots.map((e) => e.end - e.start)
    expect(long[held]).toBeGreaterThan(1.4 * long.toSorted((a, b) => a - b)[7]!)
  })

  it('has many cut-outs at once after it, on a paper of its own', () => {
    const crowd = over(held + 1)
    expect(crowd.filter((c) => assets[c.assetId]?.paper?.as === 'cut').length).toBeGreaterThan(4)
    const sheets = (i: number): string[] =>
      over(i).flatMap((c) => (assets[c.assetId]?.paper?.as === 'sheet' ? [c.assetId] : []))
    const others = shots.flatMap((_, i) =>
      i !== held + 1 && Math.abs(i - held - 1) < 3 ? sheets(i) : [],
    )
    expect(others).not.toContain(sheets(held + 1)[0])
  })

  it('gets faster up to the one it holds', () => {
    const { shots, concept } = whole(() => ({}), { n: 21 })
    const held = concept.shots.findIndex((s) => s.part === 'peak')
    const long = shots.map((e) => e.end - e.start)
    const sum = (from: number, to: number): number =>
      long.slice(from, to).reduce((a, b) => a + b, 0)
    expect(sum(held - 3, held)).toBeLessThan(0.75 * sum(1, 4))
    expect(long[held]).toBeGreaterThan(2 * long[held - 1]!)
    expect(Math.min(...long)).toBeGreaterThan(0.24 * SEC)
  })

  it.each([4.5, 5, 6])('has its page of many where the song opens up, at %d s', (at) => {
    const { shots, concept } = whole(() => ({}), { n: 21, rise: (20 + at) * SEC })
    const many = concept.shots.findIndex((s) => s.part === 'peak') + 1
    expect(Math.abs(shots[many]!.start - at * SEC)).toBeLessThan(34_000)
  })

  it('has two prints on a third of its pages at most, and never three times running', () => {
    for (const take of [0, 1, 2, 3]) {
      // Nobody to cut out, and square ones, which are not much else than prints.
      const { p, assets, shots } = whole(() => ({ width: 3000, height: 3000 }), {
        n: 12,
        seconds: 15,
        take,
        cut: () => false,
      })
      const two = shots.map((e) => {
        const on = layers(p)
          .filter((c) => c.start < e.end - 1000 && c.start + c.duration > e.start + 1000)
          .flatMap((c) => assets[c.assetId]?.paper?.as ?? [])
        return on.includes('sheet') && on.filter((x) => x === 'torn').length === 2
      })
      expect(two.filter(Boolean).length).toBeLessThan(5)
      expect(two.some((x, i) => x && two[i + 1] && two[i + 2])).toBe(false)
    }
  })

  it('changes its paper, but not from page to page in turns', () => {
    const { p, assets } = whole(() => ({}), { n: 24, seconds: 20 })
    const sheets = layers(p)
      .toSorted((a, b) => a.start - b.start)
      .flatMap((c) => (assets[c.assetId]?.paper?.as === 'sheet' ? [c.assetId] : []))
    expect(new Set(sheets).size).toBe(3)
    // The same one twice running, now and then.
    expect(sheets.some((s, i) => s === sheets[i + 1])).toBe(true)
  })

  it('a cut-out over its own print covers whoever is in the print', () => {
    let seen = 0
    for (const take of [0, 1, 2]) {
      // Cut-outs in the shape of their place on the photo.
      const high = (a: Asset): number => (a.width! > a.height! ? 727 : 1292)
      const { p, assets, shots } = whole(() => ({}), { n: 18, seconds: 20, take, high })
      const at = (c: MediaClip, k: 'x' | 'y' | 'scale'): number =>
        c.transform[k].keyframes.at(-1)?.value ?? c.transform[k].value
      /** Where a piece lies in the end. */
      const box = (c: MediaClip) => {
        const a = assets[c.assetId]!
        const fit = Math.min(1080 / a.width!, 1920 / a.height!) * at(c, 'scale')
        return { x: at(c, 'x'), y: at(c, 'y'), w: a.width! * fit, h: a.height! * fit }
      }
      for (const e of shots) {
        const own = layers(p).filter(
          (c) =>
            c.start < e.end &&
            c.start + c.duration > e.start &&
            assets[c.assetId]?.paper?.of === (e.clip as MediaClip).assetId,
        )
        const print = own.find((c) => assets[c.assetId]!.paper!.as === 'torn')
        const cut = own.find((c) => assets[c.assetId]!.paper!.as === 'cut')
        if (!print || !cut) continue
        seen++
        const [on, over] = [box(print), box(cut)]
        // The dog is a little left of the middle of the photo and of the print.
        const dog = { x: on.x - 0.03 * on.w, y: on.y - 0.05 * on.h, w: 0.36 * on.w, h: 0.5 * on.h }
        expect(Math.abs(over.x - dog.x)).toBeLessThan((over.w - dog.w) / 2)
        expect(Math.abs(over.y - dog.y)).toBeLessThan((over.h - 0.9 * dog.h) / 2)
      }
    }
    expect(seen).toBeGreaterThan(5)
  })

  it('fills the canvas in a quick run: an upright one alone, a wide one with the one before it', () => {
    const { p, assets, concept, shots } = whole(() => ({}), { n: 27 })
    const held = concept.shots.findIndex((s) => s.part === 'peak')
    const heights = new Map<number, number>()
    const alone: MediaClip[][] = []
    for (const [i, e] of shots.entries()) {
      if (!i || i === held || i > shots.length - 2 || e.end - e.start > 0.3 * SEC) continue
      const on = layers(p).filter((c) => c.start < e.end - 1000 && c.start + c.duration > e.start)
      const a = assets[(e.clip as MediaClip).assetId]!
      if (a.height! > a.width!) {
        alone.push(on)
        continue
      }
      const band = on.filter((c) => assets[c.assetId]!.paper!.as === 'torn')
      const before = shots.slice(0, i).findLast(({ clip }) => {
        const photo = assets[(clip as MediaClip).assetId]!
        return photo.width! > photo.height!
      })
      const own = band.at(-1)!
      expect(assets[own.assetId]!.paper!.of).toBe(a.id)
      expect(band).toHaveLength(before ? 2 : 1)
      for (const c of band.slice(0, -1)) {
        // A new run brings back the most recent wide photo. Within a run
        // it stays on the same half of the page.
        expect(assets[c.assetId]!.paper!.of).toBe((before!.clip as MediaClip).assetId)
        expect(Math.abs(own.transform.y.value - c.transform.y.value)).toBeGreaterThan(800)
        if (!heights.has(i - 1)) continue
        expect(c.transform.y.value).toBe(heights.get(i - 1))
      }
      for (const c of band) {
        const print = assets[c.assetId]!
        const fit = Math.min(1080 / print.width!, 1920 / print.height!)
        expect(print.width! * fit * c.transform.scale.value).toBeGreaterThan(1080)
      }
      heights.set(i, own.transform.y.value)
    }
    expect(alone.length).toBeGreaterThan(3)
    expect(alone.flat()).toEqual([])
    expect(heights.size).toBeGreaterThan(3)
  })

  it('has a print there from the cut on when many gather, and the others come round it', () => {
    const { start } = shots[held + 1]!
    const on = over(held + 1).filter((c) => assets[c.assetId]?.paper?.as === 'cut')
    const first = on.filter((c) => c.start < start + 40_000)
    const name = (shots[held + 1]!.clip as MediaClip).assetId
    expect(first.map((c) => assets[c.assetId]!.paper!.of)).toContain(name)
    expect(first.length).toBeLessThan(on.length)
  })

  it('leaves most of a print to be seen, and its face, when another one is laid beside it', () => {
    let pages = 0
    // Upright ones, which lie over each other's corner, with somebody low in the picture.
    const face = { x: 0.1, y: 0.7, w: 0.8, h: 0.28, fx: 0.5, fy: 0.84, faces: 1 }
    const subject = { ...face, source: 'face' as const, confidence: 1, labels: ['person'] }
    for (const take of [0, 1, 2, 3]) {
      const { p, assets, shots } = whole(() => ({ width: 3024, height: 4032, subject }), {
        n: 12,
        seconds: 15,
        take,
        cut: () => false,
      })
      const box = (c: MediaClip) => {
        const a = assets[c.assetId]!
        const at = (k: 'x' | 'y' | 'scale'): number =>
          c.transform[k].keyframes.at(-1)?.value ?? c.transform[k].value
        const fit = Math.min(1080 / a.width!, 1920 / a.height!) * at('scale')
        const [w, h] = [a.width! * fit, a.height! * fit]
        return {
          x0: at('x') - w / 2,
          x1: at('x') + w / 2,
          y0: at('y') - h / 2,
          y1: at('y') + h / 2,
        }
      }
      for (const e of shots.slice(0, -1)) {
        const own = layers(p).filter(
          (c) => c.start < e.end - 1000 && c.start + c.duration > e.start,
        )
        const prints = own.filter((c) => assets[c.assetId]!.paper?.as === 'torn')
        const mine = prints.find(
          (c) => assets[c.assetId]!.paper?.of === (e.clip as MediaClip).assetId,
        )
        if (!mine) continue
        for (const other of prints) {
          if (other === mine) continue
          // The later one lies on the earlier one.
          const mineOver = prints.indexOf(mine) > prints.indexOf(other)
          const [a, b] = mineOver ? [box(other), box(mine)] : [box(mine), box(other)]
          const [w, h] = [
            Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0),
            Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0),
          ]
          pages++
          const below = b.y0 > a.y0 + 0.75 * (a.y1 - a.y0)
          const above = b.y1 < a.y0 + 0.78 * (a.y1 - a.y0)
          expect(below || above).toBe(true)
          expect((Math.max(0, w) * Math.max(0, h)) / ((a.x1 - a.x0) * (a.y1 - a.y0))).toBeLessThan(
            0.4,
          )
        }
      }
    }
    expect(pages).toBeGreaterThan(8)
  })

  it('ends on a wall of them for a beat, and then the last one has the canvas', () => {
    const { start, end, clip } = shots.at(-1)!
    const on = over(shots.length - 1).filter((c) => assets[c.assetId]?.paper?.of)
    // All there from the cut on, few enough to be played and saved quickly.
    expect(on.length).toBe(7)
    for (const c of on) expect(c.start - start).toBeLessThan(50_000)
    // The one of the shot lies on top of the others.
    const lies = (c: MediaClip): number => p.tracks.findIndex((t) => t.clips.includes(c))
    const front = on.toSorted((a, b) => lies(b) - lies(a))[0]!
    expect(assets[front.assetId]!.paper!.of).toBe((clip as MediaClip).assetId)
    // Then nothing is on it any more, for long enough to look.
    const last = Math.max(...layers(p).map((c) => c.start + c.duration))
    expect(last - start).toBeGreaterThan(0.3 * SEC)
    expect(end - last).toBeGreaterThan(0.6 * SEC)
    expect(end - last).toBeGreaterThanOrEqual(0.49 * (end - start))
  })

  it('with a few ends on one that has all of the canvas', () => {
    const { p, shots } = whole(() => ({}), { n: 10 })
    const { start, end } = shots.at(-1)!
    const last = Math.max(...layers(p).map((c) => c.start + c.duration))
    expect(end - last).toBeGreaterThan(0.45 * SEC)
    expect(last).toBeGreaterThan(start)
  })
})

describe('What is worth cutting out', () => {
  const of = (
    subjects: string[],
    labels: string[],
    source: 'face' | 'saliency' = labels.includes('person') ? 'face' : 'saliency',
  ): Asset => {
    const a = photo(1)
    return {
      ...a,
      read: { ...a.read!, subjects },
      subject: {
        x: 0.3,
        y: 0.2,
        w: 0.4,
        h: 0.5,
        fx: 0.5,
        fy: 0.4,
        source,
        faces: 0,
        confidence: 1,
        labels,
      },
    }
  }
  const cut = (width = 600): Asset => made('c', { as: 'cut', of: 'p1' }, width, width)

  it.each([
    [['cat'], ['cat']],
    [['bed', 'home'], ['cat']],
    [['bride'], ['person']],
    [['dessert', 'breakfast'], ['2 carrots']],
  ])('is one whole thing: %j, %j', (subjects, labels) => {
    expect(oneThing(of(subjects, labels), cut())).toBe(true)
    expect(oneThing(of(subjects, labels), cut(300))).toBe(false)
  })

  it.each([
    ['a sign', ['neon', 'lights'], ['2 people']],
    ['a shop', ['shop', 'building'], []],
    ['what stands on a beach', ['beach'], ['2 umbrellas']],
    ['a table full of things', ['pasta', 'table'], ['4 wine glasss', '2 sandwichs', 'cup']],
    ['one of many', ['dog'], ['3 dogs']],
  ])('is not %s', (_, subjects, labels) => {
    expect(oneThing(of(subjects, labels), cut())).toBe(false)
  })

  it('is nobody whose face was not found: often a body without a head', () => {
    expect(oneThing(of(['bride'], ['person'], 'saliency'), cut())).toBe(false)
    expect(oneThing(of(['bride'], ['person'], 'face'), cut())).toBe(true)
  })
})

describe('What it shows first and last', () => {
  const near = { x: 0.1, y: 0.05, w: 0.6, h: 0.85 }
  const far = { x: 0.3, y: 0.4, w: 0.2, h: 0.2 }
  const looks = (i: number): Partial<Asset> => {
    const close = i === 6 || i === 9
    const box = close ? near : far
    const read = photo(i).read!
    return {
      subject: {
        ...box,
        fx: 0.4,
        fy: box.y + box.h * 0.25,
        source: close ? 'face' : 'saliency',
        faces: 0,
        confidence: 0.9,
        labels: ['dog'],
      },
      // The near ones are dark around a face that is lit.
      read: {
        ...read,
        print: print(i),
        subject: box,
        shot: close ? 'close' : 'wide',
        brightness: close ? 0.27 : 0.6,
      },
    }
  }

  it('is whoever is nearest and looks at us, dark or not', () => {
    const { shots } = whole(looks)
    const ends = [shots[0]!, shots.at(-1)!].map((e) => (e.clip as MediaClip).assetId)
    expect(ends.toSorted()).toEqual(['p6', 'p9'])
  })

  it('is another pair in every other take, and the group lies another way', () => {
    const takes = [0, 1, 2, 3, 5, 10].map((take) => {
      // Tall ones: a low one stands in the middle in every take.
      const { p, shots, concept } = whole(looks, { take, high: () => 1292 })
      const ids = shots.map((e) => (e.clip as MediaClip).assetId)
      expect(ids.toSorted()).toEqual(Array.from({ length: 15 }, (_, i) => `p${i}`).toSorted())
      const crowd = shots[concept.shots.findIndex((s) => s.part === 'peak') + 1]!
      const places = layers(p)
        .filter((c) => c.start >= crowd.start - 1000 && c.start < crowd.end - 1000)
        .map((c) => Math.round(c.transform.y.value / 60))
      return {
        ends: `${ids[0]} ${ids.at(-1)}`,
        middle: ids.slice(1, -1).join(),
        places: places.join(),
      }
    })
    for (const k of ['ends', 'middle'] as const)
      expect(new Set(takes.map((x) => x[k])).size).toBe(takes.length)
    expect(new Set(takes.slice(0, 3).map((x) => x.places)).size).toBe(3)
  })

  it('is what the set is about: of dishes a dish, never the room', () => {
    // The hall is the sharpest and most colourful of all.
    const { shots, concept } = whole((i) => {
      const read = photo(i).read!
      return i === 4 || i === 8
        ? {
            read: {
              ...read,
              print: print(i),
              subjects: ['table', 'neon'],
              shot: 'wide',
              quality: 0.75,
              colour: 1,
            },
          }
        : { read: { ...read, print: print(i), subjects: ['pizza'], shot: 'close' } }
    })
    const ids = shots.map((e) => (e.clip as MediaClip).assetId)
    const held = concept.shots.findIndex((s) => s.part === 'peak')
    for (const id of [ids[0], ids[held], ids.at(-1)]) expect(['p4', 'p8']).not.toContain(id)
  })

  it('has no group where there are too few good cut-outs', () => {
    const { p, assets, concept, shots } = whole(looks, { cut: (i) => i < 2 })
    const crowd = shots[concept.shots.findIndex((s) => s.part === 'peak') + 1]!
    const cuts = layers(p).filter(
      (c) =>
        c.start >= crowd.start - 1000 &&
        c.start < crowd.end - 1000 &&
        assets[c.assetId]?.paper?.as === 'cut',
    )
    expect(cuts.length).toBeLessThan(3)
  })

  it('is one large picture where a page is gone in a moment, or two that fill it', () => {
    const { p, assets, shots } = whole(looks, { n: 24 })
    const short = shots.slice(1, -1).filter((e) => e.end - e.start < 0.4 * SEC)
    expect(short.length).toBeGreaterThan(3)
    for (const e of short) {
      const over = layers(p).filter((c) => c.start >= e.start - 1000 && c.start < e.end - 1000)
      const pieces = over.filter((c) => assets[c.assetId]?.paper?.of)
      expect(pieces.length).toBeLessThan(3)
      for (const c of pieces.length > 1 ? pieces : []) {
        const a = assets[c.assetId]!
        expect(a.width! / a.height!).toBeGreaterThan(1)
      }
    }
  })

  it('shows every photo, also one that was added twice, and never both at once', () => {
    // Six of the 27 are there under two names.
    const moment = (i: number): number => (i > 20 ? i - 19 : i)
    const of = (id: string): number => moment(Number(id.slice(1)))
    const { p, assets, shots } = whole(
      (i) => {
        const own = looks(moment(i))
        return { ...own, read: { ...own.read!, print: print(moment(i)) } }
      },
      { n: 27 },
    )
    const ids = shots.map((e) => (e.clip as MediaClip).assetId)
    expect(new Set(ids).size).toBe(27)
    const all = ids.map(of)
    for (const [i, m] of all.entries()) expect(all.slice(i + 1, i + 4)).not.toContain(m)
    for (const e of shots) {
      const on = layers(p)
        .filter((c) => c.start < e.end - 1000 && c.start + c.duration > e.start + 1000)
        .flatMap((c) => assets[c.assetId]?.paper?.of ?? [])
      const seen = [...new Set(on)].map(of)
      expect(new Set(seen).size).toBe(seen.length)
    }
  })

  it('has no photo on page after page when there are few, also not as its copy', () => {
    for (const take of [0, 1, 2, 3]) {
      const moment = (i: number): number => (i === 7 ? 0 : i)
      const { p, assets, shots } = whole(
        (i) => {
          const own = looks(moment(i))
          return { ...own, read: { ...own.read!, print: print(moment(i)) } }
        },
        { n: 8, seconds: 15, take },
      )
      const of = (id: string): number => moment(Number(id.slice(1)))
      const own = shots.map((e) => of((e.clip as MediaClip).assetId))
      expect(own.lastIndexOf(0) - own.indexOf(0)).toBeGreaterThan(2)
      const pages = shots.map(
        (e) =>
          new Set([
            of((e.clip as MediaClip).assetId),
            ...layers(p)
              .filter((c) => c.start < e.end - 1000 && c.start + c.duration > e.start + 1000)
              .flatMap((c) => assets[c.assetId]?.paper?.of ?? [])
              .map(of),
          ]),
      )
      for (let m = 0; m < 7; m++)
        expect(pages.filter((on) => on.has(m)).length).toBeLessThanOrEqual(m ? 3 : 4)
    }
  })

  it('has its photo on the canvas in the very first frame, whatever the page', () => {
    for (const n of [5, 8, 12])
      for (const take of [0, 1, 2, 3, 4, 5])
        for (const cut of [() => true, () => false])
          for (const [width, height] of [
            [3024, 4032],
            [4032, 3024],
          ]) {
            const o = { n, seconds: n === 5 ? 5 : 10, take, cut }
            const { p, assets, shots } = whole((i) => ({ ...looks(i), width, height }), o)
            const id = (shots[0]!.clip as MediaClip).assetId
            const on = layers(p).filter((c) => c.start === 0)
            const mine = on.filter((c) => assets[c.assetId]?.paper?.of === id)
            // No paper over it, or its own print, whole and in its place.
            if (!on.length) continue
            expect(mine.length).toBeGreaterThan(0)
            const x = mine[0]!.transform.x
            expect(Math.abs((x.keyframes[0]?.value ?? x.value) - 540)).toBeLessThan(400)
            // Lying there, not still on its way down.
            expect(mine[0]!.transform.scale.keyframes.length).toBe(0)
          }
  })

  it('piles five of them round a low one, close together', () => {
    let piles = 0
    for (const take of [0, 1, 2, 3]) {
      const { p, assets, shots, concept } = whole(looks, { take, high: () => 640 })
      const { start, end } = shots[concept.shots.findIndex((s) => s.part === 'peak') + 1]!
      const on = layers(p).filter(
        (c) => c.start >= start - 1000 && c.start < end && assets[c.assetId]?.paper?.as === 'cut',
      )
      if (on.length < 3) continue
      piles++
      expect(on.length).toBeGreaterThanOrEqual(5)
      // From close to the top of the page to close to its foot.
      const boxes = on.map((c) => {
        const a = assets[c.assetId]!
        const { y, scale } = c.transform
        const last = (v: typeof y): number => v.keyframes.at(-1)?.value ?? v.value
        const h = a.height! * Math.min(1080 / a.width!, 1920 / a.height!) * last(scale)
        return { y0: last(y) - h / 2, y1: last(y) + h / 2 }
      })
      expect(Math.min(...boxes.map((b) => b.y0))).toBeLessThan(420)
      expect(Math.max(...boxes.map((b) => b.y1))).toBeGreaterThan(1500)
    }
    expect(piles).toBeGreaterThan(1)
  })

  it('gives no photo a page to itself twice, also not as its copy', () => {
    for (const copies of [1, 2, 3, 4])
      for (const take of [0, 1, 2, 3, 4, 5]) {
        const moment = (i: number): number => (i >= 8 - copies ? i - 8 + copies : i)
        const { p, assets, shots } = whole(
          (i) => ({
            ...looks(moment(i)),
            width: 3024,
            height: 4032,
            read: { ...looks(moment(i)).read!, print: print(moment(i)) },
          }),
          { n: 8, seconds: 15, take },
        )
        // The last one is laid down once more on purpose.
        const solo = shots.slice(0, -1).flatMap((e) => {
          const on = layers(p).filter((c) => c.start < e.end - 1000 && c.start >= e.start - 1000)
          const of = new Set(on.flatMap((c) => assets[c.assetId]?.paper?.of ?? []))
          const paper = on.some((c) => c.assetId.startsWith('paper-sheet'))
          return paper && of.size === 1 ? [moment(Number([...of][0]!.slice(1)))] : []
        })
        expect(new Set(solo).size).toBe(solo.length)
      }
  })

  it.each([
    ['brown and cream', ['#8a5a2b', '#c9a36a'], ['yellow', 'red']],
    ['the sky and the sea', ['#2f6fb5', '#4a86c5'], ['blue']],
    ['grass and woods', ['#3f7a3a', '#5a8f4a'], ['green']],
  ])('is laid on a colour that is in the photos: %s', (_, colours, wanted) => {
    for (const take of [0, 1, 2, 3, 4, 5]) {
      const { p } = whole(
        (i) => ({
          read: { ...looks(i).read!, palette: [{ hex: colours[i % 2]!, share: 0.7 }] },
        }),
        { n: 12, seconds: 15, take },
      )
      const on = new Set(
        layers(p).map((c) => /^paper-(?:sheet|scrap)-(\w+?)-/.exec(c.assetId)?.[1]),
      )
      const loud = ['red', 'yellow', 'blue', 'green'].filter((n) => on.has(n))
      expect(loud.length).toBeGreaterThan(0)
      for (const n of loud) expect(wanted).toContain(n)
    }
  })

  it('does not stand still in the middle when there are few', () => {
    const { concept, shots } = whole(looks, { n: 12, seconds: 15 })
    const held = concept.shots.findIndex((s) => s.part === 'peak')
    const long = shots.map((e) => (e.end - e.start) / SEC)
    expect(long[held]).toBeGreaterThanOrEqual(1.5)
    expect(long[held]).toBeLessThanOrEqual(2.01)
    expect(long[held + 1]).toBeLessThanOrEqual(1.51)
  })

  it('lets nobody look over an edge without a face', () => {
    const guests = [0, 1, 2].flatMap((take) => {
      const { p, assets, concept, shots } = whole(
        (i) => {
          const own = looks(i)
          // The face of every second one is at the bottom of its cut-out.
          const box = { x: 0.3, y: 0.2, w: 0.35, h: 0.5 }
          return {
            ...own,
            subject: { ...own.subject!, ...box, source: 'face', fy: i % 2 ? 0.65 : 0.25 },
          }
        },
        { take },
      )
      // Those of the crowd and of the wall are there as a whole.
      const crowd = shots[concept.shots.findIndex((s) => s.part === 'peak') + 1]!
      return shots.flatMap((e) =>
        e === crowd || e === shots.at(-1)
          ? []
          : layers(p)
              .filter((c) => c.start >= e.start - 1000 && c.start < e.end - 1000)
              .flatMap((c) => {
                const a = assets[c.assetId]?.paper
                return a?.as === 'cut' && a.of !== (e.clip as MediaClip).assetId ? [a.of!] : []
              }),
      )
    })
    expect(guests.length).toBeGreaterThan(2)
    expect(guests.filter((id) => Number(id.slice(1)) % 2)).toEqual([])
  })
})

describe('Who comes by on the pages of others', () => {
  /** By day at the sea and by night in the city, in turn, with a face in every cut-out. */
  const night = (i: number): boolean => i % 4 > 1
  const at = (id: string): number => Number(id.slice(1))
  /** The photo of each page, and whose cut-outs are on it besides. */
  const pages = (cut: (i: number) => boolean, dark: (i: number) => boolean) => {
    const { p, assets, shots } = whole(
      (i) => {
        const box = { x: 0.3, y: 0.2, w: 0.35, h: 0.5 }
        return {
          subject: {
            ...box,
            fx: 0.45,
            fy: 0.3,
            source: 'face',
            faces: 1,
            confidence: 0.9,
            labels: ['person'],
          },
          read: {
            ...photo(i).read!,
            print: print(i),
            subject: box,
            light: dark(i) ? 'night' : 'day',
            occasions: dark(i) ? { city: 0.9 } : { beach: 0.9 },
          },
        }
      },
      { n: 30, seconds: 30, cut },
    )
    return shots.map((e) => {
      const own = (e.clip as MediaClip).assetId
      const on = layers(p)
        .filter((c) => c.start >= e.start - 1000 && c.start < e.end - 1000)
        .flatMap((c) => assets[c.assetId]?.paper ?? [])
      const cuts = on.flatMap((a) => (a.as === 'cut' && a.of !== own ? [at(a.of!)] : []))
      return { own: at(own), guests: [...new Set(cuts)] }
    })
  }

  it('is from the same scene', () => {
    // All at once is a page of its own.
    const some = pages(() => true, night).filter((x) => x.guests.length < 3)
    expect(some.flatMap((x) => x.guests).length).toBeGreaterThan(3)
    for (const { own, guests } of some) for (const g of guests) expect(night(g)).toBe(night(own))
  })

  it.each([
    ['all of them', () => true],
    ['a few', (i: number) => i % 4 === 0],
  ])('comes three times at most and never twice running, with cut-outs of %s', (_, cut) => {
    const all = pages(cut, () => false).map((x) => x.guests)
    expect(all.flat().length).toBeGreaterThan(5)
    for (const g of new Set(all.flat())) {
      const on = all.flatMap((x, i) => (x.includes(g) ? [i] : []))
      expect(on.length).toBeLessThan(4)
      expect(on.some((i) => on.includes(i + 1))).toBe(false)
    }
  })
})

describe('The idea of it', () => {
  const reel = readReel(Array.from({ length: 8 }, (_, i) => photo(i)))!
  const ids = (paper?: { torn: number; cut: number }, words?: string) =>
    makeConcepts(reel, {
      target: 10 * SEC,
      style: 'aesthetic',
      ...(paper ? { paper } : {}),
      ...(words ? { words } : {}),
    }).map((c) => c.id)
  it('needs the paper of nearly every photo', () => {
    expect(ids()).not.toContain('collage')
    expect(ids({ torn: 6, cut: 6 })).not.toContain('collage')
    expect(ids({ torn: 7, cut: 7 })).toContain('collage')
    expect(ids({ torn: 8, cut: 0 })).toContain('collage')
  })
  it('comes first when it is asked for', () => {
    for (const words of ['a handmade collage', 'scrapbook style', 'stop motion please'])
      expect(ids({ torn: 8, cut: 0 }, words)[0]).toBe('collage')
  })
  it('its pieces are not for choosing', () => {
    expect(isMade({ id: tornId('a'), paper: { as: 'torn', of: 'a' } })).toBe(true)
    expect(isMade({ id: 'a' })).toBe(false)
  })
})

describe('A change of a reel made by hand', () => {
  /** The photos that have the canvas to themselves. */
  let alone = new Set<string>()
  /** What is not where it belongs: every page over its own photo, from its first frame to its last. */
  const astray = (p: Project): string[] => {
    const cuts = mainTrackLayout(p)
    const wrong: string[] = []
    for (const [i, e] of cuts.entries()) {
      const to = Math.min(e.end, cuts[i + 1]?.start ?? e.end)
      const over = layers(p).filter(
        (c) => c.start < to - 20_000 && c.start + c.duration > e.start + 20_000,
      )
      for (const c of over)
        if (c.start < e.start - 20_000 || c.start + c.duration > to + 20_000)
          wrong.push(`shot ${i}: ${c.name} ${c.start}+${c.duration}, not in ${e.start}-${to}`)
      const id = (e.clip as MediaClip).assetId
      if (!over.length !== alone.has(id)) wrong.push(`shot ${i}: ${over.length} on it`)
    }
    return wrong
  }
  const scored = () => {
    const { p, assets } = make({ n: 12 })
    const kit = asset({ id: SOUND_KIT_ID, kind: 'audio', hasAudio: true, duration: 20 * SEC })
    const all = { ...assets, [kit.id]: kit }
    expect(scoreReel(p, all, { origin: { by: 'autoedit', run: 'r' } })).toBeGreaterThan(3)
    alone = new Set(
      mainTrackLayout(p).flatMap((e) =>
        layers(p).some((c) => c.start < e.end && c.start + c.duration > e.start)
          ? []
          : [(e.clip as MediaClip).assetId],
      ),
    )
    // The one that is held, and a tall one now and then.
    expect(alone.size).toBeLessThan(4)
    expect(astray(p)).toEqual([])
    return { p, assets: all }
  }

  it.each(LOOK_IDS)('%s keeps paper and sounds with their photo', (look) => {
    const { p, assets } = scored()
    const [pieces, shots] = [layers(p).length, mainTrackLayout(p).length]
    keepToPicture(p, assets, () => void applyLook(p, look, 1, { assets }))
    expect(astray(p)).toEqual([])
    expect(layers(p)).toHaveLength(pieces)
    expect(mainTrackLayout(p)).toHaveLength(shots)
    expect(projectDuration(p)).toBe(reelLength(p))
    // Corners go dark on the picture, not on every piece of paper.
    expect(layers(p).every((c) => c.adjustments.vignette === 0)).toBe(true)
    expect(validateProject(p)).toEqual([])
  })

  it('a photo taken out takes its paper with it, and only that', () => {
    const { p, assets } = scored()
    const gone = mainTrackLayout(p)[4]!
    const its = layers(p).filter((c) => c.start >= gone.start - 1 && c.start < gone.end - 1).length
    const pieces = layers(p).length
    keepToPicture(p, assets, () => void removeMainClip(p, 5, assets))
    expect(astray(p)).toEqual([])
    expect(layers(p)).toHaveLength(pieces - its)
  })

  it('photos in another order bring their paper along', () => {
    const { p, assets } = scored()
    keepToPicture(p, assets, () => {
      const t = mainTrack(p)
      t.clips = [
        ...t.clips.slice(3, 9),
        ...t.clips.slice(0, 3),
        ...t.clips.slice(9),
      ] as typeof t.clips
      let at = 0
      for (const c of t.clips) [c.start, at] = [at, at + c.duration]
    })
    expect(astray(p)).toEqual([])
  })

  it('fades leave every cut where it was, on the beat', () => {
    const { p, assets } = scored()
    const starts = mainTrackLayout(p).map((e) => e.start)
    const length = reelLength(p)
    const step = { do: 'transition', text: 'fade', value: 0.5 } as const
    keepToPicture(
      p,
      assets,
      () => void runStep(p, step, { assets, targets: clipTargets(p) } as never),
    )
    expect(
      mainTrack(p)
        .clips.slice(1)
        .every((c) => 'transitionIn' in c && c.transitionIn),
    ).toBe(true)
    expect(mainTrackLayout(p).map((e) => e.start)).toEqual(starts)
    expect(reelLength(p)).toBe(length)
    expect(astray(p)).toEqual([])
  })

  it('no sound of the edit makes the reel longer than its pictures', () => {
    const { p } = scored()
    mainTrack(p).clips = mainTrack(p).clips.slice(0, 5)
    for (const t of p.tracks) if (t.kind !== 'main' && t.kind !== 'audio') t.clips = []
    expect(projectDuration(p)).toBe(reelLength(p))
  })
})

describe('Asking for more creativity in more words', () => {
  const plain = {
    seconds: 10,
    clips: Array.from({ length: 6 }, () => ({ words: [], seconds: 1.6, type: 'image' as const })),
    texts: [],
    music: true,
    captions: false,
  } as never
  it('is a new idea and nothing else', () => {
    const r = readPlain(
      'Make a more creative edit and think about what different templates you can combine',
      plain,
    )
    expect(r.rest).toEqual([])
    expect(r.steps).toEqual([{ do: 'auto_edit' }])
  })
  it('gets nothing laid over it that nobody asked for', () => {
    const plan = [
      { do: 'auto_edit' },
      { do: 'look', text: 'cinematic', value: 1 },
      { do: 'transition', text: 'fade', value: 0.5 },
      { do: 'bars', text: 'on' },
      { do: 'music', text: 'cinematic' },
    ] as never
    const asked = readPlain('make it more creative and surprise my grandma with it', plain)
    expect(reconcile(plan, asked).map((s) => s.do)).toEqual(['auto_edit'])
    const faded = readPlain(
      'make it more creative and give the ending a gentle fade over it',
      plain,
    )
    expect(reconcile(plan, faded).map((s) => s.do)).toContain('transition')
  })
  it('keeps a mood that was asked for', () => {
    const r = readPlain('make it more creative and cinematic', plain)
    expect(reconcile([{ do: 'auto_edit' }, ...r.steps], r).some((s) => s.do === 'look')).toBe(
      r.steps.some((s) => s.do === 'look'),
    )
  })
})

describe('Asking for it in the chat', () => {
  it.each([
    'make a handmade collage of these, 10 seconds',
    'turn this into a scrapbook',
    'stop motion style please',
    'make it look like a paper collage',
    'i want a cute cut-out collage',
    'collage',
  ])('"%s" is a new edit', (q) => {
    expect(parseChatRequest(q).map((i) => i.kind)).toContain('autoEdit')
  })
  it.each([
    'remove the paper',
    'crop the paper out of the first clip',
    'add the text "handmade"',
    'delete the collage photo',
    'make it 10 seconds',
  ])('"%s" is not', (q) => {
    expect(parseChatRequest(q).map((i) => i.kind)).not.toContain('autoEdit')
  })
  it('is read whole, with the length', () => {
    const r = readPlain('make a handmade collage of these, 10 seconds', {
      seconds: 12,
      clips: Array.from({ length: 6 }, () => ({ words: [], seconds: 2, type: 'image' as const })),
      texts: [],
      music: false,
      captions: false,
    } as never)
    expect(r.rest).toEqual([])
    expect(r.steps.map((s) => s.do)).toEqual(expect.arrayContaining(['auto_edit', 'length']))
  })
})

it('holds each of forty handmade photos for at least 150 ms when ten seconds are available', () => {
  const { shots } = whole(undefined, { n: 40, seconds: 10 })
  expect(shots).toHaveLength(40)
  expect(shots.at(-1)!.end).toBe(10 * SEC)
  expect(Math.min(...shots.map((s) => s.end - s.start))).toBeGreaterThanOrEqual(150_000)
})
