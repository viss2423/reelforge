import { describe, expect, it } from 'vitest'
import {
  assembleAutoEdit,
  contrastRatio,
  luminance,
  origin,
  putText,
  signLook,
  CONCEPT_IDS,
  createProject,
  evaluate,
  insertMediaClip,
  insertTextClip,
  mainTrackLayout,
  meetGoal,
  Project,
  projectDuration,
  READ_VERSION,
  textRect,
  addTrack,
  validateProject,
  type Asset,
  type AutoEditPlan,
  type ConceptId,
  type MediaClip,
  type PictureRead,
  type TextClip,
} from '../src/index.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000
const beats = Array.from({ length: 400 }, (_, i) => Math.round(i * 535_714))
const colours = ['#3366aa', '#aa3344', '#44aa55', '#ddaa33', '#885522']

const photos = (n: number): Asset[] =>
  Array.from({ length: n }, (_, i) => {
    const subject = { x: 0.3, y: 0.2 + (i % 3) * 0.05, w: 0.35, h: 0.5 }
    return asset({
      kind: 'image',
      width: i % 2 ? 3024 : 4032,
      height: i % 2 ? 4032 : 3024,
      read: {
        v: READ_VERSION,
        seen: true,
        palette: [{ hex: colours[i % 5]!, share: 0.7 }],
        warmth: 0,
        contrast: 0.5,
        brightness: 0.5,
        colour: 0.5,
        light: i < n / 2 ? 'day' : 'golden',
        shot: 'medium',
        motion: 0.3,
        moods: {},
        subjects: ['dog'],
        occasions: {},
        stages: {},
        quality: 0.5,
        subject,
      },
    })
  })

const make = (
  id: ConceptId,
  n = 9,
  seconds = 15,
  o: {
    title?: string
    asked?: boolean
    p?: Project
    images?: Asset[]
    bpm?: number
    fast?: boolean
  } = {},
) => {
  const images = o.images ?? photos(n)
  const assets = Object.fromEntries(images.map((a) => [a.id, a]))
  const on = o.bpm ? beats.map((_, i) => Math.round((i * 60 * SEC) / o.bpm!)) : beats
  const long = (i: number): number => (i === 0 || i === n - 1 ? 5 : i === 4 ? 4 : 2)
  const plan: AutoEditPlan = {
    moments: images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
    music: { beats: on, downbeats: on.filter((_, i) => i % 4 === 0) },
    ...(o.title ? { hookText: { text: o.title, ...(o.asked ? {} : { onOpening: true }) } } : {}),
    creative: {
      style: 'natural',
      seed: 1,
      target: seconds * SEC,
      ending: false,
      signature: { id, turns: [4], words: true, ...(o.fast ? { fast: true } : {}) },
      template: { slots: images.map((_, i) => ({ duration: long(i) * 535_714 })) },
    },
  }
  const p = o.p ?? createProject({ name: id })
  assembleAutoEdit(p, plan, assets)
  meetGoal(p, { seconds, atMost: false }, assets)
  return { p, assets, images, plan }
}
const layers = (p: Project): MediaClip[] =>
  p.tracks.flatMap((t) => (t.kind === 'overlay' ? (t.clips as MediaClip[]) : []))
const texts = (p: Project): TextClip[] =>
  p.tracks.flatMap((t) => (t.kind === 'text' ? (t.clips as TextClip[]) : []))

