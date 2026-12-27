/**
 * Which music goes with a set of pictures. A mood alone ("upbeat") fits a beach, a birthday and a
 * video game alike; what is going on in the pictures says what people put under them. The answer
 * is styles in the words the song catalogues use, the best fitting first, and what never fits.
 */
import type { MusicMood } from '../music.ts'
import { MOOD_MUSIC, moodOfReel, wantedMood } from './concept.ts'
import type { PictureMood, PictureOccasion, ReelRead } from './read.ts'

export interface SongWish {
  mood?: MusicMood
  /** Best fitting first; a song of the second group is good, one of the third will do. */
  styles: string[][]
  not: string[]
}

const CLUB = [
  'techno',
  'trance',
  'dnb',
  'jungle',
  'dubstep',
  'hardhouse',
  'hardstyle',
  'rave',
  'edm',
]
const DANCE = ['house', 'disco', 'club']
const LOUD = ['metal', 'punk', 'heavy', 'aggressive', 'intense', 'industrial', 'dark']
/** "sad" is named where it matters: the catalogues file every folk song and every piano under it. */
const DOWN = ['dark', 'ambient', 'suspense']
const BLUE = ['melancholic', 'melancholy']
const SCORE = ['orchestral', 'epic', 'classical', 'soundtrack']
const STREET = ['trap', 'phonk', 'drill', 'rap']
/** In nobody's reel unless asked for. */
const NEVER = [
  'chiptune', '8bit', 'bitpop', 'vgm', 'comedy', 'experimental', 'avant-garde', 'noise', 'gabber',
  'hardtechno', 'hardcore', 'raggacore', 'horror', 'eerie', 'unnerving', 'spoken', 'audiobook',
  'christmas', 'xmas', 'carol', 'halloween', 'sexy', 'explicit',
  // A love song about the end of it is filed under "love" all the same.
  'pain', 'heartbreak', 'heartbroken', 'heartache', 'breakup', 'lonely', 'loneliness', 'tears', 'crying',
  'grief', 'sorrow', 'mourning', 'funeral', 'death', 'dying', 'suicide', 'depressed', 'depression',
] // prettier-ignore

interface Sound {
  styles: string[][]
  not?: string[]
}

const LOVE: Sound = {
  styles: [
    ['romantic', 'love', 'tender'],
    ['acoustic', 'folk', 'indiefolk', 'singersongwriter', 'soul', 'rnb', 'indiepop', 'strings'],
    ['piano', 'inspiring', 'uplifting', 'chill'],
  ],
  not: [...DANCE, 'lofi', ...CLUB, ...LOUD, ...STREET, ...BLUE, 'raga'],
}
const OUTDOORS: Sound = {
  styles: [
    ['folk', 'indiefolk', 'acoustic', 'indierock', 'postrock'],
    ['indiepop', 'dreampop', 'chillwave', 'cinematic', 'inspiring', 'uplifting', 'hopeful'],
    ['chill', 'downtempo', 'electronica', 'lofi'],
  ],
  not: [...DANCE, ...CLUB, ...LOUD, ...STREET, 'raga'],
}
const CELEBRATION: Sound = {
  styles: [
    ['funk', 'disco', 'nudisco', 'house', 'pop', 'electropop', 'dance', 'club'],
    ['latin', 'afrobeat', 'afro', 'reggaeton', 'soul', 'hiphop', 'indiepop'],
    ['happy', 'upbeat'],
  ],
  not: ['sad', 'calm', ...CLUB, ...LOUD, ...DOWN, ...SCORE, ...BLUE],
}
const EASY: Sound = {
  styles: [
    ['lofi', 'chillhop', 'jazz', 'nujazz', 'bossanova', 'funk', 'soul', 'swing'],
    ['rnb', 'hiphopbeats', 'lounge', 'downtempo', 'acoustic', 'disco'],
    ['chill', 'house', 'deephouse'],
  ],
  not: [...CLUB, ...LOUD, ...SCORE, 'raga'],
}
const HOME: Sound = {
  styles: [
    ['acoustic', 'folk', 'indiefolk', 'indiepop', 'singersongwriter', 'soul'],
    ['pop', 'funk', 'lofi', 'chillhop', 'uplifting', 'happy'],
    ['chill', 'piano', 'upbeat'],
  ],
  not: [...CLUB, ...LOUD, ...STREET, ...SCORE, 'raga'],
}
const LIVELY: Sound = {
  styles: [
    ['trap', 'phonk', 'drill', 'edm', 'electro', 'house', 'rock'],
    ['hiphop', 'dnb', 'dubstep', 'techhouse', 'dance', 'synthwave'],
    ['energetic'],
  ],
  not: ['sad', 'calm', ...DOWN, ...SCORE, 'lofi'],
}
const NIGHT: Sound = {
  styles: [
    ['phonk', 'trap', 'synthwave', 'retrowave', 'triphop', 'rnb'],
    ['hiphop', 'deephouse', 'house', 'drill', 'lofi', 'dreampop'],
    ['downtempo', 'electronica', 'chillwave', 'techhouse'],
  ],
  not: [...SCORE, 'folk', 'happy', 'metal', 'punk', 'raga'],
}

