/**
 * Chorus / "best section" finder (pure; unit-tested on synthetic audio).
 *
 * A reel should open on the hook, not on the intro. Popular music is loudest and densest in
 * its chorus/drop, and a chorus usually *enters* with a jump in energy. So:
 *
 * 1. Loudness envelope: mean-square energy per 100 ms frame → dB (`EnergyEnvelope`, fed the
 *    same PCM stream the beat tracker decodes, so analysis needs one decode).
 * 2. Normalise between the 10th and 95th loudness percentiles (robust to silence and peaks),
 *    smooth over 1 s.
 * 3. Score every candidate start (bar starts when known, so the music enters on a downbeat):
 *    mean energy over the reel-length window, plus the energy of its first 8 s (the hook
 *    must land immediately), plus the energy *rise* into it (a section entrance).
 * 4. Earliest best wins ties (first chorus rather than the last).
 *
 * Loudness alone picks the wrong place in dance music: a build-up (risers, snare rolls) is as
 * loud as the drop after it. What the drop brings back is the bass, so the low band's own
 * envelope counts for half where the analysis has one.
 */

import { musicGrids } from '@reelforge/core'

export const ENVELOPE_RATE = 10 // frames per second

/** Kick and bass. */
const LOW_HZ = 150

/** Streaming loudness envelope (dBFS per 1/ENVELOPE_RATE s frame), whole and below 150 Hz. */
export class EnergyEnvelope {
  readonly #frame: number
  readonly #k: number
  readonly #low: number[] = []
  #lowAcc = 0
  #a = 0
  #b = 0
  readonly #out: number[] = []
  #acc = 0
  #n = 0

  constructor(sampleRate: number) {
    this.#frame = Math.max(1, Math.round(sampleRate / ENVELOPE_RATE))
    this.#k = 1 - Math.exp((-2 * Math.PI * LOW_HZ) / sampleRate)
  }

  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i]!
      this.#acc += v * v
      // Two one-pole low-passes in a row: 12 dB per octave.
      this.#a += this.#k * (v - this.#a)
      this.#b += this.#k * (this.#a - this.#b)
      this.#lowAcc += this.#b * this.#b
      if (++this.#n === this.#frame) this.#flush()
    }
  }

  #flush(): void {
    this.#out.push(10 * Math.log10(this.#acc / this.#n + 1e-12))
    this.#low.push(10 * Math.log10(this.#lowAcc / this.#n + 1e-12))
    this.#acc = 0
    this.#lowAcc = 0
    this.#n = 0
  }

  finish(): Float32Array {
    if (this.#n > this.#frame / 2) this.#flush()
    return Float32Array.from(this.#out)
  }

  /** The low band's envelope (call after `finish`). */
  get low(): Float32Array {
    return Float32Array.from(this.#low)
  }
}

/** Whole and low-band envelope as one 0..1 curve. */
const energyCurve = (env: Float32Array, low: Float32Array | undefined, rate: number) => {
  const x = normalizeEnvelope(env, rate)
  if (low?.length !== env.length) return x
  const y = normalizeEnvelope(low, rate)
  return x.map((v, i) => 0.5 * v + 0.5 * y[i]!)
}

export interface Section {
  /** µs */
  start: number
  /** µs */
  end: number
  score: number
  /** µs: the bar on which the section opens up (`findBuild`). */
  rise?: number
  /** Somebody may be singing across its start: faded in more slowly. */
  soft?: boolean
}

const percentile = (values: Float32Array, p: number): number => {
  if (values.length === 0) return 0
  const sorted = values.toSorted()
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))]!
}

