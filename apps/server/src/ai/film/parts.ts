/**
 * From a `Track` to the stretches of a video worth showing. The picture decides where they
 * start and end: between two movements, not in one; never in a shake, a blur, a black or
 * covered lens, a sweep to somewhere else, or the first and last instant of a recording, which
 * show the phone being raised and put away.
 */
import type { Us } from '@reelforge/core'
import type { Sample, Track } from './track.ts'

const MS = 1_000
/** Shortest and longest stretch, and the length aimed at. */
const PART_MIN = 1_400 * MS
const PART_MAX = 4_500 * MS
const PART_AIM = 2_800 * MS
/** A good run shorter than this is an accident between two bad ones. */
const RUN_MIN = 900 * MS
/** A bad moment shorter than this is a flash or a bump, not worth a cut. */
const GAP_MIN = 250 * MS
/** A stretch this much below the best of its recording is left out. */
const WORTH = 0.72
/** Left off at both ends of a recording long enough to spare it. */
const RAISE = 350 * MS
const SPARE = 4_000 * MS

export interface Stretch {
  start: Us
  end: Us
  /** Which camera take it is in, from 0. */
  take: number
  score: number
  /** The frame to look at: sharp, in the middle part. */
  at: Us
}

export interface Chosen {
  /** In time order. */
  parts: Stretch[]
  bad: { start: Us; end: Us }[]
}

const clamp = (v: number): number => Math.max(0, Math.min(1, v))
const quantile = (xs: readonly number[], q: number): number =>
  xs.toSorted((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))] ?? 0
const mean = (xs: readonly number[]): number =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0

interface Judged extends Sample {
  /** How unsteadily the camera moves around here. */
  shake: number
  /** Sharpness against what this recording has when it is in focus. */
  crisp: number
  bad: boolean
}

const judge = (t: Track): Judged[] => {
  const s = t.samples
  const usual = quantile(
    s.map((p) => p.sharp),
    0.75,
  )
  const light = quantile(
    s.map((p) => p.light),
    0.6,
  )
  const near = Math.max(1, Math.round(t.fps * 0.3))
  const jolt = s.map((p, i) => {
    const q = s[i - 1]
    return q && !p.cut ? Math.hypot(p.x - q.x, p.y - q.y) : 0
  })
  const over = (xs: readonly number[], i: number): number => {
    let [a, b] = [i, i]
    while (a > 0 && i - a < near && !s[a]!.cut) a--
    while (b < s.length - 1 && b - i < near && !s[b + 1]!.cut) b++
    return mean(xs.slice(a, b + 1))
  }
  const [xs, ys] = [s.map((p) => p.x), s.map((p) => p.y)]
  /** The lens is still finding its focus: the same view is far sharper within a second. */
  const focusing = (i: number): boolean => {
    let sharpest = 0
    for (const way of [-1, 1])
      for (let k = i; s[k] && Math.abs(k - i) <= t.fps; k += way) {
        if (Math.hypot(s[k]!.x, s[k]!.y) > 0.12 || (s[k]!.cut && k !== i)) break
        sharpest = Math.max(sharpest, s[k]!.sharp)
      }
    return s[i]!.sharp < sharpest * 0.75
  }
  return s.map((p, i) => {
    const shake = over(jolt, i)
    const crisp = usual > 0 ? p.sharp / usual : 1
    return {
      ...p,
      shake,
      crisp,
      bad:
        shake > 0.55 ||
        crisp < 0.62 ||
        focusing(i) ||
        // A sweep: steady for a while, and too fast to see anything.
        Math.hypot(over(xs, i), over(ys, i)) > 0.6 ||
        (p.light < 0.04 && p.contrast < 0.04) ||
        (p.light < 0.2 && p.light < light * 0.45),
    }
  })
}

/** Runs of samples for which `is` holds, as index pairs [from, to). */
const runsOf = (n: number, is: (i: number) => boolean): [number, number][] => {
  const out: [number, number][] = []
  for (let i = 0; i < n; i++) {
    if (!is(i)) continue
    const last = out.at(-1)
    if (last && last[1] === i) last[1]++
    else out.push([i, i + 1])
  }
  return out
}

/** How much goes on around each sample: things moving, and the camera on its way. */
const activity = (s: readonly Judged[], fps: number): number[] => {
  const near = Math.max(1, Math.round(fps * 0.25))
  return s.map((_, i) =>
    mean(
      s
        .slice(Math.max(0, i - near), i + near + 1)
        .map((p) => p.action / 0.05 + Math.min(1, Math.hypot(p.x, p.y) / 0.3)),
    ),
  )
}

