/**
 * Incompetech: Kevin MacLeod's catalogue (about 1,400 instrumentals, all CC BY 4.0), published
 * as one JSON file with the feel, tempo and instruments of every piece. New pieces are added
 * every few weeks. https://incompetech.com/music/royalty-free/
 */
import type { MusicMood } from '@reelforge/core'
import { z } from 'zod'
import { creditLine, licenceFromCode } from '../licence.ts'
import { type FetchLike, getJson, RateGate } from '../net.ts'
import type { SourceTrack } from '../types.ts'
import { CatalogueSource, moodTags, type CatalogueOptions } from './catalogue.ts'

const BASE = 'https://incompetech.com/music/royalty-free'

const FEEL: Readonly<Record<string, readonly MusicMood[]>> = {
  bright: ['upbeat'],
  bouncy: ['upbeat', 'funny'],
  humorous: ['funny'],
  uplifting: ['inspiring', 'upbeat'],
  grooving: ['upbeat'],
  driving: ['energetic'],
  action: ['energetic', 'cinematic'],
  intense: ['energetic', 'cinematic'],
  aggressive: ['energetic', 'dark'],
  epic: ['cinematic'],
  relaxed: ['chill'],
  calming: ['chill', 'emotional'],
  somber: ['emotional'],
  mystical: ['cinematic'],
  mysterious: ['dark'],
  dark: ['dark'],
  eerie: ['dark'],
  suspenseful: ['dark'],
  unnerving: ['dark'],
}

const Piece = z.object({
  title: z.string().min(1),
  filename: z.string().min(1),
  length: z.string().nullish(),
  instruments: z.string().nullish(),
  bpm: z.union([z.string(), z.number()]).nullish(),
  feel: z.string().nullish(),
  uploaded: z.string().nullish(),
  isrc: z.string().nullish(),
})

const secondsOf = (hms: string | null | undefined): number =>
  (hms ?? '').split(':').reduce((n, part) => n * 60 + (Number(part) || 0), 0)

export const mapIncompetech = (raw: unknown): SourceTrack | undefined => {
  const r = Piece.safeParse(raw)
  if (!r.success) return undefined
  const p = r.data
  const seconds = secondsOf(p.length)
  if (seconds < 30 || seconds > 600) return undefined
  const licence = licenceFromCode('by', '4.0')!
  const artist = 'Kevin MacLeod'
  const pageUrl = p.isrc ? `${BASE}/index.html?isrc=${encodeURIComponent(p.isrc)}` : BASE
  const feel = (p.feel ?? '')
    .toLowerCase()
    .split(/[,\s]+/)
    .filter(Boolean)
  const instruments = (p.instruments ?? '')
    .toLowerCase()
    .split(/[,\s]+/)
    .filter((w) => w.length > 2)
  const bpm = Number(p.bpm)
  return {
    id: `incompetech:${(p.isrc ?? p.filename).replace(/[^A-Za-z0-9._-]+/g, '-')}`.slice(0, 120),
    source: 'incompetech',
    title: p.title.trim(),
    artist,
    licence,
    attribution: creditLine({ title: p.title.trim(), artist, pageUrl, licence }),
    pageUrl,
    duration: seconds * 1_000_000,
    ...(bpm >= 40 && bpm <= 250 ? { bpm } : {}),
    tags: [
      ...new Set([...feel, ...moodTags(feel.flatMap((f) => FEEL[f] ?? [])), ...instruments]),
    ].slice(0, 40),
    genres: [],
    instrumental: true,
    ...(p.uploaded ? { releasedAt: p.uploaded } : {}),
    cached: false,
    analyzed: false,
    audioUrl: `${BASE}/mp3-royaltyfree/${encodeURIComponent(p.filename)}`,
  }
}

export class IncompetechSource extends CatalogueSource {
  // Kevin MacLeod is the only artist. Let the requested page size limit results.
  protected override readonly artistLimit = Infinity
  readonly id = 'incompetech'
  readonly name = 'Incompetech'
  readonly homepage = 'https://incompetech.com'
  readonly #fetch: FetchLike
  readonly #gate: RateGate

  constructor(opts: CatalogueOptions & { fetch?: FetchLike; gate?: RateGate } = {}) {
    super(opts)
    this.#fetch = opts.fetch ?? fetch
    this.#gate = opts.gate ?? new RateGate(1_000)
  }

  protected async load(signal?: AbortSignal): Promise<SourceTrack[]> {
    const body = await getJson(this.#fetch, this.#gate, `${BASE}/pieces.json`, {
      timeoutMs: 30_000,
      ...(signal ? { signal } : {}),
    })
    return (Array.isArray(body) ? body : [])
      .map(mapIncompetech)
      .filter((t): t is SourceTrack => t !== undefined)
  }
}