const SCENES = {
  /** A celebration in India: the songs we may use are few, and these are the ones that dance. */
  festival: {
    styles: [
      ['dhol', 'punjabi', 'bollywood', 'bhangra', 'indianfusion', 'sitar'],
      ['tabla', 'tamil'],
      ['indian', 'rabindra'],
    ],
    not: [
      ...CLUB,
      'metal',
      'punk',
      'aggressive',
      'raga',
      'carnatic',
      'lofi',
      'guzheng',
      'latin',
      'reggaeton',
      'dancehall',
      'tropical',
    ],
  },
  wedding: LOVE,
  hike: OUTDOORS,
  beach: {
    styles: [
      ['tropical', 'tropicalhouse', 'afrobeat', 'afro', 'reggae', 'reggaeton', 'dancehall', 'latin', 'deephouse', 'surf'],
      ['house', 'funk', 'disco', 'nudisco', 'indiepop', 'chillwave', 'pop', 'summer'],
      ['chill', 'electropop', 'synthpop'],
    ], // prettier-ignore
    not: ['sad', ...CLUB, ...LOUD, ...DOWN, ...SCORE],
  },
  food: EASY,
  pets: {
    styles: [
      ['funk', 'soul', 'indiepop', 'swing', 'ukulele', 'jazz', 'lofi', 'chillhop'],
      ['pop', 'acoustic', 'folk', 'disco', 'hiphopbeats'],
      ['happy', 'upbeat', 'playful'],
    ],
    not: ['sad', ...CLUB, ...LOUD, ...SCORE, 'raga'],
  },
  night: NIGHT,
  city: {
    styles: [
      ['hiphop', 'funk', 'house', 'indiepop', 'electropop'],
      ['lofi', 'chillhop', 'pop', 'synthpop', 'disco', 'rnb'],
      ['chill', 'downtempo'],
    ],
    not: [...CLUB, ...LOUD, ...SCORE, 'raga'],
  },
  concert: {
    styles: [
      ['house', 'edm', 'electro', 'techhouse', 'rock', 'indierock', 'dance', 'club'],
      ['pop', 'electropop', 'hiphop', 'trap', 'dubstep', 'dnb'],
      ['energetic', 'upbeat'],
    ],
    not: ['techno', 'sad', 'calm', 'chill', 'chillout', 'tropical', ...DOWN, ...SCORE, 'lofi'],
  },
  party: CELEBRATION,
  sport: LIVELY,
  family: HOME,
  travel: {
    styles: [
      ['house', 'deephouse', 'tropicalhouse', 'afrobeat', 'indiepop', 'indierock', 'indiefolk'],
      ['pop', 'electropop', 'chillwave', 'synthpop', 'folk', 'inspiring', 'uplifting', 'funk'],
      ['chill', 'electronica', 'lofi'],
    ],
    not: [...CLUB, ...LOUD, ...SCORE, 'raga'],
  },
} as const satisfies Record<string, Sound>
export type SongScene = keyof typeof SCENES

