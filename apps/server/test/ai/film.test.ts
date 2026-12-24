import type { FilmRead } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { chooseParts } from '../../src/ai/film/parts.ts'
import { TrackMeter, shiftOf, type Sample, type Track } from '../../src/ai/film/track.ts'
import { buildSegments } from '../../src/ai/llm/segments.ts'

const SEC = 1_000_000
const FPS = 8

/** A recording in steps of a second: each one says what its samples are like. */
const film = (seconds: readonly Partial<Sample & { jolt: number }>[]): Track => ({
  fps: FPS,
  samples: seconds.flatMap(({ jolt = 0, cut = false, ...s }, k) =>
    Array.from({ length: FPS }, (_, i): Sample => ({
      light: 0.5,
      contrast: 0.2,
      sharp: 0.05,
      x: i % 2 ? jolt : 0,
      y: 0,
      action: 0.02,
      ...s,
      t: ((k * FPS + i) * SEC) / FPS,
      cut: cut && i === 0,
    })),
  ),
})
const good = {}
const inBad = (c: ReturnType<typeof chooseParts>, a: number, b: number): boolean =>
  c.parts.some((p) => p.start < b * SEC && p.end > a * SEC)

describe('the stretches of a video', () => {
  it('leaves out an accidental start and end', () => {
    const t = film([
      { jolt: 1.2 },
      { jolt: 1.2 },
      ...Array.from({ length: 6 }, () => good),
      { light: 0.05 },
      { light: 0.05 },
    ])
    const c = chooseParts(t, 10 * SEC, 12)
    expect(c.parts.length).toBeGreaterThan(0)
    expect(inBad(c, 0, 1.8)).toBe(false)
    expect(inBad(c, 8.1, 10)).toBe(false)
    expect(c.bad.length).toBeGreaterThanOrEqual(2)
  })

  it('leaves out a blur and a sweep in the middle', () => {
    const t = film([
      good,
      good,
      good,
      { sharp: 0.02 },
      good,
      good,
      good,
      { x: 1.4 },
      good,
      good,
      good,
    ])
    const c = chooseParts(t, 11 * SEC, 12)
    expect(inBad(c, 3.1, 3.9)).toBe(false)
    expect(inBad(c, 7.3, 7.8)).toBe(false)
    expect(c.parts.length).toBeGreaterThanOrEqual(3)
  })

  it('cuts where little moves, so that a movement is whole', () => {
    const quiet = { action: 0.004 }
    const jump = { action: 0.09 }
    const c = chooseParts(
      film([quiet, quiet, jump, jump, quiet, quiet, jump, jump, quiet, quiet]),
      10 * SEC,
      12,
    )
    const inJump = (t: number) =>
      (t > 2.2 * SEC && t < 3.8 * SEC) || (t > 6.2 * SEC && t < 7.8 * SEC)
    expect(c.parts.length).toBeGreaterThanOrEqual(2)
    for (const p of c.parts) expect(inJump(p.start) || inJump(p.end)).toBe(false)
  })

  it('never runs over a cut of the recording', () => {
    const c = chooseParts(film([good, good, { cut: true }, good, good]), 5 * SEC, 12)
    expect(c.parts.map((p) => p.take)).toEqual([0, 1])
    expect(c.parts[0]!.end).toBeLessThanOrEqual(2 * SEC)
    expect(c.parts[1]!.start).toBeGreaterThanOrEqual(2 * SEC)
  })

  it('keeps to the number asked for, from all over a long recording', () => {
    const c = chooseParts(film(Array.from({ length: 120 }, () => good)), 120 * SEC, 12)
    expect(c.parts).toHaveLength(12)
    expect(c.parts.at(-1)!.start).toBeGreaterThan(80 * SEC)
    expect(c.parts.map((p) => p.start)).toEqual(
      c.parts.map((p) => p.start).toSorted((a, b) => a - b),
    )
  })

  it('finds nothing in a black recording', () => {
    const c = chooseParts(
      film(Array.from({ length: 5 }, () => ({ light: 0, contrast: 0, sharp: 0 }))),
      5 * SEC,
      12,
    )
    expect(c.parts).toEqual([])
  })
})

describe('the camera in a video', () => {
  const [w, h] = [64, 48]
  /** A picture with something in it, moved by `dx`. */
  const frame = (dx: number, scene = 0): Uint8Array =>
    Uint8Array.from({ length: w * h }, (_, i) => {
      const x = (i % w) - dx + scene * 37
      const y = Math.floor(i / w)
      return 128 + 60 * Math.sin(x / (5 + scene * 3)) + 50 * Math.cos((x + y * (1 + scene)) / 11)
    })

  it('follows a movement', () => {
    const line = Float32Array.from(
      { length: 80 },
      (_, i) => 100 + 50 * Math.sin(i / 7) + 20 * Math.sin(i / 3),
    )
    const moved = Float32Array.from(
      { length: 80 },
      (_, i) => 100 + 50 * Math.sin((i - 5) / 7) + 20 * Math.sin((i - 5) / 3),
    )
    expect(shiftOf(line, moved)).toBeCloseTo(5, 0)
    expect(shiftOf(new Float32Array(80).fill(90), new Float32Array(80).fill(90))).toBe(0)
  })

  it('tells a cut from one odd frame', () => {
    const run = (scenes: readonly number[]) => {
      const m = new TrackMeter(w, h, 8)
      scenes.forEach((s, i) => m.push(frame(i * 0.2, s)))
      return m.done().samples.flatMap((s, i) => (s.cut ? [i] : []))
    }
    const same = Array.from({ length: 10 }, () => 0)
    expect(run([...same, ...same.map(() => 2)])).toEqual([10])
    expect(run([...same, 2, ...same])).toEqual([])
  })
})

describe('segments of a video that was looked through', () => {
  const read = { subjects: ['dog'] } as FilmRead['parts'][number]['read']
  const part = (start: number, end: number, score: number, take = 0) => ({
    start: start * SEC,
    end: end * SEC,
    take,
    score,
    read,
  })
  const of = (film: FilmRead, more = {}) =>
    buildSegments([{ assetId: 'v', kind: 'video', start: 0, end: 20 * SEC, film, ...more }])
  const looked: FilmRead = {
    v: 1,
    parts: [part(3, 6, 0.8), part(10, 13, 0.7)],
    bad: [{ start: 0, end: 3 * SEC }],
  }

  it('offers the stretches first and never the bad moments', () => {
    const segs = of(looked)
    const best = segs.toSorted((a, b) => b.score - a.score).slice(0, 2)
    expect(best.map((s) => s.start)).toEqual([3 * SEC, 10 * SEC])
    expect(best[0]!.text).toContain('dog')
    expect(segs.every((s) => s.start >= 3 * SEC)).toBe(true)
    // The rest is there to fill a long reel, for less.
    expect(segs.length).toBeGreaterThan(2)
  })

  it('keeps to the part the creator kept, and to the cuts in it', () => {
    const segs = of(looked, { start: 11 * SEC, end: 13 * SEC, scenes: [11.5 * SEC] })
    const best = segs.reduce((a, b) => (b.score > a.score ? b : a))
    expect([best.start, best.end]).toEqual([11.5 * SEC, 13 * SEC])
  })

  it('works as before where no stretch is left', () => {
    const plain = buildSegments([{ assetId: 'v', kind: 'video', start: 0, end: 2 * SEC }])
    const segs = buildSegments([
      { assetId: 'v', kind: 'video', start: 0, end: 2 * SEC, film: looked },
    ])
    expect(segs).toEqual(plain)
  })
})
