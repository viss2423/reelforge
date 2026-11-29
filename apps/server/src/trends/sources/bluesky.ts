/**
 * Bluesky trending (`public.api.bsky.app/xrpc/app.bsky.unspecced.getTrends`): the public
 * AppView's trending topics with post counts, status and a category, so politics can be
 * dropped before it reaches a creator. No key. The endpoint is "unspecced" (it may change):
 * parsing is defensive and the source simply reports an error if it moves. Global and
 * English-heavy, so it carries a lower source weight.
 */
import type { SourceItem, TrendSource } from '../types.ts'

interface BskyTrends {
  trends?: Array<{
    displayName?: string
    postCount?: number
    status?: string
    category?: string
    description?: string
  }>
}

export const parseBluesky = (json: string): SourceItem[] => {
  const trends = ((JSON.parse(json) as BskyTrends).trends ?? []).filter((t) => t.displayName)
  const max = Math.max(1, ...trends.map((t) => t.postCount ?? 0))
  return trends.map((t, i) => ({
    kind: 'topic' as const,
    title: t.displayName!.toLowerCase(),
    ...(t.description ? { text: t.description.slice(0, 300) } : {}),
    weight:
      Math.round(
        (0.5 * (Math.log10(1 + (t.postCount ?? 0)) / Math.log10(1 + max)) +
          0.5 * (1 - i / trends.length)) *
          1000,
      ) / 1000,
    ...(t.postCount ? { value: t.postCount } : {}),
    ...(t.category ? { category: t.category.toLowerCase() } : {}),
  }))
}

export const bluesky: TrendSource = {
  id: 'bluesky',
  name: 'Bluesky trending',
  ttlMs: 3_600_000,
  regional: false,
  disabledReason: () => undefined,
  async fetch(ctx) {
    const json = await ctx.get(
      'https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrends?limit=25',
      { ttlMs: 3_600_000 },
    )
    return parseBluesky(json)
  },
}
