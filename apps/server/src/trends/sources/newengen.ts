/**
 * What is going round on Instagram and TikTok, from New Engen's two trend pages ("updated
 * every Monday"). Neither platform has a public feed of formats and both forbid automated
 * reading, so editors who watch them are the way to know.
 *
 * Terms, read 24 Dec 2026: robots.txt allows every agent outside /api/, and the site's ai.txt
 * says "Retrieval: allowed" for the public site, with attribution to New Engen. Their general
 * terms reserve the texts, so none of it is kept: a name, a date, hashtags and what the
 * explanation says about the cut (formats.ts). A page not updated for three weeks gives
 * nothing.
 */
import { feelTags } from '../sounds.ts'
import { factsOf } from '../formats.ts'
import type { FormatFacts, SourceItem, TrendSource } from '../types.ts'
import { ROUNDUP_CATEGORY } from './tiktok-roundup.ts'
import { STALE_MS, countOf, text } from './instagram-roundup.ts'

const SITE = 'New Engen'
const HOUR = 3_600_000

const unquote = (s: string): string => s.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim()

const weightOf = (i: number, n: number): number =>
  Math.round((1 - i / Math.max(1, n)) * 1000) / 1000

/** "Last updated: December 18, 2026" → that day, UTC. */
const updatedAt = (html: string): Date | undefined => {
  const m = /Last updated:\s*([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(html)
  const t = m ? Date.parse(`${m[1]} 00:00:00 UTC`) : Number.NaN
  return Number.isFinite(t) ? new Date(t) : undefined
}

/** Songs are named as `Artist's "Title"` or `"Title" by Artist`; quotes also hold captions. */
const soundOf = (explained: string): { title: string; artist?: string } | undefined => {
  const t = explained.replace(/[’‘]/g, "'").replace(/[“”]/g, '"')
  const quoted = /'s (?:cover of [^"']{2,60}'s )?"([^"]{2,80})"/.exec(t)
  // The capitalised words right before it.
  const before = quoted
    ? /(?:^|\s)([A-Z][\w.&!-]*(?: [A-Z&][\w.&!-]*){0,4})$/.exec(t.slice(0, quoted.index).slice(-80))
    : null
  const own = quoted && before ? { title: quoted[1]!, artist: before[1]! } : undefined
  const by = /"([^"]{2,80})" by ([\w.&!-]+(?: [A-Z][\w.&!-]*)*)/.exec(t)
  const [title, artist] = by ? [by[1]!, by[2]!] : own ? [own.title, own.artist] : []
  if (!title || !artist) return undefined
  // `Mariah's "It's time"` is a line somebody says: titles have their long words in capitals.
  if (!by && title.split(' ').some((w) => /^[a-z]{4,}/.test(w))) return undefined
  return { title: title.replace(/[,.]$/, '').trim(), artist: artist.trim() }
}

export const parseNewEngen = (html: string, url: string, now: Date): SourceItem[] => {
  const date = updatedAt(html)
  if (!date || now.getTime() - date.getTime() > STALE_MS) return []
  const from = { name: SITE, url, date: date.toISOString() }
  const sections = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>([\s\S]*?)(?=<h2|$)/g)].map((m) => ({
    title: text(m[1] ?? ''),
    body: m[2] ?? '',
  }))
  const out: SourceItem[] = []

  // The week's formats: numbered headings before the evergreen advice further down.
  const listed = sections.filter((s) => /\b(?:this week|right now)\b/i.test(s.title))
  const formats = listed.flatMap((s) =>
    [...s.body.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>([\s\S]*?)(?=<h3|$)/g)].flatMap((m) => {
      const name = /^(?:trend\s*)?#?\d+\s*[.:)]\s*(.+)$/i.exec(text(m[1] ?? ''))?.[1]
      return name ? [{ name: unquote(name), body: m[2] ?? '' }] : []
    }),
  )
  for (const [i, f] of formats.entries()) {
    const [what = '', how = ''] = f.body.split(/<strong>\s*How to do it:?\s*<\/strong>/i).map(text)
    const facts: FormatFacts = factsOf(f.name, what, how)
    const sound = soundOf(`${what} ${how}`)
    const uses = countOf(/\bpassed ([\d.,]+[KM]?) Reels\b/i.exec(`${what} ${how}`)?.[1] ?? '')
    out.push({
      kind: 'topic',
      title: f.name,
      // Our words for it, for the matching that works from text.
      text: [f.name, ...facts.about, ...facts.cues.map((c) => c.replaceAll('-', ' '))].join(', '),
      weight: weightOf(i, formats.length),
      category: ROUNDUP_CATEGORY,
      format: { ...facts, ...(sound ? { sound } : {}) },
      from,
      ...(uses ? { value: uses } : {}),
    })
  }

  const rows = (title: RegExp) =>
    [
      ...(sections.find((s) => title.test(s.title))?.body ?? '').matchAll(
        /<li[^>]*>\s*(?:<p>)?\s*<strong>([\s\S]*?)<\/strong>([\s\S]*?)(?=<\/li>|<li\b|$)/g,
      ),
    ].map((m) => ({ heading: text(m[1] ?? '').replace(/:$/, ''), description: text(m[2] ?? '') }))
  const sounds = rows(/\bsounds?\b/i).flatMap(({ heading: s, description }) => {
    const m = /^["“](.+?)["”]\s*[–—-]\s*(.+)$/.exec(s)
    // The first sentence describes the song. Later sentences are often about the video.
    const tags = feelTags(description.split(/[.!?]/, 1)[0] ?? '')
    return m ? [{ title: m[1]!, artist: m[2]!, tags }] : []
  })
  // Songs the formats themselves run on, after the ones from the page's own list.
  for (const f of out)
    if (f.format?.sound?.artist && !sounds.some((s) => s.title === f.format!.sound!.title))
      sounds.push({ title: f.format.sound.title, artist: f.format.sound.artist, tags: [] })
  for (const [i, s] of sounds.entries())
    out.push({
      kind: 'sound',
      title: s.title,
      weight: weightOf(i, sounds.length),
      meta: { artist: s.artist, ...(s.tags.length ? { tags: s.tags } : {}) },
      from,
    })
  const tags = rows(/\btalking about\b|\bhashtags?\b/i)
    .map(({ heading }) => heading)
    .filter((t) => /^#[\p{L}\p{N}_]{2,40}$/u.test(t))
  for (const [i, t] of tags.entries())
    out.push({ kind: 'post', title: t.toLowerCase(), weight: weightOf(i, tags.length), from })
  return out
}

const page = (platform: 'instagram' | 'tiktok', name: string): TrendSource => {
  const url = `https://newengen.com/insights/${platform}-trends/`
  return {
    id: `newengen-${platform}-roundup`,
    name,
    ttlMs: 24 * HOUR,
    // The day of the update moves within the week, and unchanged pages answer 304.
    cadence: { checkMs: 3 * HOUR, quietMs: 24 * HOUR, changesMs: 7 * 24 * HOUR },
    regional: false,
    platform,
    terms:
      'Weekly editors’ list. The platform itself has no public trend feed and forbids automated reading.',
    credit: { label: `${name} by New Engen`, url },
    disabledReason: () => undefined,
    fetch: async (ctx) =>
      parseNewEngen(
        await ctx.get(url, { ttlMs: HOUR, headers: { accept: 'text/html' } }),
        url,
        ctx.now,
      ),
  }
}

export const newengenInstagram = page('instagram', 'Instagram trends')
export const newengenTiktok = page('tiktok', 'TikTok trends')