/** Splits [from, to) where the least goes on, into pieces of a usable length. */
const split = (busy: readonly number[], from: number, to: number, fps: number): number[] => {
  const [lo, hi, aim] = [PART_MIN, PART_MAX, PART_AIM].map((v) => Math.round((v * fps) / 1e6)) as [
    number,
    number,
    number,
  ]
  const n = to - from
  if (n <= hi) return [from, to]
  const usual = Math.max(0.05, mean(busy.slice(from, to)))
  const cost = new Float64Array(n + 1).fill(Infinity)
  const back = new Int32Array(n + 1)
  cost[0] = 0
  for (let e = lo; e <= n; e++) {
    const here = e === n ? 0 : busy[from + e]! / usual
    for (let len = lo; len <= Math.min(hi, e); len++) {
      const c = cost[e - len]! + here + 0.5 * ((len - aim) / aim) ** 2 + 0.05
      if (c < cost[e]!) {
        cost[e] = c
        back[e] = e - len
      }
    }
  }
  const cuts = [to]
  for (let e = n; e > 0; e = back[e]!) cuts.unshift(from + back[e]!)
  return cuts
}

/** The stretches of a recording and its bad moments. Pure. */
export const chooseParts = (track: Track, duration: Us, max: number): Chosen => {
  const s = judge(track)
  if (!s.length) return { parts: [], bad: [] }
  const step = 1e6 / track.fps
  const time = (i: number): Us => Math.min(duration, Math.round(i * step))
  const short = Math.round((GAP_MIN * track.fps) / 1e6)
  // A flash between two good moments is part of the shot.
  for (const [a, b] of runsOf(s.length, (i) => s[i]!.bad))
    if (b - a <= short && a > 0 && b < s.length) for (let i = a; i < b; i++) s[i]!.bad = false
  const bad = runsOf(s.length, (i) => s[i]!.bad)
  const spare = duration >= SPARE ? Math.round((RAISE * track.fps) / 1e6) : 0
  const busy = activity(s, track.fps)
  const lively = quantile(busy, 0.9)

  const takes = [0, ...s.flatMap((p, i) => (p.cut ? [i] : [])), s.length]
  const found: Stretch[] = []
  for (let k = 0; k + 1 < takes.length; k++) {
    const [from, to] = [takes[k]!, takes[k + 1]!]
    const runs = runsOf(
      s.length,
      (i) => i >= from && i < to && !s[i]!.bad && i >= spare && i < s.length - spare,
    )
    for (const [first, last] of runs) {
      // The sample next to a cut or a shake still has some of it.
      const a = first > 0 ? first + 1 : first
      const b = last < s.length ? last - 1 : last
      if (time(b) - time(a) < RUN_MIN) continue
      const cuts = split(busy, a, b, track.fps)
      for (let c = 0; c + 1 < cuts.length; c++) {
        const [x, y] = [cuts[c]!, cuts[c + 1]!]
        const own = s.slice(x, y)
        const goes = busy.slice(x, y)
        const steady =
          1 -
          clamp(
            quantile(
              own.map((p) => p.shake),
              0.8,
            ) / 0.55,
          )
        const crisp = clamp(
          (quantile(
            own.map((p) => p.crisp),
            0.2,
          ) -
            0.6) /
            0.35,
        )
        const lit = 1 - clamp((Math.abs(mean(own.map((p) => p.light)) - 0.48) - 0.12) / 0.4)
        // Going on in itself, and against the rest of this recording.
        const action =
          0.5 * clamp(quantile(goes, 0.8) / 1.6) +
          0.5 * (lively > 0.1 ? clamp(quantile(goes, 0.8) / lively) : 0)
        const inner = own.slice(Math.floor(own.length * 0.2), Math.ceil(own.length * 0.8))
        const look = inner.reduce((p, q) => (q.sharp > p.sharp ? q : p))
        found.push({
          start: time(x),
          end: time(y),
          take: k,
          score: clamp(0.3 * steady + 0.2 * crisp + 0.15 * lit + 0.35 * action),
          at: look.t,
        })
      }
    }
  }
  const best = Math.max(0, ...found.map((p) => p.score))
  return {
    parts: spread(
      found.filter((p) => p.score >= best * WORTH),
      duration,
      max,
    ),
    bad: bad.map(([a, b]) => ({ start: time(a), end: time(b) })),
  }
}

/** The best `max` of them, from all over the recording. */
const spread = (found: readonly Stretch[], duration: Us, max: number): Stretch[] => {
  if (found.length <= max) return [...found]
  const thirds = Math.max(1, Math.floor((max * 2) / 3))
  const keep = new Set<Stretch>()
  for (let k = 0; k < thirds; k++) {
    const own = found.filter(
      (p) => Math.min(thirds - 1, Math.floor((p.start * thirds) / Math.max(1, duration))) === k,
    )
    if (own.length) keep.add(own.reduce((a, b) => (b.score > a.score ? b : a)))
  }
  for (const p of found.toSorted((a, b) => b.score - a.score)) {
    if (keep.size >= max) break
    keep.add(p)
  }
  return found.filter((p) => keep.has(p))
}