/** Envelope (dB) → 0..1 per frame, smoothed over `smoothFrames`. */
export const normalizeEnvelope = (
  env: Float32Array,
  smoothFrames = ENVELOPE_RATE,
): Float32Array => {
  const lo = percentile(env, 0.1)
  const hi = percentile(env, 0.95)
  const range = hi - lo
  const x = new Float32Array(env.length)
  // Flat loudness (a drone, or silence): no section stands out.
  if (range < 1) return x.fill(lo < -80 ? 0 : 1)
  for (let i = 0; i < env.length; i++) x[i] = Math.min(1, Math.max(0, (env[i]! - lo) / range))
  // Centred moving average.
  const half = Math.floor(smoothFrames / 2)
  const prefix = new Float64Array(x.length + 1)
  for (let i = 0; i < x.length; i++) prefix[i + 1] = prefix[i]! + x[i]!
  const out = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) {
    const a = Math.max(0, i - half)
    const b = Math.min(x.length, i + half + 1)
    out[i] = (prefix[b]! - prefix[a]!) / (b - a)
  }
  return out
}

/**
 * Best start for a `length` µs excerpt. `candidates` (µs, e.g. downbeats) restrict where it
 * may start; without them every 0.5 s is tried. Returns µs times within the track.
 */
export const findBestSection = (
  env: Float32Array,
  opts: {
    length: number
    candidates?: readonly number[]
    /** Phrase starts (µs, a subset of the candidates): a chorus or drop enters on one. */
    phrases?: readonly number[]
    /** Envelope below 150 Hz, same frames as `env`: tells a drop from its build-up. */
    low?: Float32Array | undefined
    rate?: number
  },
): Section => {
  const rate = opts.rate ?? ENVELOPE_RATE
  const n = env.length
  const total = Math.round((n / rate) * 1_000_000)
  const w = Math.max(1, Math.round((opts.length / 1_000_000) * rate))
  if (n === 0 || w >= n) return { start: 0, end: total, score: 0 }

  const x = energyCurve(env, opts.low, rate)
  const prefix = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + x[i]!
  const mean = (a: number, b: number): number => {
    const lo = Math.max(0, a)
    const hi = Math.min(n, b)
    return hi > lo ? (prefix[hi]! - prefix[lo]!) / (hi - lo) : 0
  }
  const hook = Math.min(w, 8 * rate)
  const rise = 4 * rate

  const last = n - w
  // Frames are 100 ms; the music has to enter on the beat itself.
  const exact = new Map<number, number>()
  for (const t of opts.candidates ?? []) {
    const f = Math.round((t / 1_000_000) * rate)
    if (f >= 0 && f <= last && t + opts.length <= total && !exact.has(f)) exact.set(f, t)
  }
  let starts = [...exact.keys()]
  if (starts.length === 0) {
    const step = Math.max(1, Math.round(rate / 2))
    starts = []
    for (let f = 0; f <= last; f += step) starts.push(f)
  }
  starts = [...new Set(starts)].toSorted((a, b) => a - b)

  const phrases = new Set((opts.phrases ?? []).map((t) => Math.round((t / 1_000_000) * rate)))
  let best = { frame: 0, score: -Infinity }
  for (const f of starts) {
    const entrance = f > 0 ? Math.max(0, mean(f, f + rise) - mean(f - rise, f)) : 0
    const score =
      0.5 * mean(f, f + w) +
      0.3 * mean(f, f + hook) +
      0.4 * entrance +
      (phrases.has(f) ? PHRASE_BONUS : 0)
    if (score > best.score + 1e-6) best = { frame: f, score }
  }
  const start = exact.get(best.frame) ?? Math.round((best.frame / rate) * 1_000_000)
  return { start, end: Math.min(total, start + opts.length), score: best.score }
}

const PHRASE_BONUS = 0.05

/** A rise people hear: this much on the 0..1 curve, and in loudness, over two seconds. */
const RISE = 0.25
const RISE_DB = 3
/** After it the music is this strong at least, to the end of the reel. */
const RISE_TO = 0.6
/** The opening is quieter by this much: to be heard as one, and no reel starting in silence. */
const OPENING_DB = [2, 14] as const
/** Where in the reel it may fall, best first: an opening before it, room for the end after it. */
const RISE_AT = [
  [0.4, 0.6],
  [0.3, 0.65],
] as const

