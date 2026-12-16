/**
 * Musical structure from a beat analysis (pure): the beat / bar / phrase grids edits snap to,
 * the best section of a song for a reel of a given length (its hook, chorus or drop), and a
 * fade-out that starts on a bar line.
 *
 * Pop, EDM and hip-hop are built from 4-bar (or 8-bar) phrases: a chorus or a drop enters on
 * a phrase start, usually with a jump in energy. Starting the music there — and ending the
 * reel on a bar — is what makes an edit sound "produced" instead of cut at random.
 */
import type { Us } from '../schema.ts'

export interface MusicGrids {
  /** Beat times, ascending. */
  beats: Us[]
  /** Bar starts (downbeats when they are usable, else every 4th beat). */
  bars: Us[]
  /** Phrase starts: every `barsPerPhrase`-th bar, phase chosen by the energy rises. */
  phrases: Us[]
  /** Median beat length (0 without beats). */
  beat: Us
  /** Beats per minute from the median beat length (0 without beats). */
  bpm: number
}

const sorted = (xs: readonly Us[]): Us[] =>
  [...new Set(xs)].filter((t) => Number.isFinite(t) && t >= 0).toSorted((a, b) => a - b)

const median = (xs: readonly number[]): number => {
  if (!xs.length) return 0
  const s = xs.toSorted((a, b) => a - b)
  return s[Math.floor(s.length / 2)]!
}

/** Mean of `energy` (one value per beat) over beats in [a, b). */
const meanOver = (beats: readonly Us[], energy: readonly number[], a: Us, b: Us): number => {
  let sum = 0
  let n = 0
  for (let i = 0; i < beats.length; i++) {
    const t = beats[i]!
    if (t < a) continue
    if (t >= b) break
    sum += energy[i] ?? 0.5
    n++
  }
  return n ? sum / n : 0
}

/**
 * Bars from downbeats when they are steady (spacing within 15 % of the median for most bars),
 * else every 4th beat starting at the first beat.
 */
export function barGrid(beats: readonly Us[], downbeats: readonly Us[] = []): Us[] {
  const b = sorted(beats)
  const d = sorted(downbeats)
  if (d.length >= 4) {
    const gaps = d.slice(1).map((t, i) => t - d[i]!)
    const m = median(gaps)
    const steady = gaps.filter((g) => Math.abs(g - m) <= 0.15 * m).length
    if (m > 0 && steady >= 0.75 * gaps.length) return d
  }
  return b.filter((_, i) => i % 4 === 0)
}

/**
 * Beat, bar and phrase grids. `energy` (0..1 per beat, same order as `beats`) picks the phrase
 * phase: the bar offset whose phrase starts carry the largest energy rises. Without energy the
 * first bar starts a phrase.
 */
export function musicGrids(
  beats: readonly Us[],
  downbeats: readonly Us[] = [],
  opts: { energy?: readonly number[]; barsPerPhrase?: number } = {},
): MusicGrids {
  const pairs = beats
    .map((t, i) => ({ t, e: opts.energy?.[i] }))
    .filter((x) => Number.isFinite(x.t) && x.t >= 0)
    .toSorted((a, b) => a.t - b.t)
  const b = pairs.map((x) => x.t)
  const e = pairs.map((x) => x.e ?? 0.5)
  const beat = median(b.slice(1).map((t, i) => t - b[i]!))
  const bars = barGrid(b, downbeats)
  const per = Math.max(1, Math.round(opts.barsPerPhrase ?? 4))
  let phase = 0
  if (opts.energy?.length && bars.length >= per * 2) {
    // Energy of each bar, and its rise over the bar before it.
    const barE = bars.map((t, i) => meanOver(b, e, t, bars[i + 1] ?? t + 4 * (beat || 500_000)))
    let best = -Infinity
    for (let p = 0; p < per; p++) {
      let s = 0
      let n = 0
      for (let i = p; i < bars.length; i += per) {
        if (i > 0) s += barE[i]! - barE[i - 1]!
        n++
      }
      const score = n ? s / n : 0
      if (score > best + 1e-9) {
        best = score
        phase = p
      }
    }
  }
  const phrases = bars.filter((_, i) => i % per === phase)
  return { beats: b, bars, phrases, beat, bpm: beat > 0 ? Math.round(6e9 / beat) / 100 : 0 }
}

