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
import { Readable, Transform } from 'node:stream'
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
  phraseStarts,
  type Section,
  trackEnergy,
} from './sections.ts'
import type { MusicSource, SourceQuery, SourceTrack } from './types.ts'

export const PREVIEW_LENGTH = 10_000_000
const DAY = 24 * 3600 * 1000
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
  /** Analysis wall time (ms), for measurements. */
  ms: number
}

interface StoredMeta extends SourceTrack {
  ext: string
  lastUsedAt: string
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
  /** Audio cache budget (default 1 GiB). */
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

const toWire = (t: SourceTrack | StoredMeta, cached: boolean, a?: TrackAnalysis): LibraryTrack => {
  const { audioUrl: _url, ...rest } = t
  const out: LibraryTrack = { ...rest, cached, analyzed: Boolean(a) }
  delete (out as Partial<StoredMeta>).ext
  delete (out as Partial<StoredMeta>).lastUsedAt
  if (a) {
    if (a.bpm > 0) out.bpm = Math.round(a.bpm * 10) / 10
    out.energy = a.energy
  }
  return out
}

const isDiskError = (err: unknown): boolean => err instanceof Error && 'syscall' in err

/** What has arrived of a song, and which version of the file it is a part of. */
interface Part {
  file: string
  bytes: number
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
  readonly #analysis = new Map<string, TrackAnalysis>()
  readonly #inflight = new Map<string, { dir: string; task: Promise<unknown> }>()
  readonly #evicting = new Map<string, Promise<void>>()
  /** Songs that turned out broken, silent or not there: never offered again. */
  readonly #refused = new Map<string, string>()
  readonly #downloading = new Map<string, Set<Promise<void>>>()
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
  resting(id: string): boolean {
    const url = this.#known.get(id)?.audioUrl
    return url !== undefined && !this.isCached(id) && this.#rest.resting(url)
  }

  #trackDir(id: string): string {
    return path.join(this.dir, 'tracks', trackKey(id))
  }

