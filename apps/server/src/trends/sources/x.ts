/**
 * X (Twitter) trends per country, two ways:
 *
 * - `x-api`: the official X API v2 `GET /2/trends/by/woeid/{woeid}`. Clean on terms but
 *   pay-per-use (about $0.01 a request, so ~$1/month at one request per country every 3 h).
 *   Needs the owner's `X_BEARER_TOKEN`; opt-in because it costs money.
 * - `x-trends`: trends24.in, a free public mirror of X's trends that refreshes hourly. Its
 *   terms forbid scraping ("You shall NOT scrape or use any kind of technique to retrieve…"),
 *   so it is **opt-in, off by default**; when on, one page per country every 3 hours.
 *
 * X has no free trends endpoint, and the trends themselves are mostly news, sport and
 * politics: the reel filter (`classify.ts`) drops what is not reel material.
 */
import type { SourceItem, TrendSource } from '../types.ts'
import { decodeXml } from './xml.ts'

const HOUR = 3_600_000

/** ISO country → trends24 slug. */
const T24: Record<string, string> = {
  IE: 'ireland',
  GB: 'united-kingdom',
  US: 'united-states',
  CA: 'canada',
  AU: 'australia',
  NZ: 'new-zealand',
  IN: 'india',
  ZA: 'south-africa',
  NG: 'nigeria',
  DE: 'germany',
  FR: 'france',
  ES: 'spain',
  IT: 'italy',
  NL: 'netherlands',
}

/** ISO country → Yahoo WOEID (what X's trends API is keyed by). */
const WOEID: Record<string, number> = {
  IE: 23424803,
  GB: 23424975,
  US: 23424977,
  CA: 23424775,
  AU: 23424748,
  NZ: 23424916,
  IN: 23424848,
  ZA: 23424942,
  NG: 23424908,
  DE: 23424829,
  FR: 23424819,
  ES: 23424950,
  IT: 23424853,
  NL: 23424909,
}

/** A trend name → item: "#Tag" is a hashtag, anything else a topic. */
const trendItem = (
  name: string,
  weight: number,
  value: number | undefined,
  climb?: number,
): SourceItem => {
  const tag = name.startsWith('#')
  return {
    kind: tag ? 'post' : 'topic',
    title: tag ? name : name.toLowerCase(),
    weight,
    ...(value ? { value } : {}),
    ...(climb !== undefined ? { climb } : {}),
  }
}

interface Card {
  at: number
  names: Array<{ name: string; count?: number }>
}

/** trends24 country page → hourly cards, newest first. */
const trends24Cards = (html: string): Card[] => {
  const cards: Card[] = []
  for (const m of html.matchAll(
    /<h3[^>]*data-timestamp=["']?([\d.]+)["']?[^>]*>[\s\S]*?<\/h3\s*>\s*<ol[^>]*>([\s\S]*?)<\/ol\s*>/g,
  )) {
    const names = [
      ...(m[2] ?? '').matchAll(
        /<a[^>]*class=["']?trend-link["']?[^>]*>([\s\S]*?)<\/a\s*>(?:\s*<span[^>]*data-count=["']?(\d*)["']?)?/g,
      ),
    ]
      .map((x) => ({
        name: decodeXml((x[1] ?? '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' '),
        ...(x[2] ? { count: Number(x[2]) } : {}),
      }))
      .filter((x) => x.name)
    if (names.length) cards.push({ at: Number(m[1]) * 1000, names })
  }
  return cards.toSorted((a, b) => b.at - a.at)
}

/**
 * Newest hourly list, ranked, with the climb since the list about an hour earlier (trends
 * new in the last hour have no climb).
 */
export const parseTrends24 = (html: string, limit = 30): SourceItem[] => {
  const cards = trends24Cards(html)
  const now = cards[0]
  if (!now) return []
  const prev = cards.find((c) => c.at <= now.at - 45 * 60_000)
  const prevRank = new Map(prev?.names.map((n, i) => [n.name.toLowerCase(), i + 1]) ?? [])
  const top = now.names.slice(0, limit)
  return top.map((n, i) => {
    const before = prevRank.get(n.name.toLowerCase())
    return trendItem(
      n.name,
      Math.round((1 - i / top.length) * 1000) / 1000,
      n.count,
      before !== undefined ? before - (i + 1) : undefined,
    )
  })
}

interface XTrends {
  data?: Array<{ trend_name?: string; tweet_count?: number }>
  errors?: Array<{ message?: string; detail?: string }>
  detail?: string
  title?: string
}

export const parseXApiTrends = (json: string, limit = 30): SourceItem[] => {
  const data = JSON.parse(json) as XTrends
  const rows = (data.data ?? []).filter((t) => t.trend_name).slice(0, limit)
  if (!rows.length && (data.errors?.length || data.detail))
    throw new Error(`x: ${data.errors?.[0]?.message ?? data.detail ?? data.title ?? 'error'}`)
  return rows.map((t, i) =>
    trendItem(t.trend_name!, Math.round((1 - i / rows.length) * 1000) / 1000, t.tweet_count),
  )
}

export const xTrends: TrendSource = {
  id: 'x-trends',
  name: 'X trends (trends24)',
  ttlMs: 3 * HOUR,
  regional: true,
  optIn: true,
  platform: 'x',
  terms:
    'Off by default: trends24’s terms forbid automated retrieval. When on, ReelForge reads one public page per country every 3 hours.',
  credit: { label: 'X trends via trends24.in', url: 'https://trends24.in/' },
  disabledReason: () => undefined,
  supports: (region) => region.toUpperCase() in T24,
  async fetch(ctx) {
    const slug = T24[ctx.region.toUpperCase()]
    if (!slug) return []
    const html = await ctx.get(`https://trends24.in/${slug}/`, {
      ttlMs: 3 * HOUR,
      headers: { accept: 'text/html' },
    })
    return parseTrends24(html)
  },
}

export const X_API = 'https://api.x.com/2'

export const xApi: TrendSource = {
  id: 'x-api',
  name: 'X trends (official API)',
  ttlMs: 3 * HOUR,
  regional: true,
  optIn: true,
  platform: 'x',
  terms: 'Official X API, billed per request (about $1 a month for three countries).',
  disabledReason: (ctx) =>
    ctx.keys.xBearer ? undefined : 'Set X_BEARER_TOKEN (X API, pay-per-use) to enable',
  supports: (region) => region.toUpperCase() in WOEID,
  async fetch(ctx) {
    const token = ctx.keys.xBearer
    const woeid = WOEID[ctx.region.toUpperCase()]
    if (!token || !woeid) return []
    const json = await ctx.get(
      `${X_API}/trends/by/woeid/${woeid}?max_trends=30&trend.fields=trend_name,tweet_count`,
      {
        ttlMs: 3 * HOUR,
        headers: { authorization: `Bearer ${token}` },
        // The token stays out of the cache file name and the cached entry's url.
        cacheKey: `x-api:trends:${woeid}`,
      },
    )
    return parseXApiTrends(json)
  },
}
