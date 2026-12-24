/**
 * When to ask a source again. Each source says how often its data really changes; right after
 * a change it is left alone, and near the next one it is asked more often. Those questions
 * are conditional requests, so most of them are answered "304, nothing new" without a body.
 * A source that fails is asked ever less often, and one that names a time is not asked before.
 */
import { hashSeed } from '@reelforge/core'
import type { SourceCheck } from './snapshots.ts'
import type { TrendSource } from './types.ts'

const HOUR = 3_600_000
const BACKOFF_MAX = 24 * HOUR
/** Spread of the times, so hosts running this do not all ask at the same minute. */
const JITTER = 0.1

export const cadenceOf = (s: Pick<TrendSource, 'ttlMs' | 'cadence'>) =>
  s.cadence ?? { checkMs: s.ttlMs, quietMs: 0, changesMs: s.ttlMs }

/** Stable for one source and one check, so asking twice gives the same answer. */
const spread = (key: string, at: number): number =>
  1 + JITTER * ((hashSeed(`${key}|${at}`) % 2001) / 1000 - 1)

/** When (ms) to ask again; 0 when it never was. */
export function nextCheck(
  key: string,
  src: Pick<TrendSource, 'ttlMs' | 'cadence'>,
  c: SourceCheck | undefined,
): number {
  if (!c) return 0
  const { checkMs, quietMs } = cadenceOf(src)
  const k = spread(key, c.at)
  if (c.fails > 0) {
    const wait = Math.min(BACKOFF_MAX, Math.min(checkMs, HOUR) * 2 ** (c.fails - 1))
    return Math.max(c.at + wait * k, c.notBefore)
  }
  return Math.max(c.at + checkMs * k, c.changedAt + quietMs * k)
}
