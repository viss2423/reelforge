/**
 * What the host keeps ready: a shelf for every mood and style a reel asks for, each with songs of
 * its own, so any request is answered at once and by more than one artist.
 *
 * Catalogues say what a song is called and roughly what it is; how fast it is and whether it has a
 * beat is measured once it is here. A shelf therefore has a rule for choosing (`wants`) and one for
 * counting (`holds`).
 */
import type { LibraryTrack } from '@reelforge/core'
import { freshness } from './sources/catalogue.ts'
import type { SourceTrack } from './types.ts'
import { wordsOf } from './types.ts'

export interface Shelf {
  id: string
  /** Songs to keep. */
  songs: number
  /** Songs to have before any other shelf gets more (default {@link FIRST_SONGS}). */
  first?: number
  /** Styles or moods in the catalogue's words, any of them. */
  words: readonly string[]
  /** Of those, the ones to fetch before the rest, new or not. */
  before?: readonly string[]
  /** Not under these, whatever else it says. */
  not?: readonly string[]
  /** Measured limits; a song that has not been measured passes. */
  bpm?: readonly [number, number]
  energy?: readonly [number, number]
  /** Least clear beat (0..1). */
  beat?: number
  /** Oldest year; songs without a date are not on such a shelf. */
  since?: number
  /** Songs by one artist (default 2). */
  perArtist?: number
}

/** Enough to choose from: every shelf gets these before the rest follows over days. */
export const FIRST_SONGS = 5

const CALM = ['ambient', 'piano', 'classical', 'sad', 'chill', 'relaxing']
/**
 * Uploaders label club music "sad" and rock "cinematic", and mastering makes a lullaby as loud
 * as a dance track. For moods the style decides, then, not the measured energy.
 */
const CLUB = [
  'house', 'techno', 'trance', 'edm', 'club', 'dance', 'dubstep', 'dnb', 'jungle', 'hardstyle',
  'electro', 'rave', 'futurebass', 'metal', 'punk', 'hardcore',
] // prettier-ignore
const BAND = [
  'rock', 'rap', 'hiphop', 'trap', 'pop', 'reggae', 'lofi', 'chiptune', '8bit', 'synthpop',
] // prettier-ignore

const HEAVY = ['metal', 'heavymetal', 'deathmetal', 'blackmetal', 'djent', 'hardcore', 'punk']

