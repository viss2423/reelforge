/**
 * Musical rhythm for Auto edit: a beat grid (beats, bars, phrases, per-beat energy) from the
 * music analysis — or a virtual grid at the style's tempo when there is no music — and a
 * shot plan on it: every cut on a beat, short shots where the music is loud, long holds
 * where it is calm, a hero hold, and an ending that lands on a phrase (else a bar).
 */
import type { Us } from '../schema.ts'
import type { EditStyle } from './editstyle.ts'
import type { Rng } from './seed.ts'

export interface MusicGrid {
  /** Cut points: `times[0]` is 0 (the reel start), the rest are beats on the timeline. */
  times: Us[]
  /** Indices of `times` that start a bar / a phrase. */
  bars: ReadonlySet<number>
  phrases: ReadonlySet<number>
  /** 0..1 energy of the beat starting at each index. */
  energy: number[]
  /** Median beat length. */
  beat: Us
  /** No music: a virtual grid at the style's tempo. */
  synthetic: boolean
}

export interface GridInput {
  /** Beat times on the timeline (µs, any order). */
  beats?: readonly Us[]
  /** Bar starts on the timeline. */
  downbeats?: readonly Us[]
  /** Energy 0..1 per entry of `beats` (same order as given, sorted with them). */
  energy?: readonly number[]
  /** The grid never goes past this (the end of the music). */
  end?: Us
  /** Planned reel length (shapes the virtual energy curve). */
  length: Us
}

const median = (xs: readonly number[]): number => {
  if (!xs.length) return 0
  const s = xs.toSorted((a, b) => a - b)
  return s[Math.floor(s.length / 2)]!
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))

/**
 * Energy per beat from a waveform (`waveform.json`: interleaved int8 [min, max] peaks per
 * `bucketUs` of source): mean peak amplitude over each beat, normalised so the quiet tenth of
 * the track is ~0 and the loud tenth ~1. `beats` are in the same (source) time as the peaks.
 */
export function beatEnergy(
  peaks: ArrayLike<number>,
  bucketUs: number,
  beats: readonly Us[],
): number[] {
  const buckets = Math.floor(peaks.length / 2)
  if (!buckets || bucketUs <= 0 || !beats.length) return beats.map(() => 0.5)
  const gaps = beats.slice(1).map((b, i) => b - beats[i]!)
  const beat = median(gaps) || 500_000
  const raw = beats.map((b, i) => {
    const end = beats[i + 1] ?? b + beat
    const a = Math.max(0, Math.floor(b / bucketUs))
    const z = Math.min(buckets, Math.max(a + 1, Math.ceil(end / bucketUs)))
    let sum = 0
    for (let k = a; k < z; k++) sum += (Math.abs(peaks[2 * k]!) + Math.abs(peaks[2 * k + 1]!)) / 2
    return z > a ? sum / (z - a) : 0
  })
  const sorted = raw.toSorted((x, y) => x - y)
  const lo = sorted[Math.floor(sorted.length * 0.1)] ?? 0
  const hi = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] ?? 1
  const span = hi - lo
  return raw.map((v) => (span > 1e-9 ? clamp01((v - lo) / span) : 0.5))
}

/** A typical reel arc when the music's loudness is unknown: build, peak, settle. */
const virtualEnergy = (t: Us, length: Us): number => {
  const x = length > 0 ? t / length : 0
  if (x < 0.3) return 0.45 + (x / 0.3) * 0.35
  if (x < 0.8) return 0.82
  return 0.6
}

