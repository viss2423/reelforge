/**
 * Automatic music: royalty-free library search, suggestions ranked for a reel, chorus
 * detection, previews and import as a project asset.
 *
 * Public API (for the HTTP routes, the `music.suggest` job and the Auto Edit flow):
 *
 * - `suggestMusic(ctx, request)` → ranked tracks; the best few are downloaded and analysed
 *   (BPM, energy, chorus) so the first pick can be inserted immediately.
 * - `importMusic(ctx, trackId, { length })` → a new audio Asset (with `music` licence
 *   metadata, beats and the chorus section) + the analysis; probe runs next.
 * - `musicServiceFor(paths, tools)` → the shared MusicService (search, preview, sources).
 *
 * Insert the imported asset with core `insertMusicClip` (trim to the reel, chorus start,
 * fades, beat markers, duck under speech).
 */
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  type Asset,
  type JobKind,
  type LibraryTrack,
  type MusicImportResult,
  type MusicSearchQuery,
  type MusicSourceInfo,
  MusicSuggestRequest,
  type MusicSuggestResult,
  newId,
  type RankedTrack,
  type ServerEvent,
  type TrendSoundProfile,
} from '@reelforge/core'
import type { DataPaths, JobDefinition, Logger, Store, Toolchain } from '../contracts.ts'
import { assetDir, assetFile } from '../paths.ts'
import { MusicLibrary, type TrackAnalysis } from './library.ts'
import type { Section } from './sections.ts'
import { findBeatModel, type NeuralBeatModel } from '../ai/beats/index.ts'
import { type FetchLike, RateGate } from './net.ts'
import {
  dedupeTracks,
  rankTracks,
  spreadArtists,
  newness,
  styleFit,
  type RankQuery,
} from './rank.ts'
import {
  DAILY,
  DAILY_PER_ARTIST,
  FIRST_SONGS,
  holds,
  line,
  newest,
  type Shelf,
  SHELVES,
  songOf,
  wants,
} from './shelves.ts'
import { rude, unasked } from './unasked.ts'
import { freshness } from './sources/catalogue.ts'
import { ArchiveSource } from './sources/archive.ts'
import { AudiusSource } from './sources/audius.ts'
import { CommonsSource } from './sources/commons.ts'
import { HandpickedSource, mayClaim } from './sources/handpicked.ts'
import { IncompetechSource } from './sources/incompetech.ts'
import { JamendoSource } from './sources/jamendo.ts'
import { OpenAudioSource } from './sources/openaudio.ts'
import { OpenverseSource } from './sources/openverse.ts'
import { ScottBuckleySource } from './sources/scottbuckley.ts'
import {
  MOODS,
  type MusicSource,
  related,
  type SourceQuery,
  type SourceTrack,
  tokens,
  wordsOf,
} from './types.ts'

export { MusicLibrary } from './library.ts'
export type { MusicSource, SourceTrack } from './types.ts'

export interface MusicServiceOptions {
  dir: string
  ffmpeg: string
  /** Defaults to every source in `sources/` (Jamendo only with a client id); [] when offline. */
  sources?: readonly MusicSource[]
  jamendoClientId?: string | undefined
  online?: boolean
  log?: Logger
  fetch?: FetchLike
  maxCacheBytes?: number
  now?: () => number
  /** The neural beat model, where it is installed (beats of stocked songs). */
  beatModel?: () => NeuralBeatModel | undefined
  /** Today's trending sounds (from the trend engine), best first; [] when unknown. */
  trendSounds?: () => readonly TrendSoundProfile[]
  /** How many reels use each track id already. */
  usedTracks?: () => ReadonlyMap<string, number>
  /** The host is working for somebody: better beats for stocked songs wait for another day. */
  busy?: () => boolean
  /** False on battery: songs are fetched ahead only on mains power. */
  mains?: () => Promise<boolean>
  /** Songs fetched ahead per day once every shelf has its first ones. */
  stockPerDay?: number
}

/** How many of today's top sounds trend order compares against. */
const TREND_SOUNDS = 5
/** Songs fetched on top of the ones needed, in case some are slow to arrive. */
const SPARES = 3
/** After this long one ready song is enough, and after the maximum none is waited for. */
const PATIENCE_MS = 5_000
const ANALYZE_MAX_MS = 45_000
/** Songs one `stock` run fetches, every 20 minutes. */
const SONGS_PER_RUN = 10
/** Of a host that has enough to choose from: it is in use, and the rest can wait for the next run. */
const SONGS_PER_RUN_LATER = 2
const ENOUGH_SONGS = 60
/** The rest of the shelves fills over days, not in one night. */
const SONGS_PER_DAY = 10
const DAY_MS = 86_400_000
const BUSY_CHECK_MS = 500
/** Asking Windows costs about a second of processor time. */
const POWER_CHECK_MS = 120_000
/** A shelf that took this many times its songs and is still not full stays as it is. */
const MISFITS = 3
/** Songs a `stock` run gives better beats: some 35 s of processor time each, on one core. */
const REFINE_PER_RUN = 12
/** A long one costs minutes, for the half minute of it that a reel uses. */
const REFINE_MAX = 6 * 60_000_000

/** What import needs from the host (a JobContext or the HTTP deps both fit). */
export interface ImportContext {
  paths: DataPaths
  store: Pick<Store, 'putAsset'>
  emit(event: ServerEvent): void
  enqueue(kind: JobKind, payload: unknown, opts?: { assetId?: string }): unknown
}

const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
}