describe.each([...CONCEPT_IDS])('The form of %s', (id) => {
  it('is there at the opening and the end of the first edit, without cut-outs', () => {
    const { p, assets } = make(id)
    const shots = mainTrackLayout(p)
    const over = layers(p)
    // Within the first beat or so: a match cut starts from the picture itself.
    expect(over.some((c) => c.start < 600_000)).toBe(true)
    expect(over.some((c) => c.start + c.duration > shots.at(-1)!.start)).toBe(true)
    expect(validateProject(p, assets)).toEqual([])
    expect(() => Project.parse(p)).not.toThrow()
  })

  // These have no such places: they are one thing from end to end.
  it.skipIf(id === 'collage')(
    'loses no picture, keeps the length and leaves each one time by itself',
    () => {
      const { p, images } = make(id)
      const shots = mainTrackLayout(p)
      expect(shots.map((e) => (e.clip as MediaClip).assetId).toSorted()).toEqual(
        images.map((a) => a.id).toSorted(),
      )
      expect(Math.abs(projectDuration(p) - 15 * SEC)).toBeLessThan(34_000)
      for (const e of shots) {
        const over = layers(p)
          .filter((c) => c.start < e.end && c.start + c.duration > e.start)
          .map((c) => [Math.max(c.start, e.start), Math.min(c.start + c.duration, e.end)] as const)
        const covered = over.length
          ? Math.max(...over.map((x) => x[1])) - Math.min(...over.map((x) => x[0]))
          : 0
        expect(e.end - e.start - covered).toBeGreaterThan(400_000)
        // Never over a cut.
        const within = layers(p).filter(
          (c) => c.start < e.end - 40_000 && c.start >= e.start - 40_000,
        )
        expect(within.filter((c) => c.start + c.duration > e.end + 40_000)).toEqual([])
      }
    },
  )

  it('runs through the whole reel when many pictures pass in a few seconds', () => {
    const { p, assets, images } = make(id, 15, 5, { title: 'and then cake' })
    const shots = mainTrackLayout(p)
    expect(validateProject(p, assets)).toEqual([])
    expect(projectDuration(p)).toBe(5 * SEC)
    expect(shots.map((e) => (e.clip as MediaClip).assetId).toSorted()).toEqual(
      images.map((a) => a.id).toSorted(),
    )
    // Not one bare cut between the opening and the last picture.
    for (const e of shots.slice(1, -1))
      expect(
        layers(p).some((c) => c.start <= e.start + 1000 && c.start + c.duration >= e.end - 1000),
      ).toBe(true)
    // Few enough at once for a phone.
    for (const e of shots)
      expect(
        layers(p).filter((c) => c.start < e.end && c.start + c.duration > e.start).length,
      ).toBeLessThanOrEqual(18)
    // The title is one text, up long enough to be read.
    expect(texts(p).map((c) => c.text)).toEqual(['and then cake'])
    expect(texts(p)[0]!.duration).toBeGreaterThanOrEqual(0.85 * SEC)
  })

  it('keeps the title of a quick reel inside what the apps leave free', () => {
    const at = (y: number): number => {
      const images = photos(8).map((a) => ({
        ...a,
        width: 1080,
        height: 1920,
        read: { ...a.read!, subject: { x: 0.2, y, w: 0.6, h: 0.3 } },
      }))
      const { p } = make(id, 8, 5, { title: 'and then cake', images })
      return texts(p)[0]!.transform.y.value
    }
    for (const y of [0.05, 0.42]) {
      expect(at(y)).toBeGreaterThan(300)
      expect(at(y)).toBeLessThan(1600)
    }
  })

  it('never leaves a reel with bare cuts, whatever its length and song', () => {
    for (const n of [5, 8, 15])
      for (const seconds of [5, 10, 15, 30])
        for (const bpm of [60, 90, 140]) {
          const { p } = make(id, n, seconds, { bpm })
          expect(layers(p).length, `${n} pictures, ${seconds} s, ${bpm} BPM`).toBeGreaterThan(0)
        }
  })

  it('is replaced, not added to, by the next edit', () => {
    const { p, plan, assets } = make(id, 9, 15, { title: 'and then cake' })
    const [l, t] = [layers(p).length, texts(p).length]
    assembleAutoEdit(p, plan, assets)
    expect(layers(p).length).toBe(l)
    expect(texts(p).length).toBe(t)
  })

  it('sets the title once, inside the frame', () => {
    const { p } = make(id, 9, 15, { title: 'and then cake' })
    const said = texts(p)
      .filter((c) => c.start < SEC * 2)
      .toSorted((a, b) => a.start - b.start || a.transform.y.value - b.transform.y.value)
    expect(
      said
        .map((c) => c.text)
        .join(' ')
        .toLowerCase(),
    ).toBe('and then cake')
    for (const c of said) {
      const r = textRect(c.text, c.style, c.transform.x.value, c.transform.y.value)
      expect(r.x0).toBeGreaterThanOrEqual(30)
      expect(r.x1).toBeLessThanOrEqual(1050)
      expect(r.y0).toBeGreaterThanOrEqual(110)
      expect(r.y1).toBeLessThanOrEqual(1800)
    }
    // Long enough to read.
    expect(Math.max(...said.map((c) => c.duration))).toBeGreaterThan(850_000)
  })

  it('leaves the words, texts and layers of the person alone', () => {
    const p = createProject({ name: 'own' })
    const images = photos(9)
    const own = insertTextClip(p, { at: 6 * SEC, duration: SEC, text: 'mine' })
    const layer = insertMediaClip(p, {
      trackId: addTrack(p, 'overlay').id,
      asset: images[0]!,
      at: 13 * SEC,
      duration: SEC,
    })
    const before = structuredClone([own, layer])
    const { p: q } = make(id, 9, 15, { p, images, title: 'asked for', asked: true })
    const all = q.tracks.flatMap((t) => t.clips)
    expect(all.find((c) => c.id === own.id)).toEqual(before[0])
    expect(all.find((c) => c.id === layer.id)).toEqual(before[1])
    const hook = texts(q).filter((c) => c.text === 'asked for')
    expect(hook).toHaveLength(1)
    expect(hook[0]!.start).toBe(0)
  })

  it('sets a title asked for in the chat its own way, over the same opening', () => {
    const images = photos(9)
    const p = createProject({ name: 'own' })
    const first = make(id, 9, 15, { p, images }).p
    const clip = putText(first, { text: 'our summer', at: 'start' }).clip
    clip.origin = origin('chat')
    signLook(clip)
    const before = structuredClone(clip.style)
    const { p: q } = make(id, 9, 15, { p: first, images })
    const [title, ...more] = texts(q).filter((c) => c.text === 'our summer')
    expect(more).toEqual([])
    expect(title!.origin!.by).toBe('chat')
    expect(title!.style.fontFamily).not.toBe(before.fontFamily)
    expect(layers(q).some((c) => c.start < 600_000)).toBe(true)
    // The next edit still knows it is theirs, and as they left it.
    const again = texts(make(id, 9, 15, { p: q, images }).p).filter((c) => c.text === 'our summer')
    expect(again).toHaveLength(1)
    expect(again[0]!.style).toEqual(title!.style)
  })

  it('leaves the look a person gave the title', () => {
    const images = photos(9)
    const { p } = make(id, 9, 15, { images, title: 'our summer', asked: true })
    const title = texts(p).find((c) => c.text === 'our summer')!
    title.style.color = '#ff3366'
    title.style.strokeColor = '#000000'
    title.style.strokeWidth = 8
    title.transform.y.value = 700
    const [style, transform] = structuredClone([title.style, title.transform] as const)
    const { p: q } = make(id, 9, 15, { p, images })
    const after = texts(q).filter((c) => c.text === 'our summer')
    expect(after).toHaveLength(1)
    expect(after[0]!.style).toEqual(style)
    expect(after[0]!.transform).toEqual(transform)
    expect(layers(q).some((c) => c.start < 600_000)).toBe(true)
  })
})

