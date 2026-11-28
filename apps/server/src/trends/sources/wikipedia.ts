/**
 * Wikimedia pageviews API: yesterday's most-read articles **per country**
 * (`metrics/pageviews/top-per-country/IE/all-access/yyyy/mm/dd`, CC0 data, views rounded for
 * privacy), an openly licensed proxy for what people in that country are paying attention
 * to (films, shows, people, events). Free, no key; Wikimedia asks for a descriptive
 * User-Agent, which we send. The data for a day lands a few hours after midnight UTC.
 */
import type { SourceItem, TrendSource } from '../types.ts'

/** Pages that are always on top and say nothing about trends (any language edition). */
const NOISE =
  /^(Main_Page|Special:|Spezial:|Spécial:|Especial:|Wikipedia:|Wikipédia:|Portal:|File:|Help:|Talk:|Category:|Template:|User:|Deaths_in_|List_of_)/i

interface TopArticles {
  items?: Array<{
    articles?: Array<{ article: string; views?: number; views_ceil?: number; project?: string }>
  }>
}

/**
 * Most-read articles, either shape: the global `top/en.wikipedia` list or `top-per-country`
 * (all language editions read in the country: only English Wikipedia is kept, the other
 * editions' entries are mostly their main pages).
 */
export const parseWikipediaTop = (json: string, limit = 40): SourceItem[] => {
  const data = JSON.parse(json) as TopArticles
  const top = (data.items?.[0]?.articles ?? [])
    .filter((a) => (a.project ?? 'en.wikipedia') === 'en.wikipedia' && !NOISE.test(a.article))
    .slice(0, limit)
  return top.map((a, i) => ({
    kind: 'topic' as const,
    title: a.article.replaceAll('_', ' ').toLowerCase(),
    weight: Math.round((1 - i / Math.max(1, top.length)) * 1000) / 1000,
    ...((a.views ?? a.views_ceil) ? { value: a.views ?? a.views_ceil } : {}),
  }))
}

const ymd = (d: Date): string =>
  `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`

export const wikipedia: TrendSource = {
  id: 'wikipedia',
  name: 'Wikipedia most read',
  ttlMs: 24 * 3_600_000,
  regional: true,
  credit: { label: 'Pageviews from Wikimedia (CC0)', url: 'https://wikimedia.org/' },
  disabledReason: () => undefined,
  async fetch(ctx) {
    const cc = encodeURIComponent(ctx.region.toUpperCase())
    // Yesterday's (UTC) list lands a few hours after midnight; fall back one more day.
    let lastErr: unknown
    for (const back of [1, 2]) {
      const day = new Date(ctx.now.getTime() - back * 86_400_000)
      try {
        // oxlint-disable-next-line no-await-in-loop
        const json = await ctx.get(
          `https://wikimedia.org/api/rest_v1/metrics/pageviews/top-per-country/${cc}/all-access/${ymd(day)}`,
          { ttlMs: 24 * 3_600_000 },
        )
        return parseWikipediaTop(json)
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('wikipedia unavailable')
  },
}
