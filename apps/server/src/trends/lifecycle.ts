/**
 * Velocity and lifecycle (pure). Each re-rank compares a scope's signals with their history
 * (hourly ranks in SQLite) and the velocity the sources report themselves (kworb Δstreams and
 * position change, Mastodon daily uses, Pinterest growth):
 *
 * | label   | rule                                                                          |
 * | ------- | ----------------------------------------------------------------------------- |
 * | rising  | rank up ≥ 5 over ~24 h and not falling over the last two snapshots, or a      |
 * |         | source reports ≥ +10 %/day, a climb of ≥ 5 places, or labels it "Rising"     |
 * | new     | first seen < 24 h ago and in fewer than 2 sources                             |
 * | peaking | top 10 of its kind, seen ≥ 24 h, and flat (rank moved ≤ 2)                    |
 * | fading  | rank down ≥ 5 over ~24 h, or worse in each of the last 3 snapshots, or a      |
 * |         | source reports ≤ −10 %/day or labels it fading; also every item that left the |
 * |         | charts (decaying)                                                             |
 * | steady  | everything else                                                               |
 *
 * Score = weight × lifecycle bonus × confirmation (≥ 2 sources). Items that left every source
 * decay with a half-life per kind (topics 2 days, sounds 10, formats/looks 8) and drop out
 * below a floor, so the feed moves on without flickering.
 */
import type { HistoryPoint, SeenRow } from './snapshots.ts'
import type { Lifecycle, SignalKind, TrendSignal } from './types.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR

export const HALF_LIFE_MS: Record<SignalKind, number> = {
  topic: 2 * DAY,
  hashtag: 2 * DAY,
  sound: 10 * DAY,
  format: 8 * DAY,
  aesthetic: 8 * DAY,
  caption: 8 * DAY,
}

/** Below this decayed weight an item that left the charts is dropped. */
export const DECAY_FLOOR = 0.05

const BONUS: Record<Lifecycle, number> = {
  rising: 1.35,
  new: 1.15,
  peaking: 1.05,
  steady: 1,
  fading: 0.7,
}

export interface Life {
  lifecycle: Lifecycle
  /** -1..1: how fast it is moving (positive = up). */
  velocity: number
  /** Places gained over ~24 h within its kind (negative = lost). */
  rankDelta?: number
  /** First seen in this scope (ISO). */
  firstSeen: string
}

export type LiveSignal = TrendSignal &
  Life & { /** No source reports it any more. */ decaying?: boolean }

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x))

/**
 * Label of one signal. `points` are its earlier history points (ascending, current excluded);
 * `rank` is its current rank within its kind.
 */
export const lifecycleOf = (
  s: Pick<TrendSignal, 'sources' | 'growth' | 'climb' | 'stage'>,
  rank: number,
  points: readonly HistoryPoint[],
  firstSeen: number,
  now: number,
): Omit<Life, 'firstSeen'> => {
  const ref = [...points].reverse().find((p) => p.at <= now - 20 * HOUR) ?? points[0]
  const rankDelta = ref ? ref.rank - rank : undefined
  const last = points.slice(-3).map((p) => p.rank)
  const recentUp =
    last.length >= 2
      ? last.at(-2)! >= last.at(-1)! && last.at(-1)! >= rank
      : rankDelta !== undefined
  const fallingStreak =
    last.length >= 3 && last[0]! < last[1]! && last[1]! < last[2]! && last[2]! < rank
  const growth = s.growth ?? 0
  const climb = s.climb ?? 0
  const velocity = clamp((rankDelta ?? 0) / 20 + growth * 2 + climb / 20, -1, 1)
  const out = (lifecycle: Lifecycle) => ({
    lifecycle,
    velocity: Math.round(velocity * 100) / 100,
    ...(rankDelta !== undefined ? { rankDelta } : {}),
  })
  if (((rankDelta ?? 0) >= 5 && recentUp) || growth >= 0.1 || climb >= 5 || s.stage === 'rising')
    return out('rising')
  if (now - firstSeen < DAY && s.sources.length < 2) return out('new')
  if ((rankDelta ?? 0) <= -5 || fallingStreak || growth <= -0.1 || s.stage === 'fading')
    return out('fading')
  if (rank <= 10 && now - firstSeen >= DAY && Math.abs(rankDelta ?? 0) <= 2) return out('peaking')
  return out('steady')
}

/**
 * Applies lifecycle labels, velocity and the score adjustments to a scope's fresh signals,
 * and carries recently seen signals that left every source with a decayed weight.
 */
export const applyLifecycle = (
  signals: readonly TrendSignal[],
  history: ReadonlyMap<string, readonly HistoryPoint[]>,
  seen: ReadonlyMap<string, SeenRow>,
  now: number,
  /** `kind:text` keys the reel filter dropped this run: never carried, even if recently seen. */
  blocked: ReadonlySet<string> = new Set(),
): LiveSignal[] => {
  const ranks = new Map<SignalKind, number>()
  const present = new Set<string>()
  const out: LiveSignal[] = signals.map((s) => {
    const rank = (ranks.get(s.kind) ?? 0) + 1
    ranks.set(s.kind, rank)
    const key = `${s.kind}:${s.text}`
    present.add(key)
    const firstSeen = Math.min(seen.get(key)?.firstSeen ?? now, history.get(key)?.[0]?.at ?? now)
    const life = lifecycleOf(s, rank, history.get(key) ?? [], firstSeen, now)
    const confirm = s.sources.filter((x) => x !== 'calendar').length >= 2 ? 1.15 : 1
    return {
      ...s,
      ...life,
      firstSeen: new Date(firstSeen).toISOString(),
      weight: Math.round(s.weight * BONUS[life.lifecycle] * confirm * 1000) / 1000,
    }
  })
  for (const [key, row] of seen) {
    if (present.has(key) || row.kind === 'caption' || blocked.has(key)) continue
    const decayed = row.lastWeight * 0.5 ** ((now - row.lastSeen) / HALF_LIFE_MS[row.kind])
    if (decayed < DECAY_FLOOR) continue
    out.push({
      ...row.signal,
      weight: Math.round(decayed * BONUS.fading * 1000) / 1000,
      lifecycle: 'fading',
      velocity: -0.5,
      firstSeen: new Date(row.firstSeen).toISOString(),
      decaying: true,
    })
  }
  // Re-normalise per kind so the top item of each kind is 1 again.
  const max = new Map<SignalKind, number>()
  for (const s of out) max.set(s.kind, Math.max(max.get(s.kind) ?? 0, s.weight))
  for (const s of out) s.weight = Math.round((s.weight / (max.get(s.kind) || 1)) * 1000) / 1000
  return out.sort(
    (x, y) => y.weight - x.weight || x.kind.localeCompare(y.kind) || x.text.localeCompare(y.text),
  )
}