/** Builds the grid the shots are cut on. */
export function musicGrid(
  input: GridInput,
  style: Pick<EditStyle, 'bpm' | 'phraseBars'>,
): MusicGrid {
  const end = input.end ?? Number.POSITIVE_INFINITY
  const pairs = (input.beats ?? [])
    .map((t, i) => ({ t: Math.round(t), e: input.energy?.[i] }))
    .filter((b) => Number.isFinite(b.t) && b.t > 0 && b.t <= end)
    .toSorted((a, b) => a.t - b.t)
  const real = pairs.length >= 8
  let beat = real ? median(pairs.slice(1).map((b, i) => b.t - pairs[i]!.t)) : 0
  if (!real || beat <= 0) beat = Math.round(60_000_000 / style.bpm)

  let times: Us[]
  let energyIn: (number | undefined)[]
  let barIdx: number[]
  if (real) {
    // Drop a beat too close to 0: the first shot needs room.
    const kept = pairs.filter((b) => b.t >= beat * 0.4)
    times = [0, ...kept.map((b) => b.t)]
    energyIn = [kept[0]?.e, ...kept.map((b) => b.e)]
    const downs = (input.downbeats ?? []).filter((d) => d >= 0 && d <= end)
    barIdx = []
    if (downs.length >= 2) {
      for (const d of downs) {
        // Nearest grid point within 80 ms (0 counts: a bar at the very start).
        let best = -1
        for (let i = 0; i < times.length; i++)
          if (
            Math.abs(times[i]! - d) <= 80_000 &&
            (best < 0 || Math.abs(times[i]! - d) < Math.abs(times[best]! - d))
          )
            best = i
        if (best >= 0 && !barIdx.includes(best)) barIdx.push(best)
      }
      barIdx.sort((a, b) => a - b)
    }
    if (barIdx.length < 2) barIdx = times.map((_, i) => i).filter((i) => i % 4 === 0)
  } else {
    const n = Math.ceil(Math.max(input.length * 2, 120_000_000) / beat)
    times = Array.from({ length: n + 1 }, (_, i) => i * beat).filter((t) => t <= end)
    energyIn = []
    barIdx = times.map((_, i) => i).filter((i) => i % 4 === 0)
  }
  // Bars before the first detected one (e.g. 0) count when they fit the bar spacing.
  const bars = new Set(barIdx)
  if (!bars.has(0)) bars.add(0)
  const sortedBars = [...bars].toSorted((a, b) => a - b)
  const first = sortedBars.find((i) => i > 0) ?? 0
  const phrases = new Set<number>([0])
  const pb = Math.max(1, style.phraseBars)
  sortedBars
    .filter((i) => i >= first)
    .forEach((i, k) => {
      if (k % pb === 0) phrases.add(i)
    })

  const measured = energyIn.some((e) => e !== undefined)
  let energy = times.map((t, i) =>
    measured ? clamp01(energyIn[i] ?? 0.5) : virtualEnergy(t, input.length),
  )
  // Smooth over a half bar so one loud snare does not flip the pace.
  if (measured)
    energy = energy.map((_, i) => {
      const w = energy.slice(Math.max(0, i - 1), i + 2)
      return w.reduce((a, b) => a + b, 0) / w.length
    })
  return { times, bars, phrases, energy, beat, synthetic: !real }
}

export interface ShotRequest {
  /** Longest the moment can play (video source left); undefined = free (photo). */
  maxLen?: Us
  /** The strongest image: it gets a longer hold. */
  hero?: boolean
  /** May be split into a punch-in double cut. */
  canPunch?: boolean
  /** The time asked for it is part of the idea, and not only its share. */
  firm?: boolean
  /** One of a run of quick ones, which is meant: it may be cut between the beats. */
  dive?: boolean
}

export interface Shot {
  /** Index into the requests. */
  index: number
  start: Us
  end: Us
  /** Grid indices of the cuts. */
  from: number
  to: number
  /** Mean energy over the shot. */
  energy: number
  hero: boolean
  /** A punch-in cut inside the shot (grid time). */
  split?: Us
}

export interface ShotPlan {
  shots: Shot[]
  end: Us
  /** The ending landed on a phrase / bar boundary. */
  ending: 'phrase' | 'bar' | 'beat'
}

/** Shortest closing shot. */
const CLOSING_MIN: Us = 1_200_000

type Band = 'low' | 'mid' | 'high'
const band = (e: number): Band => (e < 0.4 ? 'low' : e >= 0.68 ? 'high' : 'mid')

const meanEnergy = (g: MusicGrid, a: number, b: number): number => {
  const xs = g.energy.slice(a, Math.max(a + 1, b))
  return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : 0.5
}

/**
 * Plans one shot per request on the grid (in order), stopping when the music runs out.
 * `target` caps the length (±15 %), `minTotal` asks for at least that much when the
 * moments allow it.
 */