const decibel = (a: number, b: number) => 10 * Math.log10((a + 1e-12) / (b + 1e-12))

/**
 * A `length` µs excerpt that builds up to something: it starts on a bar, and near its middle, on
 * another bar, the music gets clearly louder and fuller and stays so. Undefined when the song has
 * no such place, which is better than a doubtful one: the reel's biggest change of picture is put
 * on it.
 */
export const findBuild = (...args: Parameters<typeof findBuilds>): Section | undefined =>
  findBuilds(...args)[0]

/** All such places, best first. */
export const findBuilds = (
  env: Float32Array,
  opts: {
    length: number
    /** Bar starts (µs). */
    bars: readonly number[]
    /** Phrase starts (µs, some of the bars). */
    phrases?: readonly number[]
    low?: Float32Array | undefined
    rate?: number
  },
): Section[] => {
  const rate = opts.rate ?? ENVELOPE_RATE
  const n = env.length
  const w = Math.round((opts.length / 1_000_000) * rate)
  if (w < 4 * rate || w > n) return []
  const sums = (v: ArrayLike<number>) => {
    const out = new Float64Array(n + 1)
    for (let i = 0; i < n; i++) out[i + 1] = out[i]! + v[i]!
    return (a: number, b: number) => (out[b]! - out[a]!) / Math.max(1, b - a)
  }
  const full = sums(energyCurve(env, opts.low, rate))
  const power = sums(Float64Array.from(env, (db) => 10 ** (db / 10)))
  const near = 2 * rate
  const phrases = new Set(opts.phrases)
  const tick = Math.max(1, Math.round(rate / 5))
  const bars = opts.bars.map((t) => {
    const f = Math.round((t / 1_000_000) * rate)
    const inside = f >= near && f + near <= n
    return {
      t,
      f,
      up: inside ? full(f, f + near) - full(f - near, f) : 0,
      db: inside ? decibel(power(f, f + near), power(f - near, f)) : 0,
      /** How much louder its first moment is than the one before (dB). */
      attack: f >= tick && f + tick <= n ? decibel(power(f, f + tick), power(f - tick, f)) : 0,
    }
  })
  // In a very short reel the wider place is on top of its opening or its end.
  const places = opts.length < 7_000_000 ? RISE_AT.slice(0, 1) : RISE_AT
  const found = places.map((): Section[] => [])
  for (const start of bars) {
    // Its first beat is swallowed: no start.
    if (start.attack < WEAK_DB) continue
    const end = start.f + w
    if (end > n) break
    const within = bars.filter((b) => b.f > start.f && b.f < end)
    const rise = within.reduce((a, b) => (b.up > a.up ? b : a), start)
    const at = (rise.f - start.f) / w
    const place = places.findIndex(([from, to]) => at >= from && at <= to)
    if (place < 0 || rise.up < RISE || rise.db < RISE_DB) continue
    const first = full(rise.f, rise.f + near)
    const after = full(rise.f, end)
    const before = full(start.f, rise.f)
    if (after < Math.max(RISE_TO, first - 0.12)) continue
    const quieter = decibel(power(rise.f, end), power(start.f, rise.f))
    // Something has to play before it, and what comes after is more than that all the way.
    if (quieter < OPENING_DB[0] || quieter > OPENING_DB[1] || after - before < 0.8 * RISE) continue
    const score =
      rise.up +
      0.5 * after +
      0.3 * (after - before) +
      // Heard as a start, and not as the middle of something.
      (phrases.has(start.t) ? 0.15 : 0) +
      (phrases.has(rise.t) ? 0.1 : 0) +
      (within.indexOf(rise) % 2 ? 0.05 : 0) +
      0.04 * Math.min(4, start.attack)
    found[place]!.push({ start: start.t, end: start.t + opts.length, rise: rise.t, score })
  }
  return found.flatMap((x) => x.toSorted((a, b) => b.score - a.score))
}