  /** Loads cached track metadata once (cheap: one small JSON per cached track). */
  async #load(): Promise<void> {
    this.#loaded ??= (async () => {
      const root = path.join(this.dir, 'tracks')
      let names: string[] = []
      try {
        names = await readdir(root)
      } catch {
        return
      }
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
    })()
    return this.#loaded
  }

  async #meta(id: string): Promise<StoredMeta | undefined> {
    try {
      return JSON.parse(
        await readFile(path.join(this.#trackDir(id), 'meta.json'), 'utf8'),
      ) as StoredMeta
    } catch {
      return undefined
    }
  }

  isCached(id: string): boolean {
    const t = this.#known.get(id) as Partial<StoredMeta> | undefined
    return Boolean(t?.ext) && existsSync(path.join(this.#trackDir(id), `audio${t!.ext}`))
  }

  /** Wire view of a known track (with analysis when available). */
  async describe(id: string): Promise<LibraryTrack | undefined> {
    await this.#load()
    const t = this.#known.get(id)
    if (!t) return undefined
    return toWire(t, this.isCached(id), await this.#readAnalysis(id))
  }

  async get(id: string): Promise<SourceTrack | undefined> {
    await this.#load()
    return this.#known.get(id)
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
    for (const t of tracks) if (!this.isCached(t.id)) this.#known.set(t.id, t)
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

  /** Cached (downloaded) tracks matching any of `words` — works fully offline. */
  async searchCached(
    words: readonly string[],
    include?: (track: SourceTrack) => boolean,
  ): Promise<SourceTrack[]> {
    await this.#load()
    const out: SourceTrack[] = []
    for (const t of this.#known.values()) {
      if (!this.isCached(t.id)) continue
      const hay = `${t.title} ${t.artist} ${t.tags.join(' ')} ${t.genres.join(' ')}`
        .normalize('NFKC')
        .toLowerCase()
      if (words.length === 0 || include?.(t) || words.some((w) => hay.includes(w))) out.push(t)
    }
    return out
  }

  /** Wire views for search results (adds cache + analysis state). */
  async toWire(tracks: readonly SourceTrack[]): Promise<LibraryTrack[]> {
    return Promise.all(
      tracks.map(async (t) => toWire(t, this.isCached(t.id), await this.#readAnalysis(t.id))),
    )
  }

  /* ------------------------------------------------------------------ download */

  /** Single-flight per key. */
  #once<T>(
    kind: 'dl' | 'an' | 'light' | 'nn' | 'pv',
    id: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const key = `${kind}:${id}`
    const running = this.#inflight.get(key)
    if (running) return running.task as Promise<T>
    const dir = this.#trackDir(id)
    if (this.#pruning) this.#protectedDirs.add(dir)
    // Never recreate a directory while an earlier eviction is still removing it.
    const task = (this.#evicting.get(dir) ?? Promise.resolve())
      .then(fn)
      .finally(() => this.#inflight.delete(key))
    this.#inflight.set(key, { dir, task })
    return task
  }

  /** Downloads the track once; returns the local audio file. */
  async ensureAudio(id: string, signal?: AbortSignal): Promise<string> {
    await this.#load()
    return this.#once('dl', id, async () => {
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
      const part: Part = { file: path.join(dir, 'audio.download'), bytes: 0 }
      try {
        for (let resumes = 0; ; resumes++) {
          const before = part.bytes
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
              part.bytes > before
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
    // Taken down there: not offered again while this host runs.
    if (res.status === 404 || res.status === 410) this.#refused.set(id, `HTTP ${res.status}`)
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
    const limit = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        moving()
        part.bytes += chunk.length
        cb(
          part.bytes > MAX_DOWNLOAD_BYTES ? new RefusedDownload('track is too large') : null,
          chunk,
        )
      },
    })
    try {
      await pipeline(
        Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
        limit,
        createWriteStream(part.file, { flags: goesOn ? 'a' : 'w' }),
      )
    } catch (err) {
      // What reached the disk counts, not what was on its way there.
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
    const meta = await this.#meta(id)
    if (!meta) return
    meta.lastUsedAt = new Date(this.#now()).toISOString()
    await writeFile(path.join(this.#trackDir(id), 'meta.json'), JSON.stringify(meta)).catch(
      () => undefined,
    )
  }

  /* ------------------------------------------------------------------ analysis */

  async #readAnalysis(id: string): Promise<TrackAnalysis | undefined> {
    const mem = this.#analysis.get(id)
    if (mem) return mem
    try {
      const a = JSON.parse(
        await readFile(path.join(this.#trackDir(id), 'analysis.json'), 'utf8'),
      ) as TrackAnalysis
      this.#analysis.set(id, a)
      return a
    } catch {
      return undefined
    }
  }

  /** Downloads (if needed) and analyses the track once; cached on disk. */
  async analyze(id: string, signal?: AbortSignal): Promise<TrackAnalysis> {
    return this.#once('an', id, async () => {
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
    found: { bpm: number; beats: number[]; downbeats: number[] },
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
      ms: Math.round(performance.now() - started),
    }
    const file = path.join(this.#trackDir(id), 'analysis.json')
    // Written beside and renamed: a reader never sees half of it.
    await writeFile(`${file}.tmp`, JSON.stringify(a))
    await rename(`${file}.tmp`, file)
    this.#analysis.set(id, a)
    return a
  }

  /** The beats come from the neural model, or there is no model to do better with. */
  /** The light version for the preview (media/proxy.ts), when it has been made. */
  light(id: string): string | undefined {
    const file = path.join(this.#trackDir(id), 'light.mp4')
    return existsSync(file) ? file : undefined
  }

  /** Takes some seconds: made ahead of the reel that uses the song. */
  makeLight(id: string, signal?: AbortSignal): Promise<string> {
    return this.#once('light', id, async () => {
      const made = this.light(id)
      if (made) return made
      const output = path.join(this.#trackDir(id), 'light.mp4')
      await makeAudioProxy({
        ffmpeg: this.#opts.ffmpeg,
        input: await this.ensureAudio(id, signal),
        output,
        ...(signal ? { signal } : {}),
      })
      return output
    })
  }

  async refined(id: string): Promise<boolean> {
    return (await this.#readAnalysis(id))?.engine === 'neural' || !this.#opts.beatModel?.()
  }

  /**
   * The song's beats and bars from the neural model, where it is installed: slower than
   * `analyze` (seconds, not one), and right about bars. One song at a time; a failure keeps
   * the analysis there is.
   */
  async refine(id: string, signal?: AbortSignal): Promise<TrackAnalysis> {
    const first = await this.analyze(id, signal)
    const model = this.#opts.beatModel?.()
    if (!model || first.engine === 'neural') return first
    return this.#once('nn', id, async () => {
      const run = this.#refining.then(async () => {
        signal?.throwIfAborted()
        const started = performance.now()
        const file = await this.ensureAudio(id, signal)
        const env = new EnergyEnvelope(BEAT_SAMPLE_RATE)
        const beats = await analyzeBeatsNeural({
          ffmpeg: this.#opts.ffmpeg,
          file,
          model,
          concurrency: 1,
          tap: (s) => env.push(s),
          ...(signal ? { signal } : {}),
        })
        // Too few beats for a song: the first answer is the better one.
        const enough = beats.beats.length >= Math.max(8, first.beats.length / 4)
        return this.#keep(id, enough ? beats : first, env, 'neural', started)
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

  /** Best `length` µs section (chorus), starting on a bar when bars are known. */
  static section(a: TrackAnalysis, length: number): Section {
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
   * 10 s AAC preview from the chorus (rendered once, then served from disk). Finding the
   * chorus needs the loudness only, so a song nobody has used yet plays without the wait for
   * its beats.
   */
  async preview(id: string, signal?: AbortSignal): Promise<string> {
    return this.#once('pv', id, async () => {
      const out = path.join(this.#trackDir(id), 'preview.m4a')
      if (existsSync(out)) return out
      const file = await this.ensureAudio(id, signal)
      const a = await this.#readAnalysis(id)
      const { start } = a
        ? MusicLibrary.section(a, PREVIEW_LENGTH)
        : await this.#loudest(file, PREVIEW_LENGTH, signal)
      const tmp = `${out}.tmp.m4a`
      const len = PREVIEW_LENGTH / 1e6
      await runChecked(
        'ffmpeg',
        this.#opts.ffmpeg,
        [
          ...FF_BASE,
          '-ss',
          String(start / 1e6),
          '-t',
          String(len),
          '-i',
          file,
          '-vn',
          '-map',
          '0:a:0',
          '-af',
          `afade=t=in:d=0.15,afade=t=out:st=${len - 0.6}:d=0.6`,
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-ac',
          '2',
          '-movflags',
          '+faststart',
          '-y',
          tmp,
        ],
        signal ? { signal } : {},
      )
      await rename(tmp, out)
      return out
    })
  }

  /* ------------------------------------------------------------------ cache budget */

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
    const budget = this.#opts.maxCacheBytes ?? 1024 ** 3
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
          const { ext: _e, lastUsedAt: _l, ...plain } = t as StoredMeta
          this.#known.set(e.id, plain)
        }
      }
    }
    await Promise.all(
      victims.map((e) => {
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
