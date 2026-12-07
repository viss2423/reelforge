/**
 * Thumbs up/down on Trending Now topics and their reel ideas. A thumbs-down hides the topic
 * (and its idea) until it is cleared; every vote also nudges the affinity of the topic's
 * niches, which personalises the "For you" order and which topics get ideas written ahead. Affinity is bounded (tanh) and
 * decays (votes lose half their weight every 30 days), so one tap never takes over the feed.
 */
import type { Niche } from './types.ts'

export type Vote = 'up' | 'down'

export interface TopicVote {
  /** Normalised topic text (the same key ideas and signals use). */
  topic: string
  vote: Vote
  /** ISO time of the vote. */
  at: string
  /** The topic's niches when it was voted on (it may leave the charts later). */
  niches: Niche[]
}

const DAY = 24 * 3_600_000
/** A vote counts half as much after this long. */
export const VOTE_HALF_LIFE_MS = 30 * DAY
/** Thumbs-up votes this old are forgotten (they count ~1 % by then); thumbs-downs stay. */
const UP_FORGET_MS = 200 * DAY
/** Votes kept (oldest dropped first). */
export const MAX_VOTES = 200
/** A thumbs-down lowers its niches lightly: it is mostly about the topic, not the niche. */
const UP_WEIGHT = 1
const DOWN_WEIGHT = -0.4
/** Summed vote weight → affinity: tanh(sum / SATURATION), so it stays within (-1, 1). */
const SATURATION = 2
/** Ranking factor 1 ± AFFINITY_BOOST × affinity (×0.65 … ×1.35). */
export const AFFINITY_BOOST = 0.35
/** Affinity from which a topic counts as "For you" (a fresh thumbs-up gives ~0.46). */
export const FOR_YOU_AFFINITY = 0.3

/**
 * Votes stamped after `now` (a clock that ran ahead) are moved back to `now`, so they decay
 * from today instead of keeping full weight until real time catches up.
 */
export const clampVotes = (votes: readonly TopicVote[], now: Date): TopicVote[] => {
  const t = now.getTime()
  return votes.map((x) => (Date.parse(x.at) > t ? { ...x, at: now.toISOString() } : x))
}

/** Records (or clears, with 'clear') the owner's vote on a topic; returns the new list. */
export const castVote = (
  votes: readonly TopicVote[],
  v: { topic: string; vote: Vote | 'clear'; niches: readonly Niche[]; now: Date },
): TopicVote[] => {
  const t = v.now.getTime()
  const rest = clampVotes(votes, v.now).filter((x) => x.topic !== v.topic)
  const next =
    v.vote === 'clear'
      ? rest
      : [...rest, { topic: v.topic, vote: v.vote, at: v.now.toISOString(), niches: [...v.niches] }]
  return next
    .filter((x) => x.vote === 'down' || t - Date.parse(x.at) < UP_FORGET_MS)
    .slice(-MAX_VOTES)
}

/** Per-niche affinity in (-1, 1) from the votes, decayed by age (zeros left out). */
export const nicheAffinity = (
  votes: readonly TopicVote[],
  now: Date,
): Partial<Record<Niche, number>> => {
  const sum = new Map<Niche, number>()
  for (const v of votes) {
    const age = Math.max(0, now.getTime() - Date.parse(v.at))
    if (!Number.isFinite(age)) continue
    const w = (v.vote === 'up' ? UP_WEIGHT : DOWN_WEIGHT) * 0.5 ** (age / VOTE_HALF_LIFE_MS)
    for (const n of new Set(v.niches)) sum.set(n, (sum.get(n) ?? 0) + w)
  }
  const out: Partial<Record<Niche, number>> = {}
  for (const [n, s] of sum) {
    const a = Math.round(Math.tanh(s / SATURATION) * 1000) / 1000
    if (a !== 0) out[n] = a
  }
  return out
}

/** A topic's affinity: its best-liked niche, else its least-liked one (0 when unknown). */
export const affinityOf = (
  niches: readonly Niche[] | undefined,
  affinity: Partial<Record<Niche, number>>,
): number => {
  const a = (niches ?? []).map((n) => affinity[n] ?? 0)
  const hi = Math.max(0, ...a)
  return hi > 0 ? hi : Math.min(0, ...a)
}

/** Ranking factor for an affinity. */
export const affinityFactor = (a: number): number => 1 + AFFINITY_BOOST * a

/** Topics the owner hid with thumbs-down. */
export const hiddenTopics = (votes: readonly TopicVote[]): Set<string> =>
  new Set(votes.filter((v) => v.vote === 'down').map((v) => v.topic))
