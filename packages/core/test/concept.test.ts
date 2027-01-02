import { describe, expect, it } from 'vitest'
import {
  applyConcept,
  assembleAutoEdit,
  coverSize,
  Asset as AssetSchema,
  evaluate,
  hueGap,
  ideaFits,
  likeness,
  mainTrack,
  mainTrackLayout,
  makeConcept,
  makeConcepts,
  needsRead,
  photoMotion,
  pinned,
  READ_VERSION,
  readReel,
  subjectFocus,
  TECHNIQUES,
  validateProject,
  varietyReport,
  wantedMood,
  type Asset,
  type AutoEditPlan,
  type ConceptId,
  type ConceptRequest,
  type EditStyleId,
  type MediaClip,
  type PictureRead,
  type Project,
} from '../src/index.ts'
import { asset, project } from './helpers.ts'

const SEC = 1_000_000

/** A fingerprint of its own per number; the same number is the same moment. */
const print = (n: number): string => {
  let s = n * 7919 + 1
  return btoa(
    String.fromCharCode(...Array.from({ length: 128 }, () => (s = (s * 48271) % 2147483647) & 255)),
  )
}

const read = (n: number, r: Partial<PictureRead> = {}): PictureRead => ({
  v: READ_VERSION,
  seen: true,
  palette: [
    { hex: '#8899aa', share: 0.6 },
    { hex: '#334455', share: 0.4 },
  ],
  warmth: 0,
  contrast: 0.5,
  brightness: 0.5,
  colour: 0.4,
  light: 'day',
  shot: 'medium',
  motion: 0.3,
  moods: {},
  subjects: [],
  occasions: {},
  stages: {},
  quality: 0.5,
  print: print(n),
  ...r,
})

const photos = (reads: readonly Partial<PictureRead>[]): Asset[] =>
  reads.map((r, i) =>
    asset({ id: `p${i}`, kind: 'image', width: 1600, height: 1200, read: read(i + 1, r) }),
  )

const wedding = [0.95, 0.1, 0.6, 0.3, 0.98, 0.05, 0.7, 0.35].map(
  (stage, i): Partial<PictureRead> => ({
    occasions: { wedding: 0.9 },
    stages: { wedding: stage },
    moods: { romantic: 0.7 },
    shot: i % 3 ? 'medium' : 'wide',
  }),
)
const day = [0.9, 0.2, 0.5, 0.8, 0.3, 0.45, 0.7, 0.15].map((b): Partial<PictureRead> => ({
  brightness: b,
  light: b > 0.6 ? 'day' : b > 0.35 ? 'golden' : 'night',
}))

const run = (
  media: Asset[],
  o: {
    seconds?: number
    style?: EditStyleId
    idea?: ConceptId
    words?: string
    p?: Project
    look?: boolean
  } = {},
) => {
  const target = (o.seconds ?? 12) * SEC
  const reel = readReel(media)!
  const request: ConceptRequest = {
    target,
    style: o.style ?? 'natural',
    seed: 1,
    ...(o.words ? { words: o.words } : {}),
  }
  const all = makeConcepts(reel, request)
  const concept = o.idea ? all.find((c) => c.id === o.idea)! : all[0]!
  const assets = Object.fromEntries(media.map((a) => [a.id, a]))
  const plan: AutoEditPlan = {
    moments: media.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
    music: { beats: Array.from({ length: 60 }, (_, i) => (i + 1) * 500_000) },
    creative: { style: request.style, seed: 1, target, ending: false },
    ...(o.look ? { look: true } : {}),
  }
  const p = o.p ?? project()
  assembleAutoEdit(p, applyConcept(plan, concept, reel, assets)!, assets)
  expect(validateProject(p, assets)).toEqual([])
  const layout = mainTrackLayout(p)
  return { p, layout, concept, all, clips: layout.map((e) => e.clip) }
}

