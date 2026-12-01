/**
 * Keeps every platform visible on Trending: blended ranking favours songs that chart on
 * several services (kworb, Apple, Deezer…), which can push a platform's own number one
 * (TikTok's top song, the Instagram roundup's top sound) below the fold. `withPlatforms`
 * takes the top `n` and, for each platform present in the pool but missing from the top,
 * swaps its best item in for the lowest-ranked item that has no platform tag. Order is kept.
 */
import type { Platform } from './types.ts'

export const withPlatforms = <T extends { platforms?: readonly Platform[] | undefined }>(
  pool: readonly T[],
  n: number,
): T[] => {
  const top = pool.slice(0, n)
  const has = (list: readonly T[], p: Platform) => list.some((x) => x.platforms?.includes(p))
  const missing = [...new Set(pool.flatMap((x) => x.platforms ?? []))].filter(
    (p) => !has(top, p),
  )
  // A short pool is shown whole already.
  if (!missing.length || top.length < n) return top
  const chosen = new Set(top)
  for (const p of missing) {
    const best = pool.find((x) => !chosen.has(x) && x.platforms?.includes(p))
    if (!best) continue
    // Replace the lowest-ranked untagged item (never another platform's representative).
    const victim = [...chosen].reverse().find((x) => !x.platforms?.length)
    if (!victim) break
    chosen.delete(victim)
    chosen.add(best)
  }
  return pool.filter((x) => chosen.has(x))
}
