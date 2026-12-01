/**
 * TikTok trending songs (per country) and hashtags (global), from Tokchart's public chart
 * pages. TikTok itself offers no usable public feed: the Creative Center's data API needs
 * signed requests and TikTok's terms (§4.5) forbid automated extraction, and the Research
 * API is for academics. Tokchart republishes a free top-10 per country every day and marks
 * it up as schema.org `ItemList` JSON-LD, which is what we read: names, artists and genres
 * only. The numbers it shows (videos a day, growth) are paywalled and never read.
 *
 * Terms: Tokchart's robots.txt allows these pages, but its terms forbid "scraping the
 * website". **Opt-in, off by default**; one page per country a day when switched on.
 */
import type { SourceItem, TrendSource } from '../types.ts'
import { decodeXml } from './xml.ts'

export const TOKCHART_TERMS =
  'Off by default: Tokchart’s terms forbid scraping. When on, ReelForge reads its free public chart once a day (names only).'

/** ISO country → Tokchart's English chart slug (countries it publishes a free chart for). */
const SLUGS: Record<string, string> = {
  US: 'united-states',
  GB: 'uk',
  CA: 'canada',
  AU: 'australia',
  PH: 'philippines',
  NG: 'nigeria',
}

interface LdThing {
  '@type'?: string
  name?: string
  genre?: string
  url?: string
  byArtist?: { name?: string } | Array<{ name?: string }>
}
interface LdList {
  mainEntity?: {
    '@type'?: string
    itemListElement?: Array<{ position?: number; item?: LdThing }>
  }
}

/** The page's ranked `ItemList` (JSON-LD), or [] when the markup changed. */
export const tokchartList = (html: string): Array<{ position: number; item: LdThing }> => {
  for (const m of html.matchAll(
    /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script\s*>/g,
  )) {
    let data: LdList
    try {
      data = JSON.parse(m[1] ?? '') as LdList
    } catch {
      continue
    }
    const list = data.mainEntity
    if (list?.['@type'] !== 'ItemList' || !Array.isArray(list.itemListElement)) continue
    return list.itemListElement
      .filter((e) => typeof e.position === 'number' && e.item?.name)
      .map((e) => ({ position: e.position!, item: e.item! }))
      .toSorted((a, b) => a.position - b.position)
  }
  return []
}

const weightOf = (position: number, max: number): number =>
  Math.round((1 - (position - 1) / Math.max(1, max)) * 1000) / 1000

export const parseTokchartSongs = (html: string): SourceItem[] => {
  const list = tokchartList(html)
  const max = Math.max(10, ...list.map((e) => e.position))
  return list.map(({ position, item }) => {
    const artists = (Array.isArray(item.byArtist) ? item.byArtist : [item.byArtist])
      .map((a) => decodeXml(a?.name ?? ''))
      .filter(Boolean)
    return {
      kind: 'sound' as const,
      title: decodeXml(item.name!),
      weight: weightOf(position, max),
      meta: {
        ...(artists.length ? { artist: artists.join(', ') } : {}),
        ...(item.genre ? { genre: decodeXml(item.genre).toLowerCase() } : {}),
      },
    }
  })
}

/** Hashtags become post-like items ("#photodump") so extraction reads them as hashtags. */
export const parseTokchartHashtags = (html: string): SourceItem[] => {
  const list = tokchartList(html)
  const max = Math.max(10, ...list.map((e) => e.position))
  return (
    list
      .map(({ position, item }) => ({ position, tag: decodeXml(item.name!).replace(/^#*/, '') }))
      // The global list mixes in Arabic/Thai/… campaign tags: keep Latin-script ones only.
      .filter((x) => /^[\p{Script=Latin}\p{N}_]{2,40}$/u.test(x.tag))
      .map(({ position, tag }) => ({
        kind: 'post' as const,
        title: `#${tag}`,
        weight: weightOf(position, max),
      }))
  )
}

const CREDIT = { label: 'TikTok charts via Tokchart', url: 'https://tokchart.com/' }

export const tiktokSongs: TrendSource = {
  id: 'tiktok-songs',
  name: 'TikTok trending songs (Tokchart)',
  ttlMs: 24 * 3_600_000,
  regional: true,
  optIn: true,
  platform: 'tiktok',
  terms: TOKCHART_TERMS,
  credit: CREDIT,
  disabledReason: () => undefined,
  supports: (region) => region.toUpperCase() in SLUGS,
  async fetch(ctx) {
    const slug = SLUGS[ctx.region.toUpperCase()]
    if (!slug) return []
    const html = await ctx.get(`https://tokchart.com/tiktok-trending-songs/${slug}`, {
      ttlMs: 24 * 3_600_000,
      headers: { accept: 'text/html' },
    })
    return parseTokchartSongs(html)
  },
}

export const tiktokHashtags: TrendSource = {
  id: 'tiktok-hashtags',
  name: 'TikTok trending hashtags (Tokchart)',
  ttlMs: 24 * 3_600_000,
  regional: false,
  optIn: true,
  platform: 'tiktok',
  terms: TOKCHART_TERMS,
  credit: CREDIT,
  disabledReason: () => undefined,
  async fetch(ctx) {
    const html = await ctx.get('https://tokchart.com/tiktok-trending-hashtags', {
      ttlMs: 24 * 3_600_000,
      headers: { accept: 'text/html' },
    })
    return parseTokchartHashtags(html)
  },
}