describe('Looks of a quick reel', () => {
  it.each<[ConceptId, string]>([
    ['chapters', 'Wall'],
    ['match', 'Band'],
    ['colours', 'Print'],
  ])('goes on moving until the next cut, with no edge bare: %s', (id, name) => {
    const { p, assets } = make(id, 15, 5)
    const all = p.tracks
      .flatMap((x) => (x.kind === 'overlay' ? x.clips : []))
      .filter((c): c is MediaClip => c.type === 'image' && !!c.name?.endsWith(name))
    expect(all.length).toBeGreaterThan(12)
    const pages = Map.groupBy(all, (c) => c.start)
    for (const on of pages.values()) {
      const long = Math.min(...on.map((c) => c.duration))
      // Something is somewhere else in the last quarter of a second, by its place alone.
      const at = (c: MediaClip, t: number): number =>
        evaluate(c.transform.x, t) + evaluate(c.transform.y, t)
      expect(on.some((c) => Math.abs(at(c, long) - at(c, long - 150_000)) > 0.5)).toBe(true)
      for (const c of on) {
        const end = c.transform.scale.keyframes.findLast(
          (k, i, l) => i > 0 && k.value !== l[i - 1]!.value,
        )
        expect(end?.t ?? 0).toBeLessThanOrEqual(270_000)
      }
      if (name === 'Print') continue
      // Pictures side by side reach over both edges at any time.
      for (const t of [long * 0.6, long * 0.8, long]) {
        const boxes = on.map((c) => {
          const a = assets[c.assetId]!
          const w = a.width! * (1 - c.crop.left - c.crop.right)
          const h = a.height! * (1 - c.crop.top - c.crop.bottom)
          const k = Math.min(1080 / w, 1920 / h) * evaluate(c.transform.scale, t)
          const [x, y] = [evaluate(c.transform.x, t), evaluate(c.transform.y, t)]
          return {
            x0: x - (w * k) / 2,
            x1: x + (w * k) / 2,
            y0: y - (h * k) / 2,
            y1: y + (h * k) / 2,
          }
        })
        for (const y of [100, 700, 1300, 1800]) {
          const row = boxes.filter((b) => b.y0 <= y && b.y1 >= y)
          expect(Math.min(...row.map((b) => b.x0))).toBeLessThanOrEqual(0.5)
          expect(Math.max(...row.map((b) => b.x1))).toBeGreaterThanOrEqual(1079.5)
        }
      }
    }
  })
})

describe('A photo that was added twice', () => {
  // Every fifth one is the one two places before it, under another name.
  const moment = (i: number): number => (i % 5 === 4 ? i - 2 : i)
  const print = (n: number): string =>
    btoa(String.fromCharCode(...Array.from({ length: 128 }, (_, k) => (k % 41 === n ? 100 : 3))))
  it.each<[ConceptId, number]>([
    ['chapters', 5],
    ['chapters', 30],
  ])('is not on a page with itself: %s in %i s', (id, seconds) => {
    const images = photos(15).map((a, i) => ({
      ...a,
      read: { ...a.read!, print: print(moment(i)) },
    }))
    const { p } = make(id, 15, seconds, { images })
    const of = (c: MediaClip): number => moment(images.findIndex((a) => a.id === c.assetId))
    const pages = [...Map.groupBy(layers(p), (c) => c.start).values()].filter((on) => on.length > 1)
    expect(pages.length).toBeGreaterThan(1)
    for (const on of pages)
      expect(new Set(on.map(of)).size).toBe(new Set(on.map((c) => c.assetId)).size)
    expect(new Set(mainTrackLayout(p).map((e) => (e.clip as MediaClip).assetId)).size).toBe(15)
  })
})