export const SHELVES: readonly Shelf[] = [
  // What people say a reel should feel like.
  // What goes with the pictures of a reel (`songWish` in core): today's sound, one shelf each.
  { id: 'seaside', songs: 14, first: 8, words: ['afrohouse', 'afrobeat', 'afro', 'tropical', 'tropicalhouse', 'deephouse', 'reggaeton', 'dancehall', 'summer'], not: ['techno', 'experimental', 'sad'], bpm: [88, 130], beat: 0.5, since: 2017 }, // prettier-ignore
  { id: 'evening', songs: 14, first: 8, words: ['phonk', 'synthwave', 'retrowave', 'deephouse', 'rnb', 'triphop'], not: ['experimental', 'comedy'], beat: 0.4, since: 2017 }, // prettier-ignore
  { id: 'heartfelt', songs: 14, first: 8, words: ['love', 'romantic', 'acoustic', 'indiefolk', 'singersongwriter', 'indiepop'], not: [...CLUB, 'chiptune', 'rap', 'trap', 'experimental', 'raga'], since: 2017 }, // prettier-ignore
  { id: 'outdoors', songs: 14, first: 8, words: ['folk', 'indiefolk', 'inspiring', 'uplifting', 'postrock', 'indierock', 'acoustic'], not: [...CLUB, 'chiptune', 'rap', 'trap', 'experimental', 'raga'], since: 2017 }, // prettier-ignore
  { id: 'feast', songs: 14, first: 8, words: ['funk', 'nudisco', 'disco', 'house', 'electropop', 'pop'], not: ['techno', 'experimental', 'sad', 'dark'], bpm: [95, 135], beat: 0.5, since: 2017 }, // prettier-ignore
  { id: 'festive', songs: 16, first: 14, words: ['dhol', 'punjabi', 'bhangra', 'bollywood', 'indianfusion', 'sitar', 'rabindra'], before: ['dhol', 'punjabi', 'bhangra', 'bollywood', 'indianfusion', 'sitar'], not: ['raga', 'lofi', 'experimental', 'guzheng', 'aggressive', 'dark'], perArtist: 9 }, // prettier-ignore
  { id: 'happy', songs: 20, words: ['upbeat', 'happy', 'positive', 'fun'], not: ['sad', 'dark'], bpm: [85, 180], energy: [0.45, 1], beat: 0.4 }, // prettier-ignore
  { id: 'party', songs: 20, words: ['dance', 'house', 'club', 'disco', 'edm', 'party', 'techhouse'], bpm: [98, 150], energy: [0.55, 1], beat: 0.6 }, // prettier-ignore
  { id: 'energetic', songs: 20, words: ['energetic', 'energy', 'workout', 'powerful'], not: [...CALM, ...HEAVY], bpm: [95, 185], energy: [0.6, 1], beat: 0.45 }, // prettier-ignore
  { id: 'fast', songs: 14, words: ['dnb', 'jungle', 'techno', 'trance', 'dubstep', 'breakbeat', 'electro'], not: HEAVY, bpm: [128, 200], beat: 0.4 }, // prettier-ignore
  { id: 'slow', songs: 14, words: ['downtempo', 'triphop', 'soul', 'rnb', 'dub', 'blues', 'ballad'], bpm: [50, 98] }, // prettier-ignore
  { id: 'chill', songs: 18, words: ['chill', 'relaxing', 'calm', 'lounge', 'chillwave'], not: [...CLUB, 'energetic'] }, // prettier-ignore
  { id: 'sad', songs: 18, words: ['sad', 'emotional', 'melancholic', 'nostalgic'], not: [...CLUB, 'chiptune', 'upbeat', 'energetic'], energy: [0, 0.9] }, // prettier-ignore
  { id: 'romantic', songs: 16, words: ['romantic', 'love', 'tender', 'intimate'], not: [...CLUB, 'chiptune', 'energetic'], energy: [0, 0.9] }, // prettier-ignore
  { id: 'cinematic', songs: 20, words: ['cinematic', 'epic', 'orchestral', 'trailer', 'film'], not: [...CLUB, ...BAND] }, // prettier-ignore
  { id: 'inspiring', songs: 14, words: ['inspiring', 'inspirational', 'uplifting', 'motivational', 'hopeful'], not: [...CLUB, 'dark'] }, // prettier-ignore
  {
    id: 'dark',
    songs: 12,
    words: ['dark', 'suspense', 'tension', 'mysterious'],
    not: ['metal', 'punk'],
  },
  { id: 'funny', songs: 10, words: ['funny', 'comedy', 'quirky', 'playful'] },
  // What it is.
  { id: 'lofi', songs: 18, words: ['lofi', 'chillhop', 'jazzhop', 'hiphopbeats'], not: CLUB },
  { id: 'hiphop', songs: 18, words: ['hiphop', 'rap', 'boombap', 'abstracthiphop'], beat: 0.4 },
  { id: 'trap', songs: 14, words: ['trap', 'phonk', 'drill'], beat: 0.35 },
  { id: 'synth', songs: 14, words: ['synthwave', 'synthpop', 'vaporwave', 'retrowave', 'outrun'] },
  { id: 'pop', songs: 16, words: ['pop', 'indiepop', 'electropop', 'dreampop'], not: ['experimental'], beat: 0.35 }, // prettier-ignore
  { id: 'funk', songs: 12, words: ['funk', 'disco', 'soul', 'nudisco'], beat: 0.4 },
  { id: 'jazz', songs: 12, words: ['jazz', 'nujazz', 'swing', 'bossanova'] },
  {
    id: 'rock',
    songs: 14,
    words: ['rock', 'indierock', 'alternative', 'surf'],
    not: HEAVY,
    beat: 0.3,
  },
  {
    id: 'acoustic',
    songs: 16,
    words: ['folk', 'acoustic', 'singersongwriter', 'ukulele'],
    not: CLUB,
  },
  { id: 'latin', songs: 14, words: ['latin', 'cumbia', 'reggaeton', 'salsa', 'reggae', 'dancehall', 'afro', 'afrobeat', 'tropical'] }, // prettier-ignore
  { id: 'indian', songs: 40, first: 10, words: ['indian', 'raga', 'rabindra', 'carnatic', 'dhol', 'sitar', 'tabla', 'punjabi', 'hindi', 'bollywood', 'tamil'], perArtist: 9 }, // prettier-ignore
  { id: 'piano', songs: 12, words: ['piano', 'contemporaryclassical'], not: [...CLUB, 'indian'] },
  { id: 'games', songs: 8, words: ['chiptune', '8bit'] },
]

