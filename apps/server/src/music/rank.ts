/**
 * Suggestion ranking (pure). Each track gets a 0..1 score from weighted signals, with short
 * human-readable reasons the UI shows under the pick:
 *
 * | signal   | weight | rule                                                              |
 * | -------- | ------ | ----------------------------------------------------------------- |
 * | match    | 0.30   | share of mood/vibe/genre words found in title, tags and genres    |
 * | tempo    | 0.20   | closeness to the target BPM (or the mood's range); half/double ok |
 * | length   | 0.15   | long enough to fill the reel from its chorus                      |
 * | speech   | 0.15   | with speech: instrumentals preferred, vocals penalised            |
 * | energy   | 0.10   | analysed energy vs the mood's expected energy                     |
 * | licence  | 0.07   | no credit needed (CC0/PD) beats CC BY                             |
 * | cached   | 0.03   | already on the host: instant preview and import                   |
 *
 * Unknown signals (no BPM yet, not analysed) score neutral (0.5) so catalogue metadata and
 * analysis compete fairly.
 *
 * With `styles` (what goes with the pictures, `songWish`) those lead: they add up to 0.35, a song
 * that does not fit loses 0.6, one from before 2016 0.2, one of this year gains 0.2, and the trend counts 0.15 instead of 0.45:
 * having the tempo of today's hit does not make techno a wedding song.
 *
 * Trend order (the default for Auto music and Auto Edit): with trending-sound profiles the
 * final score is 0.55 × the score above + 0.45 × similarity to the closest trending sound
 * (`trendSimilarity`: style words 0.35, beat-grid tempo fit ±4 % or half/double 0.25, energy
 * 0.15, key compatibility 0.10; chart rank scales it), so the pick sounds like what is
 * popular today while still fitting the reel.
 */
import type { LibraryTrack, MusicMood, RankedTrack, TrendSoundProfile } from '@reelforge/core'
import { freshness } from './sources/catalogue.ts'
import { stylesIn } from './sources/screen.ts'
import { MOODS, related, tokens, wordsOf } from './types.ts'

export interface RankQuery {
  mood?: MusicMood | undefined
  vibe?: string | undefined
  genre?: string | undefined
  targetBpm?: number | undefined
  /** µs to fill. */
  duration: number
  hasSpeech: boolean
  /** How many reels on this host already use a track: new songs go first. */
  used?: ReadonlyMap<string, number> | undefined
  /** Today (ms): new songs count more, and equal picks take turns from day to day. */
  now?: number | undefined
  /** Styles wanted, best fitting first, and what must not be in it. */
  styles?: readonly (readonly string[])[] | undefined
  not?: readonly string[] | undefined
  /** Songs of the last reels, newest first: another one goes first unless it fits much worse. */
  heard?: readonly string[] | undefined
  /** The song of the last reel: the next one should not sound like it. */
  unlike?: LibraryTrack | undefined
  /** Trending sounds to resemble (trend order). */
  trend?: readonly TrendSoundProfile[] | undefined
}

const VOCAL_TAGS = new Set(['vocal', 'vocals', 'singing', 'singer', 'lyrics', 'rap', 'acapella'])

/** Tempo similarity 0..1 allowing half/double time (a 70 BPM track works at 140). */
export const tempoMatch = (bpm: number, target: number): number => {
  let best = Infinity
  for (const k of [0.5, 1, 2]) best = Math.min(best, Math.abs(Math.log2((bpm * k) / target)))
  // 0 octaves → 1, ±0.25 octave (≈ ±19%) → 0.
  return Math.max(0, 1 - best / 0.25)
}

const wanted = (q: RankQuery): string[] => {
  const words = new Set<string>([...tokens(q.vibe), ...tokens(q.genre)])
  if (q.mood) for (const t of MOODS[q.mood].tags) words.add(t)
  return [...words]
}

/**
 * "Sounds like" tempo: within ±4 % of the trending song's BPM, or of half/double it, the
 * beat grids line up for "Match cuts" (1); further away it falls off quickly.
 */