describe('A title over pictures that change', () => {
  /** For how many frames some of a face, chin or hair, is under the letters, once its picture stands. */
  const hidden = (
    id: ConceptId,
    seconds: number,
    high: readonly number[],
    turned: number,
  ): number => {
    const images = photos(14).map((a, i) => {
      const [fx, fy] = [0.5, high[i % high.length]!]
      const box = { x: fx - 0.2, y: Math.max(0, fy - 0.1), w: 0.4, h: Math.min(0.55, 1.1 - fy) }
      return {
        ...a,
        width: i % 3 === turned ? 4032 : 3024,
        height: i % 3 === turned ? 3024 : 4032,
        read: { ...a.read!, subject: box },
        subject: { ...box, fx, fy, faces: 1, confidence: 0.9, source: 'face' as const },
      }
    })
    const { p, assets } = make(id, 14, seconds, { images, title: 'December 27' })
    const title = texts(p)[0]!
    const { x: mx, y: my } = title.transform
    const letters = textRect(title.text, title.style, mx.value, my.value)
    const shots = mainTrackLayout(p)
    let n = 0
    for (let t = 33_333; t < title.start + title.duration; t += 33_333) {
      const e = shots.find((x) => t >= x.start && t < x.end)!
      const shown = layers(p).filter((c) => c.start <= t && c.start + c.duration > t)
      const all = shown.length
        ? shown.map((c) => ({ c, at: t - c.start }))
        : [{ c: { ...(e.clip as MediaClip), fit: 'cover' as const }, at: t - e.start }]
      const boxes = all.map(({ c, at }) => {
        const a = assets[c.assetId]!
        const { left, right, top, bottom } = c.crop
        const [u, v] = [a.width! * (1 - left - right), a.height! * (1 - top - bottom)]
        const fits = c.fit === 'cover' ? Math.max(1080 / u, 1920 / v) : Math.min(1080 / u, 1920 / v)
        const s = fits * evaluate(c.transform.scale, at)
        const [x, y] = [evaluate(c.transform.x, at), evaluate(c.transform.y, at)]
        const [fx, fy] = [a.subject!.fx, a.subject!.fy]
        const seen = fx > left && fx < 1 - right && fy > top && fy < 1 - bottom
        return {
          seen: seen && (c.start === 0 || at > 300_000),
          x0: x - (u * s) / 2,
          x1: x + (u * s) / 2,
          y0: y - (v * s) / 2,
          y1: y + (v * s) / 2,
          fx: x - (u * s) / 2 + (fx - left) * a.width! * s,
          fy: y - (v * s) / 2 + (fy - top) * a.height! * s,
          half: 0.22 * Math.min(0.4 * a.width!, a.subject!.h * a.height!) * s,
        }
      })
      const on = boxes.some(
        (b, k) =>
          b.seen &&
          b.fx > letters.x0 &&
          b.fx < letters.x1 &&
          b.fy + b.half > letters.y0 &&
          b.fy - b.half < letters.y1 &&
          // Not under a later picture.
          !boxes.slice(k + 1).some((o) => b.fx > o.x0 && b.fx < o.x1 && b.fy > o.y0 && b.fy < o.y1),
      )
      if (on) n++
    }
    return n
  }
  it('is not on the head of an animal, of which only the place is known', () => {
    for (const [y, h] of [
      [0.2, 0.6],
      [0.3, 0.5],
      [0.1, 0.5],
    ] as const) {
      const box = { x: 0.1, y, w: 0.7, h }
      const known = { ...box, fx: 0.6, fy: y + h / 2, faces: 0, confidence: 0.6 }
      const images = photos(14).map((a) => ({
        ...a,
        read: { ...a.read!, subject: box },
        subject: { ...known, source: 'saliency' as const },
      }))
      const { p } = make('daylight', 14, 7, { images, title: 'December 27' })
      const title = texts(p)[0]!
      const { x: mx, y: my } = title.transform
      const letters = textRect(title.text, title.style, mx.value, my.value)
      // In the first picture, which has all of the canvas: from the ears down to the chin.
      const over = Math.min(letters.y1, 1920 * (y + 0.4 * h)) - Math.max(letters.y0, 1920 * y)
      expect(over).toBeLessThan(20)
    }
  })

  it('is dark on pictures that are light all the time, and white on others', () => {
    const colour = (brightness: number): string => {
      const images = photos(14).map((a) => ({ ...a, read: { ...a.read!, brightness } }))
      const { p } = make('chapters', 14, 6, { images, title: 'beach until sunset' })
      return texts(p)[0]!.style.color
    }
    expect(colour(0.8)).toBe('#191714')
    expect(colour(0.4).toUpperCase()).toBe('#FFFFFF')
  })

  it.each<[ConceptId]>([['chapters'], ['daylight'], ['colours'], ['closer'], ['match'], ['pulse']])(
    'is on no face it can keep clear of: %s',
    (id) => {
      const sets = [
        [0.1],
        [0.2],
        [0.35],
        [0.5],
        [0.65],
        [0.2, 0.5, 0.35],
        [0.6, 0.25],
        [0.15, 0.4, 0.6],
      ]
      const most = [6, 7, 10].flatMap((seconds) =>
        sets.flatMap((high) => [0, 1, 2].map((k) => hidden(id, seconds, high, k))),
      )
      // On a pile a print may move under it for a quarter of a second, in one of thirty.
      expect(Math.max(...most)).toBeLessThanOrEqual(7)
      expect(most.filter(Boolean).length).toBeLessThanOrEqual(2)
    },
  )
})

