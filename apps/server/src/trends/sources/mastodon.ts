/**
 * Mastodon trending hashtags (`mastodon.social/api/v1/trends/tags`): public, no key, and each
 * tag carries 7 days of daily uses, so velocity is built in (today vs the previous days).
 */
import type { SourceItem, TrendSource } from '../types.ts'

interface MastoTag {
  name?: string
  history?: Array<{ day?: string; uses?: string; accounts?: string }>
}

export const parseMastodonTags = (json: string): SourceItem[] => {
  const tags = (JSON.parse(json) as MastoTag[]).filter((t) => t.name)
  return tags.map((t, i) => {
    const uses = (t.history ?? []).map((h) => Number(h.uses) || 0)
    const today = uses[0] ?? 0
    const before = uses.slice(1).filter((u) => u > 0)
    const avg = before.length ? before.reduce((a, b) => a + b, 0) / before.length : 0
    return {
      kind: 'post' as const,
      title: `#${t.name}`,
      weight: Math.round((1 - i / Math.max(1, tags.length)) * 1000) / 1000,
      value: today,
      // Brand-new tags (no history) count as +100 %/day.
      growth: avg > 0 ? Math.round(((today - avg) / avg) * 1000) / 1000 : today > 0 ? 1 : 0,
    }
  })
}

export const mastodon: TrendSource = {
  id: 'mastodon',
  name: 'Mastodon trending tags',
  ttlMs: 3 * 3_600_000,
  regional: false,
  disabledReason: () => undefined,
  async fetch(ctx) {
    const json = await ctx.get('https://mastodon.social/api/v1/trends/tags?limit=20', {
      ttlMs: 3 * 3_600_000,
    })
    return parseMastodonTags(json)
  },
}
