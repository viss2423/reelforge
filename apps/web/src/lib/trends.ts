/** Helpers for the trend engine's data (`GET /api/trends`). */
import type { ReelIdea, Trends, TrendVote } from '@/api/schemas.ts'
import { formatRelative } from '@/lib/format.ts'

/**
 * Integration points. `autoEditPath`: route of the Auto Edit flow. "Make this reel" opens
 * it prefilled (`?autoedit=1&topic=<topic>&vibe=<vibe>`, plus the suggested template and
 * first hook); with no path the button opens the suggested template instead.
 */
export const trendsIntegration: { autoEditPath?: string } = { autoEditPath: '/' }

const VIBE_WORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ['talking', /\b(tips?|how to|story|explain|lesson|advice|review|rant|podcast|talk)\b/i],
  ['travel', /\b(travel|trip|vacation|holiday|road ?trip|drone|beach|city guide)\b/i],
  ['vlog', /\b(vlog|day in (my|the) life|grwm|routine|morning|week in)\b/i],
  ['retro', /\b(retro|vintage|y2k|film camera|throwback|90s|80s)\b/i],
  ['cinematic', /\b(cinematic|film|epic|sunset|landscape|trailer)\b/i],
  ['aesthetic', /\b(aesthetic|outfit|photo ?dump|cozy|soft)\b/i],
  ['fun', /\b(funny|meme|prank|fail|challenge|pov|reaction|comedy|dance)\b/i],
]

/** Auto Edit vibe for a reel idea (keywords in its text; energetic by default). */
export const vibeForIdea = (idea: ReelIdea): string => {
  const text = [idea.topic, idea.title, ...idea.hooks, ...idea.shots].join(' ')
  return VIBE_WORDS.find(([, re]) => re.test(text))?.[0] ?? 'energetic'
}

export const autoEditUrl = (
  idea: ReelIdea,
  templateRef: string | undefined,
): string | undefined => {
  const base = trendsIntegration.autoEditPath
  if (!base) return undefined
  const q = new URLSearchParams({ autoedit: '1', topic: idea.topic, vibe: vibeForIdea(idea) })
  if (templateRef) q.set('template', templateRef)
  if (idea.hooks[0]) q.set('hook', idea.hooks[0])
  return `${base}?${q.toString()}`
}

/** Display names of trend sources. */
export const SOURCE_LABEL: Record<string, string> = {
  'google-trends': 'Google Trends',
  wikipedia: 'Wikipedia',
  'apple-music': 'Apple Music',
  deezer: 'Deezer',
  youtube: 'YouTube',
  reddit: 'Reddit',
  calendar: 'Calendar',
  kworb: 'Spotify charts (kworb)',
  lastfm: 'Last.fm',
  'google-news': 'Google News',
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
  pinterest: 'Pinterest',
  instagram: 'Instagram audio',
  'newengen-instagram-roundup': 'Instagram trends (New Engen)',
  'newengen-tiktok-roundup': 'TikTok trends (New Engen)',
  'instagram-roundup': 'Instagram Reels roundup',
  'tiktok-roundup': 'TikTok trends roundup',
  'tiktok-songs': 'TikTok songs',
  'tiktok-hashtags': 'TikTok hashtags',
  shazam: 'Shazam',
  'x-trends': 'X trends (trends24)',
  'x-api': 'X trends (API)',
}

/** Display names of the social platforms sources speak for. */
export const PLATFORM_LABEL: Record<string, string> = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  x: 'X',
  youtube: 'YouTube',
}

export const platformLabel = (p: string): string => PLATFORM_LABEL[p] ?? p

/** "Trending on TikTok" / "Rising on Instagram" for an item's first platform. */
export const platformBadgeText = (
  platforms: readonly string[] | undefined,
  lifecycle?: string,
): string | undefined => {
  const p = platforms?.[0]
  if (!p) return undefined
  return `${lifecycle === 'rising' ? 'Rising' : 'Trending'} on ${platformLabel(p)}`
}

/**
 * Freshness for the Trending header: the newest successful source fetch (or re-rank) and how
 * many sources are answering. Undefined until anything was fetched.
 */
export const freshness = (t: {
  rerankedAt?: string | null | undefined
  generatedAt?: string | null | undefined
  sources: ReadonlyArray<{ state: string; checkedAt?: string | undefined }>
}): { at: string; sources: number } | undefined => {
  const ok = t.sources.filter((s) => s.state === 'ok')
  const times = [
    ...ok.map((s) => s.checkedAt),
    t.rerankedAt ?? undefined,
    t.generatedAt ?? undefined,
  ].filter((x): x is string => !!x && !Number.isNaN(Date.parse(x)))
  if (!times.length) return undefined
  const at = times.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b))
  return { at, sources: ok.length }
}

export const sourceLabel = (id: string): string => SOURCE_LABEL[id] ?? id

/** "IE" → "IE", "ALL" → "All". */
export const regionLabel = (code: string): string => (code === 'ALL' ? 'All' : code)

