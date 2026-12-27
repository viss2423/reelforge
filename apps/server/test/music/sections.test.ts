/** Chorus / energy section finder on synthetic audio and envelopes. */
import { describe, expect, it } from 'vitest'
import {
  ENVELOPE_RATE,
  EnergyEnvelope,
  findBestSection,
  findBuild,
  GAP_DB,
  VoiceGaps,
  normalizeEnvelope,
  phraseStarts,
  trackEnergy,
} from '../../src/music/sections.ts'
import { rng } from '../ai/helpers.ts'

const SR = 22_050

/** PCM for [seconds, amplitude] blocks: noisy 200 Hz tone + 2 Hz kick, like a mix bus. */
const song = (blocks: ReadonlyArray<readonly [number, number]>, seed = 1): Float32Array => {
  const total = blocks.reduce((s, [d]) => s + d, 0)
  const out = new Float32Array(Math.round(total * SR))
  const rand = rng(seed)
  let i = 0
  for (const [d, amp] of blocks) {
    const n = Math.round(d * SR)
    for (let k = 0; k < n; k++, i++) {
      const t = i / SR
      const kick = Math.exp(-25 * (t % 0.5)) * Math.sin(2 * Math.PI * 55 * t)
      out[i] = amp * (0.5 * Math.sin(2 * Math.PI * 200 * t) + 0.5 * kick + 0.05 * (rand() - 0.5))
    }
  }
  return out
}

const envelopeOf = (pcm: Float32Array): Float32Array => {
  const e = new EnergyEnvelope(SR)
  // Irregular chunks, like the FFmpeg pipe.
  for (let i = 0; i < pcm.length; i += 7919) e.push(pcm.subarray(i, i + 7919))
  return e.finish()
}

const s = (x: number) => Math.round(x * 1_000_000)

describe('EnergyEnvelope', () => {
  it('produces 10 frames/s in dBFS', () => {
    const env = envelopeOf(song([[3, 0.5]]))
    expect(env.length).toBe(3 * ENVELOPE_RATE)
    for (const v of env) expect(v).toBeGreaterThan(-20)
    for (const v of env) expect(v).toBeLessThan(0)
    const quiet = envelopeOf(song([[1, 0.01]]))
    expect(Math.max(...quiet)).toBeLessThan(Math.min(...env) - 20)
  })
})

describe('findBestSection', () => {
  const layout = [
    [12, 0.05], // intro
    [12, 0.7], // chorus 12–24
    [12, 0.2], // verse
    [12, 0.7], // chorus 36–48
    [8, 0.05], // outro
  ] as const
  const env = envelopeOf(song(layout))

  it('starts a 10 s reel on the first chorus', () => {
    const r = findBestSection(env, { length: s(10) })
    expect(r.start).toBeGreaterThanOrEqual(s(11.5))
    expect(r.start).toBeLessThanOrEqual(s(12.5))
    expect(r.end - r.start).toBe(s(10))
  })

  it('a 30 s reel still enters at a chorus rather than the intro', () => {
    const r = findBestSection(env, { length: s(30) })
    expect([s(12), s(36)].some((c) => Math.abs(r.start - c) <= s(0.5))).toBe(true)
  })

  it('snaps to candidate bar starts', () => {
    const bars = Array.from({ length: 28 }, (_, i) => s(i * 2)) // every 2 s
    const r = findBestSection(env, { length: s(8), candidates: bars })
    expect(bars).toContain(r.start)
    expect(r.start).toBe(s(12))
  })

  it('handles edge cases: short tracks, flat audio, silence', () => {
    expect(findBestSection(env, { length: s(120) })).toMatchObject({ start: 0 })
    expect(findBestSection(new Float32Array(0), { length: s(10) })).toEqual({
      start: 0,
      end: 0,
      score: 0,
    })
    const flat = envelopeOf(song([[40, 0.5]]))
    expect(findBestSection(flat, { length: s(10) }).start).toBe(0)
    const silent = new Float32Array(400).fill(-120)
    expect(findBestSection(silent, { length: s(10) }).start).toBe(0)
    expect(Array.from(normalizeEnvelope(silent)).every((v) => v === 0)).toBe(true)
  })

  it('ignores candidates that leave no room for the reel', () => {
    const r = findBestSection(env, { length: s(10), candidates: [s(55), s(70)] })
    // No usable candidate → falls back to the free search.
    expect(Math.abs(r.start - s(12))).toBeLessThanOrEqual(s(0.5))
  })
})

describe('phraseStarts', () => {
  it('finds 4-bar phrases aligned to the section changes and prefers them as starts', () => {
    // 120 BPM: a bar is 2 s, a phrase 8 s. Sections change every 16 s.
    const layout = [
      [16, 0.05],
      [16, 0.25],
      [16, 0.8],
      [16, 0.25],
      [16, 0.8],
    ] as const
    const env = envelopeOf(song(layout, 3))
    const beats = Array.from({ length: 160 }, (_, i) => s(i * 0.5))
    const downbeats = beats.filter((_, i) => i % 4 === 0)
    const phrases = phraseStarts(env, beats, downbeats)
    expect(phrases).toContain(s(16))
    expect(phrases).toContain(s(32))
    expect(phrases).not.toContain(s(2))
    const r = findBestSection(env, { length: s(12), candidates: downbeats, phrases })
    expect(r.start).toBe(s(32))
  })
})

