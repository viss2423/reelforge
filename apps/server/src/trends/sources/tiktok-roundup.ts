/**
 * TikTok trends without scraping TikTok: SocialPilot's weekly "TikTok Trends — What's
 * Trending Right Now (Updated Weekly)" roundup, read through the blog's public WordPress REST
 * API (`/wp-json/wp/v2/posts?slug=tiktok-trends`), the same publisher and route as the
 * Instagram Reels roundup (`instagram-roundup.ts`).
 *
 * TikTok has no legal public trend feed: the Creative Center's data API needs signed
 * requests and TikTok's terms (§4.5) forbid automated extraction, and the Research API is
 * for academic researchers. Editors who watch the Creative Center and the in-app charts are
 * the best legal proxy, so this source is labelled as a roundup everywhere it is shown.
 *
 * What it gives (all of it creator content, never news):
 * - "Formats and Challenges": the week's formats/challenges, as topics (with the editors'
 *   description and hashtags);
 * - "Sounds and Audio": trending sounds with the TikTok music link, stage (Rising / Peak)
 *   and video count;
 * - "Cultural Moments": seasonal moments TikTok is posting about (topics + their tags);
 * - "Hashtags": a table of hashtags with their momentum (Rising / Peaking).
 *
 * Terms: robots.txt allows the blog and the API (only /wp-admin/ and search are disallowed)
 * and the site terms have no clause against automated reading. On by default, one request a
 * day (the post changes weekly), credited. A roundup older than three weeks yields nothing.
 */
import { feelTags } from '../sounds.ts'
import type { SourceItem, TrendSource } from '../types.ts'
import { STALE_MS, countOf, entries, field, splitHead, stageOf, text } from './instagram-roundup.ts'

export const TIKTOK_ROUNDUP_URL =
  'https://www.socialpilot.co/wp-json/wp/v2/posts?slug=tiktok-trends&_fields=id,modified_gmt,link,content'

/** Category the roundups give their topics: creator trends, only the title is screened. */
export const ROUNDUP_CATEGORY = 'creator-trend'

interface WpPost {
  modified_gmt?: string
  content?: { rendered?: string }
}

const unquote = (s: string): string => s.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim()

const weightOf = (i: number, n: number): number =>
  Math.round((1 - i / Math.max(1, n)) * 1000) / 1000

/** The prose of an entry (paragraphs that are not a `Label:` line), first `n` of them. */
const prose = (body: string, n = 1): string =>
  [...body.matchAll(/<p>(?!\s*<strong>)([\s\S]*?)<\/p>/g)]
    .map((m) => text(m[1] ?? ''))
    .filter((p) => p && !/^(hashtags?|tags)\s*:/i.test(p))
    .slice(0, n)
    .join(' ')