// Control characters plus the characters Windows forbids in file names.
// oxlint-disable-next-line no-control-regex -- stripping control characters is the point
const UNSAFE_NAME = /[\u0000-\u001f<>:"/\\|?*]+/g

const safeName = (s: string) =>
  s.replace(UNSAFE_NAME, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || 'Music'

/**
 * Songs the host has played through come before songs it only knows by name, when they fit
 * about as well: they start at once and are known to be good.
 */
const readyFirst = (tracks: RankedTrack[]): RankedTrack[] => {
  const worth = (t: RankedTrack) => t.score + (t.analyzed ? 0.15 : 0)
  return tracks.toSorted((a, b) => worth(b) - worth(a))
}

/** How well a song fits words: its style first ("house" before "Gingerbread House"), then near ones. */
const fit = (t: LibraryTrack, words: readonly string[]): number => {
  const { style, all } = wordsOf(t)
  const hit = words.reduce((n, w) => n + (style.has(w) ? 1 : all.has(w) ? 0.7 : 0), 0)
  return hit || (related(words).some((w) => all.has(w)) ? 0.5 : 0)
}

/** How many of the words a song has: in its style, or at least in its name. */
const has = (t: LibraryTrack, words: readonly string[]): number => {
  const { style, all } = wordsOf(t)
  return words.reduce((n, w) => n + (style.has(w) ? 1 : all.has(w) ? 0.7 : 0), 0)
}

/** Whether somebody means this song: "kesariya", "blinding lights by the weeknd". */
const names = (said: string, s: { title: string; artist?: string | undefined }): boolean => {
  const key = (x: string) => tokens(x.replace(/[([].*$/, '')).join(' ')
  const [title, by] = said.split(/ by /i)
  return (
    key(s.title).length > 1 &&
    key(s.title) === key(title!) &&
    (!by || key(s.artist ?? '').includes(key(by)))
  )
}

/** For listening, not for a reel; only when it is asked for by name. */
const SOLEMN = ['raga', 'hindustani', 'carnatic']
const LIVELY = ['bhangra', 'dhol', 'bollywood', 'desi', 'indianfusion', 'festive']
const HOME_OF_INDIAN = ['indian', ...LIVELY]

/** Words of a wish that every song meets. */
const ANY_SONG = new Set(
  (
    'song songs music track tracks tune soundtrack audio beat beats some any the and with for from ' +
    'like that this please good nice best cool another different other new newer more something vibe vibes background'
  ).split(' '),
)

const newestFirst = (tracks: readonly LibraryTrack[], now: number): LibraryTrack[] => {
  const score = (t: LibraryTrack) => freshness(t.releasedAt, now) + 0.8 * (t.popularity ?? 0)
  return spreadArtists(
    tracks
      .map((t) => ({ t, artist: t.artist, score: score(t) }))
      .toSorted((a, b) => b.score - a.score),
    0.25,
  ).map((x) => x.t)
}

interface StockLog {
  exchanged?: number
  /** Start of the day counted, and the songs fetched in it beyond the first ones. */
  day?: number
  songs?: number
  /** Of that day: styles that had their new song, and whose songs came in. */
  styles?: string[]
  artists?: string[]
  /** Whose songs came in as the new one of a style in the last seven days. */
  daily?: { artist: string; at: number }[]
}

/**
 * How far behind the best a song may be for its rise to decide. What lies between them is newness
 * and how much it is played: it has to go with the pictures at least as well.
 */
const BUILDS = 0.15

const part = (s: Section) => ({
  start: s.start,
  end: s.end,
  ...(s.rise === undefined ? {} : { rise: s.rise }),
  ...(s.soft ? { soft: true } : {}),
})

export class MusicService {
  readonly library: MusicLibrary
  readonly #log: Logger | undefined
  readonly #trendSounds: () => readonly TrendSoundProfile[]
  readonly #usedTracks: () => ReadonlyMap<string, number>
  readonly #busy: () => boolean
  readonly #mains: () => Promise<boolean>
  /** Songs no light version could be made of since the start. */
  readonly #heavy = new Set<string>()
  /** Why no songs are fetched ahead, as last logged. */
  #resting: string | undefined
  readonly #perDay: number
  #stocking: Promise<number> | undefined
  /** Songs fetched by this run so far. */
  #stocked = 0
  readonly #now: () => number

  constructor(opts: MusicServiceOptions) {
    const f = opts.fetch ? { fetch: opts.fetch } : {}
    const list = (name: string): string => path.join(opts.dir, 'catalogues', `${name}.json`)
    const sources =
      opts.sources ??
      (opts.online === false
        ? []
        : [
            new AudiusSource({ ...f, file: list('audius-4'), seed: list('audius-3') }),
            new CommonsSource({ ...f, file: list('commons-2'), seed: list('commons') }),
            new OpenAudioSource({ ...f, file: list('openaudio') }),
            new ArchiveSource({ ...f, file: list('archive') }),
            new ScottBuckleySource({ ...f, file: list('scottbuckley') }),
            new HandpickedSource(),
            new IncompetechSource({ ...f, file: list('incompetech') }),
            new OpenverseSource({
              ...f,
              gate: new RateGate(
                4_000,
                opts.now,
                path.join(opts.dir, 'catalogues', 'openverse.wait'),
              ),
            }),
            new JamendoSource({ clientId: opts.jamendoClientId, ...f }),
          ])
    this.#log = opts.log
    this.#trendSounds = opts.trendSounds ?? (() => [])
    this.#usedTracks = opts.usedTracks ?? (() => new Map())
    this.#busy = opts.busy ?? (() => false)
    this.#mains = opts.mains ?? (async () => true)
    this.#perDay = opts.stockPerDay ?? SONGS_PER_DAY
    this.#now = opts.now ?? Date.now
    this.library = new MusicLibrary({
      dir: opts.dir,
      ffmpeg: opts.ffmpeg,
      sources,
      ...(opts.log ? { log: opts.log } : {}),
      ...f,
      ...(opts.maxCacheBytes !== undefined ? { maxCacheBytes: opts.maxCacheBytes } : {}),
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.beatModel ? { beatModel: opts.beatModel } : {}),
    })
  }

  /** The media of the host, with the songs marked that no new reel should get. */
  async marked(assets: Asset[]): Promise<Asset[]> {
    const left = await this.library.leftOut()
    return assets.map((a) =>
      a.music && left(a.music) ? { ...a, music: { ...a.music, leftOut: true } } : a,
    )
  }

  sources(): MusicSourceInfo[] {
    return this.library.sources.map((s) => {
      const why = s.unavailable()
      return {
        id: s.id,
        name: s.name,
        available: !why,
        ...(why ? { note: why } : {}),
        homepage: s.homepage,
      }
    })
  }

  /** Reads the song lists of a new host before anyone asks for music (a no-op later on). */
  async warm(signal?: AbortSignal): Promise<void> {
    const q: SourceQuery = { terms: '', tags: [], limit: 1 }
    await Promise.allSettled(
      this.library.sources.filter((s) => s.searchTtlMs === 0).map((s) => s.search(q, signal)),
    )
  }

  /** Browse/search the library (metadata only; nothing is downloaded). */
  async search(
    q: MusicSearchQuery,
    signal?: AbortSignal,
  ): Promise<{ tracks: LibraryTrack[]; warnings: string[] }> {
    const profile = q.mood ? MOODS[q.mood] : undefined
    const terms = [q.q, profile?.terms, q.genre].filter(Boolean).join(' ').trim()
    const query: SourceQuery = {
      terms,
      tags: [...(q.genre ? [q.genre.toLowerCase()] : []), ...(profile?.tags.slice(0, 2) ?? [])],
      limit: Math.max(20, q.limit),
    }
    const { tracks, warnings } = await this.library.search(query, {
      timeoutMs: 4500,
      ...(q.source ? { only: q.source } : {}),
      ...(signal ? { signal } : {}),
    })
    const cached = (await this.library.searchCached(tokens(terms))).filter(
      (t) => !q.source || t.source === q.source,
    )
    let wire = await this.library.toWire(dedupeTracks([...tracks, ...cached]))
    if (q.bpmMin !== undefined || q.bpmMax !== undefined)
      wire = wire.filter(
        (t) => t.bpm === undefined || ((q.bpmMin ?? 0) <= t.bpm && t.bpm <= (q.bpmMax ?? 999)),
      )
    if (q.mood || q.q || q.genre)
      wire = readyFirst(
        rankTracks(wire, {
          mood: q.mood,
          vibe: q.q,
          genre: q.genre,
          duration: q.length ?? 30_000_000,
          hasSpeech: q.speech === '1',
          now: this.#now(),
        }),
      )
    // Nothing asked for: what came out last, the most played of it first.
    else wire = newestFirst(wire, this.#now())
    // Words that were typed decide before the mood does: "sitar" in Romantic is a sitar.
    if (q.q && q.genre) {
      const kind = tokens(q.genre)
      const inKind = wire.filter((t) => fit(t, kind) > 0)
      if (inKind.length) wire = inKind
    }
    const asked = tokens(q.q || q.genre)
    if (asked.length) {
      const fits = new Map(wire.map((t) => [t.id, fit(t, asked)]))
      // Asked for by name: rather nothing than songs that have nothing to do with it.
      if (q.q) wire = wire.filter((t) => fits.get(t.id)! > 0)
      wire = wire.toSorted((a, b) => fits.get(b.id)! - fits.get(a.id)!)
    }
    return { tracks: wire.slice(0, q.limit), warnings }
  }

  /** Ranked suggestions for a reel; the best `analyze` are downloaded and analysed. */
  async suggest(
    input: MusicSuggestRequest,
    opts: { signal?: AbortSignal; onProgress?: (p: number, msg: string) => void } = {},
  ): Promise<MusicSuggestResult> {
    const started = performance.now()
    const { asked, ...rest } = input
    if (asked && rest.vibe && !rest.sound)
      return this.#asked({ ...rest, vibe: rest.vibe }, asked, opts)
    const r = MusicSuggestRequest.parse(rest)
    const trend = r.sound
      ? [r.sound]
      : r.order === 'trend'
        ? this.#trendSounds().slice(0, TREND_SOUNDS)
        : []
    // Matching one sound: search in its style when the caller gave no mood/genre.
    const mood = r.mood ?? (r.sound ? r.sound.mood : undefined)
    const genre = r.genre ?? (r.sound ? r.sound.genre : undefined)
    const profile = mood ? MOODS[mood] : undefined
    const terms = [r.vibe, profile?.terms, genre].filter(Boolean).join(' ').trim() || 'background'
    const rq = {
      mood,
      vibe: r.vibe,
      genre,
      targetBpm: r.targetBpm ?? (r.sound?.bpm || undefined),
      duration: r.duration,
      hasSpeech: r.hasSpeech,
      used: this.#usedTracks(),
      now: this.#now(),
      trend,
      styles: r.styles,
      not: r.not,
      heard: r.styles.length ? r.avoid : undefined,
      unlike: r.styles.length && r.avoid[0] ? await this.library.get(r.avoid[0]) : undefined,
    }
    const allowed = <T extends SourceTrack>(ts: T[]) =>
      // One that may bring a claim is for the person to take, who is told so in the list.
      ts.filter(
        (t) => !r.exclude.includes(t.id) && !mayClaim(t.id) && (r.vibe ? !rude(t) : unasked(t)),
      )
    const fresh = <T extends { id: string }>(ts: T[]) => ts.filter((t) => !r.avoid.includes(t.id))
    if (r.fast) {
      // With no mood asked for, any song on the host will do: the ranking picks.
      // The requested recording can be tagged differently from the template.
      // Include its title + artist match in this same cache scan, then retain
      // the usual licence, exclusion, analysis and duration constraints.
      const key = (s?: string) =>
        s?.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() ?? ''
      const title = key(r.sound?.title)
      const artist = key(r.sound?.artist)
      const named = (t: { title: string; artist: string }) =>
        !!title && !!artist && key(t.title) === title && key(t.artist) === artist
      const on = async (words: string[]) =>
        (await this.library.toWire(allowed(await this.library.searchCached(words, named)))).filter(
          (t) => t.analyzed && t.duration >= r.duration,
        )
      // With styles from the pictures the ranking looks at every song: it knows what fits.
      const words = !r.styles.length && (mood || r.vibe || genre) ? tokens(terms) : []
      let ready = await on(words)
      const hasMatches = words.length > 0 && ready.length > 0
      // No song here is in the style of the sound: the nearest one that is, not a long search.
      if (!ready.length && words.length) ready = await on([])
      // One heard lately is better than a minute of searching.
      const unheard = fresh(ready)
      // With styles the ranking weighs it: a fitting song of last week before an unheard misfit.
      if (unheard.length && !r.styles.length)
        ready = ready.filter((t) => named(t) || !r.avoid.includes(t.id))
      if (ready.length) {
        // A single tag hit used to remove the song selector from Remix. Keep
        // that first choice, then fill spare slots from unheard local tracks.
        const matches = new Set(ready.map((t) => t.id))
        if (hasMatches && ready.length < r.limit) {
          const others = fresh(await on([])).filter((t) => !matches.has(t.id))
          ready = dedupeTracks([...ready, ...others])
        }
        const tracks = await Promise.all(
          (r.build
            ? await this.#building(rq, rankTracks(ready, rq), r.duration)
            : rankTracks(ready, rq)
          )
            // When all were heard lately, the one longest ago (`avoid` is newest first).
            .toSorted(
              (x, y) =>
                Number(named(y)) - Number(named(x)) ||
                Number(matches.has(y.id)) - Number(matches.has(x.id)) ||
                (r.styles.length ? 0 : r.avoid.indexOf(y.id) - r.avoid.indexOf(x.id)),
            )
            .slice(0, r.limit)
            .map(async (t) => {
              const section = await this.#section(t.id, r.duration, r.build)
              return section ? { ...t, section } : t
            }),
        )
        return {
          tracks,
          terms,
          warnings: [],
          tookMs: Math.round(performance.now() - started),
        }
      }
    }
    opts.onProgress?.(0.05, 'Searching the music library')
    const { tracks, warnings } = await this.library.search(
      {
        terms,
        tags: [
          ...(genre ? [genre.toLowerCase()] : []),
          ...(r.sound?.tags?.slice(0, 1) ?? []),
          ...(profile?.tags.slice(0, 2) ?? []),
        ],
        instrumental: r.hasSpeech,
        bpm: r.targetBpm ?? (r.sound?.bpm || undefined),
        limit: 20,
      },
      { ...(opts.signal ? { signal: opts.signal } : {}), ...(r.fast ? { timeoutMs: 2200 } : {}) },
    )
    const cached = await this.library.searchCached(tokens(terms))
    let ranked = rankTracks(
      await this.library.toWire(fresh(allowed(dedupeTracks([...tracks, ...cached])))),
      rq,
    )
    // Words nothing matches ("another song like my uncle plays") still get a song.
    if (ranked.length === 0 && r.vibe && !r.sound) {
      const { vibe: _vibe, ...rest } = r
      return this.suggest(rest, opts)
    }
    if (ranked.length === 0) {
      warnings.push(
        this.library.sources.length === 0
          ? 'Online music search is off and nothing is cached yet'
          : 'No royalty-free tracks matched — try another vibe',
      )
      return { tracks: [], terms, warnings, tookMs: Math.round(performance.now() - started) }
    }

    await this.#firstReady(ranked, r.analyze, warnings, opts)
    const top = ranked.slice(0, Math.max(r.limit, r.analyze + SPARES) + 4)
    const refreshed = await this.library.toWire(
      (await Promise.all(top.map((t) => this.library.get(t.id)))).filter((t) => t !== undefined),
    )
    ranked = rankTracks(refreshed, rq)
    // Songs that are ready come first: the first pick goes on the reel without a wait.
    const order =
      r.analyze > 0
        ? [...ranked.filter((t) => t.analyzed), ...ranked.filter((t) => !t.analyzed)]
        : ranked
    // On a cold host each provider may have several tracks behind the same
    // unavailable CDN. Give Auto Edit independent alternatives before importing.
    if (r.fast) {
      const sources = new Set<string>()
      const first = order.filter((t) => {
        if (sources.has(t.source)) return false
        sources.add(t.source)
        return true
      })
      const rest = order.filter((t) => !first.includes(t))
      order.splice(0, order.length, ...first, ...rest)
    }
    const out = await Promise.all(
      order.slice(0, r.limit).map(async (t) => {
        const section = await this.#section(t.id, r.duration, r.build)
        return section ? { ...t, section } : t
      }),
    )
    return { tracks: out, terms, warnings, tookMs: Math.round(performance.now() - started) }
  }

  /**
   * Analyse the best few. Some sources send a song in 3 s and others take a minute, so a
   * few more than needed are started. The best are waited for a moment; after that the first
   * that is ready wins, and the slow ones finish in the background for the next request.
   * Songs from a server that is not answering are tried only when there are no others.
   */
  async #firstReady(
    ranked: readonly LibraryTrack[],
    analyze: number,
    warnings: string[],
    opts: { signal?: AbortSignal; onProgress?: (p: number, msg: string) => void },
    /** Songs that will do are here already: no longer than a moment. */
    spare = false,
  ): Promise<void> {
    const answering = ranked.filter((t) => !this.library.resting(t.id))
    const runners =
      analyze > 0 ? (answering.length ? answering : ranked).slice(0, analyze + SPARES) : []
    let ready = 0
    let ended = 0
    /** How many of the best-ranked are still on their way. */
    let best = analyze
    await new Promise<void>((resolve, reject) => {
      if (!runners.length) return resolve()
      const enough = () => {
        if ((best <= 0 && ready > 0) || ended >= runners.length) resolve()
      }
      const patience = setTimeout(() => {
        if (ready > 0 || spare) resolve()
      }, PATIENCE_MS)
      const limit = setTimeout(resolve, ANALYZE_MAX_MS)
      const stop = () => reject(opts.signal!.reason as Error)
      if (opts.signal?.aborted) return stop()
      opts.signal?.addEventListener('abort', stop, { once: true })
      const begun = Date.now()
      for (const [i, t] of runners.entries())
        void this.library
          .analyze(t.id)
          .then(
            () => {
              ready++
              opts.onProgress?.(
                0.2 + 0.75 * Math.min(1, ready / Math.max(1, analyze)),
                `Analysing ${Math.min(ready, analyze)}/${analyze}`,
              )
              if (Date.now() - begun > PATIENCE_MS) resolve()
            },
            (err: unknown) => {
              warnings.push(`${t.title}: ${err instanceof Error ? err.message : String(err)}`)
              this.#log?.warn({ err, track: t.id }, 'music analysis failed')
            },
          )
          .finally(() => {
            ended++
            if (i < analyze) best--
            enough()
            if (ended === runners.length) {
              clearTimeout(patience)
              clearTimeout(limit)
              opts.signal?.removeEventListener('abort', stop)
            }
          })
    })
  }

  /**
   * A song somebody asked for in words. One that is all of it comes first, then one that is most
   * of it, then one close to it ("hindi": Indian); what the song is not is said with it.
   */
  async #asked(
    input: MusicSuggestRequest & { vibe: string },
    how: 'words' | 'like',
    opts: { signal?: AbortSignal; onProgress?: (p: number, msg: string) => void },
  ): Promise<MusicSuggestResult> {
    const started = performance.now()
    const { vibe, ...rest } = input
    if (how === 'like') {
      // How the songs in the charts sound is known.
      const sound = this.#trendSounds().find((s) => names(vibe, s))
      const { tracks, ...other } = await this.suggest(sound ? { ...rest, sound } : rest, opts)
      return { ...other, tracks: sound ? tracks : tracks.map((t) => ({ ...t, misses: [vibe] })) }
    }
    const r = MusicSuggestRequest.parse(rest)
    const words = [...new Set(tokens(vibe))].filter((w) => !ANY_SONG.has(w))
    if (!words.length) return this.suggest(rest, opts)

    const look = async (terms: readonly string[]) => {
      const { tracks } = await this.library.search(
        { terms: terms.join(' '), tags: [...terms], instrumental: r.hasSpeech, limit: 60 },
        { timeoutMs: 2200, ...(opts.signal ? { signal: opts.signal } : {}) },
      )
      const here = await this.library.searchCached(terms)
      return (await this.library.toWire(dedupeTracks([...tracks, ...here]))).filter(
        (t) => t.duration >= r.duration && has(t, terms) > 0,
      )
    }
    const free = (ts: LibraryTrack[]) =>
      ts.filter(
        // Somebody who asks for a Spanish song gets one.
        (t) => !r.exclude.includes(t.id) && !mayClaim(t.id) && !rude(t),
      )
    const found = await look(words)
    let wanted = words
    let songs = free(found)
    // Those that may bring a claim are more of what was asked for than any other.
    const most = (ts: LibraryTrack[]) => Math.max(0, ...ts.map((t) => has(t, words)))
    const held = most(found.filter((t) => mayClaim(t.id))) > most(songs)
    if (!songs.length) {
      wanted = related(words)
      songs = wanted.length ? free(await look(wanted)) : []
      // Something Indian for "a hindi song" is neither an evening raga nor any song with a sitar.
      if (wanted.includes('indian'))
        for (const good of [
          (t: LibraryTrack) => has(t, HOME_OF_INDIAN) > 0,
          (t: LibraryTrack) => !has(t, SOLEMN),
        ])
          songs = songs.some(good) ? songs.filter(good) : songs
    }
    if (!songs.length) {
      const other = await this.suggest(rest, opts)
      return {
        ...other,
        tracks: other.tracks.map((t) => ({ ...t, misses: words, ...(held ? { held } : {}) })),
      }
    }
    const feel = r.mood ? MOODS[r.mood].tags : []
    const all = Math.max(...songs.map((t) => has(t, wanted)))
    const rank = (ts: LibraryTrack[]) =>
      rankTracks(ts, {
        mood: r.mood,
        duration: r.duration,
        hasSpeech: r.hasSpeech,
        used: this.#usedTracks(),
        now: this.#now(),
        // What it is comes first, then what goes with the pictures.
        styles: [
          ...(wanted === words ? [words] : wanted.includes('indian') ? [LIVELY, wanted] : [wanted]),
          ...r.styles,
        ].slice(0, 5),
        not: r.not.filter((w) => !wanted.includes(w) && !feel.includes(w)),
        heard: r.avoid,
      })
        .map((t) => ({
          t,
          at:
            t.score +
            (wanted === words && has(t, wanted) < all - 0.3 ? -1 : 0) +
            (feel.some((w) => wordsOf(t).style.has(w)) ? 0.35 : 0) +
            // Filed under it by the artist, not one of twenty labels.
            (wanted.some((w) => t.genres.some((g) => tokens(g).includes(w))) ? 0.1 : 0) +
            // Here already: heard at once.
            (t.analyzed ? 0.2 : 0),
        }))
        .toSorted((a, b) => b.at - a.at)
        .map((x) => x.t)
    let ranked = rank(songs)
    const warnings: string[] = []
    if (!ranked[0]!.analyzed) {
      await this.#firstReady(
        ranked,
        Math.min(1, r.analyze),
        warnings,
        opts,
        songs.some((t) => t.analyzed),
      )
      const near = [...ranked.slice(0, 12), ...ranked.slice(12).filter((t) => t.analyzed)]
      const top = await Promise.all(near.map((t) => this.library.get(t.id)))
      const now = rank(await this.library.toWire(top.filter((t) => t !== undefined)))
      ranked = [...now.filter((t) => t.analyzed), ...now.filter((t) => !t.analyzed)]
    }
    const tracks = await Promise.all(
      ranked.slice(0, r.limit).map(async (t) => {
        const section = await this.#section(t.id, r.duration, r.build)
        const misses = words.filter((w) => !wordsOf(t).all.has(w))
        return {
          ...t,
          ...(section ? { section } : {}),
          ...(misses.length ? { misses, ...(held ? { held } : {}) } : {}),
        }
      }),
    )
    return {
      tracks,
      terms: wanted.join(' '),
      warnings,
      tookMs: Math.round(performance.now() - started),
    }
  }

  /**
   * Fills the shelves (shelves.ts): one song for each shelf that has too few, then again, until
   * every shelf has its first songs; the rest follows over days. A run fetches `most` songs. Every song is measured on arrival; what is
   * broken is thrown away, and what sounds different from what its catalogue said does not count
   * for that shelf. Once full, some songs are exchanged for new ones each day. One download at a
   * time, none while the host works for somebody, and none on battery.
   */
  stock(signal?: AbortSignal, most?: number): Promise<number> {
    // A slow evening: the last run is still busy when the next one is due.
    this.#stocking ??= this.#whileIdle(signal, (idle) => this.#stock(idle, most)).finally(
      () => (this.#stocking = undefined),
    )
    return this.#stocking
  }

  /**
   * Runs `work` until the host has something to do for somebody: a reel, an export, new photos.
   * Then it is stopped at once, in the middle of a song too, and goes on at the next turn.
   */
  async #whileIdle(
    signal: AbortSignal | undefined,
    work: (idle: AbortSignal) => Promise<number>,
  ): Promise<number> {
    this.#stocked = 0
    if (this.#busy()) return this.#rest('the host has work to do')
    if (!(await this.#mains())) return this.#rest('the host runs on its battery')
    const busy = new AbortController()
    const watch = setInterval(() => {
      if (this.#busy()) busy.abort(new DOMException('the host has work to do', 'AbortError'))
    }, BUSY_CHECK_MS)
    watch.unref()
    const power = setInterval(() => {
      void this.#mains().then((on) => {
        if (!on) busy.abort(new DOMException('the host runs on its battery', 'AbortError'))
      })
    }, POWER_CHECK_MS)
    power.unref()
    try {
      return await work(signal ? AbortSignal.any([signal, busy.signal]) : busy.signal)
    } catch (err) {
      if (!busy.signal.aborted || signal?.aborted) throw err
      return this.#stocked
    } finally {
      clearInterval(watch)
      clearInterval(power)
    }
  }

  /** Says once why no songs are fetched ahead, not every 20 minutes. */
  #rest(why: string | undefined): number {
    if (why && why !== this.#resting) this.#log?.info({ why }, 'no songs fetched ahead for now')
    this.#resting = why
    return 0
  }

  async #stock(signal: AbortSignal, atMost?: number): Promise<number> {
    // Lists that have become old are read again meanwhile.
    void this.warm(signal)
    const lists = await Promise.all(
      this.library.sources.map(async (s) => (s.onRequestOnly ? [] : ((await s.all?.()) ?? []))),
    )
    const used = this.#usedTracks()
    const open = dedupeTracks(lists.flat()).filter(
      (t) => !used.has(t.id) && !this.library.refused(t.id) && unasked(t),
    )
    const here = (await this.library.toWire(await this.library.searchCached([]))).filter(
      (t) => t.analyzed && !used.has(t.id),
    )
    const most = atMost ?? (here.length < ENOUGH_SONGS ? SONGS_PER_RUN : SONGS_PER_RUN_LATER)
    const tried = new Set(here.map((t) => t.id))
    const lines = new Map<string, SourceTrack[]>()
    /** After the first songs of a host: one song by an artist a day. */
    const cameToday = new Set<string>()
    const songs = new Set(here.map(songOf))
    const free = (t: SourceTrack): boolean =>
      !tried.has(t.id) &&
      !cameToday.has(t.artist) &&
      !songs.has(songOf(t)) &&
      !this.library.resting(t.id, t.audioUrl)
    const next = (shelf: Shelf, onlyNew: boolean): SourceTrack | undefined => {
      const all = lines.get(shelf.id) ?? line(shelf, open, this.#now())
      lines.set(shelf.id, all)
      const by = new Map<string, number>()
      for (const t of here) if (wants(shelf, t)) by.set(t.artist, (by.get(t.artist) ?? 0) + 1)
      return all.find(
        (t) =>
          free(t) &&
          (by.get(t.artist) ?? 0) < (shelf.perArtist ?? 2) &&
          (!onlyNew || freshness(t.releasedAt, this.#now()) > 0),
      )
    }
    let added = 0
    let lost = 0
    let counting = false
    /** Fetches one song for the shelf; false when there is none to try. */
    const fill = async (
      shelf: Shelf,
      onlyNew = false,
      t: SourceTrack | undefined = next(shelf, onlyNew),
    ): Promise<boolean> => {
      if (!t) return false
      tried.add(t.id)
      this.library.offer(t)
      try {
        await this.library.analyze(t.id, signal)
        const why = await this.library.inspect(t.id, signal)
        lost = 0
        if (why) {
          this.#log?.info({ track: t.id, why }, 'song not kept')
          return true
        }
        const heard = await this.library.describe(t.id)
        if (heard) {
          here.push(heard)
          songs.add(songOf(heard))
        }
        if (counting) cameToday.add(t.artist)
        this.#stocked = ++added
      } catch (err) {
        signal.throwIfAborted()
        lost++
        this.#log?.warn({ err, track: t.id }, 'song not fetched')
      }
      return true
    }
    /** Songs still wanted; none when the catalogue has mostly the wrong ones for this shelf. */
    const missing = (shelf: Shelf, songs: number): number => {
      const filed = here.filter((t) => wants(shelf, t))
      if (filed.length >= MISFITS * shelf.songs) return 0
      return songs - filed.filter((t) => holds(shelf, t)).length
    }
    // Close to its budget the library would throw out one song for each that comes in.
    const full = await this.library.nearlyFull()
    /** Work for somebody comes first, and without a connection there is nothing to do. */
    const stop = (): boolean => added >= most || lost >= 3 || this.#busy()
    /** One song for each shelf that has too few, the emptiest first, until `enough`. */
    const even = async (goal: (shelf: Shelf) => number, enough: () => boolean): Promise<void> => {
      const gap = (s: Shelf): number => missing(s, goal(s))
      let short = full ? [] : SHELVES.filter((s) => gap(s) > 0)
      while (short.length) {
        const left: Shelf[] = []
        for (const shelf of short.toSorted((x, y) => gap(y) / goal(y) - gap(x) / goal(x))) {
          if (enough()) return
          // eslint-disable-next-line no-await-in-loop -- one download at a time
          if (gap(shelf) > 0 && (await fill(shelf)) && gap(shelf) > 0) left.push(shelf)
        }
        short = left
      }
    }
    await even((s) => s.first ?? FIRST_SONGS, stop)
    const first = added
    const log = await this.#stockLog()
    if (this.#now() - (log.day ?? 0) >= DAY_MS || this.#now() < (log.day ?? 0)) {
      log.day = this.#now()
      log.songs = 0
      log.styles = []
      log.artists = []
    }
    for (const a of log.artists ?? []) cameToday.add(a)
    counting = true
    const today = log.songs ?? 0
    const dayDone = (): boolean => stop() || today + added - first >= this.#perDay
    /** The newest song of every style people make reels with, once a day. */
    const daily = async (): Promise<void> => {
      const by = new Map<string, number>()
      for (const t of here) by.set(t.artist, (by.get(t.artist) ?? 0) + 1)
      const week = (log.daily ?? []).filter((x) => this.#now() - x.at < 7 * DAY_MS)
      log.daily = week
      const often = (t: SourceTrack): boolean =>
        week.filter((x) => x.artist === t.artist).length >= DAILY_PER_ARTIST
      for (const shelf of DAILY) {
        if (log.styles?.includes(shelf.id)) continue
        const candidates = newest(shelf, open, this.#now(), by)
        const before = added
        let t: SourceTrack | undefined
        while (added === before && !dayDone() && (t = candidates.find((x) => free(x) && !often(x))))
          // eslint-disable-next-line no-await-in-loop -- one download at a time
          await fill(shelf, false, t)
        if (dayDone() && added === before) return
        if (added > before && t) week.push({ artist: t.artist, at: this.#now() })
        ;(log.styles ??= []).push(shelf.id)
      }
    }
    try {
      await daily()
      await even((s) => s.songs, dayDone)
      if (!dayDone()) await this.#exchange(fill, dayDone, log)
    } finally {
      log.songs = today + added - first
      log.artists = [...cameToday]
      await this.#saveStockLog(log)
    }
    if (added) this.#rest(undefined)
    else if (lost >= 3) this.#rest('downloads fail')
    else if (today >= this.#perDay) this.#rest(`${today} songs fetched today, that is enough`)
    else if (full) this.#rest('the song library is full')
    await this.#lightenStock(signal)
    await this.#refineStock(signal)
    return added
  }

  /** When songs were exchanged, and how many were fetched ahead since the day began. */
  async #stockLog(): Promise<StockLog> {
    return readFile(path.join(this.library.dir, 'stock.json'), 'utf8')
      .then((s) => JSON.parse(s) as StockLog)
      .catch(() => ({}))
  }

  async #saveStockLog(log: StockLog): Promise<void> {
    await writeFile(path.join(this.library.dir, 'stock.json'), JSON.stringify(log)).catch(
      (err: unknown) => this.#log?.warn({ err }, 'could not save how many songs were fetched'),
    )
  }

  /** Once a day a full library takes in a new song for each shelf; the oldest unused ones go. */
  async #exchange(
    fill: (shelf: Shelf, onlyNew: boolean) => Promise<boolean>,
    stop: () => boolean,
    log: StockLog,
  ): Promise<void> {
    const now = this.#now()
    const last = log.exchanged ?? 0
    if (now >= last && now - last < DAY_MS) return
    for (const shelf of SHELVES) {
      if (stop()) return
      // eslint-disable-next-line no-await-in-loop -- one download at a time
      await fill(shelf, true)
    }
    log.exchanged = now
  }

  /** Beats good enough to cut to for the songs on the host, before one is asked for. */
  async #refineStock(signal?: AbortSignal): Promise<void> {
    let left = REFINE_PER_RUN
    for (const t of await this.library.toWire(await this.library.searchCached([]))) {
      if (left <= 0 || this.#busy()) return
      signal?.throwIfAborted()
      if (!t.analyzed || t.duration > REFINE_MAX || (await this.library.refined(t.id))) continue
      await this.library.refine(t.id, signal)
      left--
    }
  }

  /**
   * Light versions of the songs on the host. 15 s of processor time each, and worth it: on a slow
   * line the sound starts 2 to 5 s after a song is added, without one after 9 to 19 s.
   */
  async #lightenStock(signal?: AbortSignal): Promise<void> {
    for (const t of await this.library.toWire(await this.library.searchCached([]))) {
      if (this.#busy()) return
      signal?.throwIfAborted()
      if (!t.analyzed || this.library.light(t.id) || this.#heavy.has(t.id)) continue
      await this.library.makeLight(t.id, signal).catch((err: unknown) => {
        signal?.throwIfAborted()
        // Not every 20 minutes again: made when it is in a reel, and played in pieces till then.
        this.#heavy.add(t.id)
        this.#log?.warn({ err, track: t.id }, 'no light version of this song')
      })
    }
  }

  async #section(id: string, length: number, build: boolean) {
    const a = await this.#analysisIfAny(id)
    return a && part(MusicLibrary.section(a, length, build))
  }

  /**
   * Of songs that fit about equally well, first those that open up in the middle of the reel: never
   * one that goes less well with the pictures.
   */
  async #building(q: RankQuery, ranked: RankedTrack[], length: number): Promise<RankedTrack[]> {
    const [best] = ranked
    if (!best) return ranked
    const now = this.#now()
    const opens = await Promise.all(
      ranked
        .filter(
          (t) =>
            t.score >= best.score - BUILDS &&
            styleFit(t, q) >= styleFit(best, q) &&
            (newness(t.releasedAt, now) > 0 || !newness(best.releasedAt, now)),
        )
        .slice(0, 16)
        .map(async (t) => ((await this.#section(t.id, length, true))?.rise ? t.id : '')),
    )
    return ranked
      .map((t) => (opens.includes(t.id) ? { ...t, score: t.score + BUILDS } : t))
      .toSorted((a, b) => b.score - a.score)
  }

  async #analysisIfAny(id: string): Promise<TrackAnalysis | undefined> {
    const d = await this.library.describe(id)
    return d?.analyzed ? this.library.analyze(id) : undefined
  }

  /** Downloads, analyses and registers the track as a new audio asset (probe follows). */
  async import(
    ctx: ImportContext,
    trackId: string,
    opts: { length?: number; build?: boolean; signal?: AbortSignal } = {},
  ): Promise<MusicImportResult> {
    const track = await this.library.get(trackId)
    if (!track) throw new Error(`unknown track ${trackId} — search again`)
    const analysis = await this.library.analyze(trackId, opts.signal)
    const file = await this.library.ensureAudio(trackId, opts.signal)
    const ext = path.extname(file).toLowerCase() || '.mp3'
    const length = opts.length ?? 30_000_000
    const section = part(
      (opts.build && (await this.library.opening(trackId, analysis, length, opts.signal))) ||
        MusicLibrary.section(analysis, length),
    )
    const name = `${safeName(track.artist ? `${track.artist} - ${track.title}` : track.title)}${ext}`
    const asset: Asset = {
      id: newId('a'),
      kind: 'audio',
      name,
      size: (await stat(file)).size,
      mime: MIME[ext] ?? 'audio/mpeg',
      createdAt: new Date().toISOString(),
      // Decoded length (100 ms resolution) never overshoots the file; probe refines it.
      duration: analysis.envelope.length > 0 ? analysis.envelope.length * 100_000 : track.duration,
      hasAudio: true,
      hasVideo: false,
      proxy: 'pending',
      thumbnails: 'pending',
      waveform: 'pending',
      beats: analysis.beats,
      music: {
        source: track.source,
        trackId: track.id,
        title: track.title.slice(0, 300),
        artist: track.artist.slice(0, 300),
        licence: track.licence,
        ...(track.attribution ? { attribution: track.attribution.slice(0, 1000) } : {}),
        ...(track.pageUrl ? { pageUrl: track.pageUrl.slice(0, 500) } : {}),
        ...(analysis.bpm > 0 ? { bpm: Math.round(analysis.bpm * 10) / 10 } : {}),
        energy: analysis.energy,
        section,
        downbeats: analysis.downbeats,
      },
    }
    opts.signal?.throwIfAborted()
    await mkdir(assetDir(ctx.paths, asset.id), { recursive: true })
    await copyFile(file, assetFile(ctx.paths, asset, 'original'))
    // With its light version, when there is one (else it follows the probe, and the preview
    // starts with the original): the reel has its song the moment it is made.
    const light = this.library.light(trackId)
    if (light)
      await copyFile(light, assetFile(ctx.paths, asset, 'proxy')).then(
        () => void (asset.proxy = 'ready'),
        (err: unknown) => this.#log?.warn({ err, track: trackId }, 'light song not copied'),
      )
    // The queue makes it now; not twice at the same time.
    else this.library.unfollow()
    ctx.store.putAsset(asset)
    ctx.emit({ type: 'asset', asset })
    ctx.enqueue('probe', { assetId: asset.id }, { assetId: asset.id })
    return {
      asset,
      bpm: analysis.bpm,
      beats: analysis.beats,
      downbeats: analysis.downbeats,
      section,
      loudness: analysis.envelope,
    }
  }
}

/* ------------------------------------------------------------------ shared instance */

let defaults: Partial<MusicServiceOptions> = {}
const services = new Map<string, MusicService>()

/** Boot-time options (online search, Jamendo key, logger). Call before the queue starts. */
export const configureMusic = (opts: Partial<MusicServiceOptions>): void => {
  defaults = opts
  services.clear()
}

/** Installs a specific service for a data directory (tests, custom sources). */
export const setMusicService = (root: string, service: MusicService | undefined): void => {
  if (service) services.set(root, service)
  else services.delete(root)
}

/** The music service for a data directory (one per process and data dir). */
export const musicServiceFor = (
  paths: DataPaths,
  tools: Pick<Toolchain, 'ffmpeg'>,
): MusicService => {
  let s = services.get(paths.root)
  if (!s) {
    s = new MusicService({
      beatModel: () => findBeatModel(paths),
      ...defaults,
      dir: path.join(paths.root, 'music'),
      ffmpeg: tools.ffmpeg,
    })
    services.set(paths.root, s)
  }
  return s
}

/** Ranked music for a reel (see MusicService.suggest). Usable from any job. */
export const suggestMusic = (
  ctx: { paths: DataPaths; tools: Pick<Toolchain, 'ffmpeg'>; signal?: AbortSignal },
  request: MusicSuggestRequest,
  onProgress?: (p: number, msg: string) => void,
): Promise<MusicSuggestResult> =>
  musicServiceFor(ctx.paths, ctx.tools).suggest(request, {
    ...(ctx.signal ? { signal: ctx.signal } : {}),
    ...(onProgress ? { onProgress } : {}),
  })

/** Imports a suggested track as a project asset (see MusicService.import). */
export const importMusic = (
  ctx: ImportContext & { tools: Pick<Toolchain, 'ffmpeg'>; signal?: AbortSignal },
  trackId: string,
  opts: { length?: number } = {},
): Promise<MusicImportResult> =>
  musicServiceFor(ctx.paths, ctx.tools).import(ctx, trackId, {
    ...opts,
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  })

/** `music.suggest`: network + one decode per analysed track → the cpu class. */
export const musicSuggestJob: JobDefinition = {
  kind: 'music.suggest',
  // Never behind the photos of a fresh import: with those in both cpu places, a reel gave up
  // on its song before the search had begun.
  resource: 'io',
  defaultPriority: 12,
  handler: async (ctx) => {
    const result = await suggestMusic(
      { paths: ctx.paths, tools: ctx.tools, signal: ctx.signal },
      MusicSuggestRequest.parse(ctx.payload ?? {}),
      (p, msg) => ctx.progress(p, msg),
    )
    const best = result.tracks[0]
    ctx.progress(1, best ? `${best.title} — ${best.artist}` : 'No music found')
    return result
  },
}

export const musicJobs: JobDefinition[] = [musicSuggestJob]