describe('trackEnergy', () => {
  it('rises with loudness and tempo', () => {
    const loud = envelopeOf(song([[20, 0.8]]))
    const soft = envelopeOf(song([[20, 0.05]]))
    expect(trackEnergy(loud, 140)).toBeGreaterThan(trackEnergy(soft, 140))
    expect(trackEnergy(loud, 150)).toBeGreaterThan(trackEnergy(loud, 70))
    expect(trackEnergy(new Float32Array(0), 120)).toBe(0)
    for (const e of [trackEnergy(loud, 300), trackEnergy(soft, 0)]) {
      expect(e).toBeGreaterThanOrEqual(0)
      expect(e).toBeLessThanOrEqual(1)
    }
  })
})

describe('drops', () => {
  it('starts on the drop, not on a build-up that is just as loud, and exactly on its beat', () => {
    // 0-20 s verse, 20-30 s loud riser without bass, 30-45 s drop, 45-60 s verse again.
    const pcm = new Float32Array(60 * SR)
    const rand = rng(3)
    for (let i = 0; i < pcm.length; i++) {
      const t = i / SR
      const bass = Math.sin(2 * Math.PI * 55 * t)
      if (t < 20 || t >= 45) pcm[i] = 0.12 * Math.sin(2 * Math.PI * 300 * t) + 0.05 * bass
      else if (t < 30) pcm[i] = 0.9 * (rand() - 0.5) + 0.3 * Math.sin(2 * Math.PI * 900 * t)
      else pcm[i] = 0.4 * bass + 0.2 * Math.sin(2 * Math.PI * 300 * t)
    }
    const e = new EnergyEnvelope(SR)
    e.push(pcm)
    const env = e.finish()
    // Bars that do not fall on a 100 ms frame.
    const candidates = Array.from({ length: 30 }, (_, i) => 30_030_000 + (i - 15) * 1_935_000)
    const loud = findBestSection(env, { length: s(10), candidates })
    const drop = findBestSection(env, { length: s(10), candidates, low: e.low })
    expect(loud.start).toBeLessThan(s(29))
    expect(drop.start).toBe(30_030_000)
  })
})

describe('findBuild', () => {
  // Bars of 2 s; a quiet part, then a loud one.
  const bars = Array.from({ length: 40 }, (_, i) => s(i * 2))
  const flat = (...blocks: [number, number][]) =>
    Float32Array.from(blocks.flatMap(([sec, db]) => Array<number>(sec * ENVELOPE_RATE).fill(db)))
  const verse: [number, number][] = [
    [2, -60],
    [22, -22],
    [32, -12],
    [2, -60],
  ]

  it.each([5, 10, 15, 30])('puts the rise near the middle of %i s, both on a bar', (length) => {
    const b = findBuild(flat(...verse), { length: s(length), bars })!
    expect(b.rise).toBe(s(24))
    expect(bars).toContain(b.start)
    expect(b.end - b.start).toBe(s(length))
    const at = (b.rise! - b.start) / s(length)
    expect(at).toBeGreaterThanOrEqual(0.4)
    expect(at).toBeLessThanOrEqual(0.6)
  })

  it('starts where the music starts something: with a phrase, not on a weak first beat', () => {
    const at = (opts: { phrases?: number[]; env?: Float32Array }) =>
      findBuild(opts.env ?? flat(...verse), { length: s(10), bars, phrases: opts.phrases ?? [] })!
        .start
    expect(at({ phrases: [s(18)] })).toBe(s(18))
    expect(at({ phrases: [s(20)] })).toBe(s(20))
    // Its first beat at 20 s is swallowed: no start, not even with a phrase.
    const env = flat(...verse)
    env.fill(-28, 200, 202)
    expect(at({ env, phrases: [s(20)] })).toBe(s(18))
  })

  it('finds nothing where nothing clear happens', () => {
    const none = (...blocks: [number, number][]) =>
      expect(findBuild(flat(...blocks), { length: s(10), bars })).toBeUndefined()
    // One level all the way.
    none([4, -60], [50, -12], [10, -60])
    // A step too small to hear as one, though it is all the song has.
    none([30, -14], [30, -12])
    // Loud for a moment only.
    none([4, -60], [20, -22], [3, -12], [23, -22], [10, -60])
    // Silence before it is no opening for a reel.
    none([24, -60], [30, -12])
  })
})

describe('VoiceGaps', () => {
  it('tells a word that runs across a start from one that begins there, whatever the kick does', () => {
    const sung = (from: number, to: number) => (t: number) =>
      t >= from && t < to
        ? 0.2 * Math.sin(2 * Math.PI * 440 * t) + 0.1 * Math.sin(2 * Math.PI * 1320 * t)
        : 0
    const across = sung(1.5, 2.5)
    const begins = sung(4, 5)
    const pcm = Float32Array.from({ length: 6 * SR }, (_, i) => {
      const t = i / SR
      return (
        across(t) + begins(t) + 0.6 * Math.exp(-25 * (t % 0.5)) * Math.sin(2 * Math.PI * 50 * t)
      )
    })
    const gaps = new VoiceGaps(SR, [s(2), s(4)])
    for (let i = 0; i < pcm.length; i += 7919) gaps.push(pcm.subarray(i, i + 7919))
    const [mid, clear] = gaps.finish()
    expect(Math.abs(mid!)).toBeLessThan(GAP_DB)
    expect(clear).toBeGreaterThan(GAP_DB)
  })
})