describe('Reading a reel', () => {
  it('needs most pictures looked at, and enough of them', () => {
    const media = photos(wedding)
    expect(readReel(media)?.occasion).toBe('wedding')
    expect(readReel(media.slice(0, 3))).toBeUndefined()
    const { read: _r, ...blind } = media[0]!
    const unread = (n: number) =>
      readReel(media.map((a, i) => (i < n ? { ...blind, id: a.id } : a)))
    // One that could not be read is still one of them, and costs the others nothing.
    expect(unread(1)?.occasion).toBe('wedding')
    expect(unread(1)!.pictures).toHaveLength(media.length)
    expect(unread(Math.floor(media.length / 3) + 1)).toBeUndefined()
    expect(readReel([blind, ...media.slice(1, 4)])).toBeUndefined()
    // Only light and colour are known without the model: those are kept.
    const dim = { ...media[0]!, read: read(1, { seen: false, brightness: 0.07 }) }
    expect(readReel([dim, ...media.slice(1)])!.pictures[0]!.read.brightness).toBe(0.07)
    expect(readReel(media.map((a) => ({ ...a, read: dim.read })))).toBeUndefined()
  })

  it('knows two takes of one moment', () => {
    const media = photos([{}, { print: print(1) }, {}, {}])
    expect(likeness(media[0]!.read!, media[1]!.read!)).toBeCloseTo(1)
    expect(readReel(media)!.pictures.map((p) => p.group)).toEqual([0, 0, 2, 3])
  })

  it('is asked for once per version, and again when the model arrives', () => {
    const [a] = photos([{}])
    expect(needsRead(a!, true)).toBe(false)
    expect(needsRead({ kind: 'image', read: read(1, { seen: false }) }, false)).toBe(false)
    expect(needsRead({ kind: 'image', read: read(1, { seen: false }) }, true)).toBe(true)
    expect(needsRead({ kind: 'image', read: read(1, { v: READ_VERSION + 1 }) }, false)).toBe(true)
    expect(needsRead({ kind: 'audio' }, true)).toBe(false)
  })

  it('an asset whose read this version cannot parse is an asset without one', () => {
    const [a] = photos([{}])
    const parsed = AssetSchema.parse({ ...a, read: { v: 99, other: true } })
    expect(parsed.id).toBe(a!.id)
    expect(parsed.read).toBeUndefined()
  })
})

