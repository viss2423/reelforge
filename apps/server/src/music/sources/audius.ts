/**
 * Audius: an open music network with a public API (https://docs.audius.org, no key). Artists
 * set the licence of each upload; only CC BY and CC0 songs are used. This is where the new
 * songs come from: the week's, the month's and the all-time most played of every genre, then
 * the other songs of the artists found there (who gives away one song gives away more, and few
 * of them chart), with the tempo, key and mood the network measured.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { MusicMood } from '@reelforge/core'
import { z } from 'zod'
import { creditLine, licenceFromCode } from '../licence.ts'
import { type FetchLike, getJson, RateGate } from '../net.ts'
import type { SourceQuery, SourceTrack } from '../types.ts'
import { CatalogueSource, moodTags, type CatalogueOptions } from './catalogue.ts'
import { COPIED, creditsAnother, GENERATOR_LABEL, stylesIn, unfit } from './screen.ts'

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
  'Tech House',
  'Tropical House',
  'Progressive House',
  'Techno',
  'Trance',
  'Downtempo',
  'Disco',
  'Funk',
  'Phonk',
  'Dancehall',
  'Reggae',
  'Jersey Club',
  'Moombahton',
  'Glitch Hop',
  'Electro',
  'Vaporwave',
  'Punk',
  'Metal',
  'Blues',
  'Classical',
  'Experimental',
  'Devotional',
] as const
const TIMES = ['week', 'month', 'allTime'] as const
/**
 * The charts are a hundred songs a genre and one in a hundred is free. The network's search goes
 * further down the same genres, most played first and newest first.
 */
const DEEPER = [
  ...[0, 100, 200].map((offset) => ({ sort: 'popular', offset })),
  { sort: 'recent', offset: 100 },
]
/** Not in the first reading of a new host: some 600 requests in a row is what the network allows. */
const DEEPEST = [
  ...[300, 400].map((offset) => ({ sort: 'popular', offset })),
  ...[200, 300, 400].map((offset) => ({ sort: 'recent', offset })),
]
/** Up to a hundred new songs a day each: two months of them need more than four pages. */
const BUSY = [
  'Pop',
  'Electronic',
  'Hip-Hop/Rap',
  'R&B/Soul',
  'House',
  'Rock',
  'Alternative',
  'Trap',
]
/** Everything new of a genre fits in one answer a day, and one in 400 songs is free: none is missed. */
const NEWEST = GENRES.filter(Boolean).map(
  (genre) => `genre=${encodeURIComponent(genre)}&sort_method=recent&offset=0`,
)
/** Somebody who gave a song away in the last year is looked at on every reading. */
const ACTIVE_MS = 365 * 86_400_000
/** Styles that are a word in the title or tags there, not a genre of their own. */
const WORDS = [
  'indian',
  'bollywood',
  'punjabi',
  'hindi',
  'sitar',
  'tabla',
  'bhangra',
  'desi',
  'desi hip hop',
  'malayalam rap',
  'carnatic',
  'phonk',
  'drill',
  'afrobeat',
  'amapiano',
  'reggaeton',
  'synthwave',
  'chillhop',
  'jazzhop',
  'boom bap',
  'uk garage',
  'instrumental',
  'indie pop',
  'female vocals',
  'acoustic song',
  'original song',
  'soul singer',
  'royalty free',
  'creative commons',
  'summer',
  'travel',
  'cinematic',
  'christmas',
] as const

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
  user: z
    .object({
      id: z.string().nullish(),
      name: z.string().nullish(),
      bio: z.string().nullish(),
    })
    .nullish(),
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
  is_available: z.boolean().nullish(),
  is_ai_generated: z.boolean().nullish(),
  is_ai_labeled: z.boolean().nullish(),
  parental_warning_type: z.string().nullish(),
  ai_attribution_user_id: z.union([z.string(), z.number()]).nullish(),
  cover_original_song_title: z.string().nullish(),
  cover_original_artist: z.string().nullish(),
  allowed_api_keys: z.array(z.unknown()).nullish(),
  orig_filename: z.string().nullish(),
  description: z.string().nullish(),
})
const List = z.object({ data: z.array(z.unknown()).nullish() })

/** File names a downloader gives: the upload is a copy of somebody's video. */
const RIPPED =
  /yt[\s_-]?down|youtube|y2mate|ytmp3|savefrom|soundcloud|spotif|tiktok|ssstik|mp3juice/i

/** Artists whose other songs are read, and the songs kept of each. */
const ARTISTS = 250
/**
 * A new host reads everything once. After that each reading (two a day) takes the charts and
 * this share of the rest: all of it is read again every week, at a tenth of the traffic.
 */