/** How much of the canvas nothing lies on at `t`. */
const bareAt = (p: Project, assets: Record<string, Asset>, t: number): number => {
  const on = layers(p)
    .filter((c) => c.start <= t && c.start + c.duration > t)
    .map((c) => {
      const a = assets[c.assetId]!
      const { left, right, top, bottom } = c.crop
      const [u, v] = [a.width! * (1 - left - right), a.height! * (1 - top - bottom)]
      const s = Math.min(1080 / u, 1920 / v) * evaluate(c.transform.scale, t - c.start)
      const [x, y] = [evaluate(c.transform.x, t - c.start), evaluate(c.transform.y, t - c.start)]
      return { x0: x - (u * s) / 2, x1: x + (u * s) / 2, y0: y - (v * s) / 2, y1: y + (v * s) / 2 }
    })
  let n = 0
  for (let x = 20; x < 1080; x += 40)
    for (let y = 20; y < 1920; y += 40)
      if (!on.some((b) => x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1)) n++
  return n / (27 * 48)
}

it.each([
  [8, 16],
  [10, 25],
])('a calm reel of colours has no strips: %i photos in %i s', (n, seconds) => {
  const { p, assets } = make('colours', n, seconds)
  const on = layers(p)
  expect(on.length).toBeGreaterThan(0)
  for (const c of on) {
    const a = assets[c.assetId]!
    const [w, h] = [
      a.width! * (1 - c.crop.left - c.crop.right),
      a.height! * (1 - c.crop.top - c.crop.bottom),
    ]
    expect(w / h).toBeGreaterThan(0.5)
  }
})

it.each<[string, string | undefined]>([
  ['with a title', 'December 27'],
  ['without one', undefined],
])('a pile is never half empty, %s', (_, title) => {
  for (const id of ['colours', 'closer'] as const)
    for (const wide of [0, 1, 2]) {
      const images = photos(14).map((a, i) => ({
        ...a,
        width: wide === 2 || i % 2 === wide ? 4032 : 3024,
        height: wide === 2 || i % 2 === wide ? 3024 : 4032,
      }))
      const { p, assets } = make(id, 14, 7, { images, ...(title ? { title } : {}) })
      for (const e of mainTrackLayout(p).slice(0, -1))
        expect(bareAt(p, assets, e.end - 40_000)).toBeLessThan(0.46)
    }
})

