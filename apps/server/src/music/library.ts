/**
 * The host's music library: searches the sources (cached on disk for a day, stale cache
 * used when a source is offline or rate limited), downloads picked tracks once into
 * `<data>/music/tracks/<key>/`, analyses them (BPM, beats, bars, loudness envelope → energy
 * and chorus) with the beat tracker's single decode pass, renders 10 s previews, and prunes
 * the least recently used audio beyond a size budget.
 *
 * Layout:
 *   music/search/<sha1(source+query)>.json   { at, tracks: SourceTrack[] }
 *   music/tracks/<source>-<hash>/meta.json   SourceTrack + { ext, lastUsedAt }
 *   music/tracks/<source>-<hash>/audio.<ext> the original download
 *   music/tracks/<source>-<hash>/analysis.json
 *   music/tracks/<source>-<hash>/preview.m4a
 */
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pipeline } from 'node:stream/promises'
import type { LibraryTrack } from '@reelforge/core'
import type { Logger } from '../contracts.ts'
import { analyzeBeats, analyzeBeatsNeural, type NeuralBeatModel } from '../ai/beats/index.ts'
import { BEAT_SAMPLE_RATE } from '../ai/beats/tracker.ts'
import { FF_BASE, streamPcm } from '../ai/media.ts'
import { runChecked } from '../ai/proc.ts'
import { makeAudioProxy } from '../media/proxy.ts'
import { assertPublicHttps, type FetchLike, HostRest, USER_AGENT } from './net.ts'
import {
  EnergyEnvelope,
  findBestSection,
  findBuilds,
  GAP_DB,
  VoiceGaps,
  phraseStarts,
  type Section,
  trackEnergy,
} from './sections.ts'
import { mayClaim } from './sources/handpicked.ts'
import { oggPiece } from './ogg.ts'
import { faultOf, measureSound, type SongSound } from './quality.ts'
import { unfit } from './sources/screen.ts'
import type { MusicSource, SourceQuery, SourceTrack } from './types.ts'

export const PREVIEW_LENGTH = 10_000_000
const ANALYSES_IN_MEMORY = 24
/** Songs shown last that are still known after a restart. */
const SHOWN = 300
/** Ten seconds at the highest usual quality; samples kept, and how long one may take. */
const SAMPLE_BYTES = 450_000
const SAMPLES_KEPT = 200
const SAMPLE_MAX_MS = 10_000
const DAY = 24 * 3600 * 1000
/** All shelves full take about 5 GB (404 songs of 12 MB with their light version). */
export const DEFAULT_CACHE_BYTES = 8 * 1024 ** 3
/** With fewer songs than this from the host's own lists, the network is asked as well. */
const FEW_TRACKS = 6
/** Songs that make a search worth answering, and how long the others are still waited for. */
const ENOUGH_TRACKS = 4
const GRACE_MS = 1_500
const MAX_DOWNLOAD_BYTES = 80 * 1024 * 1024
/** A download that sends nothing for this long is given up; a slow one that moves is not. */
const STALL_MS = 15_000
const DOWNLOAD_MAX_MS = 5 * 60_000
/** A download that broke off goes on from there, this many times, after a short wait. */
const RESUMES = 4
const RESUME_WAIT_MS = 1_000
/** Songs fetched from one public server at the same time (Wikimedia's robot policy: two). */
const PER_HOST = 2
const PUBLIC_HOSTS = new Set(['upload.wikimedia.org', 'archive.org', 'open.audio'])

export interface TrackAnalysis {
  bpm: number
  beats: number[]
  downbeats: number[]
  energy: number
  /** dBFS per 100 ms frame (rounded to 0.1 dB). */
  envelope: number[]
  /** The same below 150 Hz: where the bass is, which tells a drop from its build-up. */
  low?: number[]
  /** Which tracker found the beats; analyses without one are from the DSP tracker. */
  engine?: 'dsp' | 'neural'
  /** How clear the beat is, 0..1 (tracker `pulse`). */
  pulse?: number
  /** Analysis wall time (ms), for measurements. */
  ms: number
}

/** What the host found out about a song, small enough to keep for every one of them. */
interface Heard {
  bpm: number
  energy: number
  engine: 'dsp' | 'neural'
  beat?: number
  lift: number
  /** Real length (µs, to a tenth of a second); catalogues are sometimes wrong. */
  length?: number
}

interface StoredMeta extends SourceTrack {
  ext: string
  lastUsedAt: string
  heard?: Heard
  /** Passed the check of `inspect`. */
  sound?: SongSound
}

export interface MusicLibraryOptions {
  /** `<data>/music` */
  dir: string
  ffmpeg: string
  sources: readonly MusicSource[]
  log?: Logger
  fetch?: FetchLike
  /** The installed neural beat model, asked for each time (it may be installed later). */
  beatModel?: () => NeuralBeatModel | undefined
  /** Search cache lifetime (default 24 h). */
  searchTtlMs?: number
  /** Audio cache budget (default 8 GiB). */
  maxCacheBytes?: number
  now?: () => number
  /** Give up a download that is silent for this long (default 15 s). */
  stallMs?: number
  /** Wait before a download that broke off goes on (default 1 s, doubled each time). */
  resumeWaitMs?: number
}

export interface SearchOutcome {
  tracks: SourceTrack[]
  warnings: string[]
}

const EXT_BY_TYPE: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/ogg': '.ogg',
  'application/ogg': '.ogg',
  'video/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/mp4': '.m4a',
  'audio/aac': '.m4a',
}

/** What servers call a song when they go by its container. */
const OTHER_AUDIO_TYPES = new Set(['application/octet-stream', 'application/ogg', 'video/ogg'])

const tenth = (v: number): number => Math.round(v * 10) / 10

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')

/** Directory name for a track id (`openverse:3b45…` → `openverse-<sha1/16>`). */
export const trackKey = (id: string): string => {
  const source =
    id
      .split(':', 1)[0]!
      .replace(/[^a-z0-9]/gi, '')
      .slice(0, 20) || 'x'
  return `${source}-${sha1(id).slice(0, 16)}`
}

