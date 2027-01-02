/** How a templated Auto edit moves the camera, frames footage and lets a style show. */
import { describe, expect, it } from 'vitest'
import {
  adaptSlots,
  assembleAutoEdit,
  coverSize,
  mainTrackLayout,
  sourceSpan,
  validateProject,
  varietyReport,
  type Asset,
  type AutoEditMoment,
  type EditStyleId,
  type Focus,
} from '../src/index.ts'
import { asset, project } from './helpers.ts'

const SEC = 1_000_000
const beats = Array.from({ length: 60 }, (_, i) => (i + 1) * 500_000)
const box = (x: number, w: number): Focus => ({
  x: x + w / 2,
  y: 0.5,
  box: { x, y: 0.3, w, h: 0.4 },
})

const run = (
  media: Asset[],
  style: EditStyleId,
  o: {
    focus?: Record<string, Focus>
    moments?: AutoEditMoment[]
    slots?: number[]
    revealAt?: number
    song?: boolean
  } = {},
) => {
  const p = project()
  const song = asset({ kind: 'audio', duration: 60 * SEC, hasVideo: false })
  const assets = Object.fromEntries([...media, song].map((a) => [a.id, a]))
  const slots = (o.slots ?? media.map(() => 2)).map((s) => ({ duration: s * SEC }))
  const plan = {
    moments: o.moments ?? media.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
    music: { beats, ...(o.song ? { asset: song, in: 0 } : {}) },
    creative: {
      style,
      seed: 1,
      target: slots.reduce((n, s) => n + s.duration, 0),
      template: { slots },
      energy: beats.map((t) => (t < 8 * SEC ? 0.1 : 0.9)),
      effects: { flash: 'fx/flash', shake: 'fx/shake' },
      ...(o.focus ? { focus: o.focus } : {}),
      ...(o.revealAt ? { revealAt: o.revealAt } : {}),
    },
  }
  assembleAutoEdit(p, plan, assets)
  expect(validateProject(p, assets)).toEqual([])
  return { p, plan, assets, clips: mainTrackLayout(p).map((e) => e.clip) }
}

const photos = (n: number) => Array.from({ length: n }, () => asset({ kind: 'image' }))

describe('camera moves in a template', () => {
  it.each([
    [1600, 1200, 'left', 'right'],
    [900, 2200, 'up', 'down'],
  ] as const)('varies the camera across a minute of %i x %i photos', (width, height, a, b) => {
    const media = photos(30).map((photo) => ({ ...photo, width, height }))
    const { p } = run(media, 'natural')
    const { moves } = varietyReport(p)
    expect(moves).toHaveLength(30)
    expect(moves.some((m, i) => m === moves[i + 1] && m === moves[i + 2])).toBe(false)
    expect(moves).toEqual(expect.arrayContaining(['in', 'out', a, b]))
  })

  it('never repeats a push and moves enough to be seen', () => {
    const media = photos(6)
    const focus = Object.fromEntries(media.map((a) => [a.id, box(0.45, 0.1)]))
    const { p, clips } = run(media, 'natural', { focus })
    const moves = varietyReport(p).moves
    expect(new Set(moves).size).toBeGreaterThanOrEqual(3)
    const repeats = moves.filter((m, i) => m === moves[i + 1] && (m === 'in' || m === 'out'))
    expect(repeats).toEqual([])
    const zoom = clips[0]!.transform.scale.keyframes.map((k) => k.value)
    expect(Math.abs(zoom[1]! - zoom[0]!)).toBeGreaterThanOrEqual(0.06)
  })

  it('travels along a subject the canvas cannot hold', () => {
    const media = photos(3)
    const wide = box(0.2, 0.6)
    const { clips } = run(media, 'natural', { focus: { [media[0]!.id]: wide } })
    const { x, scale } = clips[0]!.transform
    const w = coverSize(1920, 1080).w * scale.keyframes[0]!.value
    // Share of the photo at the canvas edges, at the start and at the end of the shot.
    const seen = x.keyframes.map((k) => [0.5 - k.value / w, 0.5 + (1080 - k.value) / w])
    const left = Math.min(...seen.map((s) => s[0]!))
    const right = Math.max(...seen.map((s) => s[1]!))
    // Together they show clearly more of it than one crop could.
    expect(right - left).toBeGreaterThan((1080 / w) * 1.5)
    expect(left).toBeGreaterThanOrEqual(0)
    // The shot ends at the end the focus is on.
    const tail = { ...wide, x: 0.35 }
    const other = run(media, 'natural', { focus: { [media[0]!.id]: tail } }).clips[0]!
    const slid = other.transform.x.keyframes.map((k) => k.value)
    expect(x.keyframes[1]!.value).toBeLessThan(x.keyframes[0]!.value)
    expect(slid[1]!).toBeGreaterThan(slid[0]!)
    expect(right).toBeLessThanOrEqual(1)
  })
})