describe('Prints on a pile', () => {
  const lime = [{ hex: '#8cc220', share: 1 }]
  /** Where a part of a photo is on the canvas when its print lies there. */
  const boxOf = (c: MediaClip, a: Asset, part = { x: 0, y: 0, w: 1, h: 1 }) => {
    const { left, right, top, bottom } = c.crop
    const [w, h] = [a.width! * (1 - left - right), a.height! * (1 - top - bottom)]
    const at = (v: MediaClip['transform']['x']): number => evaluate(v, c.duration)
    const k = Math.min(1080 / w, 1920 / h) * at(c.transform.scale)
    const x = at(c.transform.x) - (w * k) / 2 - left * a.width! * k
    const y = at(c.transform.y) - (h * k) / 2 - top * a.height! * k
    const all = {
      x0: x + part.x * a.width! * k,
      x1: x + (part.x + part.w) * a.width! * k,
      y0: y + part.y * a.height! * k,
      y1: y + (part.y + part.h) * a.height! * k,
    }
    const [r, b] = [x + (1 - right) * a.width! * k, y + (1 - bottom) * a.height! * k]
    return {
      x0: Math.max(all.x0, x + left * a.width! * k),
      x1: Math.min(all.x1, r),
      y0: Math.max(all.y0, y + top * a.height! * k),
      y1: Math.min(all.y1, b),
    }
  }
  it.each<[ConceptId, number, number]>([
    ['closer', 0.5, 0.25],
    ['closer', 0.35, 0.6],
    ['closer', 0.6, 0.75],
    ['colours', 0.5, 0.4],
  ])('leave the face of the one before free: %s, faces at %d %d', (id, fx, fy) => {
    const box = { x: fx - 0.15, y: fy - 0.12, w: 0.3, h: 0.24 }
    const images = photos(15).map((a, i) => ({
      ...a,
      width: i % 3 ? 3024 : 4032,
      height: i % 3 ? 4032 : 3024,
      read: { ...a.read!, subject: box, palette: lime, colour: 0.6 },
      subject: { ...box, fx, fy, faces: 1, confidence: 0.9, source: 'face' as const },
    }))
    const { p, assets } = make(id, 15, 7, { images })
    let seen = 0
    for (const e of mainTrackLayout(p).slice(1, -1)) {
      const on = layers(p).filter((c) => Math.abs(c.start - e.start) < 1000)
      if (on.length < 2) continue
      const [under, top] = on.slice(-2) as [MediaClip, MediaClip]
      const face = boxOf(under, assets[under.assetId]!, {
        x: fx - 0.06,
        y: fy - 0.05,
        w: 0.12,
        h: 0.1,
      })
      const over = boxOf(top, assets[top.assetId]!)
      const hidden =
        Math.max(0, Math.min(face.x1, over.x1) - Math.max(face.x0, over.x0)) *
        Math.max(0, Math.min(face.y1, over.y1) - Math.max(face.y0, over.y0))
      expect(hidden).toBeLessThan(0.3 * (face.x1 - face.x0) * (face.y1 - face.y0))
      seen++
    }
    expect(seen).toBeGreaterThan(8)
  })

  it('lie on quiet colours, and never on one for more than two pages', () => {
    const images = photos(15).map((a) => ({
      ...a,
      read: { ...a.read!, palette: lime, colour: 0.7 },
    }))
    const { p } = make('closer', 15, 9, { images })
    const grounds = layers(p).flatMap((c) => c.backdrop ?? [])
    const pages = grounds.filter((c, i) => c !== grounds[i - 1])
    expect(pages.length).toBeGreaterThan(2)
    for (const c of grounds) {
      const [r, g, b] = [1, 3, 5].map((k) => Number.parseInt(c.slice(k, k + 2), 16))
      expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!)).toBeLessThan(100)
    }
  })
})

describe('What a form takes from the pictures', () => {
  const paper = (over: Partial<PictureRead>): string => {
    const images = photos(9).map((a) => ({ ...a, read: { ...a.read!, ...over } }))
    const { p } = make('chapters', 9, 15, { images, title: 'and then cake' })
    const ground = layers(p).find((c) => c.start === 0 && c.backdrop)!.backdrop!
    expect(contrastRatio(ground, texts(p)[0]!.style.color)).toBeGreaterThan(7)
    return ground
  }

  it('the paper: dark for a night, white or grey without colour, else a tint', () => {
    const of = (hex: string) => [{ hex, share: 1 }]
    const night = paper({ brightness: 0.2 })
    const white = paper({ brightness: 0.65, colour: 0.1 })
    const grey = paper({ brightness: 0.45, colour: 0.1 })
    const blue = paper({ colour: 0.36, palette: of('#3366aa') })
    const warm = paper({ colour: 0.5, palette: of('#c06a30') })
    expect(new Set([night, white, grey, blue, warm]).size).toBe(5)
    expect(luminance(night)).toBeLessThan(0.02)
    expect(luminance(white)).toBeGreaterThan(0.9)
  })

  it('a match cut of whole pictures, only where the subjects take the same place', () => {
    const runs = (p: Project) => layers(p).filter((c) => c.name === 'Auto edit · Match cut')
    const { p } = make('match')
    const last = mainTrackLayout(p).at(-1)!
    expect(runs(p).some((c) => c.start < 3 * SEC)).toBe(true)
    expect(runs(p).some((c) => c.start >= last.start - 1)).toBe(true)
    // Its own picture is the first thing seen, and none is so short that it flickers.
    expect(runs(p).every((c) => c.start > 0 && c.duration >= 330_000)).toBe(true)
    for (const c of runs(p)) {
      const r = c.transform
      expect([r.x.value, r.y.value]).toEqual([540, 960])
    }
    const images = photos(9).map((a, i) => ({
      ...a,
      read: { ...a.read!, subject: { x: 0.1, y: 0.1, w: 0.1, h: 0.9 / 2 ** i } },
    }))
    const near = runs(make('match', 9, 15, { images }).p)
    expect(near.length).toBeLessThan(runs(p).length)
  })

  it('a date stays in one piece in pulse', () => {
    const { p } = make('pulse', 9, 15, { title: '14 – 15 October' })
    const said = texts(p).filter((c) => c.start < SEC)
    expect(said.map((c) => c.text)).toEqual(['14 – 15 October'])
    const three = texts(make('pulse', 9, 15, { title: 'and then cake' }).p)
    expect(three.filter((c) => c.start < SEC)).toHaveLength(3)
  })

  it('a first frame of pulse that is filled', () => {
    const { p } = make('pulse')
    const first = layers(p).filter((c) => c.start === 0)
    expect(first).toHaveLength(3)
    expect(first.some((c) => c.backdrop)).toBe(false)
    // One less on every beat.
    expect(new Set(first.map((c) => c.duration)).size).toBe(3)
  })
})

