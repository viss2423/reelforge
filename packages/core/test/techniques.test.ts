import { describe, expect, it } from 'vitest'
import {
  applyTechniques,
  assembleAutoEdit,
  createProject,
  evaluate,
  insertMediaClip,
  mainTrackLayout,
  meetGoal,
  origin,
  Project,
  projectDuration,
  seededRng,
  TECHNIQUES,
  validateProject,
  type Asset,
  type AutoEditPlan,
  type MediaClip,
  type TextClip,
} from '../src/index.ts'
import { clearTechniques } from '../src/reel/layers.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000
const BEAT = 500_000
const beats = Array.from({ length: 400 }, (_, i) => i * BEAT)

/** Portraits, cut out or not, with somebody at slightly different places. */
const photos = (n: number, over: (i: number) => Partial<Asset> = () => ({})): Asset[] =>
  Array.from({ length: n }, (_, i) =>
    asset({
      kind: 'image',
      width: 3024,
      height: 4032,
      subject: {
        x: 0.2 + (i % 3) * 0.12,
        y: 0.34,
        w: 0.36,
        h: 0.6,
        fx: 0.38 + (i % 3) * 0.12,
        fy: 0.42,
        source: 'face',
        faces: 1,
        confidence: 0.9,
      },
      matte: { status: 'ready', model: 'birefnet', version: 1 },
      ...over(i),
    }),
  )

const plan = (
  images: readonly Asset[],
  seconds: number,
  o: { style?: 'natural' | 'energetic'; seed?: number; hook?: string; slots?: number[] } = {},
): AutoEditPlan => ({
  moments: images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
  music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
  ...(o.hook ? { hookText: { text: o.hook, style: {} } } : {}),
  creative: {
    style: o.style ?? 'natural',
    seed: o.seed ?? 1,
    target: seconds * SEC,
    ending: false,
    ...(o.slots ? { template: { slots: o.slots.map((b) => ({ duration: b * BEAT })) } } : {}),
  },
})

const byId = (list: readonly Asset[]): Record<string, Asset> =>
  Object.fromEntries(list.map((a) => [a.id, a]))
const layers = (p: Project): MediaClip[] =>
  p.tracks.flatMap((t) => (t.kind === 'overlay' ? (t.clips as MediaClip[]) : []))

const withoutTechniques = (edit: () => void): void => {
  const all = { ...TECHNIQUES }
  const registry = TECHNIQUES as Record<string, unknown>
  for (const k of Object.keys(all)) delete registry[k]
  edit()
  Object.assign(registry, all)
}

/** An Auto edit without any technique, then only `id`. */
const withOnly = (
  id: string,
  images: readonly Asset[],
  seconds: number,
  o: Parameters<typeof plan>[2] = {},
) => {
  const assets = byId(images)
  const p = createProject({ name: 'reel' })
  withoutTechniques(() => assembleAutoEdit(p, plan(images, seconds, o), assets))
  const before = structuredClone(p)
  const run = p.tracks.flatMap((t) => t.clips).find((c) => c.origin)!.origin!.run
  const used = applyTechniques(p, {
    assets,
    beats,
    beat: BEAT,
    lively: o.style === 'energetic' ? 0.8 : 0,
    origin: origin('autoedit', run),
    rng: seededRng(5),
    only: [id],
  })
  return { p, before, used, assets }
}

const cases: Record<string, () => ReturnType<typeof withOnly>> = {
  'word-behind': () =>
    withOnly('word-behind', photos(5), 9, { hook: 'summer', slots: [5, 3, 3, 3, 4] }),
  'step-in': () => withOnly('step-in', photos(5), 9, { slots: [4, 3, 4, 3, 4] }),
  depth: () => withOnly('depth', photos(5), 9, { slots: [4, 3, 5, 3, 3] }),
  strips: () => withOnly('strips', photos(5), 9, { slots: [4, 4, 4, 3, 3] }),
  prints: () =>
    withOnly(
      'prints',
      photos(8, (i) => (i === 6 ? { subject: undefined } : {})),
      14,
      { slots: [3, 3, 3, 3, 3, 3, 6, 4] },
    ),
  inside: () => withOnly('inside', photos(6), 10, { slots: [4, 4, 3, 3, 3, 3] }),
  match: () => withOnly('match', photos(6), 7, { slots: [3, 2, 2, 2, 2, 3] }),
  whip: () => withOnly('whip', photos(5), 9, { style: 'energetic', slots: [4, 4, 4, 3, 3] }),
  closer: () => withOnly('closer', photos(5), 11, { style: 'energetic', slots: [4, 4, 6, 4, 4] }),
  'poster-title': () => {
    const low = (): Partial<Asset> => ({
      subject: { ...photos(1)[0]!.subject!, y: 0.66, h: 0.3, fy: 0.75 },
    })
    const o = { hook: 'nobody told us about this', slots: [5, 4, 4, 3] }
    return withOnly('poster-title', photos(4, low), 8, o)
  },
}