export const beatGridFit = (bpm: number, target: number): number => {
  for (const k of [0.5, 1, 2]) if (Math.abs((bpm * k) / target - 1) <= 0.04) return 1
  return 0.6 * tempoMatch(bpm, target)
}

const CAMELOT: Record<string, string> = {
  C: '8B',
  G: '9B',
  D: '10B',
  A: '11B',
  E: '12B',
  B: '1B',
  'F#': '2B',
  Gb: '2B',
  Db: '3B',
  'C#': '3B',
  Ab: '4B',
  'G#': '4B',
  Eb: '5B',
  'D#': '5B',
  Bb: '6B',
  'A#': '6B',
  F: '7B',
  Am: '8A',
  Em: '9A',
  Bm: '10A',
  'F#m': '11A',
  Gbm: '11A',
  'C#m': '12A',
  Dbm: '12A',
  'G#m': '1A',
  Abm: '1A',
  'D#m': '2A',
  Ebm: '2A',
  'A#m': '3A',
  Bbm: '3A',
  Fm: '4A',
  Cm: '5A',
  Gm: '6A',
  Dm: '7A',
}

/** Camelot code of a key name ("F#m", "Bb", "A minor") or undefined. */
export const camelot = (key: string | undefined): string | undefined => {
  if (!key) return undefined
  const k = key
    .trim()
    .replace('♯', '#')
    .replace('♭', 'b')
    .replace(/\s*(minor|min)$/i, 'm')
    .replace(/\s*(major|maj)$/i, '')
  const norm = k.charAt(0).toUpperCase() + k.slice(1)
  return CAMELOT[norm]
}

/** Harmonic compatibility 0..1: same key, relative major/minor, Camelot neighbour; 0.5 unknown. */
export const keyMatch = (a: string | undefined, b: string | undefined): number => {
  const x = camelot(a)
  const y = camelot(b)
  if (!x || !y) return 0.5
  if (x === y) return 1
  const [nx, lx] = [Number.parseInt(x, 10), x.slice(-1)]
  const [ny, ly] = [Number.parseInt(y, 10), y.slice(-1)]
  if (nx === ny) return 0.85
  const d = Math.min((nx - ny + 12) % 12, (ny - nx + 12) % 12)
  return lx === ly && d === 1 ? 0.7 : 0.25
}

/**
 * 0..1 similarity of a library track to one trending sound, from metadata on the trend side
 * (the trending song's audio is never fetched) and the host analysis on the library side:
 * style words 0.35 (genre + mood + Last.fm tags), tempo 0.25 (beat-grid fit), energy 0.15,
 * key 0.10 — normalised to 0..1.
 */
export const trendSimilarity = (t: LibraryTrack, s: TrendSoundProfile): number => {
  const tempo = t.bpm && s.bpm ? beatGridFit(t.bpm, s.bpm) : 0.5
  const words = new Set([
    ...tokens(s.genre),
    ...(s.mood ? MOODS[s.mood].tags : []),
    ...(s.tags ?? []).flatMap((x) => tokens(x)),
  ])
  const hay = wordsOf(t).style
  const hits = [...words].filter((w) => hay.has(w)).length
  const style = words.size ? Math.min(1, hits / Math.min(2, words.size)) : 0.5
  const energy =
    t.energy !== undefined && s.energy !== undefined ? 1 - Math.abs(t.energy - s.energy) : 0.5
  const key = keyMatch(t.key, s.key)
  return (0.35 * style + 0.25 * tempo + 0.15 * energy + 0.1 * key) / 0.85
}

/** Closest trending sound (chart rank weighs in) and its similarity. */
export const bestTrendMatch = (
  t: LibraryTrack,
  sounds: readonly TrendSoundProfile[],
): { sound: TrendSoundProfile; similarity: number; score: number } | undefined => {
  let best: { sound: TrendSoundProfile; similarity: number; score: number } | undefined
  for (const s of sounds) {
    // A name alone cannot establish musical similarity.
    if (!s.bpm && !s.genre && !s.mood && !s.tags?.length && s.energy === undefined && !s.key)
      continue
    const similarity = trendSimilarity(t, s)
    const score = similarity * (0.7 + 0.3 * (s.weight ?? 1))
    if (!best || score > best.score) best = { sound: s, similarity, score }
  }
  return best
}

