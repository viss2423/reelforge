/**
 * Ports to the music library and the trends feed, which other host modules provide
 * (POST /api/music/suggest, POST /api/music/import, GET /api/trends). Auto Edit codes
 * against these small interfaces: tests inject fakes, and when the host does not offer an
 * endpoint (older host, feature off) the HTTP implementations degrade to "nothing found".
 */
import { CONCEPT_IDS, type Asset, type ConceptId, type Us } from '@reelforge/core'

export interface MusicTrack {
  id: string
  title: string
  artist?: string
  bpm?: number
  /** How well the host thinks it fits. */
  score?: number
  /** Where the energetic section starts (µs into the track). */
  startAt?: Us
  license?: string
  /** Licensed library entry with the requested title and artist (metadata match). */
  exactMatch?: boolean
  /** The trending sound this free track resembles (trend-matched ordering). */
  trendMatch?: { title: string; artist?: string }
  /** Short reasons for the pick ("128 BPM", "instrumental"). */
  reasons?: string[]
  /** Words asked for that this song does not have. */
  misses?: string[]
  /** There are songs with these words, but posts with them may get a copyright claim. */
  held?: boolean
}

/** A library track turned into a project asset, with the host's analysis. */
export interface ImportedMusic {
  asset: Asset
  beats?: Us[]
  downbeats?: Us[]
  /** Energetic section (chorus) in source time. */
  section?: { start: Us; end: Us; rise?: Us }
  /** Loudness (dBFS) per 0.1 s. */
  loudness?: number[]
}

export interface MusicSuggestRequest {
  /** `vibe` is what the person asked for: words the song has to have, or a song it is like. */
  asked?: 'words' | 'like'
  vibe?: string
  mood?: string
  targetBpm?: number
  /** Today's trending sound this pick should match (genre/mood/energy 0..1). */
  genre?: string
  energy?: number
  /** What goes with the pictures: styles, best fitting first, and what does not. */
  styles?: string[][]
  not?: string[]
  /** `trend` (host default): ranked by similarity to today's trending sounds. */
  order?: 'trend' | 'relevance'
  /** Match one trending sound instead of today's top list. */
  sound?: {
    title: string
    artist?: string
    bpm?: number
    genre?: string
    mood?: string
    energy?: number
  }
  /** Reel length the music must cover (µs). */
  duration: Us
  hasSpeech: boolean
  /** Quick cuts: a song, and the part of it, that opens up in the middle of the reel. */
  build?: boolean
  /** How many suggestions (host default 6) and how many of them to analyse (default 2). */
  limit?: number
  analyze?: number
  /** Answer from the songs already on the host when some fit (the creator is waiting). */
  fast?: boolean
  /** Track ids not to suggest. */
  exclude?: string[]
  /** Track ids to suggest only when nothing else fits (heard lately). */
  avoid?: string[]
}

export interface MusicPort {
  /** Ranked suggestions, best first (empty when the library is unavailable). */
  suggest(req: MusicSuggestRequest, signal?: AbortSignal): Promise<MusicTrack[]>
  /**
   * Turns a suggestion into a project asset. `length` (µs): the reel length its best section
   * (hook / chorus / drop) is chosen for (host default 30 s). `build`: as in `suggest`.
   */
  import(
    track: MusicTrack,
    signal?: AbortSignal,
    length?: Us,
    build?: boolean,
  ): Promise<ImportedMusic>
}

/** A trend-feed item that maps to a pack-style ref, newest first. */
export interface TrendStyleRef {
  ref: string
  tags: string[]
  /** ISO time it was generated (newer wins among equal matches). */
  createdAt?: string
}

export interface TrendTemplate extends TrendStyleRef {
  name: string
  trend?: string
  collection?: string
  captionStyle?: string
  filter?: string
  transition?: string
  textPreset?: string
  musicHint?: { title: string; bpm?: number }
}

/** A currently trending sound (we never ship or generate it; creators add it when posting). */
export interface TrendingSound {
  name: string
  artist?: string
  bpm?: number
  genre?: string
  mood?: string
  /** 0..1 */
  energy?: number
}

export interface Trends {
  topics: { name: string; vibe?: string }[]
  templates: TrendTemplate[]
  sounds: TrendingSound[]
  ideas?: Array<{
    topic: string
    title: string
    template: string
    hooks: string[]
    shots: string[]
    caption: string
    hashtags: string[]
  }>
}

