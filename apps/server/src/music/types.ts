/** Music library internals: the source adapter contract and the mood vocabulary. */
import type { LibraryTrack, MusicMood } from '@reelforge/core'

/** A track as a source returns it: the wire model plus where to download the audio. */
export interface SourceTrack extends LibraryTrack {
  /** Direct https URL of the full track (never sent to clients). */
  audioUrl: string
}

export interface SourceQuery {
  /** Free-text search terms. */
  terms: string
  /** Tag/genre filters (lower case). */
  tags: string[]
  /** Ask for instrumentals (speech on the reel). */
  instrumental?: boolean
  /** Tempo to lean towards (a trending sound's BPM), where a catalogue can filter by it. */
  bpm?: number | undefined
  limit: number
}

/**
 * A royalty-free music catalogue. Adapters only return tracks whose licence passes the
 * policy in licence.ts, map them to `SourceTrack`, and never scrape web pages: each one
 * uses the catalogue's documented public API within its rate limits.
 */
export interface MusicSource {
  readonly id: string
  readonly name: string
  readonly homepage: string
  /** undefined when usable; otherwise why not (e.g. "needs a free client id"). */
  unavailable(): string | undefined
  /**
   * How long the host may answer a repeated search from its copy (default one day); 0 for a
   * source that keeps its own list and answers from that.
   */
  readonly searchTtlMs?: number
  search(query: SourceQuery, signal?: AbortSignal): Promise<SourceTrack[]>
  /**
   * For a source with its own list: a search across the network, asked only when the lists on
   * this host have too little.
   */
  deeper?(query: SourceQuery, signal?: AbortSignal): Promise<SourceTrack[]>
  /** Every song of its own list, for choosing what to keep ready. */
  all?(): Promise<readonly SourceTrack[]>
  /** Songs of its own it would not take any more, for those fetched earlier. */
  leftOut?(): Promise<(t: Pick<SourceTrack, 'artist'>) => boolean>
  /**
   * The provider's terms rule out keeping songs ready before anyone asked for them: they are
   * fetched when a person picks them, and never in the background.
   */
  readonly onRequestOnly?: boolean
}

export interface MoodProfile {
  /** Search terms for text-search catalogues. */
  terms: string
  /** Tags that count as a match when ranking. */
  tags: readonly string[]
  /** Typical tempo range (BPM). */
  bpm: readonly [number, number]
  /** Expected energy 0..1. */
  energy: number
}

export const MOODS: Readonly<Record<MusicMood, MoodProfile>> = {
  upbeat: {
    terms: 'upbeat happy',
    tags: ['upbeat', 'happy', 'positive', 'fun', 'pop', 'bright'],
    bpm: [100, 135],
    energy: 0.7,
  },
  energetic: {
    terms: 'energetic',
    tags: [
      'energetic',
      'energy',
      'workout',
      'edm',
      'electronic',
      'rock',
      'dance',
      'powerful',
      'speed_high',
    ],
    bpm: [120, 160],
    energy: 0.9,
  },
  chill: {
    terms: 'chill',
    tags: ['chill', 'relaxing', 'calm', 'ambient', 'mellow', 'downtempo', 'lounge'],
    bpm: [70, 105],
    energy: 0.3,
  },
  emotional: {
    terms: 'emotional piano',
    tags: ['emotional', 'sad', 'piano', 'melancholic', 'touching', 'soft'],
    bpm: [60, 95],
    energy: 0.3,
  },
  cinematic: {
    terms: 'cinematic',
    tags: ['cinematic', 'epic', 'orchestral', 'soundtrack', 'trailer', 'film'],
    bpm: [80, 130],
    energy: 0.7,
  },
  dark: {
    terms: 'dark',
    tags: ['dark', 'suspense', 'tension', 'mysterious', 'horror', 'trap'],
    bpm: [70, 140],
    energy: 0.6,
  },
  romantic: {
    terms: 'romantic love',
    tags: ['romantic', 'love', 'tender', 'acoustic', 'warm'],
    bpm: [65, 100],
    energy: 0.35,
  },
  funny: {
    terms: 'funny quirky',
    tags: ['funny', 'comedy', 'quirky', 'playful', 'ukulele', 'whistle'],
    bpm: [95, 130],
    energy: 0.6,
  },
  inspiring: {
    terms: 'inspiring motivational',
    tags: ['inspiring', 'inspirational', 'motivational', 'uplifting', 'corporate', 'hopeful'],
    bpm: [90, 130],
    energy: 0.6,
  },
  lofi: {
    terms: 'lofi hip hop',
    tags: ['lofi', 'lo-fi', 'hip_hop', 'hip-hop', 'hiphop', 'jazzy', 'beats', 'chillhop'],
    bpm: [70, 95],
    energy: 0.35,
  },
}