describe('techniques', () => {
  it('has a test case for every one', () => {
    expect(Object.keys(cases).toSorted()).toEqual(Object.keys(TECHNIQUES).toSorted())
  })

  it.each(Object.keys(cases))('%s: keeps every photo, the length and the rules', (id) => {
    const { p, before, used, assets } = cases[id]!()
    expect(used).toEqual([id])
    expect(p).not.toEqual(before)
    expect(validateProject(p, assets)).toEqual([])
    const ids = (q: Project) => mainTrackLayout(q).map((e) => e.clip.assetId)
    expect(ids(p)).toEqual(ids(before))
    expect(mainTrackLayout(p).at(-1)!.end).toBe(mainTrackLayout(before).at(-1)!.end)
    expect(projectDuration(p)).toBe(projectDuration(before))
    // What it adds is ordinary, silent, marked as ours, and never more than it says.
    const at = (t: number) => layers(p).filter((c) => c.start <= t && t < c.start + c.duration)
    for (let t = 0; t < projectDuration(p); t += 100_000)
      expect(at(t).length).toBeLessThanOrEqual(TECHNIQUES[id]!.layers)
    for (const c of layers(p)) {
      expect(c.origin?.by).toBe('autoedit')
      expect(c.audio.muted).toBe(true)
    }
    // Stored and read back it is the same project.
    expect(Project.parse(JSON.parse(JSON.stringify(p)))).toEqual(p)
    clearTechniques(p)
    expect(layers(p)).toEqual([])
  })

  it.each(['match', 'closer', 'depth', 'step-in', 'word-behind', 'inside'])(
    '%s: never shows an edge of the picture',
    (id) => {
      const { p, assets } = cases[id]!()
      for (const { clip: c } of mainTrackLayout(p)) {
        const a = assets[c.assetId]!
        const k = Math.max(1080 / a.width!, 1920 / a.height!)
        for (let t = 0; t <= c.duration; t += 50_000) {
          const s = evaluate(c.transform.scale, t)
          const [w, h] = [a.width! * k * s, a.height! * k * s]
          const [x, y] = [evaluate(c.transform.x, t), evaluate(c.transform.y, t)]
          expect(x - w / 2).toBeLessThanOrEqual(0.6)
          expect(x + w / 2).toBeGreaterThanOrEqual(1079.4)
          expect(y - h / 2).toBeLessThanOrEqual(0.6)
          expect(y + h / 2).toBeGreaterThanOrEqual(1919.4)
        }
      }
    },
  )

  it('match puts the faces on one spot', () => {
    const { p, assets } = cases.match!()
    const spots = mainTrackLayout(p)
      .slice(1, 4)
      .map(({ clip: c }) => {
        const a = assets[c.assetId]!
        const k = Math.max(1080 / a.width!, 1920 / a.height!) * evaluate(c.transform.scale, 0)
        return evaluate(c.transform.x, 0) + (a.subject!.fx - 0.5) * a.width! * k
      })
    expect(Math.max(...spots) - Math.min(...spots)).toBeLessThan(90)
  })

  it('the subject that steps in stands where the next shot has it', () => {
    const { p } = cases['step-in']!()
    const c = layers(p)[0]!
    const next = mainTrackLayout(p).find((e) => e.start === c.start + c.duration)!.clip
    expect(next.assetId).toBe(c.assetId)
    for (const k of ['x', 'y', 'scale'] as const)
      expect(evaluate(c.transform[k], c.duration)).toBeCloseTo(evaluate(next.transform[k], 0), 1)
  })

  it('the camera goes through the print into the next shot without a jump', () => {
    const { p } = cases.inside!()
    const prints = layers(p)
    // A picture in a picture in a picture.
    expect(prints.length).toBeGreaterThan(1)
    const shots = mainTrackLayout(p)
    for (const c of prints) {
      const i = shots.findIndex((e) => e.start === c.start + c.duration)
      const next = shots[i]!.clip
      const under = shots[i - 1]!.clip
      expect(next.assetId).toBe(c.assetId)
      // The crop is the canvas: at the cut both show the same, and the printed edge has gone.
      const s = evaluate(c.transform.scale, c.duration)
      expect((1080 * s - 1080) / 2).toBeGreaterThanOrEqual(c.border!.width * s)
      expect(evaluate(c.transform.rotation, c.duration)).toBe(0)
      const rest = shots[i]!.clip.transform.scale.keyframes[1]!
      expect(evaluate(next.transform.scale, 0)).toBeGreaterThan(
        evaluate(next.transform.scale, rest.t),
      )
      // The picture around it grows as fast as the print does.
      const grown = (x: MediaClip, from: number) =>
        evaluate(x.transform.scale, x.duration) / evaluate(x.transform.scale, from)
      const dive = 350_000
      expect(grown(under, under.duration - dive)).toBeCloseTo(grown(c, c.duration - dive), 1)
    }
  })

  it('depth does not push somebody at the side out of the picture', () => {
    const pair = (): Partial<Asset> => ({
      width: 1024,
      height: 768,
      subject: {
        ...photos(1)[0]!.subject!,
        x: 0.1,
        y: 0.389,
        w: 0.477,
        h: 0.291,
        fx: 0.336,
        fy: 0.507,
      },
    })
    const o = { slots: [4, 4, 4, 4, 4] }
    expect(withOnly('depth', photos(5), 10, o).used).toEqual(['depth'])
    expect(withOnly('depth', photos(5, pair), 10, o).used).toEqual([])
  })

  it('two steps closer and one spot for all are not for a group as wide as the screen', () => {
    const group = (): Partial<Asset> => ({
      width: 3024,
      height: 4032,
      subject: { ...photos(1)[0]!.subject!, x: 0.1, y: 0.3, w: 0.74, h: 0.3, fx: 0.5, fy: 0.4 },
    })
    const one = (): Partial<Asset> => ({
      ...group(),
      subject: { ...photos(1)[0]!.subject!, x: 0.35, y: 0.3, w: 0.3, h: 0.3, fx: 0.5, fy: 0.4 },
    })
    const o = { slots: [4, 4, 4, 4, 4] }
    expect(withOnly('closer', photos(5, one), 10, o).used).toEqual(['closer'])
    expect(withOnly('closer', photos(5, group), 10, o).used).toEqual([])
  })

  it('the print of the next picture never lies over the face of a large person', () => {
    const large = (i: number): Partial<Asset> => ({
      subject: {
        ...photos(1)[0]!.subject!,
        x: 0.1,
        y: 0.2,
        w: 0.8,
        h: 0.8,
        fx: i % 2 ? 0.3 : 0.7,
        fy: 0.3,
      },
    })
    const { p, assets } = withOnly('inside', photos(6, large), 10, { slots: [4, 4, 3, 3, 3, 3] })
    expect(layers(p).length).toBeGreaterThan(0)
    const shots = mainTrackLayout(p)
    for (const c of layers(p)) {
      const under = shots.find((e) => e.end === c.start + c.duration)!.clip
      const a = assets[under.assetId]!
      const k = Math.max(1080 / a.width!, 1920 / a.height!)
      const x = 540 + (a.subject!.fx - 0.5) * a.width! * k
      const y = 960 + (a.subject!.fy - 0.5) * a.height! * k
      const at = [evaluate(c.transform.x, 400_000), evaluate(c.transform.y, 400_000)] as const
      const inPrint = Math.abs(at[0] - x) < 1080 * 0.18 && Math.abs(at[1] - y) < 1920 * 0.18
      expect(inPrint).toBe(false)
    }
  })

  it('the dive is there for a reel with an idea, and a calm one without stays as it is', () => {
    const images = photos(8)
    const assets = byId(images)
    const dives = (among: string[] | undefined) =>
      Array.from({ length: 12 }, (_, seed) => {
        const p = createProject({ name: 'reel' })
        const pl = plan(images, 12, { seed })
        assembleAutoEdit(
          p,
          { ...pl, creative: { ...pl.creative!, ...(among ? { techniques: among } : {}) } },
          assets,
        )
        expect(validateProject(p, assets)).toEqual([])
        return layers(p).filter((c) => c.name?.endsWith('Inside')).length
      }).filter(Boolean).length
    expect(dives(undefined)).toBe(0)
    expect(dives(['inside'])).toBeGreaterThan(8)
    // Beside another good one both have their turn.
    const beside = dives(['inside', 'depth'])
    expect(beside).toBeGreaterThan(2)
    expect(beside).toBeLessThan(12)
  })

  it('the whip looks where the next subject is', () => {
    const { p, before, assets } = cases.whip!()
    const i = mainTrackLayout(p).findIndex(
      (e, k) => e.clip.transitionIn && !mainTrackLayout(before)[k]!.clip.transitionIn,
    )
    const [a, b] = [mainTrackLayout(before)[i - 1]!.clip, mainTrackLayout(before)[i]!.clip]
    const at = (c: MediaClip, t: number) => {
      const x = assets[c.assetId]!
      const k = Math.max(1080 / x.width!, 1920 / x.height!) * evaluate(c.transform.scale, t)
      return evaluate(c.transform.x, t) + (x.subject!.fx - 0.5) * x.width! * k
    }
    const right = at(b, 0) > at(a, a.duration)
    expect(mainTrackLayout(p)[i]!.clip.transitionIn!.type).toBe(right ? 'whip' : 'whipright')
  })

  it('gives depth to people and animals, not to things one can look through', () => {
    const of = (label: string) => {
      const subject = { ...photos(1)[0]!.subject!, source: 'saliency' as const, labels: [label] }
      return withOnly(
        'depth',
        photos(5, () => ({ subject })),
        9,
        { slots: [4, 3, 5, 3, 3] },
      ).used
    }
    expect(of('dog')).toEqual(['depth'])
    expect(of('umbrella')).toEqual([])
  })

  it('never changes the colours of a photo', () => {
    for (const [id, make] of Object.entries(cases)) {
      const { p } = make()
      const colours = p.tracks
        .flatMap((t) => t.clips)
        .flatMap((c) => (c.type === 'image' ? [{ ...c.adjustments, filter: c.filter }] : []))
      const own = colours[0]
      expect({ id, colours }).toEqual({ id, colours: colours.map(() => own) })
      expect(own).toMatchObject({ saturation: 0, exposure: 0, contrast: 0 })
    }
  })

  it('puts no cut-out where there is no matte', () => {
    for (const id of ['word-behind', 'step-in', 'depth']) {
      const images = photos(6, () => ({ matte: undefined }))
      const { used, p } = withOnly(id, images, 10, { hook: 'summer', slots: [5, 4, 4, 4, 4, 4] })
      expect({ id, used }).toEqual({ id, used: [] })
      expect(layers(p)).toEqual([])
    }
  })
})

