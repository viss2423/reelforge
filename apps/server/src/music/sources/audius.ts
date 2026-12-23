/**
 * Audius: an open music network with a public API (https://docs.audius.org, no key). Artists
 * set the licence of each upload; only CC BY and CC0 songs are used. This is where the new
 * songs come from: the week's, the month's and the all-time most played of every genre, then
 * the other songs of the artists found there (who gives away one song gives away more, and few
 * of them chart), with the tempo, key and mood the network measured.
 */
import type { MusicMood } from '@reelforge/core'
import { z } from 'zod'
import { creditLine, licenceFromCode } from '../licence.ts'
import { type FetchLike, getJson, RateGate } from '../net.ts'
import type { SourceQuery, SourceTrack } from '../types.ts'
import { CatalogueSource, moodTags, type CatalogueOptions } from './catalogue.ts'

const API = 'https://api.audius.co/v1'
const APP = 'app_name=ReelForge'

/** Those with the most free songs first: a new host can use the list while it is read. */
const GENRES = [
  '',
  'Rock',
  'Lo-Fi',
  'Pop',
  'Electronic',
  'Hip-Hop/Rap',
  'House',
  'Deep House',
  'Ambient',
  'Trap',
  'R&B/Soul',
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
  user: z.object({ id: z.string().nullish(), name: z.string().nullish() }).nullish(),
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
/** No generated music (owner rule), and no loops. */
const GENERATED =
  /\b(suno|udio|a\.?i\.?[\s_-]?(music|generated|song|cover|assisted|artist)|(made|generated|created)[\s_-](with|by)[\s_-]a\.?i)\b/i
const LOOP = /^\s*(loop|beat|untitled)\s*#?\d+\s*$/i
/** What may follow a dash or stand before "version" in the title of one's own song. */
const OWN_VERSION =
  /^(the )?(official|original|extended|instrumental|acoustic|radio|short|long|full|album|single|demo|live|alternate|alternative|piano|orchestral|remaster(ed)?|re-?recorded|pt|part|vol|volume|chapter|act|intro|outro|interlude|prelude|theme|main|day|night|morning|evening|slow|fast|soft|dark|chill|lo-?fi|club|dance|edit|mix|ep|no|bonus)\b|^[\divx]+\b/i

const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/**
 * A title that credits somebody else: "Song - Singer" from an uploader who is neither, "(Singer
 * Version)", "(From Film)". Such uploads are film and chart songs ticked CC BY by a fan.
 */
export const creditsAnother = (title: string, uploader: string): boolean => {
  if (/[([]\s*from\b/i.test(title)) return true
  const version = /[([]\s*([^)\]]+?)\s+version\s*[)\]]/i.exec(title)?.[1]
  if (version && !OWN_VERSION.test(version)) return true
  const parts = title.split(/\s+[-–—]\s+/)
  if (parts.length < 2) return false
  const me = plain(uploader)
  if (me && parts.some((p) => plain(p).includes(me) || (plain(p) && me.includes(plain(p)))))
    return false
  const last = parts.at(-1)!.trim()
  return !OWN_VERSION.test(last)
}

/** Artists whose other songs are read, and the songs kept of each. */
const ARTISTS = 40
const SONGS_PER_ARTIST = 60
/** More uploads than this in three months is a feed, not releases: only its best are kept. */
const FLOOD = 20
const FLOOD_KEEPS = 3
const QUARTER_MS = 92 * 86_400_000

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
  if (GENERATED.test(`${t.title} ${t.tags ?? ''} ${t.genre ?? ''}`) || LOOP.test(t.title))
    return undefined
  if (creditsAnother(t.title, t.user?.name ?? '')) return undefined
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
  /** Answers of the network's own search: the same words are asked once a day. */
  readonly #asked = new Map<string, { at: number; tracks: SourceTrack[] }>()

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
    const artists = new Map<string, string>()
    /** Uploaders who passed off someone else's song once: nothing of theirs is used. */
    const distrusted = new Set<string>()
    const add = (row: unknown, place: number): void => {
      const user = Track.safeParse(row).data
      const id = user?.user?.id
      if (id && passesOff(user)) distrusted.add(id)
      const t = mapAudius(row, place)
      if (!t) return
      if (id) artists.set(id, t.artist)
      if ((out.get(t.id)?.popularity ?? -1) < t.popularity!) out.set(t.id, t)
    }
    const kept = (): SourceTrack[] => {
      const bad = new Set([...distrusted].map((id) => artists.get(id)))
      return withoutFloods(
        [...out.values()].filter((t) => !bad.has(t.artist)),
        Date.now(),
      )
    }
    // Asked together, sent one after the other by the gate.
    await Promise.all(
      GENRES.flatMap((genre) => TIMES.map((time) => ({ time, genre }))).map(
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
              add(row, place)
            })
            this.partial(kept())
          } catch (err) {
            if (signal?.aborted) throw err
            failed = err
          }
        },
      ),
    )
    if (!out.size && failed) throw failed
    await Promise.all(
      [...artists.keys()]
        .filter((id) => !distrusted.has(id))
        .slice(0, ARTISTS)
        .map(async (id) => {
          try {
            const rows = await this.#list(
              `${API}/users/${encodeURIComponent(id)}/tracks?sort=date&limit=${SONGS_PER_ARTIST}&${APP}`,
              signal,
            )
            for (const row of rows) add(row, 0)
          } catch (err) {
            // The charts are enough of a list.
            if (signal?.aborted) throw err
          }
        }),
    )
    return kept()
  }

  /** The list first; asked for something it does not have ("sitar"), the network's search. */
  override async search(q: SourceQuery, signal?: AbortSignal): Promise<SourceTrack[]> {
    const here = await super.search(q, signal)
    if (here.length >= 6 || !q.terms || q.terms === 'background') return here
    let found = this.#asked.get(q.terms)
    if (!found || Date.now() - found.at > 86_400_000)
      try {
        const rows = await this.#list(
          `${API}/tracks/search?query=${encodeURIComponent(q.terms)}&limit=100&${APP}`,
          signal,
        )
        found = {
          at: Date.now(),
          tracks: rows.map((r) => mapAudius(r)).filter((t) => t !== undefined),
        }
        this.#asked.set(q.terms, found)
        if (this.#asked.size > 200) this.#asked.delete(this.#asked.keys().next().value!)
      } catch (err) {
        if (signal?.aborted && !here.length) throw err
      }
    const ids = new Set(here.map((t) => t.id))
    return [...here, ...(found?.tracks ?? []).filter((t) => !ids.has(t.id))].slice(0, q.limit)
  }
}

/** The upload is under a free licence, but the song is somebody else's. */
const passesOff = (t: z.infer<typeof Track>): boolean =>
  (t.license === 'Attribution CC BY' || /CC0/i.test(t.license ?? '')) &&
  creditsAnother(t.title, t.user?.name ?? '')

/** Someone who uploads every day gets their most played songs in, not all of them. */
const withoutFloods = (tracks: readonly SourceTrack[], now: number): SourceTrack[] => {
  const by = new Map<string, SourceTrack[]>()
  for (const t of tracks) by.set(t.artist, [...(by.get(t.artist) ?? []), t])
  return [...by.values()].flatMap((list) => {
    const lately = list.filter((t) => now - Date.parse(t.releasedAt ?? '') < QUARTER_MS).length
    if (lately <= FLOOD) return list
    return list.toSorted((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).slice(0, FLOOD_KEEPS)
  })
}
