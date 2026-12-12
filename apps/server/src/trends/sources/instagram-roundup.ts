/**
 * Instagram Reels trending audio without an Instagram account: SocialPilot's weekly
 * "Instagram Reels Trends: Trending Audio and Songs This Week" roundup, read through the
 * blog's public WordPress REST API (`/wp-json/wp/v2/posts?slug=…`). Meta has no public
 * trending-audio feed (the Graph API one needs a Business account: see `instagram.ts`), so
 * editors who watch the in-app leaderboard are the best free signal. Each song comes with
 * its on-Instagram audio link, the editors' stage label (Rising / Peak), its Reels count
 * and mood words; the "Templates and Formats" section adds edit formats.
 *
 * Terms: robots.txt allows the blog and the API, and the site terms have no clause against
 * automated reading. On by default, one request a day (the post changes weekly), credited.
 * A roundup older than three weeks counts as stale and yields nothing.
 */
import type { SourceItem, TrendSource } from '../types.ts'
import { decodeXml } from './xml.ts'

export const ROUNDUP_URL =
  'https://www.socialpilot.co/wp-json/wp/v2/posts?slug=instagram-reels-trends&_fields=id,modified_gmt,link,content'

export const STALE_MS = 21 * 86_400_000

interface WpPost {
  modified_gmt?: string
  link?: string
  content?: { rendered?: string }
}

export const text = (html: string): string =>
  decodeXml(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()

/** "971K Reels" → 971000, "1.1M" → 1100000. */
export const countOf = (s: string): number | undefined => {
  const m = /([\d.,]+)\s*([KkMm])?/.exec(s)
  if (!m) return undefined
  const n = Number((m[1] ?? '').replaceAll(',', ''))
  if (!Number.isFinite(n)) return undefined
  const mult = /k/i.test(m[2] ?? '') ? 1e3 : /m/i.test(m[2] ?? '') ? 1e6 : 1
  return Math.round(n * mult)
}

export interface Entry {
  head: string
  body: string
}

/** Splits a section into `<h3>` entries ("1. Title — Artist" + the block under it). */
export const entries = (section: string): Entry[] =>
  [...section.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>([\s\S]*?)(?=<h3|$)/g)].map((m) => ({
    head: text(m[1] ?? ''),
    body: m[2] ?? '',
  }))

/** `<strong>Label:</strong> value` in an entry. */
export const field = (body: string, label: string): string | undefined => {
  const re = new RegExp(`<strong>\\s*${label}\\s*:?\\s*</strong>\\s*:?([\\s\\S]*?)</(?:p|li)>`, 'i')
  const m = re.exec(body)
  return m ? text(m[1] ?? '') || undefined : undefined
}

const linkOf = (body: string): string | undefined =>
  /href="(https:\/\/www\.instagram\.com\/reels\/audio\/\d+\/?)"/.exec(body)?.[1]

export const stageOf = (s: string | undefined): SourceItem['stage'] =>
  !s
    ? undefined
    : /ris|emerg|early|new/i.test(s)
      ? 'rising'
      : /declin|fad|saturat|cool/i.test(s)
        ? 'fading'
        : undefined

/** "1. Deck The Halls (Jazz) — Global Genius" → title + artist. */
export const splitHead = (head: string): { title: string; artist?: string } => {
  const h = head.replace(/^\s*#?\d+[.)]?\s*/, '')
  const parts = h.split(/\s+[—–]\s+|\s+-\s+/)
  const title = (parts[0] ?? '').trim()
  const artist = parts.slice(1).join(' – ').trim()
  return artist ? { title, artist } : { title }
}

export const parseRoundup = (json: string, now: Date): SourceItem[] => {
  const posts = JSON.parse(json) as WpPost[] | WpPost
  const post = Array.isArray(posts) ? posts[0] : posts
  const html = post?.content?.rendered ?? ''
  const modified = post?.modified_gmt ? Date.parse(`${post.modified_gmt}Z`) : Number.NaN
  if (!html || (Number.isFinite(modified) && now.getTime() - modified > STALE_MS)) return []
  const sections = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>([\s\S]*?)(?=<h2|$)/g)].map((m) => ({
    title: text(m[1] ?? ''),
    body: m[2] ?? '',
  }))
  const songs = sections.find(
    (s) => /trending/i.test(s.title) && /audio|songs?/i.test(s.title) && !/format/i.test(s.title),
  )
  const formats = sections.find((s) => /template|format/i.test(s.title))
  const out: SourceItem[] = []
  const sound = entries(songs?.body ?? '').filter((e) => /^\s*#?\d+/.test(e.head))
  for (const [i, e] of sound.entries()) {
    const { title, artist } = splitHead(e.head)
    if (!title) continue
    const mood = field(e.body, 'Mood')
    const reels = field(e.body, 'Post count')
    const stage = stageOf(field(e.body, 'Stage'))
    const link = linkOf(e.body)
    const tags = (mood ?? '')
      .split(/[,/]/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
    const value = reels ? countOf(reels) : undefined
    out.push({
      kind: 'sound',
      title,
      weight: Math.round((1 - i / Math.max(1, sound.length)) * 1000) / 1000,
      meta: {
        ...(artist ? { artist } : {}),
        ...(link ? { link } : {}),
        ...(tags.length ? { tags } : {}),
      },
      ...(value ? { value } : {}),
      ...(stage ? { stage } : {}),
    })
  }
  const fmt = entries(formats?.body ?? '').filter((e) => /^\s*#?\d+/.test(e.head))
  for (const [i, e] of fmt.entries()) {
    const { title } = splitHead(e.head)
    if (!title) continue
    const how = [...e.body.matchAll(/<p>(?!\s*<strong>)([\s\S]*?)<\/p>/g)].map((m) =>
      text(m[1] ?? ''),
    )[0]
    const stage = stageOf(field(e.body, 'Stage'))
    out.push({
      kind: 'video',
      title,
      ...(how ? { text: how.slice(0, 300) } : {}),
      weight: Math.round((1 - i / Math.max(1, fmt.length)) * 1000) / 1000,
      ...(stage ? { stage } : {}),
    })
  }
  return out
}

export const instagramRoundup: TrendSource = {
  id: 'instagram-roundup',
  name: 'Instagram Reels audio (weekly roundup)',
  ttlMs: 24 * 3_600_000,
  regional: false,
  platform: 'instagram',
  credit: {
    label: 'Instagram Reels trends via SocialPilot',
    url: 'https://www.socialpilot.co/blog/instagram-reels-trends',
  },
  disabledReason: () => undefined,
  async fetch(ctx) {
    const json = await ctx.get(ROUNDUP_URL, { ttlMs: 24 * 3_600_000 })
    return parseRoundup(json, ctx.now)
  },
}