/** "Hashtag: #burrbasket #brrbasket" / "Tags: #a, #b" lines of an entry. */
const tagsOf = (body: string): string[] => {
  const out: string[] = []
  for (const m of body.matchAll(/<p>\s*(?:<strong>)?\s*(?:hashtags?|tags)\s*:?([\s\S]*?)<\/p>/gi))
    for (const t of text(m[1] ?? '').matchAll(/#([\p{L}\p{N}_]{2,40})/gu)) out.push(t[1]!)
  return [...new Set(out.map((t) => t.toLowerCase()))]
}

const sectionsOf = (html: string): Array<{ title: string; body: string }> =>
  [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>([\s\S]*?)(?=<h2|$)/g)].map((m) => ({
    title: text(m[1] ?? ''),
    body: m[2] ?? '',
  }))

export const parseTiktokRoundup = (json: string, now: Date): SourceItem[] => {
  const posts = JSON.parse(json) as WpPost[] | WpPost
  const post = Array.isArray(posts) ? posts[0] : posts
  const html = post?.content?.rendered ?? ''
  const modified = post?.modified_gmt ? Date.parse(`${post.modified_gmt}Z`) : Number.NaN
  if (!html || (Number.isFinite(modified) && now.getTime() - modified > STALE_MS)) return []
  const sections = sectionsOf(html)
  const out: SourceItem[] = []

  // Formats and challenges: the reason this source exists.
  const formats = sections.find((s) => /format|challenge/i.test(s.title))
  const fmt = entries(formats?.body ?? '').filter((e) => /^\s*#?\d+/.test(e.head))
  for (const [i, e] of fmt.entries()) {
    const title = unquote(splitHead(e.head).title)
    if (!title) continue
    const tags = tagsOf(e.body)
    const how = prose(e.body)
    const stage = stageOf(field(e.body, 'Stage'))
    out.push({
      kind: 'topic',
      title,
      text: [how.slice(0, 300), ...tags.map((t) => `#${t}`)].filter(Boolean).join(' '),
      weight: weightOf(i, fmt.length),
      category: ROUNDUP_CATEGORY,
      ...(stage ? { stage } : {}),
    })
  }

  // Sounds: the TikTok music page link, stage and video count.
  const sounds = sections.find(
    (s) => /sounds?|audio|songs?/i.test(s.title) && !/format|moment|hashtag/i.test(s.title),
  )
  const snd = entries(sounds?.body ?? '').filter((e) => /^\s*#?\d+/.test(e.head))
  for (const [i, e] of snd.entries()) {
    const { title: rawTitle, artist } = splitHead(e.head)
    const title = unquote(rawTitle)
    if (!title || /^original sound$/i.test(title)) {
      // "original sound" — Zay ("Huss Huss Huss"): the name in brackets is what people search.
      const alias = /\(["“]?([^)"”]+)["”]?\)/.exec(artist ?? '')?.[1]
      if (!alias) continue
      out.push(soundItem(alias, artist?.replace(/\s*\(.*$/, ''), e.body, i, snd.length))
      continue
    }
    out.push(soundItem(title, artist, e.body, i, snd.length))
  }

  // Cultural moments: seasonal topics TikTok is posting about right now.
  const moments = sections.find((s) => /moment|event|holiday|season/i.test(s.title))
  const mom = entries(moments?.body ?? '')
  for (const [i, e] of mom.entries()) {
    const title = unquote(e.head.split(/\s+[—–]\s+/)[0] ?? '')
    if (!title) continue
    const tags = tagsOf(e.body)
    out.push({
      kind: 'topic',
      title,
      text: [prose(e.body).slice(0, 300), ...tags.map((t) => `#${t}`)].filter(Boolean).join(' '),
      // Moments are context for the week, a little behind the formats and challenges.
      weight: Math.round(weightOf(i, mom.length) * 0.8 * 1000) / 1000,
      category: ROUNDUP_CATEGORY,
    })
  }

  // Hashtags table: "#inthistown | what it is for | Rising".
  const tagSection = sections.find((s) => /hashtag/i.test(s.title))
  const rows = [...(tagSection?.body ?? '').matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map((m) =>
      [...(m[1] ?? '').matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => text(c[1] ?? '')),
    )
    .filter((cells) => /^#[\p{L}\p{N}_]{2,40}$/u.test(cells[0] ?? ''))
  for (const [i, cells] of rows.entries()) {
    const stage = stageOf(cells[2])
    out.push({
      kind: 'post',
      title: cells[0]!.toLowerCase(),
      ...(cells[1] ? { text: cells[1].slice(0, 200) } : {}),
      weight: weightOf(i, rows.length),
      ...(stage ? { stage } : {}),
    })
  }
  return out
}

/** "sped-up Charli XCX" and "JT (original sound, uploader_)" are Charli XCX and JT. */
const artistOf = (s: string | undefined): string | undefined =>
  s
    ?.replace(/^\s*(?:sped[\s-]?up|slowed(?:[\s-]?down)?|remix(?:ed)?)\s+/i, '')
    .replace(/\s*\((?:original sound|via|from)\b[^)]*\)/i, '')
    .trim() || undefined

const soundItem = (
  title: string,
  artist: string | undefined,
  body: string,
  i: number,
  n: number,
): SourceItem => {
  const link = /href="(https:\/\/www\.tiktok\.com\/music\/[^"]+)"/.exec(body)?.[1]
  const count = field(body, 'Video count')
  const value = count ? countOf(count) : undefined
  const stage = stageOf(field(body, 'Stage'))
  // The entry says how the song sounds ("soft indie folk, warm and emotional").
  const tags = feelTags(prose(body, 3))
  const by = artistOf(artist)
  return {
    kind: 'sound',
    title,
    weight: weightOf(i, n),
    meta: {
      ...(by ? { artist: by } : {}),
      ...(link ? { link } : {}),
      ...(tags.length ? { tags } : {}),
    },
    ...(value ? { value } : {}),
    ...(stage ? { stage } : {}),
  }
}

export const tiktokRoundup: TrendSource = {
  id: 'tiktok-roundup',
  name: 'TikTok trends (weekly roundup)',
  ttlMs: 24 * 3_600_000,
  regional: false,
  platform: 'tiktok',
  terms:
    'Weekly editors’ roundup of TikTok formats, sounds and hashtags (TikTok has no public trend feed; its terms forbid automated reading). One request a day.',
  credit: {
    label: 'TikTok trends via SocialPilot',
    url: 'https://www.socialpilot.co/blog/tiktok-trends',
  },
  disabledReason: () => undefined,
  async fetch(ctx) {
    const json = await ctx.get(TIKTOK_ROUNDUP_URL, { ttlMs: 24 * 3_600_000 })
    return parseTiktokRoundup(json, ctx.now)
  },
}
