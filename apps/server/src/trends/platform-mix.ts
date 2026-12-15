/**
 * Keeps every platform visible on Trending: blended ranking favours songs that chart on
 * several services (kworb, Apple, Deezer…), which can push a platform's own number one
 * (TikTok's top song, the Instagram roundup's top sound) below the fold. `withPlatforms`
 * takes the top `n` and, for each platform present in the pool but missing from the top,
 * swaps its best item in for the lowest-ranked item that has no platform tag. Order is kept.
 */
import type { Platform } from './types.ts'

/** Songs that come back every December and fill the charts without being a trend. */
const SEASONAL_SONG =
  /\b(christmas|xmas|santa|jingle|rudolph|snowman|mistletoe|sleigh|noel|let it snow|winter wonderland|holly jolly|feliz navidad|little saint nick|it'?s beginning to look|most wonderful time|driving home for|fairytale of new york|underneath the tree|frosty the|silent night|drummer boy)\b/i
/** How many of those the list keeps. */
const SEASONAL_MAX = 8

/**
 * The order creators want: what Instagram and TikTok use now, then what the charts play, and
 * last a few of the Christmas songs, those on the reel platforms first. The order inside
 * each group is kept.
 */
export const reelFirst = <T extends { text: string; platforms?: readonly Platform[] | undefined }>(
  pool: readonly T[],
): T[] => {
  const onReels = (x: T) => x.platforms?.some((p) => p === 'instagram' || p === 'tiktok') ?? false
  const reelsThenCharts = (list: readonly T[]) => [
    ...list.filter(onReels),
    ...list.filter((x) => !onReels(x)),
  ]
  return [
    ...reelsThenCharts(pool.filter((x) => !SEASONAL_SONG.test(x.text))),
    ...reelsThenCharts(pool.filter((x) => SEASONAL_SONG.test(x.text))).slice(0, SEASONAL_MAX),
  ]
}

export const withPlatforms = <T extends { platforms?: readonly Platform[] | undefined }>(
  pool: readonly T[],
  n: number,
): T[] => {
  const top = pool.slice(0, n)
  const has = (list: readonly T[], p: Platform) => list.some((x) => x.platforms?.includes(p))
  const missing = [...new Set(pool.flatMap((x) => x.platforms ?? []))].filter((p) => !has(top, p))
  // A short pool is shown whole already.
  if (!missing.length || top.length < n) return top
  const chosen = new Set(top)
  for (const p of missing) {
    const best = pool.find((x) => !chosen.has(x) && x.platforms?.includes(p))
    if (!best) continue
    // Replace the lowest-ranked untagged item (never another platform's representative).
    const victim = [...chosen].toReversed().find((x) => !x.platforms?.length)
    if (!victim) break
    chosen.delete(victim)
    chosen.add(best)
  }
  return pool.filter((x) => chosen.has(x))
}
