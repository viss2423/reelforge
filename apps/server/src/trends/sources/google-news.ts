/**
 * Google News RSS, Entertainment section per country
 * (`news.google.com/rss/headlines/section/topic/ENTERTAINMENT?hl=en-IE&gl=IE&ceid=IE:en`):
 * fast-moving pop-culture headlines (films, shows, music, celebrities), the part of the news
 * creators make reels about. A public feed for personal feed readers: ReelForge is a
 * single-user, self-hosted reader, shows headlines with a link only, fetches at most hourly
 * per country, and the reel filter drops politics/crime/deals anyway.
 */
import type { SourceItem, TrendSource } from '../types.ts'
import { blocks, child } from './xml.ts'

/** "Headline - Publisher" → "Headline". */
const stripPublisher = (title: string): string => title.replace(/\s+-\s+[^-]{2,60}$/, '').trim()

export const parseGoogleNews = (xml: string, limit = 30): SourceItem[] => {
  const items = blocks(xml, 'item')
    .map((item) => ({
      title: stripPublisher(child(item, 'title') ?? ''),
      source: child(item, 'source') ?? '',
    }))
    .filter((i) => i.title.length >= 8)
    .slice(0, limit)
  return items.map((i, rank) => ({
    kind: 'topic' as const,
    title: i.title.slice(0, 90).toLowerCase(),
    ...(i.source ? { text: i.source } : {}),
    weight: Math.round((1 - rank / Math.max(1, items.length)) * 1000) / 1000,
  }))
}

const LANG: Record<string, string> = {
  IE: 'en-IE',
  GB: 'en-GB',
  US: 'en-US',
  CA: 'en-CA',
  AU: 'en-AU',
  NZ: 'en-NZ',
  IN: 'en-IN',
}

export const googleNews: TrendSource = {
  id: 'google-news',
  name: 'Google News (entertainment)',
  ttlMs: 3_600_000,
  regional: true,
  credit: { label: 'Headlines from Google News', url: 'https://news.google.com/' },
  disabledReason: () => undefined,
  supports: (region) => region in LANG,
  async fetch(ctx) {
    const cc = ctx.region.toUpperCase()
    const hl = LANG[cc] ?? 'en-US'
    const xml = await ctx.get(
      `https://news.google.com/rss/headlines/section/topic/ENTERTAINMENT?hl=${hl}&gl=${cc}&ceid=${cc}:en`,
      { ttlMs: 3_600_000 },
    )
    return parseGoogleNews(xml)
  },
}