export interface MusicSection {
  /** Source time the music should enter at. */
  start: Us
  /** start + length, capped at the song end. */
  end: Us
  score: number
  /** The start is a phrase start (else a bar, else a beat). */
  on: 'phrase' | 'bar' | 'beat' | 'start'
}

export interface SectionInput {
  beats: readonly Us[]
  downbeats?: readonly Us[]
  /** 0..1 per beat (same order as `beats`), e.g. core `beatEnergy` of the waveform. */
  energy: readonly number[]
  /** Reel length to fill (µs). */
  length: Us
  /** Song length (µs); default: one beat after the last beat. */
  duration?: Us
}

const HOOK: Us = 8_000_000
const RISE: Us = 4_000_000

/**
 * The best place for the music to enter for a `length` reel: the window whose energy is
 * highest overall and in its first 8 s (the hook must land immediately), entered with a rise
 * (a chorus or drop arrives with a jump). Starts are phrase starts (a small bonus), else bars;
 * the earliest best wins ties, and a start that leaves less than `length` of song is skipped
 * unless nothing else fits.
 */
export function pickMusicSection(input: SectionInput): MusicSection {
  const g = musicGrids(input.beats, input.downbeats, { energy: input.energy })
  const beat = g.beat || 500_000
  const duration = input.duration ?? (g.beats.at(-1) ?? 0) + beat
  const length = Math.max(1, input.length)
  if (g.beats.length < 8 || duration <= length) {
    return { start: 0, end: Math.min(duration, length), score: 0, on: 'start' }
  }
  const energy = input.beats
    .map((t, i) => ({ t, e: input.energy[i] ?? 0.5 }))
    .toSorted((a, b) => a.t - b.t)
    .map((x) => x.e)
  const mean = (a: Us, b: Us) => meanOver(g.beats, energy, a, b)
  const phrases = new Set(g.phrases)
  const bars = new Set(g.bars)
  const candidates = [0, ...g.bars].filter(
    (t, i, a) => a.indexOf(t) === i && t + length <= duration,
  )
  let best: MusicSection = { start: 0, end: length, score: -Infinity, on: 'start' }
  for (const t of candidates) {
    const entrance = t > 0 ? Math.max(0, mean(t, t + RISE) - mean(Math.max(0, t - RISE), t)) : 0
    const on: MusicSection['on'] = phrases.has(t)
      ? 'phrase'
      : bars.has(t)
        ? 'bar'
        : t === 0
          ? 'start'
          : 'beat'
    const score =
      0.5 * mean(t, t + length) +
      0.3 * mean(t, t + Math.min(length, HOOK)) +
      0.4 * entrance +
      (on === 'phrase' ? 0.05 : 0)
    if (score > best.score + 1e-6) best = { start: t, end: t + length, score, on }
  }
  return { ...best, end: Math.min(duration, best.start + length) }
}

/**
 * Fade-out for music ending at `end` (timeline µs) that starts on the last bar line between
 * 0.6 s and 2.5 s before the end — the fade follows the music's phrasing. Without a bar there,
 * three beats (0.6–1.5 s).
 */
export function musicEndFade(bars: readonly Us[], end: Us, beat: Us = 500_000): Us {
  let pick: Us | undefined
  for (const b of bars) {
    const d = end - b
    if (d >= 600_000 && d <= 2_500_000) pick = d
  }
  return Math.round(pick ?? Math.min(1_500_000, Math.max(600_000, 3 * beat)))
}

/** Repeats a song's beat grid (one preview clip long) across `length` of timeline. */
export const loopBeats = (
  g: { beats: readonly Us[]; downbeats: readonly Us[]; duration: Us },
  length: Us,
): { beats: Us[]; downbeats: Us[] } => {
  const beats: Us[] = []
  const downbeats: Us[] = []
  if (g.duration <= 0) return { beats, downbeats }
  for (let off = 0; off < length; off += g.duration) {
    for (const b of g.beats) if (off + b < length) beats.push(Math.round(off + b))
    for (const b of g.downbeats) if (off + b < length) downbeats.push(Math.round(off + b))
  }
  return { beats, downbeats }
}
