/**
 * Sources that come as one list instead of a search endpoint: the list is read once, kept on
 * disk, refreshed in the background twice a day, and searched here. A search never waits for
 * a refresh unless there is no list yet, and an old list still works offline.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { MusicMood } from '@reelforge/core'
import type { MusicSource, SourceQuery, SourceTrack } from '../types.ts'
import { MOODS, tokens } from '../types.ts'

const REFRESH_MS = 12 * 3_600_000
/** Longest a search waits for the first list ever. */
const FIRST_MS = 8_000
/** Multi-artist catalogues spread their first results across creators. */
const PER_ARTIST = 3

/** The words our moods are searched by, for a catalogue's own mood names. */
export const moodTags = (moods: readonly MusicMood[]): string[] => [
  ...new Set(moods.flatMap((m) => MOODS[m].tags.slice(0, 3))),
]

const DAY = 86_400_000
/** 1 for this month, falling to 0 for songs older than about four years. */
export const freshness = (releasedAt: string | undefined, now: number): number => {
  const t = releasedAt ? Date.parse(releasedAt) : Number.NaN
  if (!Number.isFinite(t)) return 0
  const days = Math.max(0, (now - t) / DAY)
  return days <= 31 ? 1 : Math.max(0, 1 - Math.log2(days / 31) / Math.log2(1460 / 31))
}

/** Tracks that fit the query, best first; without any wanted word, the newest and most played. */
export const searchCatalogue = (
  tracks: readonly SourceTrack[],
  q: SourceQuery,
  now: number,
  artistLimit = PER_ARTIST,
): SourceTrack[] => {
  const words = [...new Set([...tokens(q.terms), ...q.tags.map((t) => t.toLowerCase())])].filter(
    (w) => w !== 'background' && w !== 'music',
  )
  const scored = tracks.flatMap((t) => {
    if (q.instrumental && t.instrumental === false) return []
    const hay = new Set([...t.tags, ...t.genres, ...tokens(t.title), ...tokens(t.artist)])
    const hits = words.filter((w) => hay.has(w)).length
    if (words.length && !hits) return []
    const fit = words.length ? hits / Math.min(3, words.length) : 1
    return [
      { t, s: Math.min(1, fit) + 0.5 * freshness(t.releasedAt, now) + 0.3 * (t.popularity ?? 0) },
    ]
  })
  scored.sort((a, b) => b.s - a.s)
  const by = new Map<string, number>()
  const out: SourceTrack[] = []
  for (const { t } of scored) {
    const n = by.get(t.artist) ?? 0
    if (n >= artistLimit) continue
    by.set(t.artist, n + 1)
    out.push(t)
    if (out.length >= q.limit) break
  }
  return out
}

export interface CatalogueOptions {
  /** Where the list is kept between runs. */
  file?: string | undefined
  now?: (() => number) | undefined
}

export abstract class CatalogueSource implements MusicSource {
  abstract readonly id: string
  abstract readonly name: string
  abstract readonly homepage: string
  readonly #file: string | undefined
  readonly #now: () => number
  #list: { at: number; tracks: SourceTrack[] } | undefined
  #read: Promise<void> | undefined
  #refreshing: Promise<void> | undefined

  protected readonly artistLimit: number = PER_ARTIST

  constructor(o: CatalogueOptions) {
    this.#file = o.file
    this.#now = o.now ?? Date.now
  }

  /** Reads the whole list from the source. */
  protected abstract load(signal?: AbortSignal): Promise<SourceTrack[]>

  unavailable(): string | undefined {
    return undefined
  }

  /** When the list was last read from the source (ms), 0 before the first time. */
  get updatedAt(): number {
    return this.#list?.at ?? 0
  }

  async #fromDisk(): Promise<void> {
    if (!this.#file) return
    try {
      const saved = JSON.parse(await readFile(this.#file, 'utf8')) as {
        at: number
        tracks: SourceTrack[]
      }
      if (Array.isArray(saved.tracks) && saved.tracks.length) this.#list = saved
    } catch {
      // First run, or a half-written file: the list is read again.
    }
  }

  /** Reads the list again; a failure keeps the one there is. */
  async refresh(signal?: AbortSignal): Promise<void> {
    this.#refreshing ??= (async () => {
      const tracks = await this.load(signal)
      if (!tracks.length) return
      this.#list = { at: this.#now(), tracks }
      if (!this.#file) return
      await mkdir(path.dirname(this.#file), { recursive: true })
      await writeFile(this.#file, JSON.stringify(this.#list))
    })().finally(() => {
      this.#refreshing = undefined
    })
    return this.#refreshing
  }

  async search(q: SourceQuery, signal?: AbortSignal): Promise<SourceTrack[]> {
    this.#read ??= this.#fromDisk()
    await this.#read
    if (!this.#list)
      // The very first time: a moment for the list, then the other sources answer alone.
      await Promise.race([
        this.refresh(),
        new Promise<void>((done) => {
          setTimeout(done, FIRST_MS).unref()
          signal?.addEventListener('abort', () => done(), { once: true })
        }),
      ])
    else if (this.#now() - this.#list.at > REFRESH_MS) void this.refresh().catch(() => undefined)
    signal?.throwIfAborted()
    return searchCatalogue(this.#list?.tracks ?? [], q, this.#now(), this.artistLimit)
  }
}