describe('techniques in Auto edit', () => {
  const run = (n: number, seconds: number, seed: number, style: 'natural' | 'energetic') => {
    const images = photos(n, (i) => (i % 2 ? { matte: undefined } : {}))
    const assets = byId(images)
    const p = createProject({ name: 'reel' })
    const pl = plan(images, seconds, {
      seed,
      style,
      hook: seed % 2 ? 'summer' : 'the last week of august',
    })
    assembleAutoEdit(p, pl, assets)
    return { p, pl, assets, images }
  }

  it('keeps every photo and the exact length, whatever it picks', () => {
    for (const style of ['natural', 'energetic'] as const)
      for (const [n, seconds] of [
        [15, 5],
        [12, 15],
        [6, 10],
        [3, 6],
        [30, 60],
      ] as const)
        for (let seed = 1; seed <= 6; seed++) {
          const { p, pl, assets, images } = run(n, seconds, seed, style)
          const tag = `${style} ${n} in ${seconds}s, ${seed}`
          expect({ tag, issues: validateProject(p, assets) }).toEqual({ tag, issues: [] })
          const list = mainTrackLayout(p)
          expect(new Set(list.map((e) => e.clip.assetId)).size).toBe(images.length)
          expect(projectDuration(p)).toBe(list.at(-1)!.end)
          // The same shots, as long as without them.
          const plain = createProject({ name: 'plain' })
          withoutTechniques(() => assembleAutoEdit(plain, pl, assets))
          const shots = mainTrackLayout(plain)
          expect(list.map((e) => e.clip.assetId)).toEqual(shots.map((e) => e.clip.assetId))
          expect(list.at(-1)!.end).toBe(shots.at(-1)!.end)
        }
  })

  it('a layer still ends on its cut after the reel is brought to its exact length', () => {
    let seen = 0
    for (const [n, seconds] of [
      [6, 10],
      [8, 13],
      [10, 30],
      [15, 5],
      [12, 7],
    ] as const)
      for (let seed = 1; seed <= 24; seed++) {
        const { p, assets, images } = run(n, seconds, seed, seed % 2 ? 'natural' : 'energetic')
        meetGoal(p, { seconds, atMost: false }, assets)
        const list = mainTrackLayout(p)
        const tag = `${n} in ${seconds}s, ${seed}`
        expect({ tag, end: list.at(-1)!.end }).toEqual({ tag, end: seconds * SEC })
        expect({ tag, end: projectDuration(p) }).toEqual({ tag, end: seconds * SEC })
        expect(new Set(list.map((e) => e.clip.assetId)).size).toBe(images.length)
        expect(validateProject(p, assets)).toEqual([])
        const ends = list.map((e) => e.end)
        for (const c of layers(p).filter((x) => !x.name?.includes('Film strip'))) {
          seen++
          const off = Math.min(...ends.map((e) => Math.abs(e - c.start - c.duration)))
          expect({ tag, name: c.name, off }).toEqual({ tag, name: c.name, off: 0 })
        }
      }
    expect(seen).toBeGreaterThan(20)
  })

  it('15 photos in 5 seconds: all of them, exactly 5 seconds', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { p, images } = run(15, 5, seed, seed % 2 ? 'natural' : 'energetic')
      const list = mainTrackLayout(p)
      expect(new Set(list.map((e) => e.clip.assetId)).size).toBe(images.length)
      expect(list.at(-1)!.end).toBe(5 * SEC)
      expect(projectDuration(p)).toBe(5 * SEC)
    }
  })

  it('a second run replaces what the first one laid on', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const { p, pl, assets } = run(8, 14, seed, 'energetic')
      const once = layers(p).length
      assembleAutoEdit(p, pl, assets)
      expect(layers(p)).toHaveLength(once)
      expect(validateProject(p, assets)).toEqual([])
    }
  })

  it('differs from seed to seed, and leaves some reels plain', () => {
    const looks = new Set<string>()
    for (let seed = 1; seed <= 24; seed++) {
      const { p } = run(8, 14, seed, 'energetic')
      looks.add([...new Set(layers(p).map((c) => c.name))].join())
    }
    expect(looks.size).toBeGreaterThanOrEqual(2)
    expect(looks).toContain('')
  })

  it('leaves the shots under a layer of the creator alone', () => {
    const images = photos(6)
    const assets = byId(images)
    const p = createProject({ name: 'reel' })
    const pl = plan(images, 12, { style: 'energetic' })
    assembleAutoEdit(p, pl, assets)
    clearTechniques(p)
    const lane = p.tracks.find((t) => t.kind === 'overlay')?.id
    const track =
      lane ??
      (p.tracks.push({
        ...structuredClone(p.tracks[1]!),
        id: 't_mine',
        kind: 'overlay',
        clips: [],
      }),
      't_mine')
    const mine = insertMediaClip(p, {
      trackId: track,
      asset: images[0]!,
      at: 0,
      duration: 12 * SEC,
    })
    const was = structuredClone(mine)
    for (let seed = 1; seed <= 8; seed++) {
      pl.creative!.seed = seed
      assembleAutoEdit(p, pl, assets)
      const now = layers(p).find((c) => c.id === mine.id)!
      // Trimmed to the reel, as ever, and nothing of ours at the same time.
      expect(now).toEqual({ ...was, duration: now.duration })
      const others = layers(p).filter((c) => c.id !== mine.id)
      for (const c of others) expect(c.start).toBeGreaterThanOrEqual(now.start + now.duration)
    }
  })

  it('sets the title behind somebody only with their matte, and not over their face', () => {
    const { p } = cases['word-behind']!()
    const t = p.tracks.flatMap((x) => x.clips).find((c): c is TextClip => c.type === 'text')!
    expect(t.behindSubject).toBe(true)
    expect(t.start + t.duration).toBeLessThanOrEqual(mainTrackLayout(p)[0]!.end)
    expect(t.transform.y.value).toBeLessThan(0.42 * 1920)
  })

  it('chooses only among the techniques that serve the idea, and never the weak ones unasked', () => {
    const images = photos(9)
    const assets = byId(images)
    const seen = (among?: readonly string[]) => {
      const used = new Set<string>()
      for (let seed = 1; seed <= 20; seed++) {
        const p = createProject({ name: 'reel' })
        withoutTechniques(() => assembleAutoEdit(p, plan(images, 15), assets))
        const run = { assets, beats, beat: BEAT, lively: 0.8, rng: seededRng(seed), among }
        for (const id of applyTechniques(p, { ...run, origin: origin('autoedit', 'r') }))
          used.add(id)
      }
      return used
    }
    const free = seen()
    for (const id of free) expect([...seen([id])]).toEqual([id])
    expect(free.size).toBeGreaterThan(1)
    expect(free).not.toContain('strips')
    expect(free).not.toContain('step-in')
    expect(seen(['strips', 'step-in']).size).toBe(0)
  })
})
