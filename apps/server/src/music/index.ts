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
import { findBeatModel, type NeuralBeatModel } from '../ai/beats/index.ts'
import { type FetchLike, RateGate } from './net.ts'
import { dedupeTracks, rankTracks, spreadArtists } from './rank.ts'
import { freshness } from './sources/catalogue.ts'
import { ArchiveSource } from './sources/archive.ts'
import { AudiusSource } from './sources/audius.ts'
import { CommonsSource } from './sources/commons.ts'
import { IncompetechSource } from './sources/incompetech.ts'
import { JamendoSource } from './sources/jamendo.ts'
import { OpenAudioSource } from './sources/openaudio.ts'
import { OpenverseSource } from './sources/openverse.ts'
import { ScottBuckleySource } from './sources/scottbuckley.ts'
import { MusicMood } from '@reelforge/core'
import { MOODS, type MusicSource, related, type SourceQuery, tokens, wordsOf } from './types.ts'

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
}

/** How many of today's top sounds trend order compares against. */
const TREND_SOUNDS = 5
/** Songs fetched on top of the ones needed, in case some are slow to arrive. */
const SPARES = 3
/** After this long one ready song is enough, and after the maximum none is waited for. */
const PATIENCE_MS = 5_000
const ANALYZE_MAX_MS = 45_000
/** Songs of each mood `stock` keeps ready, and the reel length they must cover. */
const STOCK_PER_MOOD = 6
const STOCK_REEL = 30_000_000
/** Songs a `stock` run gives better beats: 3 to 6 s on several cores each. */
const REFINE_PER_RUN = 24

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

const newestFirst = (tracks: readonly LibraryTrack[], now: number): LibraryTrack[] => {
  const score = (t: LibraryTrack) => freshness(t.releasedAt, now) + 0.8 * (t.popularity ?? 0)
  return spreadArtists(
    tracks
      .map((t) => ({ t, artist: t.artist, score: score(t) }))
      .toSorted((a, b) => b.score - a.score),
    0.25,
  ).map((x) => x.t)
}

export class MusicService {
  readonly library: MusicLibrary
  readonly #log: Logger | undefined
  readonly #trendSounds: () => readonly TrendSoundProfile[]
  readonly #usedTracks: () => ReadonlyMap<string, number>
  readonly #busy: () => boolean
  readonly #now: () => number

