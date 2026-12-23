/** Sharing a recording between its shots, cutting it on the beat, and framing its subject. */
import { describe, expect, it } from 'vitest'
import {
  assembleAutoEdit,
  coverSize,
  focusAt,
  headEnd,
  mainTrackLayout,
  sourceRange,
  validateProject,
  varietyReport,
  type Asset,
  type AutoEditMoment,
  type Focus,
  type MediaClip,
  type Sighting,
} from '../src/index.ts'
import { asset, project } from './helpers.ts'

type VideoClip = Extract<MediaClip, { type: 'video' }>

const SEC = 1_000_000
const focus = (x: number, w: number, more: Partial<Focus> = {}): Focus => ({
  x: x + w / 2,
  y: 0.5,
  box: { x, y: 0.3, w, h: 0.4 },
  ...more,
})

const cut = (
  media: Asset[],
  moments: AutoEditMoment[],
  o: { slots: number[]; beat?: number; sightings?: Sighting[]; target?: number },
) => {
  const p = project()
  const beat = o.beat ?? 0.5
  const beats = Array.from({ length: 200 }, (_, i) => Math.round((i + 1) * beat * SEC))
  const assets = Object.fromEntries(media.map((a) => [a.id, a]))
  const target = Math.round((o.target ?? o.slots.reduce((a, b) => a + b, 0)) * SEC)
  const plan = {
    moments,
    music: { beats },
    creative: {
      style: 'natural' as const,
      seed: 1,
      target,
      template: { slots: o.slots.map((s) => ({ duration: s * SEC })) },
      ...(o.sightings ? { sightings: o.sightings } : {}),
    },
  }
  const again = () => {
    assembleAutoEdit(p, plan, assets)
    expect(validateProject(p, assets)).toEqual([])
    return mainTrackLayout(p).map((e) => e.clip as MediaClip)
  }
  const clips = again()
  return { p, clips, target, again, report: varietyReport(p, { beats }) }
}

/** Neighbouring windows of one recording, as the ranker picks them. */
const windows = (a: Asset, starts: number[], len: number): AutoEditMoment[] =>
  starts.map((s) => ({ assetId: a.id, start: s * SEC, end: (s + len) * SEC }))

const isDisjoint = (clips: MediaClip[]): boolean => {
  const spans = clips
    .map((c) => ({ ...sourceRange(c as VideoClip), id: c.assetId }))
    .toSorted((a, b) => a.start - b.start)
  return spans.every((s, i) =>
    spans.slice(i + 1).every((t) => t.id !== s.id || t.start >= s.end - 1),
  )
}

describe('one recording shared by its shots', () => {
  it('has long and short shots although nearly all of the footage is used', () => {
    const a = asset({ duration: 33 * SEC })
    const starts = [0, 18, 6, 27, 12, 21, 3, 30, 9, 24, 15]
    const { clips, target, report } = cut([a], windows(a, starts, 3), {
      slots: [3, 2, 2, 4.5, 2, 2, 4, 1.5, 3, 2, 4],
    })
    expect(clips).toHaveLength(starts.length)
    expect(clips.reduce((n, c) => n + c.duration, 0)).toBe(target)
    expect(report.lengthVariation).toBeGreaterThan(0.25)
    expect(report.onBeat).toBeGreaterThanOrEqual(0.9)
    expect(isDisjoint(clips)).toBe(true)
    // The windows keep their order in the recording.
    const order = (xs: number[]) => xs.map((_, i) => i).toSorted((i, j) => xs[i]! - xs[j]!)
    expect(order(clips.map((c) => (c.type === 'video' ? c.in : 0)))).toEqual(order(starts))
  })

  it('never reaches over a scene cut for more room', () => {
    const a = asset({ duration: 20 * SEC, scenes: [6 * SEC] })
    const { clips } = cut([a], windows(a, [0, 3, 6, 9], 3), { slots: [5, 1, 1, 5] })
    for (const c of clips) {
      const { start, end } = sourceRange(c as VideoClip)
      expect(start < 6 * SEC && end > 6 * SEC).toBe(false)
    }
    expect(isDisjoint(clips)).toBe(true)
  })
})

describe('cuts on the beat', () => {
  it('uses every beat of a dense photo dump', () => {
    const media = Array.from({ length: 18 }, () => asset({ kind: 'image' }))
    const moments = media.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC }))
    const { clips, report, p } = cut(media, moments, {
      slots: media.map((_, i) => [0.35, 0.2, 0.2, 0.4][i % 4]!),
      beat: 0.57,
      target: 5,
    })
    expect(new Set(clips.map((c) => c.assetId)).size).toBe(18)
    expect(mainTrackLayout(p).at(-1)!.end).toBe(5 * SEC)
    // Eight beats fall inside five seconds, so eight of the seventeen cuts can be on one.
    expect(report.onBeat).toBeCloseTo(8 / 17, 5)
    expect(Math.min(...clips.map((c) => c.duration))).toBeGreaterThanOrEqual(125_000)
  })
})