/** The mood of a scene whose pictures do not agree on one. */
const SCENE_MOOD: Partial<Record<SongScene, MusicMood>> = {
  wedding: 'romantic',
  hike: 'inspiring',
  beach: 'upbeat',
  food: 'lofi',
  concert: 'energetic',
  party: 'upbeat',
  sport: 'energetic',
}
/** And of those that have their own whatever the pictures look like: "playful" is not comedy. */
const OWN_MOOD: Partial<Record<SongScene, MusicMood>> = { festival: 'upbeat', pets: 'upbeat' }

const FEELS: Readonly<Record<PictureMood, Sound>> = {
  calm: OUTDOORS,
  dreamy: {
    styles: [
      ['dreampop', 'chillwave', 'lofi', 'downtempo', 'ambient'],
      ['chillhop', 'piano', 'indiepop', 'acoustic'],
      ['chill'],
    ],
    not: [...CLUB, ...LOUD, ...STREET],
  },
  romantic: LOVE,
  joyful: CELEBRATION,
  playful: SCENES.pets,
  cosy: EASY,
  nostalgic: {
    styles: [
      ['lofi', 'chillhop', 'soul', 'vaporwave', 'synthwave'],
      ['folk', 'indiefolk', 'dreampop', 'rnb', 'jazz'],
      ['chill'],
    ],
    not: [...CLUB, ...LOUD, ...SCORE],
  },
  moody: NIGHT,
  elegant: {
    styles: [
      ['deephouse', 'nujazz', 'jazz', 'soul', 'rnb', 'strings'],
      ['house', 'lounge', 'cinematic', 'downtempo'],
      ['chill'],
    ],
    not: [...CLUB, ...LOUD, ...STREET],
  },
  energetic: LIVELY,
  adventurous: OUTDOORS,
}

const SAID: readonly (readonly [RegExp, SongScene])[] = [
  [/\b(diwali|holi|shaadi|sangeet|mehndi|baraat|navratri|garba|puja)\b/i, 'festival'],
  [/\b(wedding|bride|groom|marriage|engagement)\b/i, 'wedding'],
  [/\b(concert|festival|gig)\b/i, 'concert'],
  [/\b(birthday|party|celebrat\w*)\b/i, 'party'],
  [/\b(beach|seaside|surf\w*)\b/i, 'beach'],
  [/\b(hik\w+|mountains?|trek\w*|camping)\b/i, 'hike'],
  [/\b(food|dinner|brunch|restaurant|cooking|coffee)\b/i, 'food'],
  [/\b(dogs?|puppy|cats?|kitten|pets?)\b/i, 'pets'],
  [/\b(gym|workout|training|match|race)\b/i, 'sport'],
  [/\b(night|clubbing)\b/i, 'night'],
  [/\b(trip|travel|holidays?|vacation|road ?trip)\b/i, 'travel'],
]

const sceneSaid = (words?: string): SongScene | undefined =>
  words ? SAID.find(([re]) => re.test(words))?.[1] : undefined

/** What the pictures are of, when enough of them agree. */
export const songScene = (reel: ReelRead): SongScene | undefined => {
  const reads = reel.pictures.map((p) => p.read).filter((r) => r.seen)
  if (!reads.length) return undefined
  const share = (...of: string[]): number =>
    reads.filter((r) => r.subjects.some((s) => of.includes(s))).length / reads.length
  const mean = (o: PictureOccasion): number =>
    reads.reduce((n, r) => n + (r.occasions[o] ?? 0), 0) / reads.length
  const at = (
    ['wedding', 'hike', 'beach', 'food', 'pets', 'city', 'party', 'sport', 'family'] as const
  )
    .map((o) => ({ o, s: mean(o) }))
    .toSorted((a, b) => b.s - a.s)
  const top = at[0]!
  const of = (o: PictureOccasion): number => at.find((x) => x.o === o)!.s

  const festive = share('sari', 'henna', 'marigolds', 'oil lamps', 'rangoli', 'dhol')
  if (festive >= 0.25 && festive * reads.length >= 2) return 'festival'
  // A wedding is also a family at a party in a garden: it needs less than they do.
  if (of('wedding') >= 0.35 && of('wedding') >= 0.7 * top.s) return 'wedding'
  if (share('stage', 'crowd') >= 0.5 && of('party') >= 0.4) return 'concert'
  const night = reads.filter((r) => r.light === 'night').length / reads.length
  if (of('city') >= 0.4 && night >= 0.5) return 'night'
  if (top.s >= 0.4 && top.s >= 1.2 * at[1]!.s) return top.o
  // A bit of everything that lies outside: a journey.
  if (of('beach') + of('hike') + of('city') >= 0.5) return 'travel'
  return top.s >= 0.4 ? top.o : undefined
}

