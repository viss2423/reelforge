/**
 * Audius: an open music network with a public API (https://docs.audius.org, no key). Artists
 * set the licence of each upload; only CC BY and CC0 songs are used. This is where the new
 * songs come from: the week's, the month's and the all-time most played of every genre, with
 * the tempo, key and mood the network measured.
 */
import type { MusicMood } from '@reelforge/core'
import { z } from 'zod'
import { creditLine, licenceFromCode } from '../licence.ts'
import { type FetchLike, getJson, RateGate } from '../net.ts'
import type { SourceQuery, SourceTrack } from '../types.ts'
import { CatalogueSource, moodTags, type CatalogueOptions } from './catalogue.ts'

const API = 'https://api.audius.co/v1'
const APP = 'app_name=ReelForge'

const GENRES = [
  '',
  'Electronic',
  'Hip-Hop/Rap',
  'Pop',
  'Lo-Fi',
  'House',
  'Deep House',
  'Ambient',
  'Trap',
  'R&B/Soul',
  'Rock',
  'Acoustic',
  'Soundtrack',
  'Alternative',
  'Jazz',
  'Folk',
  'Latin',
  'World',
  'Dubstep',
  'Drum & Bass',
  'Future Bass',
] as const
const TIMES = ['week', 'month', 'allTime'] as const

const MOOD: Readonly<Record<string, readonly MusicMood[]>> = {
  upbeat: ['upbeat', 'inspiring'],
  excited: ['upbeat', 'energetic'],
  energizing: ['energetic', 'upbeat'],
  fiery: ['energetic'],
  aggressive: ['energetic', 'dark'],
  rowdy: ['energetic'],
  defiant: ['energetic', 'dark'],
  empowering: ['inspiring', 'energetic'],
  stirring: ['cinematic', 'inspiring'],
  serious: ['cinematic'],
  peaceful: ['chill'],
  easygoing: ['chill', 'upbeat'],
  cool: ['chill'],
  sophisticated: ['chill'],
  sentimental: ['emotional', 'romantic'],
  melancholy: ['emotional'],
  yearning: ['emotional'],
  tender: ['romantic', 'emotional'],
  romantic: ['romantic'],
  sensual: ['romantic'],
  brooding: ['dark'],
  gritty: ['dark'],
}

const Track = z.object({
  id: z.string(),
  title: z.string(),
  user: z.object({ name: z.string().nullish() }).nullish(),
  genre: z.string().nullish(),
  mood: z.string().nullish(),
  tags: z.string().nullish(),
  duration: z.number(),
  license: z.string().nullish(),
  release_date: z.string().nullish(),
  created_at: z.string().nullish(),
  bpm: z.number().nullish(),
  musical_key: z.string().nullish(),
  play_count: z.number().nullish(),
  permalink: z.string().nullish(),
  is_streamable: z.boolean().nullish(),
  is_stream_gated: z.boolean().nullish(),
  is_delete: z.boolean().nullish(),
  is_unlisted: z.boolean().nullish(),
})
const List = z.object({ data: z.array(z.unknown()).nullish() })

/** Sample packs, acapellas, mixes and talk are not a soundtrack. */
const NOT_A_SONG =
  /\b(sample|samples|pack|acapella|acappella|vocals? only|stems?|dj (set|mix)|mixtape|podcast|episode|interview|radio show|snippet|loop kit|drum kit)\b/i
/**
 * Uploaders tick CC BY on remixes and covers of songs that are not theirs to license. Those
 * get a reel muted or claimed, so anything built on somebody else's song is left out.
 */
const SOMEONE_ELSES =
  /\b(remix(es|ed)?|rmx|bootleg|flip|mash-?up|cover|rework|re-?edit|vip edit|sped up|slowed|nightcore|unreleased|leak(ed)?|type beat|tribute|prod\.? for)\b/i
const MIN_SECONDS = 40
const MAX_SECONDS = 600

/** Lower-case words of a tag list ("Lo-Fi,chill beats" → lo-fi, lofi, chill, beats). */
const words = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[,/&\s]+/)
    .filter((w) => w.length > 1)

