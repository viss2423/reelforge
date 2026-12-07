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
export const parseWikipediaTop = (json: string, limit = 40): SourceItem[] =>
  topArticles(json, limit).map((a, i, top) => ({
    kind: 'topic' as const,
    title: a.article.replaceAll('_', ' ').toLowerCase(),
    weight: Math.round((1 - i / Math.max(1, top.length)) * 1000) / 1000,
    ...((a.views ?? a.views_ceil) ? { value: a.views ?? a.views_ceil } : {}),
  }))

/** The kept articles in rank order, with their real (case-sensitive) names. */
const topArticles = (json: string, limit: number) =>
  ((JSON.parse(json) as TopArticles).items?.[0]?.articles ?? [])
    .filter((a) => (a.project ?? 'en.wikipedia') === 'en.wikipedia' && !NOISE.test(a.article))
    .slice(0, limit)

/** Descriptions of things with a run rather than a life (a year range there is no death). */
const NOT_A_LIFE =
  /\b(series|season|show|sitcom|soap opera|drama|films?|programme|program|podcast|franchise|band|group|duo|trio|company|brand|magazine|newspaper|tournament|league|competition|championship|cup|games?|festival|event|club|team|organi[sz]ation|channel|network|website|app|airline|chain|restaurant|store)\b/

/** How many of the top articles get their one-line description (cached for a week). */
const DESCRIBE_TOP = 25

/**
 * Context for the reel filter: a bare most-read title ("nidal hasan") says nothing about
 * why people read it. Wikipedia's short description does ("American mass murderer and
 * former Army officer (1970–2026)"), and a death year of this year or last marks an
 * obituary spike ("English actor (1933–2026)"), which is not reel material either.
 */
export const describeForFilter = (description: string, now: Date): string => {
  const d = description.trim()
  const died = /\(\s*(?:c\.\s*)?\d{3,4}\s*[–-]\s*(\d{4})\s*\)\s*$/.exec(d)
  const year = now.getUTCFullYear()
  // The same "(2016–2025)" closes the run of a show, a band, a season or a company: those
  // ended, nobody died ("American television series (2016–2025)" is a finale, not a funeral).
  const run = NOT_A_LIFE.test(d.toLowerCase())
  const recent = !run && died && Number(died[1]) >= year - 1 && Number(died[1]) <= year
  return recent ? `${d}; died recently` : d
}

/** Page summary by the article's real name ("Nidal_Hasan": titles are case-sensitive). */
const summaryUrl = (article: string): string =>
  `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(article)}`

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
        const items = parseWikipediaTop(json)
        const articles = topArticles(json, items.length)
        for (const [i, item] of items.slice(0, DESCRIBE_TOP).entries()) {
          try {
            // Sequential and cached: polite to the API, and one host at a time anyway.
            // oxlint-disable-next-line no-await-in-loop
            const summary = JSON.parse(
              await ctx.get(summaryUrl(articles[i]!.article), { ttlMs: 7 * 24 * 3_600_000 }),
            ) as { description?: unknown }
            if (typeof summary.description === 'string' && summary.description.trim())
              item.text = describeForFilter(summary.description, ctx.now)
          } catch (err) {
            if (ctx.signal.aborted) throw err
            // Context is a nice-to-have: the topic still counts, filtered on its title.
          }
        }
        return items
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('wikipedia unavailable')
  },
}