/** Old recordings of these do not sound old (home-made folk and rock of 2008 do). */
const TIMELESS = ['jazz', 'swing', 'blues', 'soul', 'classical', 'indian', 'bossanova']

/** So rare in these catalogues that they say what the song is, whatever else is tagged. */
const TELLING = ['dhol', 'sitar', 'indianfusion']

const counted = new WeakMap<object, { genres: readonly string[]; n: number }>()
/** How many styles the catalogue names for it. */
const stylesOf = (t: LibraryTrack): number => {
  const known = counted.get(t.tags)
  if (known?.genres === t.genres) return known.n
  const n = stylesIn([...t.genres, ...t.tags]).styles.length
  counted.set(t.tags, { genres: t.genres, n })
  return n
}

/** With styles: how much a song of this year gains; nothing after five years. */
const NEW = 0.2
/** A fit from which being new counts in full. */
const FITS = 0.2
const YEAR = 365.25 * 86_400_000
/** Between songs that fit the newer one wins: 0 .. 0.2, falling evenly with its age. */
export const newness = (releasedAt: string | undefined, now: number): number => {
  const age = (now - Date.parse(releasedAt ?? '')) / YEAR
  return Number.isFinite(age) ? NEW * Math.min(1, Math.max(0, 1 - age / 5)) : 0
}

/** What a song costs that has none of the styles: more than the right tempo brings. */
const NO_STYLE = 0.12

/** How well the song goes with the pictures: -0.6 .. 0.35. */
export const styleFit = (t: LibraryTrack, q: Pick<RankQuery, 'styles' | 'not'>): number => {
  if (!q.styles?.length) return 0
  const { style, all } = wordsOf(t)
  if (q.not?.some((w) => all.has(w))) return -0.6
  const hits = q.styles.map((group) => group.filter((w) => style.has(w)).length)
  const first = hits.findIndex(Boolean)
  const fit = first < 0 ? 0 : 1 - (0.7 * first) / q.styles.length
  const more = Math.min(1, (hits.reduce((a, b) => a + b, 0) - 1) / 3)
  // An album tagged with every style there is says little about the song.
  const many = stylesOf(t)
  const telling = TELLING.some((w) => style.has(w))
  const vague = many > 5 && !telling ? 5 / many : 1
  const year = Number(t.releasedAt?.slice(0, 4) ?? 0)
  const dated =
    year >= 2016 || telling
      ? 0
      : TIMELESS.some((w) => t.genres.includes(w) || (many <= 3 && style.has(w)))
        ? 0.05
        : year
          ? 0.2
          : 0.1
  return (first < 0 ? -NO_STYLE : vague * (0.29 * fit + 0.06 * more)) - dated
}

/** Names of kinds, not "upbeat" or "calm": those are on half of all songs. */
const kindsOf = (t: LibraryTrack): string[] => stylesIn([...t.genres, ...t.tags]).styles

/** Costs up to 0.2 for the artist and the kind of music that was on the last reel. */
export const sameAgain = (t: LibraryTrack, last: LibraryTrack | undefined): number => {
  if (!last || t.id === last.id) return 0
  const before = new Set(kindsOf(last))
  const now = kindsOf(t)
  const both = now.filter((w) => before.has(w)).length
  const alike = both / Math.max(1, Math.min(4, new Set([...now, ...before]).size))
  return (t.artist === last.artist ? 0.1 : 0) + 0.1 * Math.min(1, alike)
}

/** What it costs to have been on the last reel; less for each reel since. */
const HEARD = 0.5
const REELS = 12
const heardCost = (id: string, heard: readonly string[] | undefined): number => {
  const i = heard?.indexOf(id) ?? -1
  return i < 0 ? 0 : HEARD * Math.max(0.1, 1 - i / REELS)
}