describe('The idea of an edit', () => {
  it('tells a wedding in the order it happens', () => {
    const { layout, concept } = run(photos(wedding), { idea: 'chapters' })
    expect(concept.id).toBe('chapters')
    const stage = layout.map((e) => wedding[Number(e.clip.assetId.slice(1))]!.stages!.wedding!)
    // Chapters follow each other; inside one the order is free.
    expect(Math.max(...stage.slice(0, 2))).toBeLessThan(Math.min(...stage.slice(-2)))
  })

  it('lets the day end in the evening', () => {
    const { layout } = run(photos(day), { idea: 'daylight' })
    const light = layout.map((e) => day[Number(e.clip.assetId.slice(1))]!.light!)
    expect(light).toEqual(
      light.toSorted(
        (a, b) => ['day', 'golden', 'night'].indexOf(a) - ['day', 'golden', 'night'].indexOf(b),
      ),
    )
    // Time passes where the light changes, and only there.
    const joins = layout.flatMap((e, i) => (e.clip.transitionIn ? [i] : []))
    expect(joins.every((i) => light[i] !== light[i - 1])).toBe(true)
  })

  it('goes round the colours without jumping back', () => {
    const wheel = ['#d03030', '#30d030', '#3030d0', '#d0d030', '#30d0d0', '#d030d0']
    const media = photos(wheel.map((hex) => ({ palette: [{ hex, share: 1 }], colour: 0.9 })))
    const { layout } = run(media, { idea: 'colours' })
    const hue: Record<string, number> = { p0: 0, p1: 120, p2: 240, p3: 60, p4: 180, p5: 300 }
    const hues = layout.map((e) => hue[e.clip.assetId]!)
    hues.slice(1).forEach((h, i) => expect(hueGap(h, hues[i]!)).toBe(60))
  })

  it('favours the story over one strong colour even across the red seam', () => {
    const reel = readReel(
      photos(
        wedding.map((r, i) => ({
          ...r,
          palette: [{ hex: i % 2 ? '#ff0004' : '#ff0400', share: 1 }],
        })),
      ),
    )!
    for (let seed = 0; seed < 8; seed++) {
      const o = { target: 15 * SEC, style: 'natural' as const, seed }
      expect(makeConcept(reel, o)?.id).toBe('chapters')
      expect(makeConcept(reel, { ...o, words: 'colours' })?.id).toBe('colours')
    }
  })

  it.each([
    [5, 15],
    [10, 8],
    [30, 12],
  ])('cuts monochrome prints by tone in %i s with %i photos', (seconds, count) => {
    const media = photos(
      Array.from({ length: count }, (_, i) => ({
        palette: [{ hex: '#808080', share: 1 }],
        colour: 0,
        brightness: 0.2 + (0.6 * ((7 * i) % count)) / (count - 1),
      })),
    )
    const reel = readReel(media)!
    const o = { target: seconds * SEC, style: 'natural' as const }
    expect(makeConcept(reel, { ...o, recent: ['pulse'] })?.id).toBe('colours')
    const { layout } = run(media, { seconds, idea: 'colours' })
    const ids = layout.map((e) => e.clip.assetId)
    expect(ids.toSorted()).toEqual(media.map((a) => a.id).toSorted())
    expect(ids).toEqual(
      media.toSorted((a, b) => b.read!.brightness - a.read!.brightness).map((a) => a.id),
    )
    expect(Math.abs(layout.at(-1)!.end - seconds * SEC)).toBeLessThanOrEqual(1)
  })

  it('rates the same candidates for a second look before words, history and chance', () => {
    const reel = readReel(photos(wedding))!
    const o = { target: 10 * SEC, style: 'natural' as const }
    const fits = ideaFits(reel, o)
    expect(fits.chapters).toBeDefined()
    expect(fits.collage).toBeUndefined()
    expect(ideaFits(reel, { ...o, recent: ['chapters'], seed: 7, words: 'rhythm' })).toEqual(fits)
    expect(Object.fromEntries(makeConcepts(reel, o).map((c) => [c.id, c.fit]))).toEqual(fits)
  })

  it('does not invent a tonal sequence from flat greys or an unread photo', () => {
    const grey = { palette: [{ hex: '#808080', share: 1 }], colour: 0 }
    const flat = photos(Array.from({ length: 8 }, () => grey))
    const missing = photos(
      Array.from({ length: 8 }, (_, i) => ({
        ...grey,
        brightness: i / 8,
        seen: i !== 7,
      })),
    )
    for (const media of [flat, missing]) {
      expect(
        ideaFits(readReel(media)!, { target: 10 * SEC, style: 'natural' }).colours,
      ).toBeUndefined()
    }
  })

  it('cuts different pictures into different edits', () => {
    const cuts = (l: ReturnType<typeof run>['layout']) => l.map((e) => Math.round(e.end - e.start))
    const a = run(photos(wedding))
    const b = run(photos(day))
    expect(a.concept.id).not.toBe(b.concept.id)
    expect(cuts(a.layout)).not.toEqual(cuts(b.layout))
  })

  it('has another idea for the same pictures, not another shuffle', () => {
    const media = photos(day)
    const { all } = run(media)
    expect(all.length).toBeGreaterThanOrEqual(2)
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length)
    const orders = all.map((c) => c.shots.map((s) => `${s.assetId}:${s.weight.toFixed(1)}`).join())
    expect(new Set(orders).size).toBe(all.length)
  })

  it('listens to the person before the pictures', () => {
    expect(wantedMood('make it dreamy please')).toBe('dreamy')
    expect(wantedMood('make a reel')).toBeUndefined()
    const reel = readReel(photos(day.map((d) => ({ ...d, moods: { calm: 0.8 } }))))!
    const o = { target: 12 * SEC, style: 'natural' as const, seed: 1 }
    expect(makeConcept(reel, o)!.mood).toBe('calm')
    expect(makeConcept(reel, { ...o, words: 'something wild' })!.mood).toBe('energetic')
    expect(makeConcept(reel, { ...o, words: 'from day to night' })!.id).toBe('daylight')
  })

  it('is the one asked for by name wherever that can be made, whatever else would suit better', () => {
    const wishes = [
      ['the story of our day', 'chapters'],
      ['sunset', 'daylight'],
      ['colours', 'colours'],
      ['details', 'closer'],
      ['match cut, same frame', 'match'],
      ['rhythm', 'pulse'],
    ] as const
    let made = 0
    for (const set of [
      wedding,
      wedding.map((r) => ({ ...r, contrast: 0.1, moods: { calm: 0.9 } })),
    ])
      for (const seed of [1, 2, 3]) {
        const reel = readReel(photos(set))!
        const o = {
          target: 10 * SEC,
          style: 'natural' as const,
          seed,
          recent: ['daylight' as const],
        }
        for (const [words, id] of wishes) {
          const all = makeConcepts(reel, { ...o, words })
          if (!all.some((c) => c.id === id)) continue
          made++
          expect({ words, id: all[0]!.id }).toEqual({ words, id })
        }
      }
    expect(made).toBeGreaterThan(10)
  })

  it('keeps two takes of one moment apart', () => {
    const media = photos(day.map((d, i) => (i === 3 ? { ...d, print: print(1) } : d)))
    const { concept } = run(media, { idea: 'daylight' })
    const ids = concept.shots.map((s) => s.assetId)
    expect(Math.abs(ids.indexOf('p0') - ids.indexOf('p3'))).toBeGreaterThan(1)
  })

  it('shows all of 27 photos with six added twice, two of a kind far apart in a quick reel', () => {
    const moment = (i: number): number => (i > 20 ? i - 18 : i)
    const media = photos(
      Array.from({ length: 27 }, (_, i) => ({
        ...day[moment(i) % 8],
        ...wedding[moment(i) % 8],
        print: print(moment(i) + 1),
      })),
    )
    for (const seconds of [5, 10])
      for (const { id, shots } of makeConcepts(readReel(media)!, {
        target: seconds * SEC,
        style: 'natural',
        seed: 1,
      })) {
        const all = shots.map((s) => Number(s.assetId.slice(1)))
        expect(new Set(all).size).toBe(27)
        for (const [i, n] of all.map(moment).entries())
          expect(all.slice(i + 1, i + 4).map(moment), `${id} in ${seconds} s`).not.toContain(n)
      }
  })
})