/** The first moment of a start is at most this much weaker than the one before (dB). */
const WEAK_DB = -1

/** How long before and after a start its voice is looked at (s). */
const GAP = 0.15
/** A word that runs across the start is as loud before it as after it; a gap is this much less. */
export const GAP_DB = 3

/**
 * How much louder the band of the voice (200 Hz to 4 kHz) is just after some moments of a song
 * than just before (dB). Not a detector of voices: instruments are in that band as well.
 */
export class VoiceGaps {
  readonly #rate: number
  readonly #at: readonly number[]
  readonly #before: Float64Array
  readonly #after: Float64Array
  readonly #high: number
  readonly #low: number
  readonly #s = new Float64Array(6)
  #i = 0

  constructor(sampleRate: number, at: readonly number[]) {
    this.#rate = sampleRate
    this.#at = at.map((t) => Math.round((t / 1e6) * sampleRate))
    this.#before = new Float64Array(at.length)
    this.#after = new Float64Array(at.length)
    this.#high = 1 - Math.exp((-2 * Math.PI * 200) / sampleRate)
    this.#low = 1 - Math.exp((-2 * Math.PI * 4000) / sampleRate)
  }

  push(samples: Float32Array): void {
    const s = this.#s
    const span = Math.round(GAP * this.#rate)
    const from = Math.min(...this.#at) - span - this.#rate
    const to = Math.max(...this.#at) + span
    for (const x of samples) {
      const i = this.#i++
      if (i < from || i > to) continue
      // Four one-pole high-passes in a row (the kick has to go), then two low-passes.
      let v = x
      for (let k = 0; k < 4; k++) {
        s[k]! += this.#high * (v - s[k]!)
        v -= s[k]!
      }
      for (let k = 4; k < 6; k++) v = s[k]! += this.#low * (v - s[k]!)
      this.#at.forEach((at, k) => {
        if (i >= at - span && i < at) this.#before[k]! += v * v
        else if (i >= at && i < at + span) this.#after[k]! += v * v
      })
    }
  }

  finish(): number[] {
    return this.#at.map(
      (_, k) => 10 * Math.log10((this.#after[k]! + 1e-9) / (this.#before[k]! + 1e-9)),
    )
  }
}

/**
 * Phrase starts of a song (µs): every 4th bar, phase chosen where the loudness rises most
 * (core `musicGrids` on the per-beat energy of the envelope).
 */
export const phraseStarts = (
  env: Float32Array,
  beats: readonly number[],
  downbeats: readonly number[],
  low?: Float32Array,
  rate = ENVELOPE_RATE,
): number[] => {
  if (beats.length < 16 || env.length === 0) return []
  const x = energyCurve(env, low, rate)
  const at = (t: number) => x[Math.min(x.length - 1, Math.max(0, Math.round((t / 1e6) * rate)))]!
  const energy = beats.map((b, i) => {
    const end = beats[i + 1] ?? b + 500_000
    let s = 0
    let n = 0
    for (let t = b; t < end; t += 1e6 / rate) {
      s += at(t)
      n++
    }
    return n ? s / n : at(b)
  })
  return musicGrids(beats, downbeats, { energy }).phrases
}

/**
 * Overall energy 0..1 for ranking: loudness of the busy parts (75th percentile dBFS,
 * -35 → 0, -10 → 1) and tempo (60 → 0, 150 BPM → 1).
 */
export const trackEnergy = (env: Float32Array, bpm: number): number => {
  if (env.length === 0) return 0
  const loud = Math.min(1, Math.max(0, (percentile(env, 0.75) + 35) / 25))
  const tempo = bpm > 0 ? Math.min(1, Math.max(0, (bpm - 60) / 90)) : 0.5
  return Math.round((0.65 * loud + 0.35 * tempo) * 1000) / 1000
}