const TURNS = 14
const turnOf = <T>(all: readonly T[], turn: number | undefined): T[] =>
  turn === undefined ? [...all] : all.filter((_, i) => i % TURNS === turn)

const SONGS_PER_ARTIST = 60
/** Songs asked about in one request. */
const AT_ONCE = 50
/** More uploads than this in three months is a feed, not releases: only its best are kept. */
const FLOOD = 20
const FLOOD_KEEPS = 3
const QUARTER_MS = 92 * 86_400_000

/** A list this long has been read whole at least once. */
const SETTLED = 100
const MIN_SECONDS = 40
const MAX_SECONDS = 600

/** Lower-case words of a tag list ("Lo-Fi,chill beats" → lo-fi, lofi, chill, beats). */
const words = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[,/&\s]+/)
    .filter((w) => w.length > 1)

const nameOf = (t: z.infer<typeof Track>): string => t.user?.name?.trim().slice(0, 200) ?? ''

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
  // The network's own marks: made with AI, a cover, or limited to apps the artist chose.
  if (t.is_ai_generated || t.is_ai_labeled || t.ai_attribution_user_id) return undefined
  if (t.cover_original_song_title || t.cover_original_artist || t.is_available === false)
    return undefined
  if (t.allowed_api_keys?.length) return undefined
  // Saved off a video site by the uploader: not theirs, whatever the licence box says.
  if (RIPPED.test(t.orig_filename ?? '') || labelled(t)) return undefined
  // The profile too: "AI-assisted music creator" is said there and on none of the songs.
  const note = `${t.genre ?? ''} | ${t.description?.slice(0, 600) ?? ''} | ${t.user?.bio ?? ''}`
  if (unfit({ title: t.title, artist: t.user?.name ?? '', tags: (t.tags ?? '').split(','), note }))
    return undefined
  if (creditsAnother(t.title, t.user?.name ?? '')) return undefined
  const title = t.title.trim().slice(0, 200) || 'Untitled'
  const artist = nameOf(t)
  const pageUrl = t.permalink ? `https://audius.co${t.permalink}` : undefined
  const genres = t.genre ? [t.genre.toLowerCase(), ...words(t.genre)] : []
  const lofi = /lo-?fi/i.test(`${t.genre} ${t.tags}`)
  const { styles, moods } = stylesIn([t.genre ?? '', ...(t.tags ?? '').split(',')])
  const tags = [
    ...new Set([
      ...words(t.tags ?? ''),
      ...(/^explicit$/i.test(t.parental_warning_type ?? '') ? ['explicit'] : []),
      ...moodTags([
        ...(MOOD[(t.mood ?? '').toLowerCase()] ?? []),
        ...(lofi ? (['lofi', 'chill'] as const) : []),
        ...(t.mood ? [] : moods),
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
    genres: [...new Set([...genres, ...styles])],
    ...(tags.includes('instrumental') ? { instrumental: true } : {}),
    ...(released ? { releasedAt: released } : {}),
    popularity: Math.round(Math.max(plays, trending) * 100) / 100,
    cached: false,
    analyzed: false,
    audioUrl: `${API}/tracks/${encodeURIComponent(t.id)}/stream?${APP}`,
  }
}

const Verdict = z.object({ name: z.string(), out: z.boolean() })
type Verdict = z.infer<typeof Verdict>

const namesOut = (judged: ReadonlyMap<string, Verdict>): Set<string> =>
  new Set([...judged.values()].filter((v) => v.out).map((v) => v.name))

export class AudiusSource extends CatalogueSource {
  readonly id = 'audius'
  readonly name = 'Audius'
  readonly homepage = 'https://audius.co'
  readonly #fetch: FetchLike
  readonly #gate: RateGate
  /** Answers of the network's own search: the same words are asked once a day. */
  readonly #asked = new Map<string, { at: number; tracks: SourceTrack[] }>()

  readonly #judgedFile: string | undefined
  /** Uploaders whose songs were looked through, by id; kept between runs. */
  #judged: Promise<Map<string, Verdict>> | undefined

  constructor(opts: CatalogueOptions & { fetch?: FetchLike; gate?: RateGate } = {}) {
    super(opts)
    this.#judgedFile = opts.file && `${opts.file}.uploaders`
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

  #uploaders(): Promise<Map<string, Verdict>> {
    return (this.#judged ??= (async () => {
      try {
        const saved: unknown = JSON.parse(await readFile(this.#judgedFile!, 'utf8'))
        return new Map(z.array(z.tuple([z.string(), Verdict])).parse(saved))
      } catch {
        // None so far.
        return new Map<string, Verdict>()
      }
    })())
  }

  async #remember(judged: ReadonlyMap<string, Verdict>): Promise<void> {
    if (!this.#judgedFile) return
    await mkdir(path.dirname(this.#judgedFile), { recursive: true })
    const tmp = `${this.#judgedFile}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify([...judged]))
    await rename(tmp, this.#judgedFile)
  }

  /** The list may be from before an uploader was looked through. */
  protected override async takes(): Promise<(t: SourceTrack) => boolean> {
    const left = await this.leftOut()
    return (t) => !left(t)
  }

  /** Also for songs fetched before their uploader was looked through. */
  async leftOut(): Promise<(t: Pick<SourceTrack, 'artist'>) => boolean> {
    const names = namesOut(await this.#uploaders())
    return (t) => names.has(t.artist)
  }

  protected async load(signal?: AbortSignal): Promise<SourceTrack[]> {
    // What was found before stays, with what is read about it now.
    const doubtful = new Set(
      this.known.filter((t) => creditsAnother(t.title, t.artist)).map((t) => t.artist),
    )
    const out = new Map(
      this.known.filter((t) => !doubtful.has(t.artist)).map((t) => [t.id, t] as const),
    )
    const again = new Set<string>()
    const judged = await this.#uploaders()
    const turn = out.size >= SETTLED ? Math.floor(Date.now() / 43_200_000) % TURNS : undefined
    let read = 0
    let failed: unknown
    const artists = new Map<string, string>()
    /** Uploaders who passed off someone else's song once: nothing of theirs is used. */
    const distrusted = new Set<string>()
    const add = (row: unknown, place: number): void => {
      const user = Track.safeParse(row).data
      const id = user?.user?.id
      if (id && passesOff(user)) distrusted.add(id)
      if (id && declared(user)) judged.set(id, { name: nameOf(user), out: true })
      const t = mapAudius(row, place)
      if (!t) return
      if (id) artists.set(id, t.artist)
      if (!again.has(t.id) || (out.get(t.id)?.popularity ?? -1) < t.popularity!) out.set(t.id, t)
      again.add(t.id)
    }
    const kept = (): SourceTrack[] => {
      const bad = namesOut(judged)
      for (const id of distrusted) bad.add(artists.get(id) ?? '')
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
            read++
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
    if (!read && failed) throw failed
    const found = [
      ...GENRES.filter(Boolean).flatMap((genre) =>
        [...DEEPER, ...(turn === undefined ? [] : DEEPEST)].map(
          (d) => `genre=${encodeURIComponent(genre)}&sort_method=${d.sort}&offset=${d.offset}`,
        ),
      ),
      ...(turn === undefined ? [] : BUSY).flatMap((genre) =>
        [500, 600, 700, 800, 900].map(
          (offset) => `genre=${encodeURIComponent(genre)}&sort_method=recent&offset=${offset}`,
        ),
      ),
      ...WORDS.flatMap((w) =>
        [0, 100].map((offset) => `query=${encodeURIComponent(w)}&offset=${offset}`),
      ),
    ]
    const search = (list: readonly string[]) =>
      Promise.all(
        list.map(async (q) => {
          try {
            const rows = await this.#list(`${API}/tracks/search?${q}&limit=100&${APP}`, signal)
            for (const row of rows) add(row, 0)
            this.partial(kept())
          } catch (err) {
            if (signal?.aborted) throw err
          }
        }),
      )
    const looked = new Set<string>()
    const lookAt = (ids: readonly string[]) =>
      Promise.all(
        ids.map(async (id) => {
          if (looked.has(id)) return
          looked.add(id)
          try {
            const rows = await this.#list(
              `${API}/users/${encodeURIComponent(id)}/tracks?sort=date&limit=${SONGS_PER_ARTIST}&${APP}`,
              signal,
            )
            for (const row of rows) add(row, 0)
            const uploads = rows.flatMap((row) => Track.safeParse(row).data ?? [])
            if (!judged.get(id)?.out)
              judged.set(id, {
                name: artists.get(id) ?? judged.get(id)!.name,
                out: carriesLabels(uploads),
              })
          } catch (err) {
            // The charts are enough of a list.
            if (signal?.aborted) throw err
          }
        }),
      )
    /** Somebody new is read at once: what they are shows in their other uploads. */
    const unread = (): string[] =>
      [...artists.keys()].filter((id) => !distrusted.has(id) && !judged.has(id)).slice(0, ARTISTS)
    // Those in the charts first: they bring the most songs, and the network may end a long reading.
    await search(NEWEST.filter((_, i) => turn === undefined || i % 2 === turn % 2))
    await lookAt(unread())
    await search(turnOf(found, turn))
    // Whose songs were in the list before and nobody looked through: one song of each tells who.
    const names = new Set([...artists.values(), ...[...judged.values()].map((v) => v.name)])
    const whose = new Map<string, string>()
    for (const t of out.values()) if (!names.has(t.artist)) whose.set(t.artist, t.id.split(':')[1]!)
    const some = [...whose.values()].slice(0, ARTISTS)
    for (let i = 0; i < some.length; i += AT_ONCE)
      try {
        const ids = some.slice(i, i + AT_ONCE).map((id) => `id=${encodeURIComponent(id)}`)
        for (const row of await this.#list(`${API}/tracks?${ids.join('&')}&${APP}`, signal))
          add(row, 0)
      } catch (err) {
        if (signal?.aborted) throw err
      }
    const lately = new Set(
      [...out.values()]
        .filter((t) => Date.now() - Date.parse(t.releasedAt ?? '') < ACTIVE_MS)
        .map((t) => t.artist),
    )
    // Also those who are in no chart today.
    const active = [...judged]
      .filter(([id, v]) => !v.out && !distrusted.has(id) && lately.has(v.name))
      .map(([id]) => id)
      .slice(0, ARTISTS)
    const others = [...artists.keys()]
      .filter((id) => judged.has(id) && !judged.get(id)!.out && !distrusted.has(id))
      .filter((id) => !active.includes(id))
      .slice(0, ARTISTS)
    await lookAt([...unread(), ...active, ...turnOf(others, turn)])
    await this.#remember(judged)
    if (turn === undefined) return kept()
    // A reading that ended early did not look through everybody new: their songs wait for the next.
    const seen = new Set([...judged.values()].map((v) => v.name))
    const before = new Set(this.known.map((t) => t.id))
    return kept().filter((t) => before.has(t.id) || seen.has(t.artist))
  }

  /** The network's own search, for words the list does not have ("sitar"). */
  async deeper(q: SourceQuery, signal?: AbortSignal): Promise<SourceTrack[]> {
    if (!q.terms || q.terms === 'background') return []
    const before = this.#asked.get(q.terms)
    if (before && Date.now() - before.at < 86_400_000) return before.tracks
    const rows = await this.#list(
      `${API}/tracks/search?query=${encodeURIComponent(q.terms)}&limit=100&${APP}`,
      signal,
    )
    const judged = await this.#uploaders()
    let found = false
    for (const row of rows) {
      const t = Track.safeParse(row).data
      if (!t?.user?.id || judged.get(t.user.id)?.out || !declared(t)) continue
      judged.set(t.user.id, { name: nameOf(t), out: true })
      found = true
    }
    if (found) await this.#remember(judged)
    const bad = namesOut(judged)
    const tracks = rows
      .map((r) => mapAudius(r))
      .filter((t) => t !== undefined)
      .filter((t) => !bad.has(t.artist))
    this.#asked.set(q.terms, { at: Date.now(), tracks })
    if (this.#asked.size > 200) this.#asked.delete(this.#asked.keys().next().value!)
    return tracks
  }
}

type Upload = z.infer<typeof Track>

/** Carries a generator's label, in the title or the name of the file, or its uploader says so. */
const labelled = (t: Upload): boolean =>
  (t.orig_filename ?? '').search(GENERATOR_LABEL) >= 0 ||
  unfit({ title: t.title, tags: (t.tags ?? '').split(',') }) === 'generated'

/**
 * Uploaders whose songs carry a generator's labels: on a good part of what they put out, or on
 * some of it while more comes out every month than anybody writes. By the day of release, not of
 * upload: a musician who joins with the work of years puts it all up in a day.
 */
const FEW = 3
const GOOD_PART = 0.2
const SOME = 0.05
const PER_MONTH = 20
const MONTH_MS = 30 * 86_400_000
const carriesLabels = (songs: readonly Upload[]): boolean => {
  const marked = songs.filter(labelled).length
  if (marked < FEW) return false
  const share = marked / songs.length
  if (share >= GOOD_PART) return true
  const days = songs
    .map((t) => Date.parse(t.release_date ?? t.created_at ?? ''))
    .filter((d) => Number.isFinite(d))
  const months = Math.max(1, (Math.max(...days) - Math.min(...days)) / MONTH_MS)
  return share >= SOME && days.length / months > PER_MONTH
}

/** Somebody else made the song, and it is given away as free. */
const passesOff = (t: Upload): boolean =>
  (t.license === 'Attribution CC BY' || /CC0/i.test(t.license ?? '')) &&
  (creditsAnother(t.title, t.user?.name ?? '') || COPIED.test(t.title))

/** The network's own mark, or the uploader's profile: enough by itself. */
const declared = (t: Upload): boolean =>
  Boolean(t.is_ai_generated || t.is_ai_labeled || t.ai_attribution_user_id) ||
  unfit({ title: '', artist: t.user?.name ?? '', note: t.user?.bio ?? '' }) === 'generated'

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