const toWire = (t: SourceTrack | StoredMeta, cached: boolean, heard?: Heard): LibraryTrack => {
  const { audioUrl: _url, ...rest } = t
  const out: LibraryTrack = { ...rest, cached, analyzed: Boolean(heard) }
  // By its name: Openverse may have found the same song, and older files do not say it.
  if (mayClaim(t.id)) out.mayClaim = true
  for (const own of ['ext', 'lastUsedAt', 'heard', 'sound'] as const)
    delete (out as Partial<StoredMeta>)[own]
  if (heard) {
    if (heard.bpm > 0) out.bpm = Math.round(heard.bpm * 10) / 10
    out.energy = heard.energy
    if (heard.beat !== undefined) out.beat = heard.beat
    out.lift = heard.lift
    if (heard.length && Math.abs(heard.length - out.duration) > 1_000_000)
      out.duration = heard.length
  }
  return out
}

/** Length of the excerpt whose loudness is compared with the quiet parts of the song. */
const LIFT_SECTION = 15_000_000

/** How long a list believes that a song's file is still there. */
const SEEN_MS = 2_000

const heardOf = (a: TrackAnalysis): Heard => {
  const quiet = a.envelope.toSorted((x, y) => x - y)[Math.floor(a.envelope.length / 4)] ?? 0
  const best = MusicLibrary.section(a, LIFT_SECTION)
  const part = a.envelope.slice(Math.round(best.start / 100_000), Math.round(best.end / 100_000))
  const loud = part.reduce((n, v) => n + v, 0) / Math.max(1, part.length)
  return {
    bpm: a.bpm,
    energy: a.energy,
    engine: a.engine ?? 'dsp',
    ...(a.pulse === undefined ? {} : { beat: a.pulse }),
    lift: tenth(Math.max(0, loud - quiet)),
    length: a.envelope.length * 100_000,
  }
}

const isDiskError = (err: unknown): boolean => err instanceof Error && 'syscall' in err

/** What has arrived of a song, and which version of the file it is a part of. */
interface Part {
  file: string
  /** On the disk: where to go on. */
  bytes: number
  /** Sent by the server in all, saved or not: whether it is worth asking again. */
  received: number
  version?: string | undefined
}

/** The server answered, with something that is not the song. */
class RefusedDownload extends Error {}

export class MusicLibrary {
  readonly dir: string
  readonly sources: readonly MusicSource[]
  readonly #opts: MusicLibraryOptions
  readonly #fetch: FetchLike
  readonly #now: () => number
  readonly #rest: HostRest
  /** Every track seen in a search or on disk, by id. */
  readonly #known = new Map<string, SourceTrack>()
  /** The analyses used last: each holds a loudness value for every tenth of a second. */
  readonly #analysis = new Map<string, TrackAnalysis>()
  #following: AbortController | undefined
  readonly #inflight = new Map<
    string,
    { dir: string; task: Promise<unknown>; stop: AbortController; waiting: number }
  >()
  readonly #evicting = new Map<string, Promise<void>>()
  /** Songs that turned out broken, silent or not there: never offered again. */
  readonly #refused = new Map<string, string>()
  /** When the file of a song was last seen on the disk. */
  readonly #seenAt = new Map<string, number>()
  readonly #downloading = new Map<string, Set<Promise<void>>>()
  #savingRefused: Promise<void> = Promise.resolve()
  /** Songs shown last that are not on the disk: a phone still shows them after a restart. */
  readonly #shown = new Map<string, SourceTrack>()
  #savingShown = false
  #shownChanged = false
  #pruning: Promise<{ removed: number; bytes: number }> | undefined
  #protectedDirs = new Set<string>()
  #pruneAgain = false
  #loaded: Promise<void> | undefined
  /** Neural passes run one at a time: each takes several seconds of CPU. */
  #refining: Promise<unknown> = Promise.resolve()
  /** Network requests made (searches + downloads), for cache measurements/tests. */
  readonly stats = { searches: 0, searchCacheHits: 0, downloads: 0, analyses: 0 }

  constructor(opts: MusicLibraryOptions) {
    this.#opts = opts
    this.dir = opts.dir
    this.sources = opts.sources
    this.#fetch = opts.fetch ?? fetch
    this.#now = opts.now ?? Date.now
    this.#rest = new HostRest(this.#now)
  }

  /** The song would come from a server that gave no answer lately (see HostRest). */
  resting(id: string, at?: string): boolean {
    const url = this.#known.get(id)?.audioUrl ?? at
    return url !== undefined && !this.isCached(id) && this.#rest.resting(url)
  }