const ODD = [...HEAVY, 'chiptune', '8bit', 'experimental', 'noise', 'comedy', 'hardtechno', 'raga', 'carnatic', 'dark'] // prettier-ignore
/** One song of each comes in every day, the newest there is, whatever the shelves still lack. */
export const DAILY: readonly Shelf[] = [
  { id: 'pop', words: ['pop', 'indiepop', 'electropop', 'synthpop', 'funk', 'disco', 'nudisco', 'jerseyclub'], not: [...ODD, 'sad', 'techno', 'dnb'] }, // prettier-ignore
  { id: 'soft', words: ['acoustic', 'folk', 'indiefolk', 'singersongwriter', 'rnb', 'soul', 'romantic', 'piano'], not: [...ODD, 'epic'] }, // prettier-ignore
  { id: 'lofi', words: ['lofi', 'chillhop', 'jazzhop', 'hiphopbeats', 'chillwave'], not: ODD },
  { id: 'dance', words: ['house', 'deephouse', 'techhouse', 'dance', 'edm', 'tropicalhouse', 'afrobeat', 'amapiano', 'synthwave', 'phonk', 'trap', 'hiphop'], not: [...ODD, 'lofi'] }, // prettier-ignore
  { id: 'indian', words: ['bollywood', 'punjabi', 'bhangra', 'dhol', 'sitar', 'hindi', 'tamil', 'indianfusion', 'rabindra', 'indian'], not: ODD }, // prettier-ignore
].map((s) => ({ ...s, songs: 1, since: s.id === 'indian' ? 2017 : 2021 }))
/** Of one artist in seven days: a style with one busy artist rather stays without a song. */
export const DAILY_PER_ARTIST = 2

/** Nothing for a shelf that is used all year. */
const SEASONAL = ['christmas', 'xmas', 'carol', 'halloween']
/** From here on a recording sounds like today's; older ones come after them. */
const MODERN = 2016

const REEL_SECONDS = 30
/** Beyond this a file is an album side. Ragas are long and are used by the half minute. */
const LONGEST = 960

const has = (t: LibraryTrack, words: readonly string[]): boolean => {
  const { style } = wordsOf(t)
  return words.some((w) => style.has(w))
}

const within = (v: number | undefined, [lo, hi]: readonly [number, number]): boolean =>
  v === undefined || (v >= lo && v <= hi)

/** The song belongs here by what its catalogue says. */
export const wants = (shelf: Shelf, t: LibraryTrack): boolean =>
  t.duration >= REEL_SECONDS * 1e6 &&
  t.duration <= LONGEST * 1e6 &&
  has(t, shelf.words) &&
  !SEASONAL.some((w) => wordsOf(t).all.has(w)) &&
  !(shelf.not && has(t, shelf.not)) &&
  (!shelf.since || Number(t.releasedAt?.slice(0, 4) ?? 0) >= shelf.since)

/** And by how it sounds: tempo (or its half or double), energy, beat. */
export const holds = (shelf: Shelf, t: LibraryTrack): boolean =>
  wants(shelf, t) &&
  (!shelf.bpm ||
    within(t.bpm, shelf.bpm) ||
    // Twice as fast is the same beat, but only to a listener who hears the halves clearly.
    (t.bpm !== undefined && shelf.id !== 'slow' && within(t.bpm * 2, shelf.bpm))) &&
  (!shelf.energy || within(t.energy, shelf.energy)) &&
  (shelf.beat === undefined || t.beat === undefined || t.beat >= shelf.beat)