describe('Strips and bands of photos with somebody in them', () => {
  /** The face of the person: `high` of the photo, about its middle. */
  const people = (n: number, high: (i: number) => number, wide = false): Asset[] =>
    photos(n).map((a, i) => {
      const h = high(i)
      const [w, y] = [wide ? h * 0.6 : h * 0.9, 0.3 + (i % 3) * 0.1]
      const box = { x: 0.5 - w, y: Math.max(0, y - 0.55 * h), w: 2 * w, h: 2.25 * h }
      const subject = {
        ...box,
        w: Math.min(box.w, 1 - box.x),
        h: Math.min(box.h, 1 - box.y),
        fx: 0.5,
        fy: y,
        source: 'face' as const,
        faces: 1,
        confidence: 0.9,
      }
      return {
        ...a,
        ...(wide ? { width: 4032, height: 3024 } : { width: 3024, height: 4032 }),
        subject,
      }
    })
  /** How much of the face each layer shows of the height of that face. */
  const shown = (assets: Record<string, Asset>, c: MediaClip): number => {
    const s = assets[c.assetId]!.subject!
    const half = s.h / 2.25 / 2
    const [top, bottom] = [
      Math.max(c.crop.top, s.fy - half),
      Math.min(1 - c.crop.bottom, s.fy + half),
    ]
    return Math.max(0, bottom - top) / (2 * half)
  }

  it('pulse repeats all of a face, higher than a strip or not', () => {
    for (const high of [0.12, 0.4]) {
      const { p, assets } = make('pulse', 9, 15, { images: people(9, () => high) })
      const strips = layers(p).filter((c) => c.name?.endsWith('Repeat'))
      expect(strips.length).toBeGreaterThan(5)
      for (const c of strips) expect(shown(assets, c), `${high}`).toBeGreaterThan(0.97)
      expect(strips.some((c) => c.start === 0)).toBe(true)
    }
  })

  it('quick bands hold no half faces, and a face too large for them has the canvas alone', () => {
    const images = people(15, (i) => (i % 4 === 2 ? 0.45 : 0.12))
    const { p, assets } = make('pulse', 15, 10, { images })
    const bands = layers(p).filter((c) => c.name?.endsWith('Band'))
    expect(bands.length).toBeGreaterThan(20)
    for (const c of bands) expect(shown(assets, c)).toSatisfy((v: number) => v > 0.97 || v < 0.03)
    // Nearly all of them so near: prints, that are high enough for a face.
    const near = make('pulse', 15, 10, { images: people(15, () => 0.45) }).p
    expect(layers(near).some((c) => c.name?.endsWith('Band'))).toBe(false)
    expect(layers(near).some((c) => c.name?.endsWith('Print'))).toBe(true)
  })

  it('the bands of a day move from the first frame on, over the whole width, with whole faces', () => {
    const { p, assets } = make('daylight', 9, 15, { images: people(9, () => 0.15, true) })
    const all = layers(p).filter((c) => c.name?.endsWith('Band of the day'))
    const first = all.filter((c) => c.start === 0)
    expect(first.length).toBeGreaterThan(3)
    for (const c of all) {
      expect(shown(assets, c)).toBeGreaterThan(0.97)
      const { x, scale } = c.transform
      for (let t = 0; t + 200_000 < c.duration; t += 200_000) {
        expect(evaluate(x, t)).not.toBe(evaluate(x, t + 200_000))
        const a = assets[c.assetId]!
        const wide = a.width! * (1 - c.crop.left - c.crop.right)
        const high = a.height! * (1 - c.crop.top - c.crop.bottom)
        const half = (wide * Math.min(1080 / wide, 1920 / high) * evaluate(scale, t)) / 2
        expect(evaluate(x, t) - half).toBeLessThan(1.5)
        expect(evaluate(x, t) + half).toBeGreaterThan(1078.5)
      }
    }
  })
})

/** Photos with videos at these places. */
const mixed = (n: number, ...videos: number[]): Asset[] =>
  photos(n).map((a, i) =>
    videos.includes(i)
      ? {
          ...asset({ kind: 'video', duration: 20 * SEC, width: 1080, height: 1920 }),
          read: a.read!,
        }
      : a,
  )
const most = (p: Project): number => {
  const over = layers(p).filter((c) => c.type === 'video')
  return Math.max(
    0,
    ...over.map(
      (c) => over.filter((o) => o.start <= c.start && o.start + o.duration > c.start).length,
    ),
  )
}