  constructor(opts: MusicServiceOptions) {
    const f = opts.fetch ? { fetch: opts.fetch } : {}
    const list = (name: string): string => path.join(opts.dir, 'catalogues', `${name}.json`)
    const sources =
      opts.sources ??
      (opts.online === false
        ? []
        : [
            new AudiusSource({ ...f, file: list('audius-3') }),
            new CommonsSource({ ...f, file: list('commons') }),
            new OpenAudioSource({ ...f, file: list('openaudio') }),
            new ArchiveSource({ ...f, file: list('archive') }),
            new ScottBuckleySource({ ...f, file: list('scottbuckley') }),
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
    const r = MusicSuggestRequest.parse(input)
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
    }
    const allowed = <T extends { id: string }>(ts: T[]) =>
      ts.filter((t) => !r.exclude.includes(t.id))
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
      const words = mood || r.vibe || genre ? tokens(terms) : []
      let ready = await on(words)
      const hasMatches = words.length > 0 && ready.length > 0
      // No song here is in the style of the sound: the nearest one that is, not a long search.
      if (!ready.length && words.length) ready = await on([])
      // One heard lately is better than a minute of searching.
      const unheard = fresh(ready)
      if (unheard.length) ready = ready.filter((t) => named(t) || !r.avoid.includes(t.id))
      if (ready.length) {
        // A single tag hit used to remove the song selector from Remix. Keep
        // that first choice, then fill spare slots from unheard local tracks.
        const matches = new Set(ready.map((t) => t.id))
        if (hasMatches && ready.length < r.limit) {
          const others = fresh(await on([])).filter((t) => !matches.has(t.id))
          ready = dedupeTracks([...ready, ...others])
        }
        const tracks = await Promise.all(
          rankTracks(ready, rq)
            // When all were heard lately, the one longest ago (`avoid` is newest first).
            .toSorted(
              (x, y) =>
                Number(named(y)) - Number(named(x)) ||
                Number(matches.has(y.id)) - Number(matches.has(x.id)) ||
                r.avoid.indexOf(y.id) - r.avoid.indexOf(x.id),
            )
            .slice(0, r.limit)
            .map(async (t) => {
              const section = await this.#section(t.id, r.duration)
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

    // Analyse the best few. Some sources send a song in 3 s and others take a minute, so a
    // few more than needed are started. The best are waited for a moment; after that the first
    // that is ready wins, and the slow ones finish in the background for the next request.
    // Songs from a server that is not answering are tried only when there are no others.
    const answering = ranked.filter((t) => !this.library.resting(t.id))
    const runners =
      r.analyze > 0 ? (answering.length ? answering : ranked).slice(0, r.analyze + SPARES) : []
    let ready = 0
    let ended = 0
    /** How many of the best-ranked are still on their way. */
    let best = r.analyze
    await new Promise<void>((resolve, reject) => {
      if (!runners.length) return resolve()
      const enough = () => {
        if ((best <= 0 && ready > 0) || ended >= runners.length) resolve()
      }
      const patience = setTimeout(() => {
        if (ready > 0) resolve()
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
                0.2 + 0.75 * Math.min(1, ready / Math.max(1, r.analyze)),
                `Analysing ${Math.min(ready, r.analyze)}/${r.analyze}`,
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
            if (i < r.analyze) best--
            enough()
            if (ended === runners.length) {
              clearTimeout(patience)
              clearTimeout(limit)
              opts.signal?.removeEventListener('abort', stop)
            }
          })
    })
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
        const section = await this.#section(t.id, r.duration)
        return section ? { ...t, section } : t
      }),
    )
    return { tracks: out, terms, warnings, tookMs: Math.round(performance.now() - started) }
  }

  /**
   * Keeps a few analysed songs of every mood on the host, so a request for music is
   * answered at once. Refresh a full mood at most once a day, even across restarts.
   * A user may be editing, so only download one recording at a time here.
   */
  async stock(signal?: AbortSignal, perMood = STOCK_PER_MOOD): Promise<number> {
    const file = path.join(this.library.dir, 'stock.json')
    const previous = await readFile(file, 'utf8')
      .then((s) => JSON.parse(s) as Partial<Record<MusicMood, number>>)
      .catch(() => undefined)
    const refreshed: Partial<Record<MusicMood, number>> = {}
    let added = 0
    for (const mood of MusicMood.options) {
      signal?.throwIfAborted()
      const last = previous?.[mood]
      if (typeof last === 'number') refreshed[mood] = last
      const have = await this.library.toWire(
        await this.library.searchCached(tokens(MOODS[mood].terms)),
      )
      const used = this.#usedTracks()
      const ready = have.filter(
        (t) => t.analyzed && t.duration >= STOCK_REEL && !used.has(t.id),
      ).length
      const now = this.#now()
      if (ready >= perMood && typeof last === 'number' && now >= last && now - last < 86_400_000)
        continue
      const missing = Math.min(6, Math.max(1, perMood - ready))
      const ids = have.filter((t) => t.analyzed).map((t) => t.id)
      // Only fetch the shortlist. The foreground path races spare downloads
      // to reduce user wait time, which wastes bandwidth during maintenance.
      const r = await this.suggest(
        {
          mood,
          duration: STOCK_REEL,
          analyze: 0,
          limit: missing + SPARES,
          exclude: ids.slice(0, 1000),
        },
        signal ? { signal } : {},
      )
      let filled = 0
      for (const t of r.tracks) {
        signal?.throwIfAborted()
        if (
          used.has(t.id) ||
          (t.duration > 0 && t.duration < STOCK_REEL) ||
          (t.cached && t.analyzed) ||
          this.library.resting(t.id)
        )
          continue
        try {
          await this.library.analyze(t.id, signal)
          filled++
          if (filled >= missing) break
        } catch (err) {
          signal?.throwIfAborted()
          this.#log?.warn({ err, track: t.id }, 'music analysis failed')
        }
      }
      if (filled) refreshed[mood] = this.#now()
      added += filled
    }
    if (added) {
      await writeFile(file, JSON.stringify(refreshed)).catch((err: unknown) =>
        this.#log?.warn({ err }, 'could not save music refresh times'),
      )
    }
    await this.#lightenStock(signal)
    await this.#refineStock(signal)
    return added
  }

  /** Beats good enough to cut to for the songs on the host, before one is asked for. */
  async #refineStock(signal?: AbortSignal): Promise<void> {
    let left = REFINE_PER_RUN
    for (const t of await this.library.toWire(await this.library.searchCached([]))) {
      if (left <= 0 || this.#busy()) return
      signal?.throwIfAborted()
      if (!t.analyzed || (await this.library.refined(t.id))) continue
      await this.library.refine(t.id, signal)
      left--
    }
  }

  /** Light versions for the preview of the songs on the host, as long as nothing else runs. */
  async #lightenStock(signal?: AbortSignal): Promise<void> {
    for (const t of await this.library.toWire(await this.library.searchCached([]))) {
      if (this.#busy()) return
      signal?.throwIfAborted()
      if (!t.analyzed || this.library.light(t.id)) continue
      await this.library.makeLight(t.id, signal).catch((err: unknown) => {
        signal?.throwIfAborted()
        this.#log?.warn({ err, track: t.id }, 'no light version of this song')
      })
    }
  }

  async #section(id: string, length: number) {
    const a = await this.#analysisIfAny(id)
    if (!a) return undefined
    const s = MusicLibrary.section(a, length)
    return { start: s.start, end: s.end }
  }

  async #analysisIfAny(id: string): Promise<TrackAnalysis | undefined> {
    const d = await this.library.describe(id)
    return d?.analyzed ? this.library.analyze(id) : undefined
  }

  /** Downloads, analyses and registers the track as a new audio asset (probe follows). */
  async import(
    ctx: ImportContext,
    trackId: string,
    opts: { length?: number; signal?: AbortSignal } = {},
  ): Promise<MusicImportResult> {
    const track = await this.library.get(trackId)
    if (!track) throw new Error(`unknown track ${trackId} — search again`)
    const analysis = await this.library.analyze(trackId, opts.signal)
    const file = await this.library.ensureAudio(trackId, opts.signal)
    const ext = path.extname(file).toLowerCase() || '.mp3'
    const section = MusicLibrary.section(analysis, opts.length ?? 30_000_000)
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
        section: { start: section.start, end: section.end },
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
    ctx.store.putAsset(asset)
    ctx.emit({ type: 'asset', asset })
    ctx.enqueue('probe', { assetId: asset.id }, { assetId: asset.id })
    return {
      asset,
      bpm: analysis.bpm,
      beats: analysis.beats,
      downbeats: analysis.downbeats,
      section: { start: section.start, end: section.end },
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