export function planShots(
  requests: readonly ShotRequest[],
  g: MusicGrid,
  style: EditStyle,
  rng: Rng,
  opts: { target: Us; minTotal?: Us },
): ShotPlan {
  const T = g.times
  const last = T.length - 1
  const len = (a: number, b: number): Us => T[Math.min(b, last)]! - T[a]!
  const counts: number[] = []
  const used: number[] = []
  const splits = new Map<number, number>()
  let cur = 0
  for (let k = 0; k < requests.length && cur < last; k++) {
    const r = requests[k]!
    const e = meanEnergy(g, cur, cur + 4)
    let j: number
    if (k === 0) {
      // Hook: hold until a bar after hookMin (readable hook text), else the first beat.
      j = cur + 1
      while (j < last && len(cur, j) < style.hookMin) j++
      const bars: number[] = []
      for (let b = j; b <= last && len(cur, b) <= style.hookMax; b++)
        if (g.bars.has(b)) bars.push(b)
      // The first bar that is long enough, or (seeded) the next one for a longer hook.
      if (bars.length) j = bars.length > 1 && rng.chance(0.35) ? bars[1]! : bars[0]!
    } else {
      let n = rng.pick(style.beats[band(e)])
      const max = r.hero ? style.maxShot * 1.5 : style.maxShot
      if (r.hero) n *= 2
      while (n > 1 && n * g.beat > max) n = Math.max(1, Math.round(n / 2))
      while (n * g.beat < style.minShot && n < 32) n *= 2
      j = cur + n
      // Longer shots end on the bar when one is a beat away.
      if (n >= 4 && !g.bars.has(j)) {
        if (g.bars.has(j - 1) && j - 1 > cur + 1) j -= 1
        else if (g.bars.has(j + 1)) j += 1
      }
    }
    if (r.maxLen !== undefined) while (j > cur + 1 && len(cur, j) > r.maxLen) j--
    j = Math.min(j, last)
    if (j <= cur) break
    if (
      k > 0 &&
      r.canPunch &&
      style.punchCut > 0 &&
      j - cur >= 4 &&
      band(e) !== 'low' &&
      rng.chance(band(e) === 'high' ? style.punchCut : style.punchCut / 2)
    )
      splits.set(counts.length, Math.floor((j - cur) / 2))
    counts.push(j - cur)
    used.push(k)
    cur = j
  }
  const pos = (): number[] => {
    const out = [0]
    for (const n of counts) out.push(out.at(-1)! + n)
    return out
  }
  const endIdx = (): number => pos().at(-1)!
  const maxFor = (i: number): Us => {
    const r = requests[used[i]!]!
    const cap = r.hero ? style.maxShot * 1.5 : style.maxShot
    return Math.min(cap, r.maxLen ?? Number.POSITIVE_INFINITY)
  }

  // Too long for the target: halve the longest shots (never the hook), then drop shots.
  const cap = opts.target * 1.15
  for (let guard = 0; guard < 64 && T[Math.min(endIdx(), last)]! > cap; guard++) {
    const p = pos()
    let best = -1
    for (let i = 1; i < counts.length; i++) {
      const half = Math.floor(counts[i]! / 2)
      if (half >= 1 && len(p[i]!, p[i]! + half) >= style.minShot)
        if (best < 0 || counts[i]! > counts[best]!) best = i
    }
    if (best >= 0) {
      counts[best] = Math.floor(counts[best]! / 2)
      splits.delete(best)
    } else if (counts.length > 2) {
      // Keep the hook and the payoff; drop from the middle end.
      const drop = counts.length - 2
      counts.splice(drop, 1)
      used.splice(drop, 1)
      const moved = new Map<number, number>()
      for (const [i, v] of splits) if (i !== drop) moved.set(i > drop ? i - 1 : i, v)
      splits.clear()
      for (const [i, v] of moved) splits.set(i, v)
    } else break
  }

  // Too short (few photos): lengthen the calmest shots, a bar at a time.
  const minTotal = Math.min(opts.minTotal ?? 0, cap)
  for (let guard = 0; guard < 64 && T[Math.min(endIdx(), last)]! < minTotal; guard++) {
    const p = pos()
    let best = -1
    for (let i = 1; i < counts.length; i++) {
      const grow = Math.max(2, Math.min(4, counts[i]!))
      if (p.at(-1)! + grow > last) continue
      if (len(p[i]!, p[i]! + counts[i]! + grow) > maxFor(i)) continue
      if (best < 0 || meanEnergy(g, p[i]!, p[i + 1]!) < meanEnergy(g, p[best]!, p[best + 1]!))
        best = i
    }
    if (best < 0) break
    counts[best]! += Math.max(2, Math.min(4, counts[best]!))
  }

  // Ending: land on a phrase, else a bar, by extending or trimming the last shot.
  let ending: ShotPlan['ending'] = 'beat'
  if (counts.length) {
    const i = counts.length - 1
    const lastStart = pos()[i]!
    // A closing shot that would flicker by holds on (as far as the music / source allow).
    while (
      len(lastStart, lastStart + counts[i]!) < CLOSING_MIN &&
      lastStart + counts[i]! < last &&
      len(lastStart, lastStart + counts[i]! + 1) <= maxFor(i) * 1.25
    )
      counts[i]!++
    const E = lastStart + counts[i]!
    // The closing shot may hold a little longer than usual (photos only: video runs out).
    const photo = requests[used[i]!]!.maxLen === undefined
    const longest = Math.max(len(lastStart, E), maxFor(i) * (photo ? 1.25 : 1))
    // The closing shot holds long enough for an ending line (never a flicker).
    const shortest = Math.min(Math.max(style.minShot, CLOSING_MIN), len(lastStart, E))
    const fits = (to: number): boolean =>
      to > lastStart &&
      to <= last &&
      T[to]! <= Math.max(cap, T[E]!) &&
      len(lastStart, to) >= shortest &&
      len(lastStart, to) <= longest
    for (const [set, name] of [
      [g.phrases, 'phrase'],
      [g.bars, 'bar'],
    ] as const) {
      if (set.has(E)) {
        ending = name
        break
      }
      const options = [...set].filter(fits).toSorted((a, b) => Math.abs(a - E) - Math.abs(b - E))
      const to = options[0]
      // A phrase is worth at most a bar and a half of change; a bar always is.
      if (to !== undefined && (name === 'bar' || Math.abs(to - E) <= 6)) {
        counts[i] = to - lastStart
        ending = name
        if ((splits.get(i) ?? 0) >= counts[i]!) splits.delete(i)
        break
      }
    }
  }

  const p = pos()
  const shots: Shot[] = counts.map((n, i) => {
    const from = p[i]!
    const to = p[i + 1]!
    const s = splits.get(i)
    return {
      index: used[i]!,
      start: T[from]!,
      end: T[to]!,
      from,
      to,
      energy: meanEnergy(g, from, to),
      hero: requests[used[i]!]!.hero ?? false,
      ...(s !== undefined && s > 0 && s < n ? { split: T[from + s]! } : {}),
    }
  })
  return { shots, end: shots.at(-1)?.end ?? 0, ending }
}