export interface TrendsPort {
  get(signal?: AbortSignal): Promise<Trends | undefined>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined
const tags = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []

/** Lenient parse of suggestion payloads (`{ tracks: [...] }` or a bare array). */
export const parseTracks = (data: unknown): MusicTrack[] => {
  const list = Array.isArray(data)
    ? data
    : isObj(data) && Array.isArray(data.tracks)
      ? data.tracks
      : []
  const out: MusicTrack[] = []
  for (const t of list) {
    if (!isObj(t)) continue
    const id = str(t.id)
    if (!id) continue
    const bpm = num(t.bpm)
    const score = num(t.score)
    const startAt =
      num(t.startAt) ??
      num(t.energyStart) ??
      num(t.start) ??
      (isObj(t.section) ? num(t.section.start) : undefined)
    const artist = str(t.artist)
    const license = str(t.license) ?? (isObj(t.licence) ? str(t.licence.name) : undefined)
    const tm = isObj(t.trendMatch) ? t.trendMatch : undefined
    const tmTitle = tm ? str(tm.title) : undefined
    const tmArtist = tm ? str(tm.artist) : undefined
    const reasons = tags(t.reasons).slice(0, 4)
    const misses = tags(t.misses)
    out.push({
      id,
      title: str(t.title) ?? str(t.name) ?? 'Track',
      ...(artist ? { artist } : {}),
      ...(bpm ? { bpm } : {}),
      ...(score !== undefined ? { score } : {}),
      ...(startAt !== undefined && startAt >= 0 ? { startAt: Math.round(startAt) } : {}),
      ...(license ? { license } : {}),
      ...(tmTitle
        ? { trendMatch: { title: tmTitle, ...(tmArtist ? { artist: tmArtist } : {}) } }
        : {}),
      ...(reasons.length ? { reasons } : {}),
      ...(misses.length ? { misses } : {}),
      ...(t.held === true ? { held: true } : {}),
    })
  }
  return out
}

/** Lenient parse of `GET /api/trends`. */
export const parseTrends = (data: unknown): Trends | undefined => {
  if (!isObj(data)) return undefined
  const topics = (Array.isArray(data.topics) ? data.topics : [])
    .map((t) => {
      if (typeof t === 'string') return { name: t }
      if (!isObj(t)) return undefined
      const name = str(t.name) ?? str(t.title) ?? str(t.text)
      const vibe = str(t.vibe)
      return name ? { name, ...(vibe ? { vibe } : {}) } : undefined
    })
    .filter((t) => t !== undefined)
  const templates: TrendTemplate[] = []
  // The trends host module lists generated templates as `items` ({ ref, trend, fresh }).
  const listed = Array.isArray(data.templates)
    ? data.templates
    : Array.isArray(data.items)
      ? data.items
      : []
  for (const t of listed) {
    if (!isObj(t)) continue
    const ref = str(t.ref) ?? str(t.id)
    if (!ref) continue
    const hint = isObj(t.musicHint) && str(t.musicHint.title) ? t.musicHint : undefined
    const createdAt = str(t.createdAt) ?? str(t.generatedAt) ?? str(t.fresh)
    const pick = (k: string) => str(t[k])
    const bpm = hint ? num(hint.bpm) : undefined
    templates.push({
      ref,
      name: str(t.name) ?? ref,
      tags: tags(t.tags),
      ...(pick('trend') ? { trend: pick('trend')! } : {}),
      ...(pick('collection') ? { collection: pick('collection')! } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(pick('captionStyle') ? { captionStyle: pick('captionStyle')! } : {}),
      ...(pick('filter') ? { filter: pick('filter')! } : {}),
      ...(pick('transition') ? { transition: pick('transition')! } : {}),
      ...(pick('textPreset') ? { textPreset: pick('textPreset')! } : {}),
      ...(hint ? { musicHint: { title: String(hint.title), ...(bpm ? { bpm } : {}) } } : {}),
    })
  }
  const sounds: TrendingSound[] = []
  const chart = Array.isArray(data.sounds)
    ? data.sounds
    : Array.isArray(data.tracks)
      ? data.tracks
      : []
  for (const x of chart) {
    if (!isObj(x)) continue
    const name = str(x.name) ?? str(x.title)
    if (!name) continue
    const artist = str(x.artist)
    const bpm = num(x.bpm)
    const genre = str(x.genre)
    const mood = str(x.mood)
    const energy = num(x.energy)
    sounds.push({
      name,
      ...(artist ? { artist } : {}),
      ...(bpm ? { bpm } : {}),
      ...(genre ? { genre } : {}),
      ...(mood ? { mood } : {}),
      ...(energy !== undefined ? { energy: Math.min(1, Math.max(0, energy)) } : {}),
    })
  }
  const ideas: NonNullable<Trends['ideas']> = []
  for (const item of Array.isArray(data.ideas) ? data.ideas : []) {
    if (!isObj(item)) continue
    const topic = str(item.topic)
    if (!topic) continue
    ideas.push({
      topic,
      title: str(item.title) ?? topic,
      template: str(item.template) ?? '',
      hooks: tags(item.hooks),
      shots: tags(item.shots),
      caption: str(item.caption) ?? '',
      hashtags: tags(item.hashtags),
    })
  }
  return { topics, templates, sounds, ...(ideas.length ? { ideas } : {}) }
}

/** 404/501 → the host does not offer the feature. */
const missing = (err: unknown): boolean => isObj(err) && (err.status === 404 || err.status === 501)

/** The slice of the API client these ports use; on the host its own routes, without a network. */
export type Request = <T>(
  method: 'GET' | 'POST',
  path: string,
  init?: { body?: unknown; signal?: AbortSignal },
) => Promise<T>

/** Where the songs and ideas of the last reels are kept: on the device, or by the host. */
export interface Memory {
  get(key: string): unknown
  set(key: string, value: unknown): void
}
// (Throws in private windows: then songs and ideas may repeat.)
let memory: Memory = {
  get: (key) => JSON.parse(localStorage.getItem(key) ?? '[]'),
  set: (key, value) => localStorage.setItem(key, JSON.stringify(value)),
}
export const rememberIn = (m: Memory): void => {
  memory = m
}

/**
 * Songs picked lately on this device, newest first. The next reel gets another one: without
 * this, the best match of a mood would be on every reel.
 */
export const RECENT_KEY = 'rf.recentSongs'
const RECENT_MAX = 12
export const recentSongs = (): string[] => {
  try {
    const v = memory.get(RECENT_KEY)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
const rememberSong = (id: string): void => {
  try {
    const next = [id, ...recentSongs().filter((x) => x !== id)].slice(0, RECENT_MAX)
    memory.set(RECENT_KEY, next)
  } catch {
    // Private windows: songs may repeat.
  }
}

/**
 * The ideas of the last reels on this device, newest first and one for each reel, so that the
 * next one does not look like them. The idea a reel ends up with counts, not all it tried.
 */
export const IDEAS_KEY = 'rf.recentIdeas'
const IDEAS_MAX = 3
const ideasOfReels = (): [reel: string, idea: string][] => {
  try {
    const v = memory.get(IDEAS_KEY)
    return Array.isArray(v)
      ? v.filter(
          (x): x is [string, string] =>
            Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string',
        )
      : []
  } catch {
    return []
  }
}
export const recentIdeas = (): ConceptId[] =>
  ideasOfReels().flatMap(([, idea]) => CONCEPT_IDS.filter((id) => id === idea))
/** The idea a reel has now. */
export const ideaOf = (reel: string): string | undefined =>
  ideasOfReels().find(([r]) => r === reel)?.[1]
export const rememberIdea = (reel: string, idea: string): void => {
  try {
    const next = [[reel, idea], ...ideasOfReels().filter(([r]) => r !== reel)].slice(0, IDEAS_MAX)
    memory.set(IDEAS_KEY, next)
  } catch {
    // Private windows: ideas may repeat.
  }
}

export const musicOver = (request: Request): MusicPort => ({
  async suggest(req, signal) {
    const asked = req.exclude ?? []
    const avoid = recentSongs().filter((id) => !asked.includes(id))
    const ask = async (body: MusicSuggestRequest) =>
      parseTracks(
        await request('POST', '/api/music/suggest', { body, ...(signal ? { signal } : {}) }),
      )
    try {
      const fresh = await ask({ ...req, avoid })
      // Better one from last week than none.
      return fresh.length || !avoid.length ? fresh : await ask(req)
    } catch (err) {
      if (missing(err)) return []
      throw err
    }
  },
  async import(track, signal, length, build) {
    const data = await request<unknown>('POST', '/api/music/import', {
      body: {
        trackId: track.id,
        ...(length ? { length: Math.round(length) } : {}),
        ...(build ? { build } : {}),
      },
      ...(signal ? { signal } : {}),
    })
    const asset = isObj(data) && isObj(data.asset) ? data.asset : data
    if (!isObj(asset) || typeof asset.id !== 'string')
      throw new Error('The host returned no asset for the music')
    const us = (v: unknown): Us[] | undefined =>
      Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : undefined
    rememberSong(track.id)
    const beats = isObj(data) ? us(data.beats) : undefined
    const downbeats = isObj(data) ? us(data.downbeats) : undefined
    const loudness = isObj(data) ? us(data.loudness) : undefined
    const sec = isObj(data) && isObj(data.section) ? data.section : undefined
    const start = sec ? num(sec.start) : undefined
    const end = sec ? num(sec.end) : undefined
    const rise = sec ? num(sec.rise) : undefined
    return {
      asset: asset as unknown as Asset,
      ...(beats?.length ? { beats } : {}),
      ...(downbeats?.length ? { downbeats } : {}),
      ...(loudness?.length ? { loudness } : {}),
      ...(start !== undefined && end !== undefined
        ? { section: { start, end, ...(rise !== undefined ? { rise } : {}) } }
        : {}),
    }
  },
})

export const trendsOver = (request: Request): TrendsPort => ({
  async get(signal) {
    try {
      return parseTrends(await request('GET', '/api/trends', signal ? { signal } : {}))
    } catch (err) {
      if (missing(err)) return undefined
      throw err
    }
  },
})
