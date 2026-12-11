/**
 * Pinterest Trends API (`api.pinterest.com/v5/trends/keywords/{region}/top/growing`): the
 * fastest-growing searches on Pinterest (aesthetics, outfits, recipes, décor, seasonal ideas)
 * with week-over-week growth. Official API; it needs an app access token (PINTEREST_TOKEN;
 * trial access is free), so it is off without one. Regions are grouped (`GB+IE`).
 */
import type { SourceItem, TrendSource } from '../types.ts'
import { OTHER_PLATFORM_TERMS } from './platforms.ts'
import { pinterestRegion } from './regions.ts'

interface PinTrends {
  trends?: Array<{
    keyword?: string
    pct_growth_wow?: number
    pct_growth_mom?: number
    pct_growth_yoy?: number
  }>
}

export const parsePinterest = (json: string): SourceItem[] => {
  const trends = ((JSON.parse(json) as PinTrends).trends ?? []).filter((t) => t.keyword)
  return trends.map((t, i) => ({
    kind: 'topic' as const,
    title: t.keyword!.toLowerCase(),
    weight: Math.round((1 - i / Math.max(1, trends.length)) * 1000) / 1000,
    // Week-over-week % → per-day fraction.
    ...(typeof t.pct_growth_wow === 'number'
      ? { growth: Math.round((t.pct_growth_wow / 100 / 7) * 1000) / 1000 }
      : {}),
  }))
}

export const pinterest: TrendSource = {
  id: 'pinterest',
  optIn: true,
  terms: OTHER_PLATFORM_TERMS,
  name: 'Pinterest Trends',
  ttlMs: 24 * 3_600_000,
  regional: true,
  credit: { label: 'Trends from Pinterest', url: 'https://trends.pinterest.com/' },
  disabledReason: (ctx) =>
    ctx.keys.pinterest ? undefined : 'Set PINTEREST_TOKEN (free trial access) to enable',
  supports: (region) => pinterestRegion(region) !== undefined,
  async fetch(ctx) {
    const token = ctx.keys.pinterest
    const region = pinterestRegion(ctx.region)
    if (!token || !region) return []
    const url = `https://api.pinterest.com/v5/trends/keywords/${encodeURIComponent(region)}/top/growing?limit=50`
    const json = await ctx.get(url, {
      ttlMs: 24 * 3_600_000,
      headers: { authorization: `Bearer ${token}` },
      cacheKey: url,
    })
    return parsePinterest(json)
  },
}