/** Shorter shots than this strobe, when there is a choice. */
const MIN_HOLD: Us = 130_000
/** What a cut costs on a beat, half a beat, a quarter, and anywhere else. */
const OFF_BEAT = [0, 0.3, 0.42, 0.75]

/**
 * Improves `cuts` (0 and the start of every later shot) as a whole: as many as possible on a
 * beat, each shot close to its wanted length, no shot longer than its source. A cut snapped
 * on its own can take the only beat its neighbours could have reached. In place; the cuts
 * given are always one of the options, so the result is never worse.
 */
function settleOnBeats(
  cuts: number[],
  requests: readonly ShotRequest[],
  want: readonly number[],
  g: MusicGrid,
  end: Us,
  hold: Us,
): void {
  const n = requests.length
  const onBeat = new Set(g.times)
  // Where the lengths are part of the idea a run of quick ones is meant.
  const run = requests.some((r) => r.firm || r.dive) && want.some((d) => d < g.beat * 0.8)
  if (n < 2 || (!run && cuts.slice(1).every((t) => onBeat.has(t)))) return
  const beats = g.times.filter((t) => t > 0 && t < end)
  const points = new Map<number, number>()
  const add = (t: number, level: number): void => {
    if (!points.has(t)) points.set(t, level)
  }
  for (const t of beats) add(t, 0)
  // Halves and quarters only where shots are that short: a slow cut off the beat is a miss.
  const short = run || end / n < g.beat * 1.2
  if (short)
    for (const [k, level] of [
      [2, 1],
      [4, 2],
    ] as const)
      beats.concat(end).forEach((t, i) => {
        const from = beats[i - 1] ?? 0
        if (t - from > g.beat * 1.6) return
        for (let q = 1; q < k; q++) add(Math.round(from + ((t - from) * q) / k), level)
      })
  let ideal = 0
  const goal = want.map((d) => (ideal += d))
  for (const [i, t] of cuts.entries()) if (i) add(t, 3)
  for (const t of goal.slice(0, -1)) if (t < end) add(Math.round(t), 3)
  const at = [...points.keys()].toSorted((a, b) => a - b)
  const level = at.map((t) => points.get(t)!)
  const fits = (i: number, d: number): boolean => {
    const most = requests[i]!.maxLen ?? Infinity
    return d <= most && d >= Math.min(hold, most, cutLength(i))
  }
  const cutLength = (i: number): number => (cuts[i + 1] ?? end) - cuts[i]!
  const off = (i: number, d: number): number =>
    Math.log(d / Math.max(1, want[i]!)) ** 2 * (requests[i]!.firm ? 4 : 0.6)
  // best[k]: the cheapest way to have cut `i` at point k.
  let best = at.map((t, k) =>
    fits(0, t) ? off(0, t) + OFF_BEAT[level[k]!]! + drift(0, t) : Infinity,
  )
  function drift(i: number, t: number): number {
    return Math.min(4, ((t - goal[i]!) / g.beat) ** 2) * (requests[i + 1]?.hero ? 0.2 : 0.03)
  }
  const from: number[][] = []
  for (let i = 1; i < n - 1; i++) {
    const next = at.map(() => Infinity)
    const back = at.map(() => -1)
    for (let k = i; k < at.length; k++) {
      const here = OFF_BEAT[level[k]!]! + drift(i, at[k]!)
      for (let j = k - 1; j >= 0; j--) {
        const d = at[k]! - at[j]!
        if (d > want[i]! * 5) break
        if (best[j] === Infinity || !fits(i, d)) continue
        const c = best[j]! + off(i, d) + here
        if (c < next[k]!) {
          next[k] = c
          back[k] = j
        }
      }
    }
    from.push(back)
    best = next
  }
  let k = -1
  let least = Infinity
  best.forEach((c, j) => {
    const d = end - at[j]!
    if (c === Infinity || !fits(n - 1, d)) return
    const total = c + off(n - 1, d)
    if (total < least) {
      least = total
      k = j
    }
  })
  if (k < 0) return
  for (let i = n - 1; i >= 1; i--) {
    cuts[i] = at[k]!
    k = from[i - 2]?.[k] ?? -1
  }
}

