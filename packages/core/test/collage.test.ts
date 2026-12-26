import { describe, expect, it } from 'vitest'
import {
  applyConcept,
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

  it('moves in steps, not smoothly', () => {
    const pieces = layers(make().p).filter((c) => c.name?.endsWith('Paper'))
    expect(pieces.length).toBeGreaterThan(8)
    const moving = pieces.filter((c) => c.transform.x.keyframes.length)
    expect(moving.length).toBeGreaterThan(5)
    for (const c of moving)
      for (const k of [...c.transform.x.keyframes, ...c.transform.rotation.keyframes])
        expect(k.easing).toBe('hold')
  })

  it('gathers every photo on one page and ends on one of them by itself', () => {
    const { p, assets, images } = make()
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
    const { p, assets } = make({ images: Array.from({ length: n }, (_, i) => photo(i)) })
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

/** As the idea itself is made: 15 photos in 10 s, a cut-out of each. */
const whole = (
  over: (i: number) => Partial<Asset> = () => ({}),
  {
    n = 15,
    take = 0,
    cut = () => true,
  }: { n?: number; take?: number; cut?: (i: number) => boolean } = {},
) => {
  const images = Array.from({ length: n }, (_, i) => photo(i, over(i)))
  const assets = Object.fromEntries([...images, ...paperOf(images, cut)].map((a) => [a.id, a]))
  const moments = images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC }))
  const parts = reelOfParts(moments, assets)!
  const concept = makeConcepts(parts.reel, {
    target: 10 * SEC,
    style: 'aesthetic',
    seed: 1,
    paper: { torn: n, cut: images.filter((_, i) => cut(i)).length },
  }).find((c) => c.id === 'collage')!
  const beats = Array.from({ length: 200 }, (_, i) => i * 0.5 * SEC)
  const plan = applyConcept(
    {
      moments: parts.moments,
      music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
      creative: { style: 'aesthetic', seed: 1 + take, target: 10 * SEC, ending: false },
    },
    concept,
    parts.reel,
    parts.assets,
  )!
  const p = createProject({ name: 'by hand' })
  assembleAutoEdit(p, plan, assets)
  meetGoal(p, { seconds: 10, atMost: false }, assets)
  expect(validateProject(p, assets)).toEqual([])
  return { p, assets, concept, shots: mainTrackLayout(p) }
}
/** Prints of nothing in common, so that none is taken for another. */
const print = (i: number): string =>
  btoa(String.fromCharCode(...Array.from({ length: 128 }, (_, k) => (k % 41 === i ? 100 : 3))))

describe('A longer one builds up to something', () => {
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
    const others = shots.flatMap((_, i) => (i === held + 1 ? [] : sheets(i)))
    expect(others).not.toContain(sheets(held + 1)[0])
  })

  it('ends on a photo that has all of the canvas', () => {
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
      const { p, shots, concept } = whole(looks, { take })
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

  it('is one large picture where a page is gone in a moment', () => {
    const { p, assets, shots } = whole(looks, { n: 24 })
    const short = shots.slice(1, -1).filter((e) => e.end - e.start < 0.4 * SEC)
    expect(short.length).toBeGreaterThan(3)
    for (const e of short) {
      const over = layers(p).filter((c) => c.start >= e.start - 1000 && c.start < e.end - 1000)
      const pieces = over.filter((c) => assets[c.assetId]?.paper?.of)
      expect(pieces.length).toBeLessThan(2)
    }
  })

  it('has a photo once that is there twice under two names', () => {
    const { shots } = whole((i) => {
      const own = looks(i)
      return i === 14 ? { ...own, read: { ...own.read!, print: print(3) } } : own
    })
    const ids = shots.map((e) => (e.clip as MediaClip).assetId)
    expect(ids).toHaveLength(14)
    expect(ids).not.toContain('p14')
  })

  it('lets nobody look over an edge without a face', () => {
    const { p, assets, concept, shots } = whole((i) => {
      const own = looks(i)
      // The face of every second one is at the bottom of its cut-out.
      const box = { x: 0.3, y: 0.2, w: 0.35, h: 0.5 }
      return {
        ...own,
        subject: { ...own.subject!, ...box, source: 'face', fy: i % 2 ? 0.65 : 0.25 },
      }
    })
    // Those of the crowd are there as a whole.
    const crowd = shots[concept.shots.findIndex((s) => s.part === 'peak') + 1]!
    const guests = shots.flatMap((e) =>
      e === crowd
        ? []
        : layers(p)
            .filter((c) => c.start >= e.start - 1000 && c.start < e.end - 1000)
            .flatMap((c) => {
              const a = assets[c.assetId]?.paper
              return a?.as === 'cut' && a.of !== (e.clip as MediaClip).assetId ? [a.of!] : []
            }),
    )
    expect(guests.length).toBeGreaterThan(2)
    expect(guests.filter((id) => Number(id.slice(1)) % 2)).toEqual([])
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