export const mapAudius = (raw: unknown, trending = 0): SourceTrack | undefined => {
  const r = Track.safeParse(raw)
  if (!r.success) return undefined
  const t = r.data
  const free = t.license === 'Attribution CC BY' ? 'by' : /CC0/i.test(t.license ?? '') ? 'cc0' : ''
  const licence = free ? licenceFromCode(free, free === 'by' ? '4.0' : undefined) : undefined
  if (!licence) return undefined
  if (t.is_delete || t.is_unlisted || t.is_stream_gated || t.is_streamable === false)
    return undefined
  if (t.duration < MIN_SECONDS || t.duration > MAX_SECONDS) return undefined
  if (NOT_A_SONG.test(`${t.title} ${t.tags ?? ''}`)) return undefined
  if (SOMEONE_ELSES.test(`${t.title} ${t.tags ?? ''}`)) return undefined
  const title = t.title.trim().slice(0, 200) || 'Untitled'
  const artist = t.user?.name?.trim().slice(0, 200) ?? ''
  const pageUrl = t.permalink ? `https://audius.co${t.permalink}` : undefined
  const genres = t.genre ? [t.genre.toLowerCase(), ...words(t.genre)] : []
  const lofi = /lo-?fi/i.test(`${t.genre} ${t.tags}`)
  const tags = [
    ...new Set([
      ...words(t.tags ?? ''),
      ...moodTags([
        ...(MOOD[(t.mood ?? '').toLowerCase()] ?? []),
        ...(lofi ? (['lofi', 'chill'] as const) : []),
      ]),
    ]),
  ].slice(0, 40)
  const released = t.release_date ?? t.created_at ?? undefined
  const plays = Math.min(1, Math.log10(1 + (t.play_count ?? 0)) / 5)
  return {
    id: `audius:${t.id}`,
    source: 'audius',
    title,
    artist,
    licence,
    ...(licence.attributionRequired
      ? { attribution: creditLine({ title, artist, pageUrl, licence }) }
      : {}),
    ...(pageUrl ? { pageUrl } : {}),
    duration: Math.round(t.duration * 1_000_000),
    ...(t.bpm && t.bpm >= 40 && t.bpm <= 250 ? { bpm: t.bpm } : {}),
    ...(t.musical_key ? { key: t.musical_key } : {}),
    tags,
    genres: [...new Set(genres)],
    ...(tags.includes('instrumental') ? { instrumental: true } : {}),
    ...(released ? { releasedAt: released } : {}),
    popularity: Math.round(Math.max(plays, trending) * 100) / 100,
    cached: false,
    analyzed: false,
    audioUrl: `${API}/tracks/${encodeURIComponent(t.id)}/stream?${APP}`,
  }
}

export class AudiusSource extends CatalogueSource {
  readonly id = 'audius'
  readonly name = 'Audius'
  readonly homepage = 'https://audius.co'
  readonly #fetch: FetchLike
  readonly #gate: RateGate

  constructor(opts: CatalogueOptions & { fetch?: FetchLike; gate?: RateGate } = {}) {
    super(opts)
    this.#fetch = opts.fetch ?? fetch
    this.#gate = opts.gate ?? new RateGate(250)
  }

  override unavailable(): string | undefined {
    return this.#gate.coolingMs > 0 ? 'rate limited' : undefined
  }

  async #list(url: string, signal?: AbortSignal): Promise<unknown[]> {
    const body = await getJson(this.#fetch, this.#gate, url, signal ? { signal } : {})
    return List.safeParse(body).data?.data ?? []
  }

  protected async load(signal?: AbortSignal): Promise<SourceTrack[]> {
    const out = new Map<string, SourceTrack>()
    let failed: unknown
    // Asked together, sent one after the other by the gate.
    await Promise.all(
      TIMES.flatMap((time) => GENRES.map((genre) => ({ time, genre }))).map(
        async ({ time, genre }) => {
          try {
            const rows = await this.#list(
              `${API}/tracks/trending?time=${time}&limit=100&${APP}` +
                (genre ? `&genre=${encodeURIComponent(genre)}` : ''),
              signal,
            )
            rows.forEach((row, i) => {
              // High in this week's chart counts more than many plays years ago.
              const place =
                time === 'allTime' ? 0 : (time === 'week' ? 1 : 0.8) * (1 - i / rows.length)
              const t = mapAudius(row, place)
              if (t && (out.get(t.id)?.popularity ?? -1) < t.popularity!) out.set(t.id, t)
            })
          } catch (err) {
            if (signal?.aborted) throw err
            failed = err
          }
        },
      ),
    )
    if (!out.size && failed) throw failed
    return [...out.values()]
  }

  /** The list first; asked for something it does not have ("sitar"), the network's search. */
  override async search(q: SourceQuery, signal?: AbortSignal): Promise<SourceTrack[]> {
    const here = await super.search(q, signal)
    if (here.length >= 6 || !q.terms || q.terms === 'background') return here
    const rows = await this.#list(
      `${API}/tracks/search?query=${encodeURIComponent(q.terms)}&limit=100&${APP}`,
      signal,
    ).catch((err: unknown) => {
      if (signal?.aborted) throw err
      return []
    })
    const ids = new Set(here.map((t) => t.id))
    const more = rows.map((r) => mapAudius(r)).filter((t) => t !== undefined && !ids.has(t.id))
    return [...here, ...(more as SourceTrack[])].slice(0, q.limit)
  }
}