/**
 * Every request on the reel, however many there are: the time is shared (a little more for
 * the opening and the closing shot) and each cut goes to the nearest beat, or to a half or
 * quarter of one when there are more shots than beats. For when `planShots` would have to
 * leave shots out.
 */
export function planEveryShot(
  requests: readonly ShotRequest[],
  g: MusicGrid,
  target: Us,
  pattern?: { durations: readonly Us[]; min: Us },
): ShotPlan {
  const n = requests.length
  // A template uses the full requested duration even if the beat tracker missed the
  // end of the song. Reserve enough footage for the tail when videos are short.
  const remaining: number[] = []
  const min = pattern?.min ?? 0
  if (pattern) {
    remaining[n] = 0
    for (let i = n - 1; i >= 0; --i)
      remaining[i] = remaining[i + 1]! + (requests[i]!.maxLen ?? Infinity)
  }
  const end = pattern
    ? Math.min(Math.max(target, n * min), remaining[0]!)
    : Math.min(target, g.times.at(-1) ?? target)
  if (!n || end <= 0) return { shots: [], end: 0, ending: 'beat' }
  // The finest grid the shots need, and no finer: cuts stay on the beat when they can.
  const share = end / n
  // Leave enough room for each remaining shot, except where a short source itself
  // limits the hold. This prevents a beat snap from reducing a shot to one frame.
  const reserve: number[] = []
  if (pattern) {
    const hold = Math.max(min, Math.min(300_000, Math.floor(share * 0.5)))
    reserve[n] = 0
    for (let i = n - 1; i >= 0; --i)
      reserve[i] = reserve[i + 1]! + Math.min(hold, requests[i]!.maxLen ?? Infinity)
  }
  // With no measured music, retain the exact proportions of the template.
  let points = pattern && g.synthetic ? [] : g.times.filter((t) => t <= end)
  for (let k = 0; k < 6 && (points.length < n + 1 || g.beat / 2 ** k > share * 0.75); k++)
    points = points.flatMap((t, i) => {
      const next = points[i + 1]
      return next === undefined ? [t] : [t, Math.round((t + next) / 2)]
    })
  // The opening and the closing shot are read longer, as far as the others can spare it.
  const extra = share >= 600_000 ? 0.6 : share >= 300_000 ? 0.35 : 0.15
  const weights =
    pattern?.durations ??
    requests.map((r, i) => (i === 0 || i === n - 1 ? 1 + extra : r.hero ? 1.2 : 1))
  const lengths = weights.map(() => 0)
  // Footage that is shorter than its share gives the rest of it to the others.
  let left = end
  let open = weights.map((_, i) => i)
  for (let guard = 0; guard < n && open.length; guard++) {
    const sum = open.reduce((a, i) => a + weights[i]!, 0)
    const full = open.filter((i) => (requests[i]!.maxLen ?? Infinity) < (left * weights[i]!) / sum)
    if (!full.length) {
      for (const i of open) lengths[i] = (left * weights[i]!) / sum
      break
    }
    for (const i of full) {
      lengths[i] = Math.max(0, requests[i]!.maxLen!)
      left -= lengths[i]!
    }
    open = open.filter((i) => !full.includes(i))
  }
  // A full grid can reserve one subdivision per remaining shot. If analysis
  // stops early, allow the last few shots to follow the unquantized pattern.
  const fullGrid = points.length >= n + 1 && points.at(-1)! >= end
  const cuts = [0]
  let ideal = 0
  let from = 0
  for (let i = 0; i < n - 1; i++) {
    ideal += lengths[i]!
    const prev = cuts.at(-1)!
    const earliest = pattern
      ? Math.max(prev + reserve[i]! - reserve[i + 1]!, end - remaining[i + 1]!)
      : prev
    const latest = Math.min(prev + (requests[i]!.maxLen ?? Infinity), end - (reserve[i + 1] ?? 0))
    let best = -1
    // One point at least is left for each shot that follows.
    const aim = pattern ? Math.max(earliest, Math.min(latest, ideal)) : ideal
    const limit =
      pattern && !fullGrid ? points.length : points.length - (n - 1 - i) + (pattern ? 0 : 1)
    for (let k = from + 1; k < limit && points[k]! < end; k++) {
      if (points[k]! < earliest) continue
      if (points[k]! > latest) break
      // Do not pull a whole montage backwards to a distant beat after the grid ends.
      if (pattern && !fullGrid && points[k]! > aim + g.beat * 0.51) break
      if (pattern && !fullGrid && points[k]! < aim - g.beat * 0.51) continue
      if (best < 0 || Math.abs(points[k]! - aim) < Math.abs(points[best]! - aim)) best = k
      else break
    }
    if (best >= 0) {
      cuts.push(points[best]!)
      from = best
    } else
      cuts.push(
        Math.round(Math.min(latest, Math.max(pattern ? earliest : prev + share / 3, ideal))),
      )
  }
  if (pattern && !g.synthetic) {
    const hold = Math.max(min, Math.min(MIN_HOLD, share * 0.45))
    settleOnBeats(cuts, requests, lengths, g, end, hold)
  }
  const last = requests[n - 1]!.maxLen
  cuts.push(Math.round(Math.min(end, last === undefined ? end : cuts.at(-1)! + last)))
  const index = (t: Us): number => {
    let best = 0
    for (let i = 1; i < g.times.length; i++)
      if (Math.abs(g.times[i]! - t) < Math.abs(g.times[best]! - t)) best = i
    return best
  }
  const shots = requests.map((r, i): Shot => {
    const a = index(cuts[i]!)
    const b = index(cuts[i + 1]!)
    return {
      index: i,
      start: cuts[i]!,
      end: cuts[i + 1]!,
      from: a,
      to: b,
      energy: meanEnergy(g, a, b),
      hero: r.hero ?? false,
    }
  })
  return { shots, end: cuts.at(-1)!, ending: 'beat' }
}
