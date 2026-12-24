import { describe, expect, it } from 'vitest'
import {
  assembleAutoEdit,
  CONCEPT_IDS,
  createProject,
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
  o: { title?: string; asked?: boolean; p?: Project; images?: Asset[] } = {},
) => {
  const images = o.images ?? photos(n)
  const assets = Object.fromEntries(images.map((a) => [a.id, a]))
  const long = (i: number): number => (i === 0 || i === n - 1 ? 5 : i === 4 ? 4 : 2)
  const plan: AutoEditPlan = {
    moments: images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
    music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
    ...(o.title ? { hookText: { text: o.title, ...(o.asked ? {} : { onOpening: true }) } } : {}),
    creative: {
      style: 'natural',
      seed: 1,
      target: seconds * SEC,
      ending: false,
      signature: { id, turns: [4], words: true },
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
    expect(over.some((c) => c.start === 0)).toBe(true)
    expect(over.some((c) => c.start + c.duration > shots.at(-1)!.start)).toBe(true)
    expect(validateProject(p, assets)).toEqual([])
    expect(() => Project.parse(p)).not.toThrow()
  })

  it('loses no picture, keeps the length and leaves each one time by itself', () => {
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
  })

  it('stays away when many pictures pass in a few seconds', () => {
    const { p } = make(id, 15, 5)
    expect(layers(p)).toEqual([])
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
      .toSorted((a, b) => a.start - b.start)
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
    expect(hook[0]!.name).toBe('Auto edit · hook')
  })
})