/** Cuts and energy need a beat that can be heard; a calm reel does well without one. */
const pulse = (t: LibraryTrack, q: RankQuery): number =>
  t.beat !== undefined && (q.targetBpm || (q.mood && MOODS[q.mood].energy >= 0.6))
    ? 0.14 * (Math.min(0.6, t.beat) / 0.6 - 0.7)
    : 0

export const scoreTrack = (t: LibraryTrack, q: RankQuery): RankedTrack => {
  const reasons: string[] = []
  const words = wanted(q)
  const { style, all: hay } = wordsOf(t)
  // A genre is what the song is, not a word in its title ("Gingerbread House").
  const genre = new Set(tokens(q.genre).filter((w) => !tokens(q.vibe).includes(w)))
  let match = 0.5
  if (words.length > 0) {
    const near = related([...tokens(q.vibe), ...tokens(q.genre)])
    const hits =
      words.filter((w) => (genre.has(w) ? style : hay).has(w)).length +
      (near.some((w) => hay.has(w)) ? 0.5 : 0)
    // A couple of hits is a strong match: saturate at 3.
    match = Math.min(1, hits / Math.min(3, words.length))
    if (hits > 0) reasons.push(q.mood ?? 'matches')
  }

  let tempo = 0.5
  const target =
    q.targetBpm ?? (q.mood ? (MOODS[q.mood].bpm[0] + MOODS[q.mood].bpm[1]) / 2 : undefined)
  if (t.bpm && target) {
    tempo = tempoMatch(t.bpm, target)
    if (q.mood && !q.targetBpm) {
      const [lo, hi] = MOODS[q.mood].bpm
      if (t.bpm >= lo && t.bpm <= hi) tempo = Math.max(tempo, 0.9)
    }
  }
  if (t.bpm) reasons.push(`${Math.round(t.bpm)} BPM`)

  const length = Math.min(1, t.duration / Math.max(1, q.duration * 1.5))

  let speech = 0.5
  const vocal = t.instrumental === false || t.tags.some((x) => VOCAL_TAGS.has(x))
  if (t.instrumental === true) {
    speech = q.hasSpeech ? 1 : 0.6
    reasons.push('instrumental')
  } else if (vocal) speech = q.hasSpeech ? 0 : 0.5

  const energy =
    t.energy !== undefined && q.mood ? 1 - Math.abs(t.energy - MOODS[q.mood].energy) : 0.5

  const licence = t.licence.attributionRequired ? 0.4 : 1
  reasons.push(
    t.licence.attributionRequired ? `${t.licence.name}, credit in caption` : 'no credit needed',
  )

  const score =
    // "Upbeat" is on half of all songs: the styles say more than the mood.
    (q.styles?.length ? 0.1 : 0.3) * match +
    0.2 * tempo +
    0.15 * length +
    0.15 * speech +
    0.1 * energy +
    0.07 * licence +
    0.03 * (t.cached ? 1 : 0) +
    pulse(t, q) +
    styleFit(t, q) -
    sameAgain(t, q.unlike) -
    heardCost(t.id, q.heard) +
    // A part that stands out gives the reel its moment.
    (t.lift === undefined ? 0 : 0.03 * (Math.min(8, t.lift) / 8 - 0.5))
  const trend = q.trend?.length ? bestTrendMatch(t, q.trend) : undefined
  if (!trend) return { ...t, score: Math.round(score * 1000) / 1000, reasons }
  const alike = q.styles?.length ? 0.15 : 0.45
  const blended = Math.round(((1 - alike) * score + alike * trend.score) * 1000) / 1000
  if (trend.similarity < 0.6) return { ...t, score: blended, reasons }
  reasons.unshift(`sounds like ${trend.sound.title}`)
  return {
    ...t,
    score: blended,
    reasons,
    trendMatch: {
      title: trend.sound.title,
      ...(trend.sound.artist ? { artist: trend.sound.artist } : {}),
      similarity: Math.round(trend.similarity * 1000) / 1000,
    },
  }
}