describe('framing', () => {
  const clip = () => asset({ width: 1920, height: 1080, duration: 60 * SEC })
  const { w } = coverSize(1920, 1080)
  const at = (c: MediaClip, x: number, v = c.transform.x.value): number =>
    v + (x - 0.5) * w * c.transform.scale.value

  it('knows where a subject is between two looks, but not across a cut or long after', () => {
    const looks: Sighting[] = [
      { assetId: 'a', at: 1 * SEC, focus: focus(0.2, 0.1) },
      { assetId: 'a', at: 3 * SEC, focus: focus(0.4, 0.1) },
    ]
    expect(focusAt(looks, 2 * SEC)?.x).toBeCloseTo(0.35)
    expect(focusAt(looks, 2 * SEC, [2.5 * SEC])?.x).toBeCloseTo(0.25)
    expect(focusAt(looks, 9 * SEC)).toBeUndefined()
    expect(focusAt([...looks, { assetId: 'a', at: 5 * SEC }], 5 * SEC)).toBeUndefined()
  })

  it('follows a subject that crosses the picture', () => {
    const a = clip()
    const sightings = [
      { assetId: a.id, at: 0.3 * SEC, focus: focus(0.3, 0.08) },
      { assetId: a.id, at: 2.7 * SEC, focus: focus(0.45, 0.08) },
    ]
    const { clips } = cut([a], windows(a, [0], 3), { slots: [3], sightings })
    const c = clips[0]!
    const [from, to] = c.transform.x.keyframes
    for (const [x, key] of [
      [0.34, from],
      [0.49, to],
    ] as const) {
      expect(at(c, x, key!.value)).toBeGreaterThan(150)
      expect(at(c, x, key!.value)).toBeLessThan(930)
    }
  })

  it('shows the second cut of a take closer, with its subject still whole', () => {
    const a = clip()
    const seen = focus(0.6, 0.1)
    const moments = windows(a, [0, 10, 20], 2)
    const sightings = [0.7, 1.7, 10.7, 11.7, 20.7, 21.7].map((t) => ({
      assetId: a.id,
      at: t * SEC,
      focus: seen,
    }))
    const { clips } = cut([a], moments, { slots: [2, 2, 2], sightings })
    expect(clips.map((c) => c.transform.scale.value > 1)).toEqual([false, true, false])
    for (const c of clips) {
      expect(at(c, 0.6)).toBeGreaterThanOrEqual(0)
      expect(at(c, 0.7)).toBeLessThanOrEqual(1080)
    }
    // Nor does it come closer to somebody only seen in another shot, or only as this one starts.
    for (const n of [2, 3]) {
      const few = cut([a], moments, { slots: [2, 2, 2], sightings: sightings.slice(0, n) }).clips
      expect(few.every((c) => c.transform.scale.value === 1)).toBe(true)
    }
    // Footage without the pixels for it stays wide.
    const small = asset({ width: 1280, height: 720, duration: 60 * SEC })
    const soft = cut([small], windows(small, [0, 10, 20], 2), { slots: [2, 2, 2] }).clips
    expect(soft.every((c) => c.transform.scale.value === 1)).toBe(true)
  })

  /** Five shots of one take of an animal whose face is never found; its head is on the left. */
  const headless = (shots: number, width = 1920) => {
    const a = asset({ width, height: 1080, duration: 60 * SEC })
    const starts = Array.from({ length: shots }, (_, i) => i * 10)
    const sightings: Sighting[] = starts.map((s) => ({
      assetId: a.id,
      at: (s + 0.7) * SEC,
      focus: { ...focus(0.2, 0.6, { cut: true }), x: 0.36 },
    }))
    const o = { slots: starts.map(() => 2), sightings }
    return { a, sightings, ...cut([a], windows(a, starts, 2), o) }
  }

  it('fits one headless shot of a reel at most, never the first or the last', () => {
    for (const shots of [1, 2, 3, 5]) {
      const { p, clips, target } = headless(shots)
      const fitted = clips.flatMap((c, i) => (c.fit === 'contain' ? [i] : []))
      expect(fitted).toHaveLength(shots > 2 ? 1 : 0)
      expect(fitted).not.toContain(0)
      expect(fitted).not.toContain(shots - 1)
      expect(p.settings.backgroundBlur).toBe(shots > 2)
      expect(clips.reduce((n, c) => n + c.duration, 0)).toBe(target)
      for (const c of clips) {
        const width = c.fit === 'contain' ? 1080 * c.transform.scale.value : w
        const x = (share: number) => c.transform.x.value + (share - 0.5) * width
        // The head end is in the picture, and the footage covers the canvas width.
        expect(x(0.2)).toBeGreaterThanOrEqual(0)
        expect(x(0.3)).toBeLessThan(1080)
        expect(x(0)).toBeLessThanOrEqual(0)
        expect(x(1)).toBeGreaterThanOrEqual(1080)
      }
      for (const i of fitted) {
        const high = (1080 * clips[i]!.transform.scale.value * 9) / 16 / 1920
        expect(high).toBeGreaterThan(0.55)
        expect(high).toBeLessThan(0.6)
      }
    }
  })

  it('lets the looks at one take vote on the end the head is at', () => {
    const look = (at: number, x: number, more: Partial<Focus> = { cut: true }): Sighting => ({
      assetId: 'a',
      at: at * SEC,
      focus: { ...focus(0.2, 0.6, more), x },
    })
    const [left, right, middle] = [0.36, 0.64, 0.5]
    expect(headEnd([look(1, left), look(5, right), look(9, left)], 5 * SEC)).toBe(-1)
    expect(headEnd([look(1, left), look(5, right)], 5 * SEC)).toBe(0)
    expect(headEnd([look(1, middle)], SEC)).toBe(0)
    const head = { x: 0.65, y: 0.3, w: 0.1, h: 0.2 }
    expect(headEnd([look(1, middle, { head })], 0)).toBe(1)
    const facing = { ...head, x: 0.48 }
    expect(headEnd([look(1, left), look(5, middle, { head: facing })], 0)).toBe(-1)
    // Another take says nothing about this one.
    expect(headEnd([look(1, left), look(9, right), look(10, right)], 0, [4 * SEC])).toBe(-1)
  })

  it('gives footage without a head less time when there is other footage', () => {
    const a = clip()
    const b = clip()
    const cat = focus(0.2, 0.6, { cut: true })
    const moments = [b, a, b, a, b].map((m, i) => ({
      assetId: m.id,
      start: i * 10 * SEC,
      end: (i * 10 + 4) * SEC,
      ...(m === a ? { focus: cat } : {}),
    }))
    const sightings = [10.7, 30.7].map((t) => ({ assetId: a.id, at: t * SEC, focus: cat }))
    const { clips, target } = cut([a, b], moments, { slots: [2, 2, 2, 2, 2], sightings })
    const time = (id: string) =>
      clips.filter((c) => c.assetId === id).reduce((n, c) => n + c.duration, 0)
    expect(clips).toHaveLength(5)
    expect(time(a.id) / 2).toBeLessThan((time(b.id) / 3) * 0.7)
    expect(time(a.id) + time(b.id)).toBe(target)
  })

  it('resets a fitted framing of its own on a re-run, and keeps one the creator chose', () => {
    // Nearly square footage is hardly enlarged when fitted.
    for (const width of [1920, 1200]) {
      const { a, sightings, again, clips } = headless(3, width)
      const fitted = clips[1]!
      expect(fitted.fit).toBe('contain')
      expect(fitted.transform.scale.value).toBeGreaterThan(1)
      for (const s of sightings) s.focus = focus(0.45, 0.1)
      for (const c of again()) {
        expect(c.fit).toBe('cover')
        expect(c.assetId).toBe(a.id)
      }
    }
    // A fit chosen by hand after a run, at full size or on a close-up.
    for (const scale of [1, 1.2, 1.35, 1.5]) {
      const a = clip()
      const { p, again } = cut([a], windows(a, [0], 2), {
        slots: [2],
        sightings: [{ assetId: a.id, at: 0.7 * SEC, focus: focus(0.6, 0.1) }],
      })
      const c = mainTrackLayout(p)[0]!.clip as MediaClip
      expect(c.motionOrigin?.by).toBe('autoedit')
      c.fit = 'contain'
      c.transform.scale = { value: scale, keyframes: [] }
      c.transform.x = { value: 540, keyframes: [] }
      const kept = again()[0]!
      expect([kept.fit, kept.transform.scale.value]).toEqual(['contain', scale])
    }
  })

  it('leaves a close shot before the face in it turns away', () => {
    const a = clip()
    const b = clip()
    const head = { x: 0.3, y: 0.2, w: 0.12, h: 0.3 }
    const sightings = [
      { assetId: a.id, at: 0.7 * SEC, focus: { ...focus(0.2, 0.6), x: 0.36, head } },
      { assetId: a.id, at: 2.7 * SEC, focus: focus(0.2, 0.6, { cut: true }) },
    ]
    const moments = [...windows(a, [0], 5), ...windows(b, [0], 5)]
    const { clips, target } = cut([a, b], moments, { slots: [4, 4], sightings })
    expect(clips[0]!.duration).toBeLessThanOrEqual(1.7 * SEC)
    expect(clips[0]!.fit).toBe('cover')
    expect(clips.reduce((n, c) => n + c.duration, 0)).toBe(target)
  })
})