const INDIAN = [
  'indian',
  'india',
  'sitar',
  'tabla',
  'raga',
  'bollywood',
  'bhangra',
  'desi',
  'dhol',
  'hindustani',
  'carnatic',
]
/**
 * What the free catalogues call things. They tag instruments and regions rather than
 * languages and rarely know a genre younger than a few years, so a search for "hindi" also
 * looks for these. The words themselves always count for more.
 */
const RELATED: Readonly<Record<string, readonly string[]>> = {
  hindi: INDIAN,
  bollywood: INDIAN,
  punjabi: ['bhangra', ...INDIAN],
  bhangra: INDIAN,
  tamil: INDIAN,
  telugu: INDIAN,
  malayalam: INDIAN,
  kannada: INDIAN,
  bengali: ['rabindra', ...INDIAN],
  bangla: ['bengali', 'rabindra', ...INDIAN],
  raag: ['raga', ...INDIAN],
  marathi: INDIAN,
  gujarati: INDIAN,
  urdu: ['qawwali', ...INDIAN],
  qawwali: ['sufi', ...INDIAN],
  sufi: ['qawwali', ...INDIAN],
  desi: INDIAN,
  indian: INDIAN,
  india: INDIAN,
  latin: [
    'latino',
    'salsa',
    'cumbia',
    'reggaeton',
    'bossanova',
    'flamenco',
    'tango',
    'brazilian',
    'samba',
  ],
  spanish: ['latin', 'flamenco', 'latino', 'salsa'],
  reggaeton: ['latin', 'latino'],
  arabic: ['oud', 'arabian', 'middleeastern'],
  afrobeats: ['african', 'afro', 'afrobeat', 'africa'],
  afrobeat: ['african', 'afro', 'africa'],
  amapiano: ['african', 'afro', 'house'],
  phonk: ['trap', 'drift', 'memphis'],
  drill: ['trap', 'rap', 'hiphop'],
  hyperpop: ['electropop', 'synthpop'],
  synthwave: ['retrowave', 'vaporwave', 'synthpop'],
  garage: ['house', '2step'],
  edm: ['electronic', 'dance', 'house'],
  christmas: ['xmas', 'holiday', 'jingle', 'festive'],
  // What a reel is about, in the words songs are filed under.
  diwali: ['dhol', 'festive', ...INDIAN],
  holi: ['dhol', 'festive', ...INDIAN],
  navratri: ['dhol', ...INDIAN],
  garba: ['dhol', ...INDIAN],
  wedding: ['romantic', 'love', 'tender'],
  anniversary: ['romantic', 'love', 'tender'],
  love: ['romantic', 'tender'],
  birthday: ['happy', 'party', 'upbeat'],
  party: ['dance', 'club', 'house', 'disco'],
  travel: ['uplifting', 'upbeat', 'inspiring', 'summer'],
  vacation: ['summer', 'tropical', 'upbeat'],
  beach: ['summer', 'tropical', 'surf', 'upbeat'],
  summer: ['tropical', 'sunny', 'upbeat'],
  gym: ['workout', 'energetic', 'trap'],
  workout: ['energetic', 'edm', 'trap'],
  cooking: ['jazz', 'funk', 'lounge'],
  food: ['jazz', 'funk', 'lounge'],
  city: ['hiphop', 'lofi', 'synthwave'],
  night: ['synthwave', 'dark', 'lofi'],
  nature: ['ambient', 'acoustic', 'folk'],
  sunset: ['chill', 'chillwave', 'downtempo'],
  rain: ['lofi', 'chill', 'piano'],
  family: ['tender', 'acoustic', 'happy'],
  baby: ['tender', 'playful', 'happy'],
  motivation: ['motivational', 'inspiring', 'epic'],
}