describe('framing the moment of a video', () => {
  const clip = asset({ width: 1920, height: 1080 })
  const moments = [0, 3, 6].map((s) => ({
    assetId: clip.id,
    start: s * SEC,
    end: (s + 2) * SEC,
    focus: box(s === 3 ? 0.1 : 0.7, 0.1),
  }))

  it('puts each moment’s own subject on the canvas', () => {
    const { clips } = run([clip], 'natural', { moments, slots: [2, 2, 2] })
    const { w } = coverSize(1920, 1080)
    clips.forEach((c, i) => {
      const at = c.transform.x.value + (moments[i]!.focus.x - 0.5) * w * c.transform.scale.value
      expect(at).toBeGreaterThan(200)
      expect(at).toBeLessThan(880)
    })
  })

  it('frames again on a second run, and keeps a creator’s own scale', () => {
    const { p, plan, assets } = run([clip], 'natural', { moments, slots: [2, 2, 2] })
    const flipped = plan.moments.map((m) => ({ ...m, focus: box(0.4, 0.1) }))
    assembleAutoEdit(p, { ...plan, moments: flipped }, assets)
    const again = mainTrackLayout(p)[0]!.clip
    expect(again.transform.x.value).toBeGreaterThan(540)
    again.transform.scale.value = 1.4
    again.transform.x.value = 500
    assembleAutoEdit(p, { ...plan, moments: flipped }, assets)
    const kept = mainTrackLayout(p)[0]!.clip.transform
    expect([kept.scale.value, kept.x.value]).toEqual([1.4, 500])
  })
})

describe('a style still shows in a template', () => {
  const media = () => Array.from({ length: 6 }, () => asset({ width: 1080, height: 1920 }))
  it('hits the reveal once in a lively style and never in a calm one', () => {
    const hits = (style: EditStyleId) =>
      run(media(), style, { revealAt: 4 }).clips.map((c) => c.effects.length)
    expect(hits('energetic')).toEqual([0, 0, 0, 0, 2, 0])
    expect(hits('natural')).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('ramps one shot onto the beat without using more footage', () => {
    const { clips } = run(media(), 'energetic', { revealAt: 4, song: true })
    const ramped = clips.filter((c) => c.speedRamp.length)
    expect(ramped).toHaveLength(1)
    const c = ramped[0]!
    expect(c).toBe(clips[4])
    expect(c.speedRamp[0]!.value).toBeGreaterThan(1.2)
    expect(c.speedRamp.at(-1)!.value).toBeLessThan(0.8)
    const used = sourceSpan(c)
    expect(used).toBeLessThanOrEqual(c.duration)
    expect(used).toBeGreaterThan(c.duration * 0.95)
    // On a beat, once the slow part begins.
    expect(
      (clips.slice(0, 4).reduce((n, x) => n + x.duration, 0) + c.speedRamp[2]!.t) % 500_000,
    ).toBe(0)
    expect(
      run(media(), 'natural', { revealAt: 4, song: true }).clips.some((x) => x.speedRamp.length),
    ).toBe(false)
  })
})

it('fits a rhythm to another number of shots, first and last kept', () => {
  const slots = [1, 2, 3, 4].map((duration) => ({ duration }))
  expect(adaptSlots(slots, 3).map((s) => s.duration)).toEqual([1, 3, 4])
  expect(adaptSlots(slots, 7).map((s) => s.duration)).toEqual([1, 2, 3, 2, 3, 2, 4])
})