/** Styles somebody can ask for by name; those get them, whatever the pictures are. */
const STYLES = new Set([
  ...[...Object.values(SCENES), ...Object.values(FEELS)].flatMap((s) => s.styles.slice(0, 2).flat()),
  ...CLUB, ...STREET, 'metal', 'punk', 'chiptune', '8bit', 'ambient', 'classical', 'orchestral',
]) // prettier-ignore

/** What a chosen style sounds like, by the mood it asks for: today's sounds of it. */
const TASTE: Readonly<Record<MusicMood, readonly string[]>> = {
  upbeat: ['pop', 'indiepop', 'funk', 'disco', 'nudisco', 'house', 'electropop', 'soul', 'dance'],
  energetic: ['house', 'techhouse', 'edm', 'electro', 'trap', 'phonk', 'dnb', 'rock', 'hiphop', 'dance'],
  chill: ['lofi', 'chillhop', 'indiepop', 'dreampop', 'chillwave', 'deephouse', 'soul', 'rnb', 'nujazz', 'jazz', 'acoustic', 'funk'],
  emotional: ['piano', 'strings', 'indiefolk', 'folk', 'acoustic', 'singersongwriter', 'postrock'],
  cinematic: ['cinematic', 'orchestral', 'strings', 'postrock', 'epic'],
  dark: ['phonk', 'trap', 'drill', 'synthwave', 'triphop', 'techhouse', 'dark'],
  romantic: ['romantic', 'love', 'acoustic', 'soul', 'rnb', 'singersongwriter', 'strings', 'indiefolk'],
  funny: ['funk', 'swing', 'ukulele', 'electroswing', 'pop', 'quirky'],
  inspiring: ['indiefolk', 'folk', 'indierock', 'indiepop', 'inspiring', 'uplifting', 'house', 'chillwave'],
  lofi: ['lofi', 'chillhop', 'jazz', 'soul', 'vaporwave', 'synthwave', 'hiphopbeats'],
} // prettier-ignore

/**
 * The wish for a reel. `taste` is the mood of a style somebody chose: that stays, and the pictures
 * say which of its songs fit them; without one the pictures decide alone.
 */
export const songWish = (reel: ReelRead, words?: string, taste?: MusicMood): SongWish => {
  const feel = moodOfReel(reel, words)
  // What somebody writes counts more than what is in the pictures.
  const scene = sceneSaid(words) ?? (wantedMood(words) ? undefined : songScene(reel))
  // A bit of everything, or nothing anybody could make out: easy, today's sound.
  const sound: Sound = scene ? SCENES[scene] : feel ? FEELS[feel] : SCENES.travel
  const own = taste ? TASTE[taste] : []
  const scenes = sound.styles.map((s) => [...s])
  const both = scenes
    .slice(0, 2)
    .flat()
    .filter((w) => own.includes(w))
  const styles = taste ? [both, [...own], scenes[0] ?? []].filter((s) => s.length) : scenes
  const tokens = words?.toLowerCase().match(/[\p{L}\d-]+/gu) ?? []
  const asked = tokens.filter((w) => STYLES.has(w))
  const not = new Set([...(sound.not ?? []), ...NEVER])
  for (const w of [...tokens, ...own]) not.delete(w)
  const mood =
    taste ??
    (wantedMood(words) ? undefined : scene && OWN_MOOD[scene]) ??
    (feel ? MOOD_MUSIC[feel] : scene && SCENE_MOOD[scene])
  return {
    ...(mood ? { mood } : {}),
    styles: [...(asked.length ? [asked] : []), ...styles],
    not: [...not],
  }
}