/** Words close to the ones asked for, without those themselves. */
export const related = (words: readonly string[]): string[] => [
  ...new Set(words.flatMap((w) => RELATED[w] ?? []).filter((w) => !words.includes(w))),
]

/** Genre names people and catalogues spell in several ways, as one word. */
const ONE_WORD: ReadonlyArray<[RegExp, string]> = [
  [/\bhip[\s_-]?hop\b/g, 'hiphop'],
  [/\blo[\s_-]?fi\b/g, 'lofi'],
  [/\btrip[\s_-]?hop\b/g, 'triphop'],
  [/\b(?:drum[\s_-]?(?:and|n|&|'n'?)[\s_-]?bass|d(?:rum)?[\s_-]?n[\s_-]?b(?:ass)?|d&b)\b/g, 'dnb'],
  [/\b(?:r[\s_-]?(?:&|n|and)[\s_-]?b|rhythm and blues)\b/g, 'rnb'],
  [/\b(synth|dream|electro|power|indie|j|k)[\s_-]pop\b/g, '$1pop'],
  [/\b(synth|vapor|chill|retro|new)[\s_-]wave\b/g, '$1wave'],
  [/\b(deep|tech|tropical)[\s_-]house\b/g, '$1house house'],
  [/\bnu[\s_-](jazz|disco)\b/g, 'nu$1 $1'],
  [/\bchill[\s_-]?(?:out|hop)\b/g, 'chill'],
  [/\bafro[\s_-]?beats?\b/g, 'afrobeat'],
  [/\bbossa[\s_-]nova\b/g, 'bossanova'],
  [/\bpost[\s_-]rock\b/g, 'postrock rock'],
]

/** Keep vowel marks attached to letters. A single ideograph can be a title. */
export const tokens = (s: string | undefined): string[] => {
  let text = (s ?? '').normalize('NFKC').toLowerCase()
  for (const [re, word] of ONE_WORD) text = text.replace(re, word)
  return text
    .split(/[^\p{L}\p{N}\p{M}_-]+/u)
    .filter(
      (w) =>
        w.length > 1 ||
        /\p{Script=Han}|\p{Script=Hangul}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(w),
    )
}

export interface TrackWords {
  /** What the song is: tags and genres, as given and as single words. */
  style: ReadonlySet<string>
  /** The same with the words of its title and artist. */
  all: ReadonlySet<string>
}
// By its list of tags: the entry itself is copied for each answer, that list is not.
const words = new WeakMap<object, { of: Pick<LibraryTrack, 'title' | 'genres'>; w: TrackWords }>()

/**
 * Uploaders pick a mood from a short list, so club music comes labelled "cinematic" or "sad".
 * What it is counts: these moods are not believed of music made for dancing.
 */
const CLUB = [
  'house', 'techno', 'trance', 'edm', 'club', 'dance', 'dubstep', 'dnb', 'hardstyle', 'disco',
  'jungle', 'garage', 'electrohouse', 'futurebass', 'dancepop', 'breakbeat',
] // prettier-ignore
const NOT_CLUB = [
  'cinematic', 'epic', 'orchestral', 'sad', 'emotional', 'romantic', 'tender', 'calm',
] // prettier-ignore

/** Nor is a rock song or a game tune film music. */
const BAND = [
  'rock',
  'punk',
  'metal',
  'rap',
  'hiphop',
  'trap',
  'reggae',
  'lofi',
  'chiptune',
  '8bit',
]
const NOT_BAND = ['cinematic', 'epic', 'orchestral']

/** The words a song is found by; worked out once for each entry of a list. */
export const wordsOf = (
  t: Pick<LibraryTrack, 'title' | 'artist' | 'tags' | 'genres'>,
): TrackWords => {
  const known = words.get(t.tags)
  if (known && known.of.title === t.title && known.of.genres === t.genres) return known.w
  const style = new Set([...t.tags, ...t.genres].flatMap((x) => [x, ...tokens(x)]))
  if (CLUB.some((x) => style.has(x))) for (const x of NOT_CLUB) style.delete(x)
  if (BAND.some((x) => style.has(x))) for (const x of NOT_BAND) style.delete(x)
  const w = { style, all: new Set([...style, ...tokens(t.title), ...tokens(t.artist)]) }
  words.set(t.tags, { of: { title: t.title, genres: t.genres }, w })
  return w
}
