import { describe, expect, it } from 'vitest'
import {
  evaluate,
  assembleAutoEdit,
  createProject,
  cutId,
  isMade,
  mainTrackLayout,
  makeConcepts,
  meetGoal,
  origin,
  PAPER_SHEETS,
  parseChatRequest,
  readPlain,
  Project,
  projectDuration,
  readReel,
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
const paperOf = (images: readonly Asset[], cut: (i: number) => boolean): Asset[] => [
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
                  i % 3 ? 900 : 500,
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

  it('gathers every photo on the last page', () => {
    const { p, assets, images } = make()
    const last = mainTrackLayout(p).at(-1)!
    const of = layers(p)
      .filter((c) => c.start + c.duration > last.end - 100_000)
      .flatMap((c) => assets[c.assetId]?.paper?.of ?? [])
    expect(new Set(of).size).toBe(images.length)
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

  it('has another form when some of the paper is missing', () => {
    const { p, assets } = make({ paper: (all) => all.filter((a) => a.id !== tornId('p3')) })
    expect(layers(p).length).toBeGreaterThan(0)
    expect(layers(p).some((c) => assets[c.assetId]?.paper)).toBe(false)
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

describe('The idea of it', () => {
  const reel = readReel(Array.from({ length: 8 }, (_, i) => photo(i)))!
  const ids = (paper?: { torn: number; cut: number }, words?: string) =>
    makeConcepts(reel, {
      target: 10 * SEC,
      style: 'aesthetic',
      ...(paper ? { paper } : {}),
      ...(words ? { words } : {}),
    }).map((c) => c.id)
  it('needs the paper of every photo', () => {
    expect(ids()).not.toContain('collage')
    expect(ids({ torn: 7, cut: 7 })).not.toContain('collage')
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