describe('An idea on the timeline', () => {
  it('pans between the pushes in a minute of similar photos', () => {
    const { p } = run(photos(Array.from({ length: 30 }, () => ({}))), {
      idea: 'pulse',
      seconds: 60,
    })
    const { moves, repeatedMoves } = varietyReport(p)
    expect(moves).toHaveLength(30)
    // A shared push at the peak can still join several pictures.
    expect(repeatedMoves).toBeLessThanOrEqual(5)
    expect(moves).toEqual(expect.arrayContaining(['in', 'out', 'left', 'right']))
  })

  it('keeps an off-centre face in view as a long hold pans towards it', () => {
    const box = { x: 0.65, y: 0.29, w: 0.14, h: 0.17 }
    const media = photos(Array.from({ length: 30 }, () => ({ subject: box }))).map((a) => ({
      ...a,
      subject: { ...box, fx: 0.72, fy: 0.37, source: 'face' as const, faces: 1, confidence: 0.9 },
    }))
    const { p, clips } = run(media, { idea: 'pulse', seconds: 60 })
    const moves = varietyReport(p).moves
    const pans = clips.filter((_, i) => moves[i] === 'right')
    expect(pans.length).toBeGreaterThan(1)
    for (const { transform, duration } of pans) {
      for (const t of [0, duration / 2, duration]) {
        const width = coverSize(1600, 1200).w * evaluate(transform.scale, t)
        const left = evaluate(transform.x, t) + (box.x - 0.5) * width
        expect(left).toBeGreaterThanOrEqual(0)
        expect(left + box.w * width).toBeLessThanOrEqual(1080)
      }
    }
  })

  const sets: Record<string, Asset[]> = {
    wedding: photos(wedding),
    day: photos(day),
    four: photos(day.slice(0, 4)),
    fifteen: photos(Array.from({ length: 15 }, (_, i) => ({ ...day[i % 8], ...wedding[i % 8] }))),
    // One of them could not be read.
    unread: photos(wedding).map(({ read: r, ...a }, i) => (i === 2 ? a : { ...a, read: r! })),
    boxed: photos(day.map((d, i) => ({ ...d, subject: { x: 0.05 * i, y: 0.2, w: 0.3, h: 0.5 } }))),
  }
  for (const [name, media] of Object.entries(sets))
    for (const seconds of [5, 12, 30])
      it(`${name}: every picture once, ${seconds} s exactly, whatever the idea`, () => {
        const ideas = makeConcepts(readReel(media)!, {
          target: seconds * SEC,
          style: 'natural',
          seed: 1,
        })
        expect(ideas.length).toBeGreaterThan(0)
        for (const { id } of ideas) {
          const { layout } = run(media, { seconds, idea: id })
          expect(layout.map((e) => e.clip.assetId).toSorted()).toEqual(
            media.map((a) => a.id).toSorted(),
          )
          expect(Math.abs(layout.at(-1)!.end - seconds * SEC)).toBeLessThanOrEqual(1)
          // Nothing flashes by unseen.
          expect(Math.min(...layout.map((e) => e.end - e.start))).toBeGreaterThan(120_000)
        }
      })

  it('gives each picture its own grade where a look was asked for, and a second run replaces it', () => {
    const media = photos(day)
    const first = run(media, { look: true })
    const shades = new Set(first.clips.map((c) => JSON.stringify((c as MediaClip).adjustments)))
    expect(shades.size).toBeGreaterThan(1)
    const before = first.clips.map((c) => [c.assetId, (c as MediaClip).adjustments] as const)
    const again = run(media, { p: structuredClone(first.p), look: true })
    for (const [id, adjustments] of before)
      expect(again.clips.find((c) => c.assetId === id)!.adjustments).toEqual(adjustments)
  })

  it('leaves the colours somebody set by hand alone', () => {
    const media = photos(day)
    const { p } = run(media)
    const mine = mainTrack(p).clips[2] as MediaClip
    mine.adjustments = { ...mine.adjustments, saturation: 37 }
    const { clips } = run(media, { p, idea: 'daylight' })
    const after = clips.find((c) => c.assetId === mine.assetId)!
    expect(after.adjustments.saturation).toBe(37)
    expect(clips.filter((c) => c.adjustments.saturation === 37)).toHaveLength(1)
  })

  it('does not move every photo the same way', () => {
    for (const media of [sets.wedding!, sets.day!]) {
      const { clips } = run(media)
      const moves = clips.map((c) => {
        const k = c.transform.scale.keyframes
        return Math.sign(Math.round(100 * (k.at(-1)!.value - k[0]!.value)))
      })
      expect(new Set(moves).size).toBeGreaterThan(1)
    }
  })

  it('holds a subject in one spot without showing the edge of the picture', () => {
    for (const x of [0, 0.3, 0.7]) {
      const f = pinned({ x, y: 0.2, w: 0.3, h: 0.5 }, 1600, 1200)
      const half = (1920 * (1600 / 1200) * f.scale) / 2
      expect(f.scale).toBeGreaterThanOrEqual(1)
      expect(f.x - half).toBeLessThanOrEqual(1)
      expect(f.x + half).toBeGreaterThanOrEqual(1079)
    }
  })

  it('keeps the camera running through fifteen photos in five seconds, on the beat', () => {
    const media = photos(Array.from({ length: 15 }, (_, i) => day[i % day.length]!))
    const { layout, clips } = run(media, { seconds: 5 })
    expect(new Set(clips.map((c) => c.assetId)).size).toBe(15)
    expect(layout.at(-1)!.end).toBe(5 * SEC)
    // Every photo moves, and where a run goes on, it goes on from where the last photo left it.
    const zoom = clips.map((c) => {
      const k = c.transform.scale.keyframes
      return [k[0]!.value, k.at(-1)!.value] as const
    })
    for (const [a, b] of zoom) expect(Math.abs(a - b)).toBeGreaterThan(0.02)
    const joined = zoom.slice(1).filter(([a], i) => Math.abs(a - zoom[i]![1]) < 0.01)
    expect(joined.length).toBeGreaterThan(8)
    // No more than nine cuts can meet the nine beats inside; the others are on half a beat.
    for (const e of layout.slice(1)) {
      const off = Math.abs(e.start / 250_000 - Math.round(e.start / 250_000))
      expect(off * 250_000).toBeLessThan(34_000)
    }
  })

  it('takes a title about the opening off with the opening', () => {
    const media = photos(day)
    const reel = readReel(media)!
    const o = { target: 9 * SEC, style: 'natural' as const, seed: 1 }
    const assets = Object.fromEntries(media.map((a) => [a.id, a]))
    const plan: AutoEditPlan = {
      moments: media.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
      music: { beats: Array.from({ length: 40 }, (_, i) => (i + 1) * 570_000) },
      hookText: { text: 'and then cake', onOpening: true },
      creative: { ...o, ending: false },
    }
    const p = project()
    const told = applyConcept(plan, makeConcept(reel, o)!, reel, assets)!
    // A form sets the title itself (signatures.test.ts).
    delete told.creative!.signature
    assembleAutoEdit(p, told, assets)
    const title = p.tracks.flatMap((t) => t.clips).find((c) => c.type === 'text')!
    expect(Math.abs(title.duration - mainTrackLayout(p)[1]!.start)).toBeLessThan(34_000)
  })

  it('does not open every reel with the same idea, nor with a poor one', () => {
    const reel = readReel(photos(wedding))!
    const o = { target: 15 * SEC, style: 'natural' as const, seed: 1 }
    const all = makeConcepts(reel, o)
    const [best] = all
    const next = makeConcepts(reel, { ...o, recent: [best!.id] })
    // Nothing is lost by it: they are all a tap away.
    expect(next.map((c) => c.id).toSorted()).toEqual(all.map((c) => c.id).toSorted())
    // Never the same twice running, however well it suits.
    expect(next.at(-1)!.id).toBe(best!.id)
    // What they ask for comes first, however often they had it.
    const words = 'tell it in chapters'
    expect(makeConcepts(reel, { ...o, words, recent: ['chapters'] })[0]!.id).toBe('chapters')
  })

  it('brings an idea of the last three reels only after all others that suit', () => {
    const reel = readReel(
      photos(
        wedding.map((r, i) => ({
          ...r,
          shot: (['wide', 'medium', 'close', 'detail'] as const)[i % 4]!,
          palette: [{ hex: ['#d03020', '#2050d0', '#20a040', '#e0b020'][i % 4]!, share: 0.9 }],
          brightness: i % 2 ? 0.9 : 0.2,
          colour: 0.8,
        })),
      ),
    )!
    const o = { target: 15 * SEC, style: 'natural' as const, seed: 1, paper: { torn: 8, cut: 8 } }
    const good = makeConcepts(reel, o).flatMap((c) => (c.fit >= 0.42 ? [c.id] : []))
    expect(good.length).toBeGreaterThan(3)
    const recent = good.slice(0, 3)
    const now = makeConcepts(reel, { ...o, recent }).map((c) => c.id)
    expect(recent).not.toContain(now[0])
    // Then the one from longest ago.
    expect(now.indexOf(good[2]!)).toBe(good.length - 3)
    expect(now.indexOf(good[1]!)).toBe(good.length - 2)
    expect(now.at(-1)).toBe(good[0])
    // Reel after reel they all have their turn.
    const row: ConceptId[] = []
    for (let i = 0; i < 12; i++)
      row.unshift(makeConcepts(reel, { ...o, seed: i, recent: row.slice(0, 3) })[0]!.id)
    expect(row.filter((x, i) => row.slice(i + 1, i + 4).includes(x))).toEqual([])
    expect(new Set(row).size).toBeGreaterThan(3)
  })

  it('travels over a view toward what is in it', () => {
    const side = (x: number) => {
      const media = photos(
        wedding.map((r) => ({ ...r, shot: 'wide', subject: { x, y: 0.4, w: 0.1, h: 0.2 } })),
      )
      return run(media, { idea: 'chapters' }).clips[0]!.transform.x.keyframes
    }
    const [left, right] = [side(0.05), side(0.85)]
    expect(left.at(-1)!.value).toBeGreaterThan(left[0]!.value)
    expect(right.at(-1)!.value).toBeLessThan(right[0]!.value)
  })

  it('opens and ends a quick reel on a picture that is moving, with every idea', () => {
    const dogs = day.map((d): Partial<PictureRead> => ({
      ...d,
      subjects: ['dog'],
      subject: { x: 0.3, y: 0.2, w: 0.3, h: 0.5 },
    }))
    expect(
      makeConcepts(readReel(photos(dogs))!, { target: 5 * SEC, style: 'natural' }).map((c) => c.id),
    ).toContain('match')
    for (const media of [photos(wedding), photos(day), photos(dogs)])
      for (const { id } of makeConcepts(readReel(media)!, { target: 5 * SEC, style: 'natural' })) {
        const { layout, p } = run(media, { idea: id, seconds: 5 })
        const over = p.tracks.flatMap((x) => (x.kind === 'overlay' ? x.clips : []))
        for (const e of [layout[0]!, layout.at(-1)!]) {
          const { x, y, scale } = (e.clip as MediaClip).transform
          const moved = [x, y, scale].some((v) => evaluate(v, 0) !== evaluate(v, e.clip.duration))
          expect([
            id,
            moved || over.some((c) => c.start < e.end && c.start + c.duration > e.start),
          ]).toEqual([id, true])
        }
      }
  })

  it.each([
    [5, 30],
    [8, 30],
    [8, 60],
  ])('no photo that fills the screen stands still for long: %i photos in %i s', (n, seconds) => {
    const hues = ['#c02020', '#20a040', '#2040c0', '#d0a010', '#8020a0']
    const having = (base: (i: number) => Partial<PictureRead>): Asset[] =>
      photos(
        Array.from({ length: n }, (_, i) => ({
          ...base(i),
          subject: { x: 0.3, y: 0.05 + 0.1 * (i % 3), w: 0.3, h: 0.5 },
        })),
      )
    const sets = [
      having((i) => ({ ...day[i], subjects: ['dog'] })),
      having((i) => wedding[i]!),
      having((i) => ({ palette: [{ hex: hues[i % 5]!, share: 0.8 }], colour: 0.9 })),
    ]
    const seen = new Set<ConceptId>()
    const faults: unknown[] = []
    for (const media of sets)
      for (const { id } of makeConcepts(readReel(media)!, {
        target: seconds * SEC,
        style: 'natural',
      })) {
        seen.add(id)
        // (There it is the paper that moves.)
        if (id === 'collage') continue
        const { layout, p } = run(media, { idea: id, seconds })
        const over = p.tracks.flatMap((x) => (x.kind === 'overlay' ? x.clips : []))
        for (const e of layout) {
          const c = e.clip as MediaClip
          const { x, y, scale } = c.transform
          let still = 0
          for (let t = 100_000; t + 100_000 <= c.duration; t += 100_000) {
            const on = e.start + t
            const alive =
              [x, y, scale].some((v) => evaluate(v, t) !== evaluate(v, t + 100_000)) ||
              over.some((o) => o.start <= on && on < o.start + o.duration)
            still = alive ? 0 : still + 100_000
            if (still === 2 * SEC) faults.push([id, 'stands still', e.start])
          }
          // Slow: no more way than a photo gets that is up for two seconds. And no head cut off.
          const way = evaluate(scale, c.duration - 500_000) / evaluate(scale, 500_000)
          if (c.duration > 2.5 * SEC && Math.abs(way - 1) > 0.1) faults.push([id, 'fast', way])
          const { subject } = media.find((a) => a.id === c.assetId)!.read!
          const top = (t: number): number =>
            evaluate(y, t) + (subject!.y - 0.5) * coverSize(1600, 1200).h * evaluate(scale, t)
          if (c.duration > 1.8 * SEC && top(0) >= 0 && top(c.duration * 0.9) < -1)
            faults.push([id, 'head', top(c.duration * 0.9)])
        }
      }
    expect([...seen]).toEqual(expect.arrayContaining(['colours', 'match', 'chapters']))
    expect(faults).toEqual([])
  })

  it('takes nobody out of the picture with the slow move of a long shot', () => {
    // Two people, one at each edge of what the screen shows of a wide photo.
    const box = { x: 0.1, y: 0.39, w: 0.477, h: 0.29 }
    const media = photos(
      Array.from({ length: 8 }, (_, i) => ({
        palette: [{ hex: ['#c02020', '#20a040', '#2040c0', '#d0a010'][i % 4]!, share: 0.8 }],
        colour: 0.9,
        subject: box,
      })),
    ).map((a) => ({
      ...a,
      subject: { ...box, fx: 0.336, fy: 0.5, source: 'face' as const, faces: 2, confidence: 0.9 },
    }))
    const { clips } = run(media, { idea: 'colours', seconds: 30 })
    const { w } = coverSize(1600, 1200)
    const long = clips.slice(0, -1).filter((c) => c.duration > 2 * SEC) as MediaClip[]
    expect(long.length).toBeGreaterThan(3)
    for (const c of long) {
      const { x, scale } = c.transform
      // (Into the next one through its print is another matter: the last beat of it.)
      const during = [0.4 * SEC, 0.75 * c.duration]
      const out = during.map((t) => {
        const [at, s] = [evaluate(x, t), evaluate(scale, t)]
        const left = at + (box.x - 0.5) * w * s
        return Math.max(-left, left + box.w * w * s - 1080)
      })
      // It moves, and they are as much in it as on the photo that stands still.
      expect(out[0]).not.toBe(out[1])
      expect(Math.abs(out[0]! - out[1]!)).toBeLessThan(25)
      expect(Math.max(...during.map((t) => evaluate(scale, t)))).toBeLessThan(1.045)
    }
  })

  it('has everybody at the side in every idea, in a long reel and in a quick one', () => {
    const boxes = [
      { x: 0.09, y: 0.06, w: 0.67, h: 0.43 },
      { x: 0.1, y: 0.39, w: 0.477, h: 0.29 },
      { x: 0.82, y: 0.1, w: 0.18, h: 0.35 },
    ]
    const media = (n: number, of: readonly Partial<PictureRead>[]) =>
      photos(
        Array.from({ length: n }, (_, i) => ({ ...of[i % of.length], subject: boxes[i % 3]! })),
      ).map((a, i) => {
        const b = boxes[i % 3]!
        const at = { fx: b.x + b.w * 0.45, fy: b.y + b.h * 0.4, faces: i % 3 === 2 ? 1 : 3 }
        return { ...a, subject: { ...b, ...at, source: 'face' as const, confidence: 0.9 } }
      })
    const { w, h } = coverSize(1600, 1200)
    const faults: unknown[] = []
    const seen = new Set<ConceptId>()
    for (const [n, seconds, of] of [
      [8, 30, day],
      [14, 10, day],
      [8, 30, wedding],
      [14, 10, wedding],
    ] as const) {
      const all = media(n, of)
      for (const { id } of makeConcepts(readReel(all)!, {
        target: seconds * SEC,
        style: 'natural',
      })) {
        if (id === 'collage') continue
        seen.add(id)
        const { layout, p } = run(all, { idea: id, seconds })
        const dives = p.tracks.flatMap((t) => t.clips).filter((c) => c.name?.endsWith('Inside'))
        for (const e of layout) {
          const c = e.clip as MediaClip
          const b = all.find((a) => a.id === c.assetId)!.subject
          const from = subjectFocus(b)!
          const still = photoMotion({
            move: 'still',
            lockFocus: true,
            duration: SEC,
            width: 1600,
            height: 1200,
            focus: from,
            zoom: 0,
            travel: 0,
            easing: 'linear',
          })
          const over = (s: number, x: number, y: number): number[] =>
            [
              -(x + (b.x - 0.5) * w * s),
              x + (b.x + b.w - 0.5) * w * s - 1080,
              -(y + (b.y - 0.5) * h * s),
            ].map((v) => Math.max(0, v))
          const rest = over(still.scale[0]!.value, still.x[0]!.value, still.y[0]!.value)
          // (The camera going through a print into the next picture is the cut, not the shot.)
          const near = (t: number): boolean =>
            dives.some((d) => Math.abs(d.start + d.duration - t) < 100_000)
          const begin = near(e.start) ? 300_000 : 0
          const end = c.duration - (near(e.end) ? 420_000 : 0)
          for (let t = begin; t <= end; t += 100_000) {
            const { scale, x, y } = c.transform
            const out = over(evaluate(scale, t), evaluate(x, t), evaluate(y, t))
            const worst = Math.max(...out.map((v, k) => v - rest[k]!))
            if (worst > 30) faults.push([id, n, Math.round(worst)])
          }
        }
      }
    }
    expect([...seen]).toEqual(expect.arrayContaining(['chapters', 'daylight', 'pulse']))
    expect(faults).toEqual([])
  })

  it('a quick reel keeps its contrast of moving and standing shots', () => {
    const media = photos(Array.from({ length: 15 }, (_, i) => wedding[i % wedding.length]!))
    const { clips } = run(media, { idea: 'chapters', seconds: 10 })
    const still = clips.filter((c) => {
      const { x, y, scale } = (c as MediaClip).transform
      return [x, y, scale].every((v) => evaluate(v, 0) === evaluate(v, c.duration))
    })
    expect(still.length).toBeGreaterThan(3)
  })

  it('leaves a recording cut into parts to its own story', () => {
    const media = photos(day)
    const reel = readReel(media)!
    const o = { target: 12 * SEC, style: 'natural' as const }
    const twice = [...media, media[0]!].map((a) => ({ assetId: a.id, start: 0, end: SEC }))
    const plan = { moments: twice, creative: { style: o.style, seed: 1 } }
    expect(applyConcept(plan, makeConcept(reel, o)!, reel, {})).toBeUndefined()
  })

  it('says what each idea may be told with', () => {
    const media = photos(day)
    const reel = readReel(media)!
    const o = { target: 12 * SEC, style: 'natural' as const }
    const moments = media.map((a) => ({ assetId: a.id, start: 0, end: SEC }))
    for (const c of makeConcepts(reel, o)) {
      const told = applyConcept({ moments, creative: { style: o.style, seed: 1 } }, c, reel, {})!
      expect(told.creative!.techniques!.length).toBeGreaterThan(1)
      for (const id of told.creative!.techniques!) expect(TECHNIQUES[id]).toBeDefined()
    }
  })
})