  #trackDir(id: string): string {
    return path.join(this.dir, 'tracks', trackKey(id))
  }

  /** Loads cached track metadata once (cheap: one small JSON per cached track). */
  async #load(): Promise<void> {
    this.#loaded ??= (async () => {
      const refused = await readFile(this.#refusedFile, 'utf8')
        .then((s) => Object.entries(JSON.parse(s) as Record<string, string>))
        .catch(() => [])
      for (const [id, why] of refused) this.#refused.set(id, why)
      const root = path.join(this.dir, 'tracks')
      const names = await readdir(root).catch(() => [])
      await Promise.all(
        names.map(async (name) => {
          try {
            const meta = JSON.parse(
              await readFile(path.join(root, name, 'meta.json'), 'utf8'),
            ) as StoredMeta
            if (meta.id && trackKey(meta.id) === name && !this.#known.has(meta.id))
              this.#known.set(meta.id, meta)
          } catch {
            // Half-written or foreign directory: ignored (and pruned eventually).
          }
        }),
      )
      // (After the songs on the disk: more is known about those.)
      const shown = await readFile(this.#shownFile, 'utf8')
        .then((s) => JSON.parse(s) as SourceTrack[])
        .catch(() => [])
      for (const t of shown) {
        this.#shown.set(t.id, t)
        if (!this.#known.has(t.id)) this.#known.set(t.id, t)
      }
    })()
    return this.#loaded
  }

  get #shownFile(): string {
    return path.join(this.dir, 'shown.json')
  }

  /** Remembers what a search showed. Without waiting: nobody waits for the disk to see it. */
  #keepShown(tracks: readonly SourceTrack[]): void {
    for (const t of tracks) {
      this.#shown.delete(t.id)
      this.#shown.set(t.id, t)
    }
    for (const id of this.#shown.keys()) {
      if (this.#shown.size <= SHOWN) break
      this.#shown.delete(id)
    }
    this.#shownChanged = true
    if (this.#savingShown) return
    this.#savingShown = true
    void (async () => {
      const tmp = `${this.#shownFile}.tmp`
      while (this.#shownChanged) {
        this.#shownChanged = false
        /* oxlint-disable no-await-in-loop -- one write after the other */
        await mkdir(this.dir, { recursive: true })
        await writeFile(tmp, JSON.stringify([...this.#shown.values()]))
        await rename(tmp, this.#shownFile)
        /* oxlint-enable no-await-in-loop */
      }
    })()
      .catch((err: unknown) => this.#opts.log?.warn({ err }, 'songs shown not saved'))
      .finally(() => (this.#savingShown = false))
  }

  get #refusedFile(): string {
    return path.join(this.dir, 'refused.json')
  }

  refused(id: string): string | undefined {
    return this.#refused.get(id)
  }

  /** Not worth offering, or not there any more: its files go, and it is not fetched again. */
  async refuse(id: string, why: string): Promise<void> {
    this.#refused.set(id, why)
    this.#analysis.delete(id)
    this.#known.delete(id)
    this.#seenAt.delete(id)
    await rm(this.#trackDir(id), { recursive: true, force: true, maxRetries: 3 }).catch(
      () => undefined,
    )
    await this.#saveRefused()
  }

  async #saveRefused(): Promise<void> {
    const tmp = `${this.#refusedFile}.tmp`
    this.#savingRefused = this.#savingRefused
      .then(async () => {
        await mkdir(this.dir, { recursive: true })
        await writeFile(tmp, JSON.stringify(Object.fromEntries(this.#refused)))
        await rename(tmp, this.#refusedFile)
      })
      .catch((err: unknown) => this.#opts.log?.warn({ err }, 'refused songs not saved'))
    await this.#savingRefused
  }

  /** Changes what is stored about a downloaded song. */
  async #patch(id: string, change: Partial<StoredMeta>): Promise<void> {
    const known = this.#known.get(id) as StoredMeta | undefined
    if (!known?.ext) return
    const meta = { ...known, ...change }
    this.#known.set(id, meta)
    const file = path.join(this.#trackDir(id), 'meta.json')
    await writeFile(file, JSON.stringify(meta)).catch(() => undefined)
  }

  /** Tempo, energy and beat of a song on the host; songs of an older version are read once. */
  async #heard(id: string): Promise<Heard | undefined> {
    const known = this.#known.get(id) as Partial<StoredMeta> | undefined
    if (!known?.ext) return undefined
    if (known.heard) return known.heard
    const a = await this.#readAnalysis(id)
    if (!a) return undefined
    const heard = heardOf(a)
    await this.#patch(id, { heard })
    return heard
  }

  isCached(id: string): boolean {
    const t = this.#known.get(id) as Partial<StoredMeta> | undefined
    return Boolean(t?.ext) && existsSync(path.join(this.#trackDir(id), `audio${t!.ext}`))
  }

  /**
   * For lists only: one request asks about hundreds of songs, more than once, and asking the disk
   * takes most of its time. What fetches or plays a song asks `isCached`.
   */
  #seen(id: string): boolean {
    const now = performance.now()
    if (now - (this.#seenAt.get(id) ?? -Infinity) < SEEN_MS) return true
    const here = this.isCached(id)
    if (here) this.#seenAt.set(id, now)
    else this.#seenAt.delete(id)
    return here
  }

  /** Wire view of a known track (with analysis when available). */
  async describe(id: string): Promise<LibraryTrack | undefined> {
    await this.#load()
    const t = this.#known.get(id)
    if (!t) return undefined
    return toWire(t, this.isCached(id), await this.#heard(id))
  }

  async get(id: string): Promise<SourceTrack | undefined> {
    await this.#load()
    return this.#known.get(id)
  }

  /** Makes a song from a source's own list known, so it can be fetched by its id. */
  offer(t: SourceTrack): void {
    if (!this.isCached(t.id)) this.#known.set(t.id, t)
  }

  /* ------------------------------------------------------------------ search */

  /**
   * The lists on this host answer first, in milliseconds. A catalogue across the network is
   * asked only when they have too little (one of them allows ten searches a day), or by name.
   * Fresh cached results are used without a request; on failure the stale cache is used and a
   * warning returned.
   */
  async search(
    q: SourceQuery,
    opts: { only?: string; signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<SearchOutcome> {
    await this.#load()
    const warnings: string[] = []
    const mine = this.sources.filter((s) => !opts.only || s.id === opts.only)
    const limit = (): AbortSignal | undefined => {
      const timeout = opts.timeoutMs === undefined ? undefined : AbortSignal.timeout(opts.timeoutMs)
      return timeout && opts.signal
        ? AbortSignal.any([timeout, opts.signal])
        : (timeout ?? opts.signal)
    }
    const own = mine.filter((s) => s.searchTtlMs === 0)
    const lists = await this.#gather(
      own.map((s) => this.#ask(s, q, warnings, opts.signal, limit())),
    )
    const found = (): number => new Set(lists.flat().map((t) => t.id)).size
    if (found() < Math.min(FEW_TRACKS, q.limit)) {
      const far = mine.filter((s) => s.searchTtlMs !== 0)
      lists.push(
        ...(await this.#gather(
          [
            ...far.map((s) => this.#ask(s, q, warnings, opts.signal, limit())),
            ...own.flatMap((s) =>
              s.deeper && !s.unavailable()
                ? [
                    s.deeper(q, limit()).catch((err: unknown) => {
                      if (opts.signal?.aborted) throw err
                      return []
                    }),
                  ]
                : [],
            ),
          ],
          found(),
        )),
      )
    }
    // Interleave sources so each contributes its best results first.
    const tracks: SourceTrack[] = []
    const ids = new Set<string>()
    for (let i = 0; lists.some((l) => i < l.length); i++)
      for (const l of lists)
        if (i < l.length && !ids.has(l[i]!.id) && !this.#refused.has(l[i]!.id)) {
          ids.add(l[i]!.id)
          tracks.push(l[i]!)
        }
    // Signed audio URLs can rotate. Keep downloaded metadata, but use
    // fresh provider links for songs that are not yet on disk.
    const fresh = tracks.filter((t) => !this.isCached(t.id))
    for (const t of fresh) this.#known.set(t.id, t)
    if (fresh.length) this.#keepShown(fresh)
    return { tracks, warnings }
  }

  /** Every answer, or those there are a moment after enough songs have come. */
  async #gather(asked: Promise<SourceTrack[]>[], have = 0): Promise<SourceTrack[][]> {
    const here: SourceTrack[][] = asked.map(() => [])
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop!: () => void
    const late = new Promise<void>((r) => (stop = r))
    const waitNoLonger = (): void => void (timer ??= setTimeout(stop, GRACE_MS))
    const all = Promise.all(
      asked.map(async (x, i) => {
        here[i] = await x
        if (have + here.flat().length >= ENOUGH_TRACKS) waitNoLonger()
      }),
    )
    // Looked at below; a search cancelled after that is not an unhandled rejection.
    all.catch(() => undefined)
    // There is something to show: a slow catalogue does not hold it up.
    if (have > 0) waitNoLonger()
    try {
      await Promise.race([all, late])
    } finally {
      clearTimeout(timer)
    }
    return here
  }

  async #ask(
    s: MusicSource,
    q: SourceQuery,
    warnings: string[],
    caller: AbortSignal | undefined,
    signal: AbortSignal | undefined,
  ): Promise<SourceTrack[]> {
    const file = path.join(this.dir, 'search', `${sha1(`${s.id}\n${JSON.stringify(q)}`)}.json`)
    // Sources with their own list answer from it: a copy would hide its new songs.
    const ttl = s.searchTtlMs ?? this.#opts.searchTtlMs ?? DAY
    const cached =
      ttl === 0
        ? undefined
        : await readFile(file, 'utf8')
            .then((txt) => JSON.parse(txt) as { at: number; tracks: SourceTrack[] })
            .catch(() => undefined)
    if (cached?.tracks.length && this.#now() - cached.at < ttl) {
      this.stats.searchCacheHits++
      return cached.tracks
    }
    const why = s.unavailable()
    // A list already on the host can be searched while its server rests.
    if (why && ttl !== 0) {
      if (!s.id.startsWith('jamendo') || !why.includes('client id'))
        warnings.push(`${s.name}: ${why}`)
      return cached?.tracks ?? []
    }
    try {
      this.stats.searches++
      const tracks = await s.search(q, signal)
      // An answer that made it is used, even one that came with the deadline.
      if (!tracks.length) signal?.throwIfAborted()
      // Empty responses during first catalogue refresh must not poison a whole day.
      if (!tracks.length) return cached?.tracks ?? []
      if (ttl === 0) return tracks
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify({ at: this.#now(), tracks }))
      return tracks
    } catch (err) {
      if (caller?.aborted) throw err
      const late = signal?.aborted
      warnings.push(
        `${s.name}: ${late ? 'timed out' : err instanceof Error ? err.message : String(err)}`,
      )
      return cached?.tracks ?? []
    }
  }

  /** Whether a song fetched earlier would not be taken any more. */
  async leftOut(): Promise<(t: Pick<SourceTrack, 'source' | 'artist'>) => boolean> {
    const of = new Map(
      await Promise.all(this.sources.map(async (s) => [s.id, await s.leftOut?.()] as const)),
    )
    return (t) => of.get(t.source)?.(t) ?? false
  }

  /** Cached (downloaded) tracks matching any of `words` — works fully offline. */
  async searchCached(
    words: readonly string[],
    include?: (track: SourceTrack) => boolean,
  ): Promise<SourceTrack[]> {
    await this.#load()
    const out: SourceTrack[] = []
    const left = await this.leftOut()
    for (const t of this.#known.values()) {
      // The rules for what is offered get stricter: songs fetched earlier follow them too.
      if (unfit(t) || !this.#seen(t.id) || left(t)) continue
      if (words.length === 0) {
        out.push(t)
        continue
      }
      const hay = `${t.title} ${t.artist} ${t.tags.join(' ')} ${t.genres.join(' ')}`
        .normalize('NFKC')
        .toLowerCase()
      if (include?.(t) || words.some((w) => hay.includes(w))) out.push(t)
    }
    return out
  }

  /** Wire views for search results (adds cache + analysis state). */
  async toWire(tracks: readonly SourceTrack[]): Promise<LibraryTrack[]> {
    return Promise.all(
      tracks.map(async (t) => toWire(t, this.#seen(t.id), await this.#heard(t.id))),
    )
  }

  /* ------------------------------------------------------------------ download */

  /**
   * One piece of work per key, shared by all who ask for it. Somebody who no longer wants it
   * leaves at once; the work stops only when the last one has left, so ending a sample does not
   * break off the download that adding the same song waits for.
   */
  #once<T>(
    kind: 'dl' | 'an' | 'light' | 'nn' | 'pv',
    id: string,
    signal: AbortSignal | undefined,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason as Error)
    const key = `${kind}:${id}`
    let job = this.#inflight.get(key)
    if (!job || job.stop.signal.aborted) {
      const dir = this.#trackDir(id)
      if (this.#pruning) this.#protectedDirs.add(dir)
      const stop = new AbortController()
      // Never recreate a directory while an earlier eviction is still removing it, nor write
      // beside work that was stopped and is still tidying up.
      const task = Promise.allSettled([this.#evicting.get(dir), job?.task])
        .then(() => fn(stop.signal))
        .finally(() => {
          if (this.#inflight.get(key) === made) this.#inflight.delete(key)
        })
      const made = { dir, task, stop, waiting: 0 }
      task.catch(() => undefined)
      this.#inflight.set(key, made)
      job = made
    }
    const shared = job
    shared.waiting++
    if (!signal) return shared.task as Promise<T>
    return new Promise<T>((resolve, reject) => {
      const leave = () => {
        reject(signal.reason as Error)
        if (--shared.waiting === 0) shared.stop.abort(signal.reason)
      }
      signal.addEventListener('abort', leave, { once: true })
      void (shared.task as Promise<T>)
        .finally(() => signal.removeEventListener('abort', leave))
        .then(resolve, reject)
    })
  }

  /** Downloads the track once; returns the local audio file. */
  async ensureAudio(id: string, asked?: AbortSignal): Promise<string> {
    await this.#load()
    return this.#once('dl', id, asked, async (signal) => {
      const track = this.#known.get(id)
      if (!track) throw new Error(`unknown track ${id} — search again`)
      const dir = this.#trackDir(id)
      const known = track as Partial<StoredMeta>
      if (known.ext && existsSync(path.join(dir, `audio${known.ext}`))) {
        await this.#touch(id)
        return path.join(dir, `audio${known.ext}`)
      }
      const url = assertPublicHttps(track.audioUrl)
      await mkdir(dir, { recursive: true })
      const leave = await this.#place(url.host, signal)
      this.stats.downloads++
      const whole = AbortSignal.timeout(DOWNLOAD_MAX_MS)
      const part: Part = { file: path.join(dir, 'audio.download'), bytes: 0, received: 0 }
      try {
        for (let resumes = 0; ; resumes++) {
          const before = part.received
          const stalled = new AbortController()
          const stall = setTimeout(
            () =>
              stalled.abort(new DOMException('the song server stopped answering', 'TimeoutError')),
            this.#opts.stallMs ?? STALL_MS,
          )
          const limits = [stalled.signal, whole]
          try {
            // eslint-disable-next-line no-await-in-loop -- one attempt after the other
            const file = await this.#download(
              track,
              url,
              dir,
              part,
              AbortSignal.any(signal ? [signal, ...limits] : limits),
              () => stall.refresh(),
            )
            this.#rest.answered(track.audioUrl)
            return file
          } catch (err) {
            // Lost on the way, not refused: the phone line, the Wi-Fi or the server hiccuped.
            // A server that sends nothing at all is left alone, so one more costs no second wait.
            const lost =
              !signal?.aborted &&
              !whole.aborted &&
              !(err instanceof RefusedDownload) &&
              !isDiskError(err) &&
              part.received > before
            if (!lost || resumes >= RESUMES) throw err
          } finally {
            clearTimeout(stall)
          }
          // eslint-disable-next-line no-await-in-loop -- see above
          await delay(
            (this.#opts.resumeWaitMs ?? RESUME_WAIT_MS) * 2 ** resumes,
            undefined,
            signal ? { signal } : {},
          )
        }
      } catch (err) {
        await rm(part.file, { force: true }).catch(() => undefined)
        // Stopped by the caller: says nothing about the server.
        if (!signal?.aborted && !(err instanceof RefusedDownload) && !isDiskError(err))
          this.#rest.failed(track.audioUrl)
        throw err
      } finally {
        leave()
      }
    })
  }

  async #download(
    track: SourceTrack,
    url: URL,
    dir: string,
    part: Part,
    signal: AbortSignal,
    moving: () => void,
  ): Promise<string> {
    const { id } = track
    const go = part.bytes > 0 && part.version
    const res = await this.#fetch(url, {
      headers: {
        'user-agent': USER_AGENT,
        accept: 'audio/*',
        // The same file from where it broke off; a changed one comes whole (200).
        ...(go ? { range: `bytes=${part.bytes}-`, 'if-range': part.version! } : {}),
      },
      signal,
      redirect: 'follow',
    })
    moving()
    // Taken down there: not offered again.
    if (res.status === 404 || res.status === 410) {
      this.#refused.set(id, `HTTP ${res.status}`)
      void this.#saveRefused()
    }
    if (!res.ok || !res.body) throw new RefusedDownload(`download failed (HTTP ${res.status})`)
    if (res.url) assertPublicHttps(res.url)
    const goesOn =
      res.status === 206 &&
      (res.headers.get('content-range') ?? '').startsWith(`bytes ${part.bytes}-`)
    if (res.status === 206 && !goesOn) throw new RefusedDownload('not the part that was asked for')
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (type && !type.startsWith('audio/') && !OTHER_AUDIO_TYPES.has(type))
      throw new RefusedDownload(`not an audio file (${type})`)
    if (!goesOn) part.bytes = 0
    const etag = res.headers.get('etag')
    part.version =
      etag && !etag.startsWith('W/') ? etag : (res.headers.get('last-modified') ?? undefined)
    // Without a compressed transfer the length is that of the file: a short one broke off.
    const declared = res.headers.get('content-encoding')
      ? 0
      : Number(res.headers.get('content-length') ?? 0)
    if (part.bytes + declared > MAX_DOWNLOAD_BYTES) throw new RefusedDownload('track is too large')
    const expected = declared ? part.bytes + declared : 0
    const ext = EXT_BY_TYPE[type] ?? '.mp3'
    const body = res.body as import('node:stream/web').ReadableStream<Uint8Array>
    // Counted as it comes in: a stream in between drops what it holds when the line breaks.
    const arriving = async function* (): AsyncGenerator<Uint8Array> {
      for await (const chunk of body) {
        moving()
        part.received += chunk.length
        part.bytes += chunk.length
        if (part.bytes > MAX_DOWNLOAD_BYTES) throw new RefusedDownload('track is too large')
        yield chunk
      }
    }
    const disk = createWriteStream(part.file, { flags: goesOn ? 'a' : 'w' })
    try {
      await pipeline(arriving, disk)
    } catch (err) {
      // What reached the disk counts, not what was on its way there. Only a closed file is
      // certain: emptied for a new version, and with no write still under way.
      if (!disk.closed) await new Promise<void>((r) => disk.once('close', r))
      part.bytes = await stat(part.file).then(
        (s) => s.size,
        () => 0,
      )
      throw err
    }
    if (!part.bytes) throw new Error('empty recording')
    if (expected && part.bytes < expected) throw new Error('the connection was lost')
    const file = path.join(dir, `audio${ext}`)
    await rename(part.file, file)
    const meta: StoredMeta = { ...track, ext, lastUsedAt: new Date(this.#now()).toISOString() }
    await writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta))
    this.#known.set(id, meta)
    if (this.#pruning) this.#pruneAgain = true
    void this.prune().catch((err: unknown) =>
      this.#opts.log?.warn({ err }, 'music cache prune failed'),
    )
    return file
  }

  /** Waits for a place among the downloads from this server; returns what gives it back. */
  async #place(host: string, signal?: AbortSignal): Promise<() => void> {
    if (!PUBLIC_HOSTS.has(host)) return () => undefined
    while ((this.#downloading.get(host)?.size ?? 0) >= PER_HOST)
      // eslint-disable-next-line no-await-in-loop -- until one of them is done
      await Promise.race([
        ...this.#downloading.get(host)!,
        ...(signal
          ? [
              new Promise((_, stop) => {
                if (signal.aborted) stop(signal.reason)
                signal.addEventListener('abort', () => stop(signal.reason), { once: true })
              }),
            ]
          : []),
      ])
    let done!: () => void
    const mine = new Promise<void>((r) => (done = r))
    const all = this.#downloading.get(host) ?? new Set()
    this.#downloading.set(host, all.add(mine))
    return () => {
      all.delete(mine)
      done()
    }
  }

  async #touch(id: string): Promise<void> {
    await this.#patch(id, { lastUsedAt: new Date(this.#now()).toISOString() })
  }

  /* ------------------------------------------------------------------ analysis */

  async #readAnalysis(id: string): Promise<TrackAnalysis | undefined> {
    const mem = this.#analysis.get(id)
    if (mem) return this.#remember(id, mem)
    try {
      const a = JSON.parse(
        await readFile(path.join(this.#trackDir(id), 'analysis.json'), 'utf8'),
      ) as TrackAnalysis
      return this.#remember(id, a)
    } catch {
      return undefined
    }
  }

  #remember(id: string, a: TrackAnalysis): TrackAnalysis {
    this.#analysis.delete(id)
    this.#analysis.set(id, a)
    if (this.#analysis.size > ANALYSES_IN_MEMORY)
      this.#analysis.delete(this.#analysis.keys().next().value!)
    return a
  }

  /** Downloads (if needed) and analyses the track once; cached on disk. */
  async analyze(id: string, asked?: AbortSignal): Promise<TrackAnalysis> {
    return this.#once('an', id, asked, async (signal) => {
      const cached = await this.#readAnalysis(id)
      if (cached) return cached
      const file = await this.ensureAudio(id, signal)
      const started = performance.now()
      this.stats.analyses++
      const env = new EnergyEnvelope(BEAT_SAMPLE_RATE)
      const beats = await analyzeBeats({
        ffmpeg: this.#opts.ffmpeg,
        file,
        tap: (s) => env.push(s),
        ...(signal ? { signal } : {}),
      })
      return this.#keep(id, beats, env, 'dsp', started)
    })
  }

  async #keep(
    id: string,
    found: { bpm: number; beats: number[]; downbeats: number[]; pulse?: number | undefined },
    env: EnergyEnvelope,
    engine: 'dsp' | 'neural',
    started: number,
  ): Promise<TrackAnalysis> {
    const envelope = env.finish()
    const a: TrackAnalysis = {
      bpm: found.bpm,
      beats: found.beats,
      downbeats: found.downbeats,
      energy: trackEnergy(envelope, found.bpm),
      envelope: Array.from(envelope, tenth),
      low: Array.from(env.low, tenth),
      engine,
      ...(found.pulse === undefined ? {} : { pulse: found.pulse }),
      ms: Math.round(performance.now() - started),
    }
    const file = path.join(this.#trackDir(id), 'analysis.json')
    // Written beside and renamed: a reader never sees half of it.
    await writeFile(`${file}.tmp`, JSON.stringify(a))
    await rename(`${file}.tmp`, file)
    await this.#patch(id, { heard: heardOf(a) })
    return this.#remember(id, a)
  }

  /**
   * Listens for what is wrong with a song: cut short, silent, one side missing. Songs that fail
   * are refused for good; returns the reason, or undefined for a sound one.
   */
  async inspect(id: string, signal?: AbortSignal): Promise<string | undefined> {
    const known = this.#known.get(id) as Partial<StoredMeta> | undefined
    if (known?.sound) return undefined
    const file = await this.ensureAudio(id, signal)
    const sound = await measureSound(this.#opts.ffmpeg, file, signal)
    const why = faultOf(sound, (known?.duration ?? 0) / 1e6)
    if (why) await this.refuse(id, why)
    else await this.#patch(id, { sound })
    return why
  }

  /** The light version for the preview (media/proxy.ts), when it has been made. */
  light(id: string): string | undefined {
    const file = path.join(this.#trackDir(id), 'light.mp4')
    return existsSync(file) ? file : undefined
  }

  /** Takes some seconds: made while the song is listened to, else once it is in a reel. */
  makeLight(id: string, asked?: AbortSignal): Promise<string> {
    return this.#once('light', id, asked, async (signal) => {
      const made = this.light(id)
      if (made) return made
      const output = path.join(this.#trackDir(id), 'light.mp4')
      await makeAudioProxy({
        ffmpeg: this.#opts.ffmpeg,
        input: await this.ensureAudio(id, signal),
        output,
        duration: this.#known.get(id)?.duration,
        ...(signal ? { signal } : {}),
      })
      return output
    })
  }

  /** The beats come from the neural model, or there is no model to do better with. */
  async refined(id: string): Promise<boolean> {
    return (await this.#heard(id))?.engine === 'neural' || !this.#opts.beatModel?.()
  }

  /**
   * The song's beats and bars from the neural model, where it is installed: slower than
   * `analyze` (seconds, not one), and right about bars. One song at a time; a failure keeps
   * the analysis there is.
   */
  async refine(id: string, asked?: AbortSignal): Promise<TrackAnalysis> {
    const first = await this.analyze(id, asked)
    const model = this.#opts.beatModel?.()
    if (!model || first.engine === 'neural') return first
    return this.#once('nn', id, asked, async (signal) => {
      const run = this.#refining.then(async () => {
        signal?.throwIfAborted()
        const started = performance.now()
        const file = await this.ensureAudio(id, signal)
        const env = new EnergyEnvelope(BEAT_SAMPLE_RATE)
        const beats = await analyzeBeatsNeural({
          ffmpeg: this.#opts.ffmpeg,
          file,
          model,
          // Nobody waits for it: as little work as possible, not as fast as possible.
          concurrency: 1,
          threads: 1,
          tap: (s) => env.push(s),
          ...(signal ? { signal } : {}),
        })
        // Too few beats for a song: the first answer is the better one.
        const enough = beats.beats.length >= Math.max(8, first.beats.length / 4)
        return this.#keep(
          id,
          { ...(enough ? beats : first), pulse: first.pulse },
          env,
          'neural',
          started,
        )
      })
      this.#refining = run.catch(() => undefined)
      try {
        return await run
      } catch (err) {
        signal?.throwIfAborted()
        this.#opts.log?.warn({ err, track: id }, 'neural beat analysis failed')
        return first
      }
    })
  }

  /**
   * Best `length` µs section (chorus), starting on a bar when bars are known. `build`: one that
   * opens up in its middle, when the song has it.
   */
  static section(a: TrackAnalysis, length: number, build = false): Section {
    return (build && MusicLibrary.#builds(a, length)[0]) || MusicLibrary.#loud(a, length)
  }

  static #builds(a: TrackAnalysis, length: number): Section[] {
    if (a.downbeats.length < 4) return []
    const env = Float32Array.from(a.envelope)
    const low = a.low ? Float32Array.from(a.low) : undefined
    const phrases = phraseStarts(env, a.beats, a.downbeats, low)
    return findBuilds(env, { length, bars: a.downbeats, phrases, low })
  }

  /**
   * The part that opens up for a song that is on the disk: of the places it could start, one where
   * nobody is in the middle of a word.
   */
  async opening(id: string, a: TrackAnalysis, length: number, signal?: AbortSignal) {
    const places = MusicLibrary.#builds(a, length).slice(0, 8)
    if (!places.length) return undefined
    const gaps = new VoiceGaps(
      BEAT_SAMPLE_RATE,
      places.map((p) => p.start),
    )
    await streamPcm({
      ffmpeg: this.#opts.ffmpeg,
      file: await this.ensureAudio(id, signal),
      sampleRate: BEAT_SAMPLE_RATE,
      until: Math.max(...places.map((p) => p.start)) + 1_000_000,
      onSamples: (s) => gaps.push(s),
      ...(signal ? { signal } : {}),
    })
    const clear = gaps.finish().findIndex((db, i) => db >= GAP_DB || places[i]!.start === 0)
    return clear < 0 ? { ...places[0]!, soft: true } : places[clear]!
  }

  static #loud(a: TrackAnalysis, length: number): Section {
    const candidates = a.downbeats.length >= 4 ? a.downbeats : a.beats
    const env = Float32Array.from(a.envelope)
    const low = a.low ? Float32Array.from(a.low) : undefined
    const phrases = phraseStarts(env, a.beats, a.downbeats, low)
    return findBestSection(env, { length, candidates, phrases, low })
  }

  async #loudest(file: string, length: number, signal?: AbortSignal): Promise<Section> {
    const env = new EnergyEnvelope(BEAT_SAMPLE_RATE)
    await streamPcm({
      ffmpeg: this.#opts.ffmpeg,
      file,
      sampleRate: BEAT_SAMPLE_RATE,
      onSamples: (s) => env.push(s),
      ...(signal ? { signal } : {}),
    })
    return findBestSection(env.finish(), { length, low: env.low })
  }

  /* ------------------------------------------------------------------ preview */

  /**
   * 10 s of the song as AAC. From the chorus when the host has the song (rendered once). One
   * that nobody has used yet plays from a small piece out of its middle, fetched in a second or
   * two; the whole song follows meanwhile, so that adding it is quick as well.
   */
  async preview(id: string, asked?: AbortSignal): Promise<string> {
    await this.#load()
    const file = await this.#once('pv', id, asked, async (signal) => {
      const out = path.join(this.#trackDir(id), 'preview.m4a')
      if (existsSync(out)) return out
      if (!this.isCached(id) && !this.#inflight.has(`dl:${id}`)) {
        const sample = await this.#sample(id, signal)
        if (sample) return sample
      }
      const file = await this.ensureAudio(id, signal)
      const a = await this.#readAnalysis(id)
      const { start } = a
        ? MusicLibrary.section(a, PREVIEW_LENGTH)
        : await this.#loudest(file, PREVIEW_LENGTH, signal)
      return this.#cut(['-ss', String(start / 1e6)], file, out, signal)
    })
    this.#follow(id)
    return file
  }

  /** Ten seconds of `file` as AAC, faded at both ends. */
  async #cut(from: string[], file: string, out: string, signal: AbortSignal): Promise<string> {
    const tmp = `${out}.tmp.m4a`
    const len = PREVIEW_LENGTH / 1e6
    // prettier-ignore
    const args = [
      ...FF_BASE, ...from, '-t', String(len), '-i', file, '-vn', '-map', '0:a:0',
      '-af', `asetpts=N/SR/TB,afade=t=in:d=0.15,afade=t=out:st=${len - 0.6}:d=0.6`,
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', '-y', tmp,
    ]
    await runChecked('ffmpeg', this.#opts.ffmpeg, args, { signal })
    await rename(tmp, out)
    return out
  }

  /** A sample from a piece of the song; undefined when its server or format does not allow it. */
  async #sample(id: string, signal: AbortSignal): Promise<string | undefined> {
    const dir = path.join(this.dir, 'samples')
    const out = path.join(dir, `${path.basename(this.#trackDir(id))}.m4a`)
    if (existsSync(out)) return out
    const track = this.#known.get(id)
    if (!track) return undefined
    const raw = `${out}.part`
    try {
      const url = assertPublicHttps(track.audioUrl)
      // Between a sixth and a half into the song, whatever its quality.
      const at = Math.floor((track.duration / 1e6) * 0.35 * 20_000)
      const [head, piece] = await Promise.all([
        /\.og[ga]$|\.opus$/i.test(url.pathname) ? this.#piece(url, 0, 100_000, signal) : undefined,
        this.#piece(url, at, SAMPLE_BYTES, signal),
      ])
      const audio = head ? oggPiece(head, piece) : piece
      if (!audio) return undefined
      await mkdir(dir, { recursive: true })
      await writeFile(raw, audio)
      await this.#cut([], raw, out, signal)
      // Too little of it: the whole song has more to offer.
      if ((await stat(out)).size < 60_000) {
        await rm(out, { force: true })
        return undefined
      }
      void this.#tidySamples(dir)
      return out
    } catch (err) {
      signal.throwIfAborted()
      this.#opts.log?.info({ err, track: id }, 'no quick sample of this song')
      return undefined
    } finally {
      await rm(raw, { force: true }).catch(() => undefined)
    }
  }

  async #piece(url: URL, at: number, bytes: number, signal: AbortSignal): Promise<Buffer> {
    const res = await this.#fetch(url, {
      headers: {
        'user-agent': USER_AGENT,
        accept: 'audio/*',
        range: `bytes=${at}-${at + bytes - 1}`,
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(SAMPLE_MAX_MS)]),
      redirect: 'follow',
    })
    const length = Number(res.headers.get('content-length') ?? 0)
    if (res.status !== 206 || length > bytes) {
      await res.body?.cancel()
      throw new Error(`no piece of the song (HTTP ${res.status})`)
    }
    if (res.url) assertPublicHttps(res.url)
    return Buffer.from(await res.arrayBuffer())
  }

  /**
   * Makes the song that was listened to last ready to be added: fetched, analysed, and with its
   * light version.
   */
  #follow(id: string): void {
    this.unfollow()
    const { signal } = (this.#following = new AbortController())
    void this.analyze(id, signal)
      .then(() => this.makeLight(id, signal))
      .catch((err: unknown) => {
        if (!signal.aborted) this.#opts.log?.info({ err, track: id }, 'song not made ready')
      })
  }

  /** The song listened to is added, or another one is listened to. */
  unfollow(): void {
    this.#following?.abort(new DOMException('no longer listened to', 'AbortError'))
  }

  async #tidySamples(dir: string): Promise<void> {
    const files = await readdir(dir).catch(() => [] as string[])
    if (files.length <= SAMPLES_KEPT) return
    const aged = await Promise.all(
      files.map(async (f) => ({
        f,
        at: (await stat(path.join(dir, f)).catch(() => undefined))?.mtimeMs ?? 0,
      })),
    )
    await Promise.all(
      aged
        .toSorted((a, b) => a.at - b.at)
        .slice(0, files.length - SAMPLES_KEPT)
        .map(({ f }) => rm(path.join(dir, f), { force: true }).catch(() => undefined)),
    )
  }

  /* ------------------------------------------------------------------ cache budget */

  /** Less than a tenth of the budget is left. */
  async nearlyFull(): Promise<boolean> {
    return (await this.prune()).bytes > 0.9 * this.#budget
  }

  get #budget(): number {
    return this.#opts.maxCacheBytes ?? DEFAULT_CACHE_BYTES
  }

  /** Coalesce overlapping scans. Downloads that finish mid-scan need a fresh accounting. */
  prune(): Promise<{ removed: number; bytes: number }> {
    this.#pruning ??= this.#runPrune()
    return this.#pruning
  }

  async #runPrune(): Promise<{ removed: number; bytes: number }> {
    let removed = 0
    let bytes = 0
    try {
      do {
        this.#pruneAgain = false
        // A download has no meta.json until the final rename. Protect paths
        // active at any point during this scan, even if a task finishes early.
        this.#protectedDirs = new Set([...this.#inflight.values()].map((job) => job.dir))
        // eslint-disable-next-line no-await-in-loop -- the next scan must see completed evictions
        const result = await this.#prunePass()
        removed += result.removed
        bytes = result.bytes
      } while (this.#pruneAgain)
      return { removed, bytes }
    } finally {
      this.#protectedDirs.clear()
      this.#pruning = undefined
    }
  }

  /** Deletes least-recently-used cached tracks until the cache fits its budget. */
  async #prunePass(): Promise<{ removed: number; bytes: number }> {
    const budget = this.#budget
    const root = path.join(this.dir, 'tracks')
    let names: string[] = []
    try {
      names = await readdir(root)
    } catch {
      return { removed: 0, bytes: 0 }
    }
    const entries = await Promise.all(
      names.map(async (name) => {
        const dir = path.join(root, name)
        const files = await readdir(dir).catch(() => [] as string[])
        const sizes = await Promise.all(
          files.map((f) =>
            stat(path.join(dir, f)).then(
              (s) => s.size,
              () => 0,
            ),
          ),
        )
        const bytes = sizes.reduce((a, b) => a + b, 0)
        const meta = await readFile(path.join(dir, 'meta.json'), 'utf8')
          .then((s) => JSON.parse(s) as StoredMeta)
          .catch(() => undefined)
        return { dir, bytes, id: meta?.id, used: meta ? Date.parse(meta.lastUsedAt) || 0 : 0 }
      }),
    )
    let total = entries.reduce((s, e) => s + e.bytes, 0)
    let removed = 0
    const victims: typeof entries = []
    for (const e of entries.toSorted((a, b) => a.used - b.used)) {
      if (total <= budget) break
      if (this.#protectedDirs.has(e.dir)) continue
      victims.push(e)
      total -= e.bytes
      removed++
      if (e.id) {
        this.#analysis.delete(e.id)
        const t = this.#known.get(e.id) as Partial<StoredMeta> | undefined
        if (t?.ext) {
          const { ext: _e, lastUsedAt: _l, heard: _h, sound: _s, ...plain } = t as StoredMeta
          this.#known.set(e.id, plain)
        }
      }
    }
    await Promise.all(
      victims.map((e) => {
        this.#seenAt.clear()
        const deleting = rm(e.dir, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        }).finally(() => this.#evicting.delete(e.dir))
        this.#evicting.set(e.dir, deleting)
        return deleting
      }),
    )
    return { removed, bytes: total }
  }
}