/** "food" → "Food". */
export const nicheLabel = (n: string): string => n.charAt(0).toUpperCase() + n.slice(1)

/** Caption + hashtags ready to paste into a post. */
export const postText = (idea: Pick<ReelIdea, 'caption' | 'hashtags'>): string =>
  [idea.caption, idea.hashtags.map((h) => `#${h.replace(/^#/, '')}`).join(' ')]
    .filter(Boolean)
    .join('\n\n')

/** Settings → Trends status line: "Updated 5m ago · 42 items", the error, or why it is off. */
export const sourceStatusText = (
  s: { state: string; items: number; error?: string | undefined; checkedAt?: string | undefined },
  now = Date.now(),
): string => {
  const last = s.checkedAt ? `Updated ${formatRelative(s.checkedAt, now)}` : undefined
  if (s.state === 'ok')
    return [last, `${s.items} items`, s.error ? `last try failed: ${s.error}` : undefined]
      .filter(Boolean)
      .join(' · ')
  if (s.state === 'error') return `Failed: ${s.error ?? 'unavailable'}`
  return s.error ?? 'Off'
}

/**
 * The host's topic key (trends/extract.ts `normalize`): lower case, accents stripped,
 * punctuation to spaces, whitespace collapsed. Votes are stored under it.
 */
export const topicKey = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}#&'\s-]+/gu, ' ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** The owner's thumbs up/down on a topic, if any. */
export const voteOf = (
  t: Pick<Trends, 'feedback'> | undefined,
  topic: string,
): TrendVote | undefined => {
  const key = topicKey(topic)
  return t?.feedback?.votes.findLast((v) => v.topic === key)?.vote
}

/** Topics hidden with thumbs-down, newest first. */
export const hiddenTopics = (t: Pick<Trends, 'feedback'> | undefined): string[] =>
  (t?.feedback?.votes ?? [])
    .filter((v) => v.vote === 'down')
    .map((v) => v.topic)
    .toReversed()

/**
 * Optimistic copy of the Trending data after a vote: the vote is recorded, the topic's items
 * show it, and a thumbs-down hides the topic and its idea at once (the host's answer re-ranks
 * the rest).
 */
export const withVote = (
  t: Trends,
  topic: string,
  vote: TrendVote | 'clear',
  now = new Date(),
): Trends => {
  const key = topicKey(topic)
  const same = (text: string) => topicKey(text) === key
  const mark = <T extends { text: string; vote?: TrendVote | undefined }>(
    list: readonly T[],
  ): T[] =>
    list
      .filter((x) => vote !== 'down' || !same(x.text))
      .map((x) => {
        if (!same(x.text)) return x
        const { vote: _old, ...rest } = x
        return (vote === 'clear' ? rest : { ...rest, vote }) as T
      })
  const votes = (t.feedback?.votes ?? []).filter((v) => v.topic !== key)
  return {
    ...t,
    topics: mark(t.topics),
    formats: mark(t.formats),
    aesthetics: mark(t.aesthetics),
    ...(t.rising ? { rising: mark(t.rising) } : {}),
    ideas: vote === 'down' ? t.ideas.filter((i) => !same(i.topic)) : t.ideas,
    feedback: {
      affinity: t.feedback?.affinity ?? {},
      votes: vote === 'clear' ? votes : [...votes, { topic: key, vote, at: now.toISOString() }],
    },
  }
}

/**
 * Takes back one optimistic vote the host refused: only `topic` goes back to how it was in
 * `before` (its vote, its rows and idea, in their old places); everything else in `current`,
 * such as another vote still on its way, stays. When the topic has been voted on again since
 * (its vote is no longer `vote`), that newer vote stands and nothing changes.
 */
export const undoVote = (
  current: Trends,
  before: Trends,
  topic: string,
  vote: TrendVote | 'clear',
): Trends => {
  if (voteOf(current, topic) !== (vote === 'clear' ? undefined : vote)) return current
  const key = topicKey(topic)
  const same = (text: string) => topicKey(text) === key
  const restore = <T>(now: readonly T[], old: readonly T[], text: (x: T) => string): T[] => {
    const out = now.filter((x) => !same(text(x)))
    old.forEach((x, i) => {
      if (same(text(x))) out.splice(Math.min(i, out.length), 0, x)
    })
    return out
  }
  const rows = <T extends { text: string }>(now: readonly T[], old: readonly T[] | undefined) =>
    restore(now, old ?? [], (x) => x.text)
  return {
    ...current,
    topics: rows(current.topics, before.topics),
    formats: rows(current.formats, before.formats),
    aesthetics: rows(current.aesthetics, before.aesthetics),
    ...(current.rising ? { rising: rows(current.rising, before.rising) } : {}),
    ideas: restore(current.ideas, before.ideas, (i) => i.topic),
    feedback: {
      affinity: current.feedback?.affinity ?? {},
      votes: restore(current.feedback?.votes ?? [], before.feedback?.votes ?? [], (v) => v.topic),
    },
  }
}