/** A number from the id, so songs nothing else tells apart are not taken in list order. */
const lot = (id: string): number => {
  let h = 2166136261
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return ((h >>> 0) % 1000) / 1000
}

/** Scripts of languages the user does not post in; Indian ones and the Latin alphabet pass. */
const SCRIPT =
  /[\u0370-\u03ff\u0400-\u04ff\u0590-\u06ff\u0e00-\u0e7f\u1100-\u11ff\u1200-\u137f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/
const LANGUAGES = [
  'spanish', 'español', 'french', 'français', 'german', 'deutsch', 'russian', 'portuguese', 'italian',
  'japanese', 'korean', 'kpop', 'jpop', 'chinese', 'arabic', 'turkish', 'persian', 'polish', 'greek',
] // prettier-ignore
/** Two of these in a title: it is sung in Spanish, Portuguese, French, Italian or German. */
const FOREIGN = new Set([
  'mi', 'el', 'la', 'los', 'las', 'una', 'por', 'para', 'con', 'que', 'del', 'amor', 'und', 'ich', 'nicht',
  'der', 'das', 'die', 'je', 'les', 'une', 'dans', 'pour', 'não', 'meu', 'você', 'il', 'che', 'della',
]) // prettier-ignore
const RUDE = /\b(?:explicit|f+u+c+k\w*|motherf\w*|shit\w*|bitch\w*|pussy|nigg\w*)\b/i

/**
 * May come in without being asked for: instrumental, English or an Indian language, as far as the
 * source says, and nothing explicit. The rest is found by searching.
 */
export const comesByItself = (t: LibraryTrack): boolean => {
  const { style } = wordsOf(t)
  if (style.has('explicit') || RUDE.test(t.title)) return false
  if (t.instrumental || style.has('instrumental')) return true
  if (SCRIPT.test(t.title) || LANGUAGES.some((w) => style.has(w))) return false
  const said = t.title.toLowerCase().match(/[\p{L}]+/gu) ?? []
  return new Set(said.filter((w) => FOREIGN.has(w))).size < 2
}

/** Another song of somebody the host has much of counts as this many days older for each. */
const VARIETY = 60
const DAY = 86_400_000
/** The songs of a style by age, those of artists the host has little of first. */
export const newest = (
  shelf: Shelf,
  songs: readonly SourceTrack[],
  now: number,
  by: ReadonlyMap<string, number>,
): SourceTrack[] => {
  const age = (t: SourceTrack): number =>
    Math.max(0, (now - Date.parse(t.releasedAt!)) / DAY) + VARIETY * (by.get(t.artist) ?? 0)
  return songs.filter((t) => wants(shelf, t)).toSorted((a, b) => age(a) - age(b))
}

/** "Song (slow version)" and "Song" by one artist are the same song to a listener. */
export const songOf = (t: Pick<LibraryTrack, 'title' | 'artist'>): string =>
  `${t.artist}|${t.title.replace(/\s*[([].*$/, '') || t.title}`.toLowerCase()

/** The order in which songs are fetched for a shelf: new ones, modern ones, played ones, by lot. */
export const line = (shelf: Shelf, songs: readonly SourceTrack[], now: number): SourceTrack[] =>
  songs
    .filter((t) => wants(shelf, t))
    .map((t) => {
      const style = t.genres.some((g) => shelf.words.includes(g)) ? 0.2 : 0
      const years = Number(t.releasedAt?.slice(0, 4) ?? 0) - MODERN + 1
      const modern = years > 0 ? 0.3 + 0.05 * Math.min(10, years) : 0
      return {
        t,
        s:
          0.6 * freshness(t.releasedAt, now) +
          modern +
          (shelf.before && has(t, shelf.before) ? 2 : 0) +
          0.3 * (t.popularity ?? 0.3) +
          style +
          0.4 * lot(t.id),
      }
    })
    .toSorted((a, b) => b.s - a.s)
    .map((x) => x.t)