/** A small number from the track and the day, so near-equal songs take turns. */
const turn = (id: string, day: number): number => {
  let h = 2166136261
  for (const c of `${id}:${day}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return ((h >>> 0) % 1000) / 1000
}

const MONTH = 31 * 86_400_000

/** New and much played songs up, songs already on a reel down. */
const current = (r: RankedTrack, q: RankQuery): RankedTrack => {
  const used = q.used?.get(r.id) ?? 0
  if (q.now === undefined && !used) return r
  // Not capped at 1 here: the best matches would all tie and fall back to source order.
  const now = q.now ?? Date.now()
  const fresh = freshness(r.releasedAt, now)
  // Being new is worth nothing in a song that does not go with the pictures.
  const fits = q.styles?.length ? Math.min(1, Math.max(0, styleFit(r, q)) / FITS) : 1
  const score =
    r.score +
    0.14 * fresh * fits +
    (q.styles?.length ? newness(r.releasedAt, now) * fits : 0) +
    0.08 * (r.popularity ?? 0) +
    (q.now === undefined ? 0 : 0.05 * turn(r.id, Math.floor(now / 86_400_000))) -
    // With styles `heard` takes care of the change; after fifty reels every fitting song was used.
    (q.styles?.length ? 0.03 : 0.2) * Math.min(3, used)
  const isNew = now - Date.parse(r.releasedAt ?? '') <= 2 * MONTH
  return {
    ...r,
    score,
    reasons: isNew ? ['new', ...r.reasons] : r.reasons,
  }
}

/** What each song further down by the same artist costs, and for how many of them. */
const SAME_ARTIST = 0.09
const SAME_ARTIST_MAX = 3

/**
 * The best by score, but another artist goes before the third equally good song of one: the
 * free catalogues are a few prolific people, and a list of one of them is no choice.
 */
export const spreadArtists = <T extends { artist: string; score: number }>(
  ranked: readonly T[],
  cost = SAME_ARTIST,
): T[] => {
  const left = [...ranked]
  const seen = new Map<string, number>()
  const out: T[] = []
  while (left.length) {
    let pick = 0
    let best = -Infinity
    for (const [i, r] of left.entries()) {
      if (r.score <= best) break // sorted: nothing further down can win
      const s = r.score - cost * Math.min(SAME_ARTIST_MAX, seen.get(norm(r.artist)) ?? 0)
      if (s > best) {
        best = s
        pick = i
      }
    }
    const [r] = left.splice(pick, 1)
    const artist = norm(r!.artist)
    if (artist) seen.set(artist, (seen.get(artist) ?? 0) + 1)
    out.push(r!)
  }
  return out
}

/** Ranks tracks best-first; ties keep the input (source relevance) order. */
export const rankTracks = (tracks: readonly LibraryTrack[], q: RankQuery): RankedTrack[] =>
  spreadArtists(
    tracks
      .map((t, i) => ({ r: current(scoreTrack(t, q), q), i }))
      .toSorted((a, b) => b.r.score - a.r.score || a.i - b.i)
      .map((x) => x.r),
  ).map((r) => ({
    ...r,
    // With styles the difference between good songs counts further on: not all of them are a 1.
    score: Math.round(Math.min(q.styles?.length ? 2 : 1, Math.max(0, r.score)) * 1000) / 1000,
  }))

const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{S}]+/gu, ' ')
    .trim()

/** Drops the same recording found through two sources (keeps the first, i.e. best source). */
export const dedupeTracks = <T extends LibraryTrack>(tracks: readonly T[]): T[] => {
  const seen = new Set<string>()
  const out: T[] = []
  for (const t of tracks) {
    // "Song (Official)" and "Song (feat. X)" are "Song"; "Song (Instrumental)" is another one.
    const title = norm(t.title.replace(/[([]\s*(official|feat|ft|prod)\b[^)\]]*[)\]]/gi, ''))
    const key = JSON.stringify([title, norm(t.artist)])
    if ((title && seen.has(key)) || seen.has(t.id)) continue
    if (title) seen.add(key)
    seen.add(t.id)
    out.push(t)
  }
  return out
}
