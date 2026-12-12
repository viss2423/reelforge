/**
 * LLM second opinion on what the keyword filter (`classify.ts`) let through. The rules catch
 * "x has died", election results and match scores, but a bare trending name on X ("matthew
 * perry", "wexford") hides why it trends. Once a day the daily run asks the local model, in
 * one or two short structured calls, which of today's top topics and hashtags are creator
 * content (a format, challenge, sound, meme, aesthetic, seasonal moment…) and which are
 * news (deaths, politics, disasters, crime, celebrity gossip, sports results, business).
 *
 * Verdicts are cached in the trend state per `kind:text` for 30 days, so the 10-minute
 * re-rank applies them without the model; a rejected item moves to `filtered` with the
 * reason `llm:<why>`. Without a model nothing changes (the rules alone apply).
 */
import type { Extraction } from './extract.ts'
import type { LlmPort } from './llm-port.ts'
import type { TrendSignal } from './types.ts'

export const SCREEN_REASONS = [
  'creator',
  'death',
  'politics',
  'disaster',
  'crime',
  'celebrity-news',
  'sports-result',
  'business-news',
  'other-news',
] as const
export type ScreenReason = (typeof SCREEN_REASONS)[number]

export interface ScreenVerdict {
  keep: boolean
  why: ScreenReason
  /** When it was judged (ISO). */
  at: string
}

/** `kind:text` → verdict. */
export type ScreenCache = Record<string, ScreenVerdict>

/** Verdicts older than this are asked again (a name can trend for a new reason). */
export const SCREEN_TTL_MS = 30 * 24 * 3_600_000
/** Items judged per call (short prompt, short answer). */
const CHUNK = 20
/** At most this many new items a day: the top of the feed is what matters. */
export const SCREEN_MAX = 40

export const screenKey = (s: Pick<TrendSignal, 'kind' | 'text'>): string => `${s.kind}:${s.text}`

export const SCREEN_SYSTEM = [
  'You screen trending items for an app that helps creators make Instagram Reels and TikToks.',
  'Keep (creator) only what a creator can film a short video about: a format, challenge, dance, meme, trending sound or song, aesthetic, hashtag trend, seasonal moment or holiday, hobby, recipe, outfit, product type, or a show, film or game fans make content about.',
  'Reject everything that is news: anyone dying, ill or injured, obituaries and tributes (death); politics, elections, laws, protests (politics); war, disasters, accidents, weather (disaster); crime, arrests, court cases (crime); celebrity gossip, breakups, feuds, scandals (celebrity-news); sports matches, scores, transfers, standings (sports-result); companies, stocks, layoffs, outages (business-news); any other news story (other-news).',
  'A bare name of a person trending today is usually news: reject it unless the context says it is a song, a dance or a format.',
  'Answer for every numbered item.',
].join('\n')

const SCHEMA = (n: number) =>
  ({
    type: 'object',
    properties: {
      items: {
        type: 'array',
        minItems: n,
        maxItems: n,
        items: {
          type: 'object',
          properties: {
            i: { type: 'integer', minimum: 1, maximum: n },
            why: { type: 'string', enum: [...SCREEN_REASONS] },
          },
          required: ['i', 'why'],
          additionalProperties: false,
        },
      },
    },
    required: ['items'],
    additionalProperties: false,
  }) as const

export const screenPrompt = (items: readonly TrendSignal[]): string =>
  [
    'Items:',
    ...items.map(
      (s, i) =>
        `${i + 1}. ${s.kind === 'hashtag' ? `#${s.text}` : s.text}${s.context ? ` — ${s.context.slice(0, 120)}` : ''}`,
    ),
  ].join('\n')

/** The cache without verdicts older than `SCREEN_TTL_MS`. */
export const pruneScreen = (cache: ScreenCache | undefined, now: Date): ScreenCache =>
  Object.fromEntries(
    Object.entries(cache ?? {}).filter(([, v]) => now.getTime() - Date.parse(v.at) < SCREEN_TTL_MS),
  )

/**
 * Asks the model about the top topics and hashtags it has not judged yet. Returns the
 * updated cache and how many items were newly rejected. Errors leave the cache as it was.
 */
export const screenSignals = async (o: {
  llm: LlmPort
  signals: readonly TrendSignal[]
  cache: ScreenCache | undefined
  now: Date
  signal?: AbortSignal
  max?: number
}): Promise<{ cache: ScreenCache; rejected: number; asked: number; error?: string }> => {
  const cache = pruneScreen(o.cache, o.now)
  const todo = o.signals
    .filter((s) => (s.kind === 'topic' || s.kind === 'hashtag') && !cache[screenKey(s)])
    // The calendar's own seasonal moments are never news.
    .filter((s) => !(s.sources.length === 1 && s.sources[0] === 'calendar'))
    .slice(0, o.max ?? SCREEN_MAX)
  let rejected = 0
  const at = o.now.toISOString()
  try {
    for (let k = 0; k < todo.length; k += CHUNK) {
      const chunk = todo.slice(k, k + CHUNK)
      // oxlint-disable-next-line no-await-in-loop
      const r = await o.llm.complete({
        system: SCREEN_SYSTEM,
        prompt: screenPrompt(chunk),
        schema: SCHEMA(chunk.length),
        maxTokens: 24 + chunk.length * 16,
        temperature: 0,
        ...(o.signal ? { signal: o.signal } : {}),
      })
      const rows = (r.json as { items?: Array<{ i?: unknown; why?: unknown }> } | undefined)?.items
      for (const row of rows ?? []) {
        const s = typeof row.i === 'number' ? chunk[row.i - 1] : undefined
        const why = SCREEN_REASONS.find((x) => x === row.why)
        if (!s || !why) continue
        const keep = why === 'creator'
        cache[screenKey(s)] = { keep, why, at }
        if (!keep) rejected++
      }
    }
  } catch (err) {
    if (o.signal?.aborted) throw err
    return { cache, rejected, asked: todo.length, error: (err as Error).message }
  }
  return { cache, rejected, asked: todo.length }
}

/** Moves the topics and hashtags the model rejected from `signals` to `filtered`. */
export const applyScreen = (x: Extraction, cache: ScreenCache | undefined): Extraction => {
  if (!cache || !Object.keys(cache).length) return x
  const filtered = [...x.filtered]
  const signals = x.signals.filter((s) => {
    const v = cache[screenKey(s)]
    if (!v || v.keep) return true
    for (const source of s.sources) filtered.push({ text: s.text, reason: `llm:${v.why}`, source })
    return false
  })
  return { signals, filtered }
}