describe.each([...CONCEPT_IDS])('The form of %s with videos in the reel', (id) => {
  const sets = {
    'at both ends': [0, 8],
    'in the middle': [3, 4],
    'nearly everywhere': [0, 1, 2, 4, 5, 6, 8],
  }
  it.each(Object.entries(sets))('%s: one video at a time, in step with its shot', (_, at) => {
    const images = mixed(9, ...at)
    const { p, assets } = make(id, 9, 15, { images, title: 'and then cake' })
    expect(validateProject(p, assets)).toEqual([])
    expect(Math.abs(projectDuration(p) - 15 * SEC)).toBeLessThan(34_000)
    const shots = mainTrackLayout(p)
    expect(shots.map((e) => (e.clip as MediaClip).assetId).toSorted()).toEqual(
      images.map((a) => a.id).toSorted(),
    )
    expect(most(p)).toBeLessThanOrEqual(1)
    const over = layers(p).filter((x) => x.type === 'video')
    expect(over.every((c) => c.audio.muted && c.in + c.duration * c.speed <= 20 * SEC)).toBe(true)
    /** How far each is from the picture of the shot below it, where that is the same video. */
    const off = over.flatMap((c) => {
      const e = shots.find((x) => (x.clip as MediaClip).assetId === c.assetId)!
      const shot = e.clip as MediaClip
      return c.start >= e.start && c.start < e.end
        ? [Math.abs(c.in - shot.in - (c.start - e.start) * shot.speed)]
        : []
    })
    // Half a frame: the reel is brought to its exact length afterwards.
    expect(Math.max(0, ...off)).toBeLessThan(16_000)
  })

  it('is there beside a few videos', () => {
    expect(layers(make(id, 9, 15, { images: mixed(9, 3, 6) }).p).length).toBeGreaterThan(0)
  })
})

it('a reel of videos alone still has a form where one picture is enough', () => {
  const images = mixed(9, 0, 1, 2, 3, 4, 5, 6, 7, 8)
  for (const id of ['colours', 'closer'] as const) {
    const { p } = make(id, 9, 15, { images })
    expect(layers(p).some((c) => c.start < 600_000)).toBe(true)
    expect(most(p)).toBe(1)
  }
})

describe('A change of picture shape in a quick reel', () => {
  const roll = (wide: boolean[]) =>
    photos(wide.length).map((a, i) => ({
      ...a,
      width: wide[i] ? 1920 : 1080,
      height: wide[i] ? 1080 : 1920,
    }))

  it.each([
    ['pulse', 'Band', 'Print'],
    ['colours', 'Print', 'Band'],
  ] as const)(
    'keeps the opening of %s and changes the layout at the turn',
    (id, opening, ending) => {
      const images = roll(Array.from({ length: 15 }, (_, i) => i < 7 === (id === 'pulse')))
      const { p, assets } = make(id, 15, 5, { images, fast: true, title: 'Weekend away' })
      const shots = mainTrackLayout(p)
      const cut = shots[7]!.start
      const over = layers(p)
      expect(over.some((c) => c.name?.endsWith(opening) && c.start < cut)).toBe(true)
      expect(over.some((c) => c.name?.endsWith(ending) && c.start >= cut)).toBe(true)
      expect(over.every((c) => (c.start < cut ? c.start + c.duration <= cut : true))).toBe(true)
      expect(new Set(shots.map((s) => s.clip.assetId))).toEqual(new Set(images.map((a) => a.id)))
      expect(projectDuration(p)).toBe(5 * SEC)
      expect(texts(p).filter((c) => c.text === 'Weekend away')).toHaveLength(1)
      expect(validateProject(p, assets)).toEqual([])
    },
  )

  it('does not alternate layouts just because a few photos are upright', () => {
    const images = roll(Array.from({ length: 15 }, (_, i) => i % 2 === 0))
    const { p } = make('pulse', 15, 5, { images, fast: true })
    expect(layers(p).some((c) => c.name?.endsWith('Print'))).toBe(false)
  })

  it('changes form through multiple scenes without borrowing a shot from another scene', () => {
    const images = roll(Array.from({ length: 28 }, (_, i) => Math.floor(i / 7) % 2 === 0))
    const { p, assets } = make('pulse', 28, 12, { images, fast: true })
    const over = layers(p)
    const names = mainTrackLayout(p)
      .map((s) => over.find((c) => c.start === s.start)?.name)
      .filter(Boolean)
    const runs = names.filter((n, i) => n !== names[i - 1])
    expect(runs.length).toBeGreaterThanOrEqual(3)
    expect(runs[0]).toMatch(/Band$/)
    expect(runs.some((n) => n?.endsWith('Print'))).toBe(true)
    expect(projectDuration(p)).toBe(12 * SEC)
    expect(validateProject(p, assets)).toEqual([])
  })
})
