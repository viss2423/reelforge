/**
 * The idea behind an edit. `makeConcept` looks at what the pictures show (`ReelRead`) and at
 * what was asked for, picks the one idea that suits them best and puts the pictures in its
 * order; `applyConcept` writes it into an Auto edit plan as directions per shot, which
 * `assembleAutoEdit` carries out. Another idea of the same pictures is another edit: its own
 * order, rhythm, movement and cuts.
 */
import { enoughPrints, WALL } from './paper.ts'
import type { MusicMood } from '../music.ts'
import type { AutoEditMoment, AutoEditPlan, ShotDirection } from '../ops/autoedit.ts'
import type { EditStyleId } from '../ops/editstyle.ts'
import { coverSize, type PhotoMove } from '../ops/kenburns.ts'
import { hashSeed } from '../ops/seed.ts'
import type { Adjustments, Asset, Us } from '../schema.ts'
import {
  hueGap,
  likeness,
  FOOD,
  LIVING,
  SETTINGS,
  rhyme,
  signature,
  type PictureMood,
  type PictureOccasion,
  type PictureRead,
  type Presence,
  type ReelPicture,
  type ReelRead,
} from './read.ts'

export const CONCEPT_IDS = [
  'chapters',
  'daylight',
  'colours',
  'closer',
  'match',
  'pulse',
  'collage',
  'zoom',
] as const
export type ConceptId = (typeof CONCEPT_IDS)[number]
/** These are one thing from the first shot to the last, at any pace. */
const THROUGH: ReadonlySet<ConceptId> = new Set(['collage', 'zoom'])

export interface ConceptRequest {
  target: Us
  style: EditStyleId
  /** What the person said about it; their words come before what the pictures suggest. */
  words?: string
  seed?: number
  /** The ideas of the person's last reels, newest first: another one that suits comes first. */
  recent?: readonly ConceptId[]
  /** The photos there are paper pieces of (reel/paper.ts), and those with a cut-out. */
  paper?: { torn: number; cut: number }
}

type Part = 'open' | 'build' | 'peak' | 'close'

export interface ConceptShot {
  assetId: string
  part: Part
  /** Time on screen, relative to the other shots. */
  weight: number
  /** A new chapter begins here. */
  turn?: boolean
}

export interface Concept {
  id: ConceptId
  /** How well the idea suits these pictures, 0..1. */
  fit: number
  shots: readonly ConceptShot[]
  /** The mood it is cut to. */
  mood?: PictureMood
  /** What it was made with: a reel with another seed is another take of it. */
  seed?: number
}

const SEC = 1_000_000
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x))
const mean = (xs: readonly number[]): number =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0

/* ------------------------------------------------------------------ what was asked for */

const MOOD_WORDS: readonly [PictureMood, RegExp][] = [
  ['calm', /\b(calm|chill|relax\w*|slow\w*|peace\w*|quiet|gentle|soft|ruhig)\b/i],
  ['energetic', /\b(energ\w*|hype\w*|fast|quick|wild|party|crazy|loud|punchy|action)\b/i],
  ['romantic', /\b(romantic|love|loving|tender|sweet)\b/i],
  ['joyful', /\b(happy|joy\w*|cheer\w*|bright|sunny|good mood)\b/i],
  ['dreamy', /\b(dream\w*|ethereal|hazy|magic\w*)\b/i],
  ['moody', /\b(moody|dark|dramatic|mysterious|melanchol\w*)\b/i],
  ['cosy', /\b(cosy|cozy|homely|snug|warm)\b/i],
  ['adventurous', /\b(adventur\w*|epic|explor\w*)\b/i],
  ['playful', /\b(fun|funny|playful|silly|cute)\b/i],
  ['elegant', /\b(elegant|classy|luxur\w*|stylish|chic|cinematic)\b/i],
  ['nostalgic', /\b(nostalg\w*|retro|vintage|memor\w*|throwback)\b/i],
]

/** The mood somebody asks for in their own words, if any. */
export const wantedMood = (words: string | undefined): PictureMood | undefined =>
  words ? MOOD_WORDS.find(([, re]) => re.test(words))?.[0] : undefined

const IDEA_WORDS: Readonly<Record<ConceptId, RegExp>> = {
  chapters: /\b(story|chapters?|our day|the day|from start to|trip|journey)\b/i,
  daylight: /\b(sunset|sunrise|day (in)?to night|light)\b/i,
  colours: /\b(colou?r\w*|rainbow)\b/i,
  closer: /\b(details?|close[- ]?ups?|closer)\b/i,
  match: /\b(match\w*|same frame|snappy|portraits?|faces)\b/i,
  pulse: /\b(rhythm|bursts?|loud|contrast)\b/i,
  collage:
    /\b(collages?|hand ?-?made|paper|scrap ?-?books?|cut ?-?outs?|stop ?-?motion|diy|craft\w*|sticker look)\b/i,
  zoom: /\b(infinite zoom|zoom(s|ing)?[- ]?(out|through)|(photo|picture)s? (in|inside|within) (a |the )?(photo|picture)s?)\b/i,
}

/** The idea these words ask for by name: they get that one, however often they had it. */
export const namedIdea = (words: string | undefined): ConceptId | undefined =>
  words ? CONCEPT_IDS.find((id) => IDEA_WORDS[id].test(words)) : undefined

/** Words that can mean nothing but the look itself, and what to call it. */
const CALLED: Readonly<Partial<Record<ConceptId, readonly [RegExp, string]>>> = {
  collage: [IDEA_WORDS.collage, 'a handmade reel'],
  daylight: [/\b(sunset|sunrise|day (in)?to night)\b/i, 'a reel from day to night'],
  match: [/\b(match[- ]?cuts?|same frame)\b/i, 'a match cut'],
  closer: [/\b(close[- ]?ups|details)\b/i, 'a reel of details'],
  chapters: [/\bchapters\b/i, 'a reel in chapters'],
  zoom: [IDEA_WORDS.zoom, 'a photo in a photo'],
}

/**
 * What to say when a look was asked for by name and the reel has got another one. `why`: the
 * pictures would have done, but nobody could look at them or cut them out.
 */
export const lookMissed = (
  words: string | undefined,
  got: string | undefined,
  why?: 'unread' | 'uncut',
): string | undefined => {
  const id = namedIdea(words)
  const called = id && id !== got ? CALLED[id] : undefined
  if (!called?.[0].test(words!)) return undefined
  return why
    ? `${called[1].charAt(0).toUpperCase()}${called[1].slice(1)} did not work this time: the computer could not ${why === 'uncut' ? 'cut out' : 'look at'} the photos. It has another look`
    : `These pictures are not enough for ${called[1]}, so it has another look`
}

/** The words ask for a reel made by hand: worth waiting for its paper. */
export const wantsHandmade = (words: string | undefined): boolean =>
  !!words && IDEA_WORDS.collage.test(words)

/** How lively each mood is cut: -1 (long shots, soft) .. 1 (short, hard). */
const TEMPO: Readonly<Record<PictureMood, number>> = {
  calm: -0.8,
  romantic: -0.6,
  dreamy: -0.7,
  moody: -0.2,
  cosy: -0.4,
  elegant: -0.4,
  nostalgic: -0.4,
  adventurous: 0.1,
  joyful: 0.4,
  playful: 0.6,
  energetic: 1,
}

const STYLE_TEMPO: Partial<Record<EditStyleId, number>> = {
  energetic: 0.8,
  hype: 1,
  beatdrop: 1,
  travel: 0.2,
  cinematic: -0.6,
  aesthetic: -0.6,
  chill: -0.7,
  retro: -0.4,
  minimal: -0.5,
}

const tempoOf = (style: EditStyleId, mood: PictureMood | undefined): number =>
  STYLE_TEMPO[style] ?? (mood ? TEMPO[mood] : 0)

export const MOOD_MUSIC: Readonly<Record<PictureMood, MusicMood>> = {
  calm: 'chill',
  joyful: 'upbeat',
  romantic: 'romantic',
  energetic: 'energetic',
  dreamy: 'chill',
  moody: 'cinematic',
  cosy: 'lofi',
  adventurous: 'inspiring',
  playful: 'funny',
  elegant: 'cinematic',
  nostalgic: 'lofi',
}

/** What an occasion usually feels like, when its pictures do not say. */
const OCCASION_MOOD: Partial<Record<PictureOccasion, PictureMood>> = {
  wedding: 'romantic',
  hike: 'adventurous',
  beach: 'joyful',
  food: 'cosy',
  pets: 'playful',
  party: 'energetic',
  sport: 'energetic',
  family: 'joyful',
}

/** The mood a reel is made in: what was asked for, else what most of its pictures have. */
export const moodOfReel = (reel: ReelRead, words?: string): PictureMood | undefined => {
  const top = reel.moods[0]
  return (
    wantedMood(words) ??
    (top && top.share >= 0.3 ? top.mood : reel.occasion && OCCASION_MOOD[reel.occasion])
  )
}

export const musicFor = (reel: ReelRead, words?: string): MusicMood | undefined => {
  const mood = moodOfReel(reel, words)
  return mood && MOOD_MUSIC[mood]
}

/* ------------------------------------------------------------------ order */

const SIZE: Readonly<Record<PictureRead['shot'], number>> = {
  wide: 0,
  medium: 1,
  close: 2,
  detail: 3,
}

/** 0 = morning light, 1 = deep night. */
const dayTime = (r: PictureRead): number =>
  ({ day: 0.1, overcast: 0.2, indoor: 0.45, golden: 0.6, flash: 0.9, night: 0.95 })[r.light] +
  (r.light === 'golden' ? 0.35 * (0.5 - r.brightness) : 0.1 * (0.5 - r.brightness))

/** How much a picture shouts: movement, strong colour, hard contrast. */
const loudness = (r: PictureRead): number =>
  0.5 * r.motion + 0.3 * r.colour + 0.2 * r.contrast + 0.3 * (r.moods.energetic ?? 0)

/** How well a picture carries a long look. */
const standing = (r: PictureRead): number =>
  r.quality + 0.25 * r.colour + 0.2 * Math.max(0, ...Object.values(r.moods))

/** The picture that opens a reel says where we are, at a glance. */
const opening = (r: PictureRead): number => standing(r) + (r.shot === 'wide' ? 0.35 : 0)

const take = <T>(from: T[], score: (x: T) => number): T => {
  let best = 0
  for (let i = 1; i < from.length; i++) if (score(from[i]!) > score(from[best]!)) best = i
  return from.splice(best, 1)[0]!
}

/** Puts pictures one after the other so that neighbours rhyme but never repeat. */
const chained = (pictures: readonly ReelPicture[], after?: ReelPicture): ReelPicture[] => {
  const pool = [...pictures]
  const out: ReelPicture[] = []
  let last = after
  while (pool.length) {
    const prev = last
    last = take(pool, (p) =>
      prev ? rhyme(prev, p) + (prev.read.shot !== p.read.shot ? 0.25 : 0) : opening(p.read),
    )
    out.push(last)
  }
  return out
}

/** So many pictures of a quick reel are on the canvas at once (signatures.ts: bands, prints). */
const AT_ONCE = 4

/**
 * Two takes of one moment, or a picture that was added twice, are kept apart: next to each other
 * they look like one picture shown again. In a quick reel, where several are seen together, by
 * more than one other picture, and where a page shows earlier ones again as far as it goes. The
 * opening, the peak and the end stay what they are.
 */
const spread = (
  shots: readonly ConceptShot[],
  reel: ReelRead,
  target: Us,
  id: ConceptId,
): ConceptShot[] => {
  const group = new Map(reel.pictures.map((p) => [p.assetId, p.group]))
  const out = [...shots]
  const reach = id === 'collage' ? 6 : target / shots.length < FORM_LEAST ? AT_ONCE - 1 : 1
  const of = (i: number): number | undefined => group.get(out[i]!.assetId)
  /** How close the picture of `a` would be to others of its moment, standing at `i`. */
  const near = (a: number, i: number): number => {
    let n = 0
    for (let k = Math.max(0, i - reach); k <= Math.min(out.length - 1, i + reach); k++)
      if (k !== i && k !== a && of(k) === of(a)) n += reach + 1 - Math.abs(k - i)
    return n
  }
  const peaks = out.filter((s) => s.part === 'peak').length
  const free = (i: number): boolean =>
    i > 0 && i < out.length - 1 && (peaks > 1 || out[i]!.part !== 'peak')
  for (let moved = true, turn = 0; moved && turn < 5; turn++) {
    moved = false
    for (let i = 0; i < out.length; i++) {
      if (!free(i) || !near(i, i)) continue
      let best = 0
      let to = i
      // The nearest place that helps the most: the order says something in some ideas.
      for (let d = 1; d < out.length; d++)
        for (const j of [i + d, i - d]) {
          if (!free(j) || of(j) === of(i)) continue
          const gain = near(i, i) + near(j, j) - near(i, j) - near(j, i)
          if (gain > best) [best, to] = [gain, j]
        }
      if (to === i) continue
      // Only the pictures change places: the rhythm stays.
      const [a, b] = [out[i]!, out[to]!]
      out[i] = { ...a, assetId: b.assetId }
      out[to] = { ...b, assetId: a.assetId }
      moved = true
    }
  }
  return out
}

interface Idea {
  fit: (reel: ReelRead, o: ConceptRequest) => number
  shots: (reel: ReelRead, tempo: number, turn: number, target: Us) => ConceptShot[]
}

/** Moment of the occasion a picture belongs to, 0..1. */
const stageOf = (r: PictureRead, o: PictureOccasion | undefined): number | undefined =>
  o ? r.stages[o] : undefined

/** Where in the occasion the reel peaks: the dance, the summit, the main dish. */
const PEAK: Readonly<Record<PictureOccasion, number>> = {
  wedding: 0.95,
  hike: 0.8,
  beach: 0.55,
  food: 0.55,
  pets: 0.6,
  city: 0.7,
  party: 0.85,
  sport: 0.6,
  family: 0.7,
}

const deviation = (xs: readonly number[]): number => {
  const m = mean(xs)
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)))
}

/** Pictures of fewer minutes than this are of one moment: their order says nothing. */
const STORY_LEAST = 15 * 60_000

/**
 * When each picture was taken, 0 (first) .. 1 (last), where the cameras noted it for all of
 * them. A night's sleep counts for more than an hour, but not for a hundred times more.
 */
const timesOf = (reel: ReelRead): ReadonlyMap<string, number> | undefined => {
  const at = reel.pictures.flatMap((p) => (p.taken === undefined ? [] : [{ p, t: p.taken }]))
  if (at.length < reel.pictures.length || at.length < 4) return undefined
  at.sort((a, b) => a.t - b.t)
  if (at.at(-1)!.t - at[0]!.t < STORY_LEAST) return undefined
  let sum = 0
  const steps = at.map(({ t }, i) => (sum += i ? Math.log1p((t - at[i - 1]!.t) / 600_000) : 0))
  return new Map(at.map(({ p }, i) => [p.assetId, steps[i]! / sum]))
}

/** Each as different as can be from the one before it, so that it stands out from it. */
const unlike = (pool: readonly ReelPicture[], first: ReelPicture): ReelPicture[] => {
  const left = pool.filter((p) => p !== first)
  const out = [first]
  const apart = (a: ReelPicture, b: ReelPicture): number =>
    Math.abs(a.read.brightness - b.read.brightness) +
    Math.abs(a.read.warmth - b.read.warmth) +
    (1 - (likeness(a.read, b.read) ?? 0))
  while (left.length) out.push(take(left, (p) => apart(out.at(-1)!, p)))
  return out
}

/** Shorter shots than this leave no time to stand on one and rush through the next three. */
const DIVE_LEAST: Us = 420_000

/**
 * A reel that is one thing from its opening to its end: it gets quicker up to one that is held,
 * stops there, and is calm again by the last.
 */
function built(
  reel: ReelRead,
  turn: number,
  ordered: (pool: ReelPicture[], first: ReelPicture | undefined) => ReelPicture[],
  /** The one after the held one is a stop of its own. */
  two = false,
): ConceptShot[] {
  const pool = [...reel.pictures]
  const last = take(pool, (p) => standing(p.read))
  // Another take of it begins somewhere else in the same story.
  const first = pool[hashSeed(`${turn}|handmade`) % pool.length]
  const line = [...ordered(pool, first), last]
  const n = line.length
  // Enough of them build up to something: one is held, and then many are there at once.
  const middle = Math.round(n * 0.52)
  const held =
    n >= HELD_LEAST
      ? [0, -1, 1].map((d) => middle + d).find((i) => !line[i]!.moving && !line[i + 1]!.moving)
      : undefined
  // Few photos have time enough each: held as long as among many it would stand still.
  const calm = n > 14 ? 1 : 0.7
  return line.map((p, i): ConceptShot => {
    // Faster and faster up to the one that is held, and from the quickest back to calm.
    const build =
      held === undefined
        ? 1
        : i < held
          ? 1.5 - (0.8 * i) / held
          : 0.65 + (0.6 * (i - held)) / (n - held)
    return {
      assetId: p.assetId,
      part: i === 0 ? 'open' : i === n - 1 ? 'close' : i === held ? 'peak' : 'build',
      weight: i === 0 ? 2.1 : i === held ? 3 * calm : two && i - 1 === held ? 2.6 * calm : build,
    }
  })
}

/** A run of prints can trace the colour wheel, or go from light to dark on a monochrome roll. */
const printFit = (reel: ReelRead): number => {
  const hues = reel.pictures.flatMap((p) => signature(p.read) ?? [])
  const n = reel.pictures.length
  if (!hues.length && reel.pictures.every((p) => p.read.seen && !p.moving)) {
    const range = deviation(reel.pictures.map((p) => p.read.brightness))
    return range < 0.12 ? 0 : Math.min(0.65, 0.32 + range)
  }
  if (hues.length < n * 0.75) return 0
  // Circular variance: two reds either side of zero are neighbours. One vivid
  // colour makes a good field but cannot tell as much as a trip around the wheel.
  const radians = hues.map(({ h }) => (h * Math.PI) / 180)
  const variety = 1 - Math.hypot(mean(radians.map(Math.cos)), mean(radians.map(Math.sin)))
  const strong = mean(hues.map((h) => h.weight))
  const wheel = new Set(hues.map((h) => Math.floor(h.h / 45))).size
  return Math.min(0.55 + 0.35 * variety, 0.05 + 1.3 * strong + 0.09 * wheel)
}

const printOrder = (reel: ReelRead, turn: number): ReelPicture[] => {
  const hues = new Map(reel.pictures.map((p) => [p, signature(p.read)?.h]))
  if (reel.pictures.every((p) => hues.get(p) === undefined)) {
    const line = reel.pictures.toSorted((a, b) => a.read.brightness - b.read.brightness)
    return turn % 2 || line[0]!.read.brightness < DARK ? line.reverse() : line
  }
  const hue = (p: ReelPicture): number => hues.get(p) ?? 0
  const wheel = reel.pictures.toSorted((a, b) => hue(a) - hue(b))
  const n = wheel.length
  // Begin after the widest gap, so the colours never jump.
  const at = wheel
    .map((p, i) => ({ i, gap: hueGap(hue(p), hue(wheel[(i + n - 1) % n]!)) }))
    .toSorted((a, b) => b.gap - a.gap)[0]!.i
  const line = [...wheel.slice(at), ...wheel.slice(0, at)]
  return turn % 2 ? line.reverse() : line
}

const IDEAS: Readonly<Record<ConceptId, Idea>> = {
  // What happened, in the order it happens: a few chapters, each entered on a wider picture.
  chapters: {
    fit: (reel) => {
      // What the cameras say about the order is sure, whatever the pictures are of.
      const known = timesOf(reel) ? 0.66 : 0
      if (!reel.occasion) return known
      const stages = reel.pictures.flatMap((p) => stageOf(p.read, reel.occasion) ?? [])
      if (stages.length < reel.pictures.length * 0.7) return known
      return Math.max(
        known,
        clamp(0.35 + 0.35 * reel.sure + 1.1 * Math.min(0.3, deviation(stages)), 0, 1),
      )
    },
    shots: (reel, tempo) => {
      const times = timesOf(reel)
      const stage = (p: ReelPicture): number =>
        times?.get(p.assetId) ?? stageOf(p.read, reel.occasion) ?? 0.5
      const line = reel.pictures.toSorted((a, b) => stage(a) - stage(b))
      const n = line.length
      const chapters = clamp(Math.round(n / 3), 2, 4)
      // Cut where the most time passes, but never a chapter of one.
      const gaps = line
        .slice(1)
        .map((p, i) => ({ at: i + 1, gap: stage(p) - stage(line[i]!) }))
        .filter((g) => g.at >= 2 && g.at <= n - 2)
        .toSorted((a, b) => b.gap - a.gap || a.at - b.at)
      const cuts: number[] = []
      for (const g of gaps)
        if (cuts.length < chapters - 1 && cuts.every((c) => Math.abs(c - g.at) >= 2))
          cuts.push(g.at)
      cuts.sort((a, b) => a - b)
      const parts = [0, ...cuts].map((from, i) => line.slice(from, cuts[i] ?? n))
      const close = take(parts.at(-1)!, (p) => standing(p.read) + stage(p) - 0.3 * p.read.motion)
      const target = reel.occasion ? PEAK[reel.occasion] : 0.7
      const peak = line
        .filter((p) => p !== close && p !== line[0])
        .toSorted(
          (a, b) =>
            standing(b.read) -
            Math.abs(stage(b) - target) * 1.5 -
            (standing(a.read) - Math.abs(stage(a) - target) * 1.5),
        )[0]
      const out: ConceptShot[] = []
      let prev: ReelPicture | undefined
      parts.forEach((part, c) => {
        const pool = [...part]
        const lead = pool.length
          ? take(pool, (p) => (p === peak ? -9 : 0) + opening(p.read) - 0.5 * SIZE[p.read.shot])
          : undefined
        // As it happened, where that is known.
        const rest = times ? pool : chained(pool, lead ?? prev)
        for (const [i, p] of [...(lead ? [lead] : []), ...rest].entries()) {
          out.push({
            assetId: p.assetId,
            part: !out.length ? 'open' : p === peak ? 'peak' : 'build',
            weight:
              p === peak ? 2.1 : !out.length ? 1.5 : i === 0 ? 1.25 : 0.72 - 0.12 * tempo * (i % 2),
            ...(i === 0 && c > 0 ? { turn: true } : {}),
          })
          prev = p
        }
      })
      out.push({ assetId: close.assetId, part: 'close', weight: 1.9 })
      return out
    },
  },
  // One day: the light goes down picture by picture and the shots get longer with it.
  daylight: {
    fit: (reel) => {
      const t = reel.pictures.map((p) => dayTime(p.read))
      const early = t.filter((x) => x < 0.35).length
      const golden = t.filter((x) => x >= 0.5 && x < 0.85).length
      const late = t.filter((x) => x >= 0.85).length
      if (early < 2 || golden + late < 2) return 0
      const kinds = Number(early > 0) + Number(golden > 0) + Number(late > 0)
      // It is shown in bands of sky (signatures.ts): pictures without any suit it less.
      const open = reel.pictures.filter(
        ({ read }) => read.horizon !== undefined || read.lines === 'level',
      ).length
      const sky = 0.75 + (0.45 * open) / t.length
      return clamp((0.25 + 1.1 * deviation(t) + (kinds === 3 ? 0.15 : 0)) * sky, 0, 0.95)
    },
    shots: (reel) => {
      const line = reel.pictures.toSorted((a, b) => dayTime(a.read) - dayTime(b.read))
      const n = line.length
      return line.map((p, i) => {
        const before = line[i - 1]
        const turned = !!before && dayTime(p.read) - dayTime(before.read) >= 0.25
        return {
          assetId: p.assetId,
          part: i === 0 ? 'open' : i === n - 1 ? 'close' : turned ? 'peak' : 'build',
          weight: i === 0 ? 1.2 : 0.7 + (0.9 * i) / (n - 1) + (i === n - 1 ? 0.5 : 0),
          ...(turned ? { turn: true } : {}),
        }
      })
    },
  },
  // Colour leads: one shade hands over to the next, on an even beat.
  colours: {
    fit: printFit,
    shots: (reel, tempo, turn) => {
      const line = printOrder(reel, turn)
      const n = line.length
      return line.map((p, i) => ({
        assetId: p.assetId,
        part: i === 0 ? 'open' : i === n - 1 ? 'close' : 'build',
        weight: i === 0 ? 1.4 : i === n - 1 ? 2.2 : tempo < -0.3 ? 1 : i % 4 === 3 ? 1.5 : 0.85,
      }))
    },
  },
  // From the whole place to the smallest thing in it, faster and faster, then back out.
  closer: {
    fit: (reel) => {
      const n = reel.pictures.length
      const wide = reel.pictures.filter((p) => p.read.shot === 'wide').length
      const near = reel.pictures.filter((p) => SIZE[p.read.shot] >= 2).length
      if (wide < 2 || near < 2) return 0
      return clamp(0.4 + 1.2 * Math.min(0.35, wide / n, near / n), 0, 0.85)
    },
    shots: (reel) => {
      const pool = [...reel.pictures]
      const out = take(pool, (p) => (p.read.shot === 'wide' ? 2 : 0) + standing(p.read))
      const line = [0, 1, 2, 3].reduce<ReelPicture[]>(
        (done, size) => [
          ...done,
          ...chained(
            pool.filter((p) => SIZE[p.read.shot] === size),
            done.at(-1),
          ),
        ],
        [],
      )
      const n = line.length
      // It opens as a small window in the dark: nothing would be seen of a dark picture there.
      const lit = line.findIndex((p) => p.read.brightness >= DARK && SIZE[p.read.shot] < 2)
      if (line[0] && line[0].read.brightness < DARK && lit > 0) line.unshift(...line.splice(lit, 1))
      return [
        ...line.map((p, i): ConceptShot => ({
          assetId: p.assetId,
          part: i === 0 ? 'open' : i === n - 1 ? 'peak' : 'build',
          weight: 1.7 - (1.2 * i) / Math.max(1, n - 1),
        })),
        { assetId: out.assetId, part: 'close', weight: 3, turn: true },
      ]
    },
  },
  // The subject stays in one spot while everything around it changes.
  match: {
    fit: (reel) => {
      const boxed = reel.pictures.filter((p) => canPin(p.read))
      const share = boxed.length / reel.pictures.length
      const alive = boxed.filter((p) => LIVING.has(p.read.subjects[0] ?? '')).length
      if (share < 0.6 || alive / reel.pictures.length < 0.6) return 0
      // Its form needs subjects that line up; without three of them it is only a run of cuts.
      const joins = boxed.some((p) => kinOf(p, boxed) >= 2)
      return clamp(0.2 + (0.6 * alive) / reel.pictures.length - (joins ? 0 : 0.2), 0, 0.8)
    },
    shots: (reel) => {
      const pinned = reel.pictures.filter((p) => canPin(p.read))
      const others = reel.pictures.filter((p) => !canPin(p.read))
      // Opening and ending run through several (signatures.ts): those that have the most others
      // like them.
      const all = [...pinned]
      const kin = new Map(all.map((p) => [p, Math.min(2, kinOf(p, all))]))
      const close = take(pinned, (p) => standing(p.read) + 0.3 * kin.get(p)!)
      const lead = pinned.length
        ? take(pinned, (p) => opening(p.read) + 0.4 * kin.get(p)!)
        : undefined
      const line = [
        ...(lead ? [lead] : []),
        ...chained(others, lead),
        ...chained(pinned, others.at(-1) ?? lead),
      ]
      return [
        ...line.map((p, i): ConceptShot => ({
          assetId: p.assetId,
          part: i === 0 ? 'open' : 'build',
          weight: i === 0 ? 1.5 : [0.8, 0.8, 1.2][i % 3]!,
        })),
        { assetId: close.assetId, part: 'close', weight: 2.6 },
      ]
    },
  },
  // A long breath, then three quick ones: the still pictures hold, the loud ones burst.
  pulse: {
    fit: (reel) => {
      const loud = deviation(reel.pictures.map((p) => loudness(p.read)))
      return clamp(0.35 + 1.4 * loud, 0, 0.8)
    },
    shots: (reel, tempo) => {
      const pool = reel.pictures.toSorted((a, b) => loudness(a.read) - loudness(b.read))
      const n = pool.length
      const holds = Math.max(2, Math.round(n / (tempo > 0.3 ? 5 : 4)))
      const calm = pool.slice(0, holds)
      const loud = pool.slice(holds)
      const first = take(calm, (p) => opening(p.read))
      const out: ConceptShot[] = [{ assetId: first.assetId, part: 'open', weight: 2 }]
      let prev = first
      const bursts = calm.length
      for (let b = 0; b < bursts; b++) {
        const size = Math.ceil(loud.length / (bursts - b))
        for (let k = 0; k < size; k++) {
          prev = take(loud, (p) => rhyme(prev, p))
          out.push({
            assetId: prev.assetId,
            part: b === bursts - 1 ? 'peak' : 'build',
            weight: 0.6,
          })
        }
        const hold = take(calm, (p) => rhyme(prev, p) + (b === bursts - 1 ? standing(p.read) : 0))
        prev = hold
        out.push({
          assetId: hold.assetId,
          part: b === bursts - 1 ? 'close' : 'build',
          weight: b === bursts - 1 ? 2.4 : 2,
          turn: true,
        })
      }
      return out
    },
  },
  // Everything is cut out, torn and laid down by hand.
  collage: {
    fit: (reel, { paper }) => {
      const stills = reel.pictures.filter((p) => !p.moving).length
      if (!paper || !enoughPrints(paper.torn, stills)) return 0
      const mood = reel.moods[0]
      const suits = mood && mood.share > 0.2 && HANDMADE.has(mood.mood) ? 0.1 : 0
      return clamp(0.46 + 0.3 * Math.min(1, paper.cut / stills) + suits, 0, 0.85)
    },
    shots: (reel, _tempo, turn) => built(reel, turn, chained, true),
  },
  // One move of the camera through all of them: that suits whatever they are of.
  zoom: {
    fit: (reel) =>
      // (Takes of one moment lying on each other look like one photo on itself.)
      reel.pictures.length >= 4 && new Set(reel.pictures.map((p) => p.group)).size >= 3 ? 0.62 : 0,
    shots: (reel, _tempo, turn, target) => {
      const pool = [...reel.pictures]
      const last = take(pool, (p) => standing(p.read))
      const line = [...unlike(pool, pool[hashSeed(`${turn}|zoom`) % pool.length]!), last]
      const n = line.length
      const middle = Math.round(n * 0.52)
      const held =
        n >= HELD_LEAST
          ? [0, -1, 1].map((d) => middle + d).find((i) => !line[i]!.moving && !line[i + 1]!.moving)
          : undefined
      // It stands on one and goes straight through three, over and over.
      const dives = n >= HELD_LEAST && target / n >= DIVE_LEAST
      const build = (i: number): number =>
        !dives ? 1 : ((held ?? n - 1) - i) % 4 === 0 ? 1.5 : 0.55
      return line.map((p, i): ConceptShot => ({
        assetId: p.assetId,
        part: i === 0 ? 'open' : i === n - 1 ? 'close' : i === held ? 'peak' : 'build',
        weight: i === 0 ? 2.1 : i === held ? (n > 14 ? 3 : 2.1) : build(i),
      }))
    },
  },
}

/** With fewer than this each has time enough of its own. */
const HELD_LEAST = 9
/** Moods that go with scissors and glue. */
const HANDMADE: ReadonlySet<PictureMood> = new Set(['playful', 'joyful', 'nostalgic', 'cosy'])

/** The ideas that go with an edit style. */
const STYLE_IDEAS: Partial<Record<EditStyleId, readonly ConceptId[]>> = {
  energetic: ['match', 'pulse', 'colours', 'zoom'],
  hype: ['match', 'pulse', 'zoom'],
  beatdrop: ['pulse', 'match', 'zoom'],
  cinematic: ['daylight', 'chapters', 'closer', 'zoom'],
  travel: ['chapters', 'collage', 'closer', 'daylight', 'zoom'],
  aesthetic: ['closer', 'colours', 'match', 'collage', 'daylight', 'zoom'],
  chill: ['daylight', 'colours'],
  minimal: ['closer', 'colours'],
  vlog: ['chapters', 'collage'],
  story: ['chapters', 'collage'],
  retro: ['chapters', 'colours', 'closer', 'collage'],
}

/** The least an idea has to suit the pictures to be tried on them. */
const FIT_MIN = 0.34
/** What an idea gets above the others for sets it suits no better: `chapters` suits nearly all. */
const USUAL: Readonly<Record<ConceptId, number>> = {
  chapters: 0.2,
  daylight: 0,
  colours: 0,
  closer: 0,
  match: 0,
  pulse: 0.05,
  collage: 0,
  // Like chapters, a zoom works with nearly every set. Prefer a look supported by the photos.
  zoom: 0.2,
}
/** So many reels go by before an idea comes back, as long as others suit the pictures. */
const AGAIN = 4
/** One that suits less than this never comes first for the sake of variety. */
const FIT_LEAD = 0.42

/**
 * The photos the form of an idea (signatures.ts) needs beside the videos of a reel. Without them
 * it would only be a run of shots, so an idea that can be seen goes first.
 */
const PHOTOS_FOR: Readonly<Record<ConceptId, number>> = {
  chapters: 4,
  daylight: 4,
  colours: 0,
  closer: 0,
  match: 3,
  pulse: 2,
  collage: 3,
  zoom: 4,
}
const NO_FORM = 0.35

/** Below this a picture is nearly black. */
const DARK = 0.15

/**
 * One that makes somebody stop: sharp, light enough to be read in a moment, strong in colour, and
 * of something. A wide view of a dark street is none of it.
 */
const stopping = (r: PictureRead, as?: Presence): number => {
  const near = nearness(r, as)
  return (
    1.4 * r.quality +
    // A face that is lit may have the dark around it.
    0.9 * Math.min(0.45, near > 0.45 && r.contrast > 0.5 ? r.brightness + 0.2 : r.brightness) +
    0.3 * r.colour +
    0.15 * r.contrast +
    (r.subject ? 0.2 : 0) +
    near +
    (r.shot === 'wide' ? 0 : 0.1) -
    (r.light === 'night' && r.brightness < 0.25 ? 0.15 : 0)
  )
}

/** Somebody or an animal: how near, and whether it looks at us. A face from close by beats all. */
const nearness = (r: PictureRead, as: Presence | undefined): number =>
  !r.subjects.slice(0, 2).some((x) => LIVING.has(x))
    ? 0
    : 0.12 +
      0.4 * clamp(((r.subject?.h ?? 0) - 0.3) / 0.45, 0, 1) +
      (as?.faced ? 0.12 : 0) +
      // Half of an animal is not what one stops at.
      0.25 * Math.min(1, 1.4 * (as?.fits ?? 0.5)) +
      (r.subjects.includes('selfie') ? 0.3 : 0)

/**
 * How much a picture is about what the whole set is about: in a set of dishes it is food seen from
 * near. A room, a shop or a sign is where it was, and nothing to begin or end with.
 */
const aptIn = (reel: ReelRead): ((p: ReelPicture) => number) => {
  const has = (p: ReelPicture, of: ReadonlySet<string>): boolean =>
    p.read.subjects.slice(0, 2).some((s) => of.has(s))
  const dishes = reel.pictures.filter((p) => has(p, FOOD)).length > reel.pictures.length / 2
  return (p) => {
    const near = p.read.shot === 'close' || p.read.shot === 'detail'
    if (dishes)
      return SETTINGS.has(p.read.subjects[0] ?? '')
        ? -0.6
        : has(p, FOOD)
          ? near
            ? 0.45
            : 0.3
          : -0.4
    if (has(p, LIVING)) return 0
    return p.read.subjects.slice(0, 2).some((s) => SETTINGS.has(s) || s === 'tower') ? -0.5 : 0
  }
}

/** Two takes of one moment, or as good as the same picture. */
const alike = (a: ReelPicture | undefined, b: ReelPicture | undefined): boolean =>
  !!a && !!b && a !== b && (a.group === b.group || (likeness(a.read, b.read) ?? 0) > 0.9)

/** It begins and ends with all of a photo, not with a part of it. */
const wholeEnds = (shots: readonly ConceptShot[], reel: ReelRead): ConceptShot[] => {
  const parts = new Set(reel.pictures.flatMap((p) => (p.part ? [p.assetId] : [])))
  const out = [...shots]
  const isAll = (x: ConceptShot): boolean => !parts.has(x.assetId)
  const swap = (a: number, b: number): void => {
    const [x, y] = [out[a], out[b]]
    if (!x || !y || a === b) return
    out[a] = { ...x, assetId: y.assetId }
    out[b] = { ...y, assetId: x.assetId }
  }
  swap(0, out.findIndex(isAll))
  const last = out.findLastIndex(isAll)
  if (last > 0) swap(out.length - 1, last)
  return out
}

/**
 * By hand, where nothing is told in order: the first picture is the one to stop at, the last one the
 * best of the others and the held one the next. They only change places. A video stays where it is.
 */
const strongEnds = (
  shots: readonly ConceptShot[],
  reel: ReelRead,
  id: ConceptId,
  seed: number,
): ConceptShot[] => {
  const n = shots.length
  const out = [...shots]
  if (!THROUGH.has(id) || n < 4) return out
  const read = new Map(reel.pictures.map((p) => [p.assetId, p]))
  const swap = (a: number, b: number): void => {
    const [x, y] = [out[a]!, out[b]!]
    out[a] = { ...x, assetId: y.assetId }
    out[b] = { ...y, assetId: x.assetId }
  }
  const pick = (
    from: number,
    to: number,
    stay: number,
    score: (p: ReelPicture) => number,
  ): number => {
    const worth = (i: number): number => {
      const p = read.get(out[i]!.assetId)
      return p && !p.moving ? score(p) : -9
    }
    let best = stay
    // What the idea chose stays unless another one is clearly better.
    for (let i = from; i < to; i++)
      if (worth(i) > worth(best) + (best === stay ? 0.08 : 0)) best = i
    return best
  }
  const apt = aptIn(reel)
  /** Among good ones it is not always the same. */
  const best = (p: ReelPicture): number =>
    stopping(p.read, p.presence) +
    apt(p) +
    ((hashSeed(`${seed}|${id}|${p.assetId}`) % 1000) / 1000) * (p.read.seen ? 0.16 : 0)
  /** By hand these two have all of the canvas: there as much of whoever it is should be on it. */
  const tall = (p: ReelPicture): number =>
    0.35 * (p.presence?.fits ?? 0.5) - (id === 'zoom' && p.wide ? 2 : 0)
  if (!read.get(out[0]!.assetId)?.moving) {
    const at = pick(1, n, 0, best)
    if (at) swap(at, 0)
  }
  if (!read.get(out[n - 1]!.assetId)?.moving) {
    const first = read.get(out[0]!.assetId)
    // Not one it would end on as it began.
    const at = pick(1, n - 1, n - 1, (p) => (alike(first, p) ? 0 : best(p) + tall(p)))
    if (at !== n - 1) swap(at, n - 1)
  }
  // One that is held in the middle has to be worth it.
  const held = out.findIndex((s) => s.part === 'peak')
  if (held > 0 && !read.get(out[held]!.assetId)?.moving) {
    const ends = [out[0]!, out[n - 1]!].map((s) => read.get(s.assetId))
    const at = pick(1, n - 1, held, (p) => (ends.some((e) => alike(e, p)) ? 0 : best(p) + tall(p)))
    if (at !== held) swap(at, held)
  }
  return out
}

/** Two weak ones never follow each other where a stronger one can come between them. */
const upAndDown = (shots: readonly ConceptShot[], reel: ReelRead, id: ConceptId): ConceptShot[] => {
  const out = [...shots]
  if (id !== 'zoom' || out.length < 8) return out
  const read = new Map(reel.pictures.map((p) => [p.assetId, p]))
  const worth = new Map(reel.pictures.map((p) => [p.assetId, stopping(p.read, p.presence)]))
  const line = [...worth.values()].toSorted((a, b) => a - b)
  const least = line[Math.floor(line.length * 0.3)]!
  const weak = (i: number): boolean => !!out[i] && worth.get(out[i].assetId)! < least
  const free = (i: number): boolean =>
    i > 0 && i < out.length - 1 && out[i]!.part !== 'peak' && !read.get(out[i]!.assetId)?.moving
  for (let i = 1; i < out.length; i++) {
    if (!weak(i) || !weak(i - 1) || !free(i)) continue
    const j = out
      .map((_, k) => k)
      .filter((k) => free(k) && !weak(k) && !weak(k - 1) && !weak(k + 1))
      .toSorted((a, b) => Math.abs(a - i) - Math.abs(b - i))[0]
    if (j === undefined) continue
    const [a, b] = [out[i]!, out[j]!]
    out[i] = { ...a, assetId: b.assetId }
    out[j] = { ...b, assetId: a.assetId }
  }
  return out
}

/** Among this many of the best another take looks for how it begins and ends. */
const TAKES = 5

/**
 * The same idea once more, as another reel: it begins and ends on others of the best pictures, holds
 * another one, and starts somewhere else in between. The first take is the best one and stays.
 */
const anotherTake = (given: Concept, reel: ReelRead, take: number): Concept => {
  const n = given.shots.length
  if (!take || !THROUGH.has(given.id) || n < 6) return given
  const read = new Map(reel.pictures.map((p) => [p.assetId, p]))
  const apt = aptIn(reel)
  const worth = (id: string): number => {
    const p = read.get(id)
    return p && !p.moving
      ? stopping(p.read, p.presence) +
          apt(p) +
          0.35 * (p.presence?.fits ?? 0.5) -
          (given.id === 'zoom' && p.wide ? 2 : 0)
      : -9
  }
  const ids = given.shots.map((s) => s.assetId)
  const [first, last] = [ids[0]!, ids[n - 1]!]
  // As the first take has them, then the best of the others.
  const ranked = [first, last, ...ids.slice(1, -1).toSorted((a, b) => worth(b) - worth(a))]
  // Each moment once, where there are enough others.
  const single = ranked.filter(
    (id, i) => !ranked.slice(0, i).some((x) => alike(read.get(x), read.get(id))),
  )
  const best = (single.length >= 3 ? single : ranked).slice(0, Math.min(TAKES, n - 1))
  if (best.some((id) => read.get(id)?.moving)) return given
  const m = best.length
  // Whether one asks for it at once or comes back to it after other ideas, it is another pair.
  const a = (take + Math.floor(take / m)) % m
  const b = (a + 1 + ((take + Math.floor(take / 3)) % (m - 1))) % m
  const held = given.shots.findIndex((s) => s.part === 'peak')
  const rest = best.filter((_, i) => i !== a && i !== b)
  const ends = [best[a]!, best[b]!].map((id) => read.get(id))
  const other = rest.filter((id) => !ends.some((e) => alike(e, read.get(id))))
  const free = other.length ? other : rest
  const peak = held > 0 ? free[take % free.length]! : undefined
  const taken = new Set([best[a]!, best[b]!, ...(peak ? [peak] : [])])
  const others = ids.filter((id) => !taken.has(id))
  const turn = Math.round((others.length * ((take * 5) % 13)) / 13)
  const line = [...others.slice(turn), ...others.slice(0, turn)]
  return {
    ...given,
    shots: given.shots.map((s, i) => ({
      ...s,
      assetId:
        i === 0 ? best[a]! : i === n - 1 ? best[b]! : i === held && peak ? peak : line.shift()!,
    })),
  }
}

/** The ideas that need no more than views of a photo or two. */
const FEW: ReadonlySet<ConceptId> = new Set(['chapters', 'colours', 'closer', 'match', 'pulse'])

/** Picture evidence alone, before requests, recent edits and the seed break ties. */
export function ideaFits(
  reel: ReelRead,
  o: ConceptRequest,
): Readonly<Partial<Record<ConceptId, number>>> {
  const fits: Partial<Record<ConceptId, number>> = {}
  if (!reel.pictures.length) return fits
  const stills = reel.pictures.some((p) => p.moving)
    ? reel.pictures.filter((p) => !p.moving).length
    : Infinity
  // Parts of one, two or three photos (reel/views.ts): most ideas can be made of them.
  const few = reel.pictures.every((p) => p.group < 0)
  const least = (id: ConceptId): number =>
    few && FEW.has(id) && (id !== 'match' || reel.pictures.every((p) => canPin(p.read))) ? 0.45 : 0
  // A pile of one and the same photo looks like a mistake.
  const single = few && new Set(reel.pictures.map((p) => p.group)).size < 2
  for (const id of CONCEPT_IDS) {
    if ((single && id === 'collage') || (few && id === 'zoom')) continue
    const fit = Math.max(
      least(id),
      IDEAS[id].fit(reel, o) - (stills < PHOTOS_FOR[id] ? NO_FORM : 0),
    )
    if (fit >= FIT_MIN) fits[id] = fit
  }
  return fits
}

/** Every idea that suits these pictures, best first: "Try another" goes down this list. */
export function makeConcepts(reel: ReelRead, o: ConceptRequest): Concept[] {
  const mood = moodOfReel(reel, o.words)
  const tempo = tempoOf(o.style, mood)
  const named = namedIdea(o.words)
  // The one asked for by name, those that suit, those of the last reels, those that suit badly,
  // that of the last one.
  const rank = (c: { concept: Concept; asked: number; again: number }): number =>
    c.concept.id === named
      ? -1
      : c.again === AGAIN
        ? 9
        : c.concept.fit < FIT_LEAD && !c.asked
          ? 8
          : c.again
  const fits = ideaFits(reel, o)
  /**
   * One of the last reels had it: only after all others that suit, the latest of them last of
   * all. Never the same twice running, however well it suits.
   */
  const again = (id: ConceptId): number => {
    const at = (o.recent ?? []).slice(0, AGAIN).indexOf(id)
    return at < 0 ? 0 : AGAIN - at
  }
  const few = reel.pictures.every((p) => p.group < 0)
  // Of so few none is up for long, nor gone in a moment.
  const evenly = (shots: ConceptShot[]): ConceptShot[] =>
    few ? shots.map((x) => ({ ...x, weight: clamp(x.weight, 0.85, 1.3) })) : shots
  return CONCEPT_IDS.flatMap((id) => {
    const fit = fits[id]
    if (fit === undefined) return []
    const asked = o.words && IDEA_WORDS[id].test(o.words) ? 0.5 : 0
    const suits = STYLE_IDEAS[o.style]?.includes(id) ? 0.15 : 0
    // Sets that suit two ideas equally do not always get the same one.
    const chance = ((hashSeed(`${o.seed ?? 0}|${id}`) % 1000) / 1000) * 0.06
    const told = IDEAS[id].shots(reel, tempo, o.seed ?? 0, o.target)
    const shots = spread(
      evenly(wholeEnds(upAndDown(strongEnds(told, reel, id, o.seed ?? 0), reel, id), reel)),
      reel,
      o.target,
      id,
    )
    return [
      {
        concept: { id, fit, shots, seed: o.seed ?? 0, ...(mood ? { mood } : {}) },
        asked,
        again: asked ? 0 : again(id),
        score: fit - USUAL[id] + asked + suits + chance,
      },
    ]
  })
    .toSorted((a, b) => rank(a) - rank(b) || b.score - a.score)
    .map((c) => c.concept)
}

export const makeConcept = (reel: ReelRead, o: ConceptRequest): Concept | undefined =>
  makeConcepts(reel, o)[0]

/* ------------------------------------------------------------------ colour */

/** What the light of a picture should end up as: brightness to aim for. */
const AIM: Readonly<Record<PictureRead['light'], number>> = {
  day: 0.52,
  overcast: 0.5,
  golden: 0.44,
  indoor: 0.46,
  flash: 0.42,
  night: 0.28,
}

/** What each mood does to the colours, on top of evening them out. */
const TONE: Readonly<Record<PictureMood, Partial<Adjustments>>> = {
  calm: { contrast: -4, saturation: -4 },
  joyful: { vibrance: 12, brightness: 3 },
  romantic: { temperature: 7, contrast: -5, highlights: -6 },
  energetic: { contrast: 9, vibrance: 12 },
  dreamy: { contrast: -9, shadows: 10, saturation: -5 },
  moody: { contrast: 10, highlights: -14, saturation: -8 },
  cosy: { temperature: 9, highlights: -8 },
  adventurous: { contrast: 7, vibrance: 9 },
  playful: { vibrance: 12, shadows: 6 },
  elegant: { contrast: 6, saturation: -9 },
  nostalgic: { temperature: 9, saturation: -13, shadows: 8 },
}

/**
 * The grade of one picture: its own light first (a dark one lifted, a night left dark), then
 * its warmth brought to the others in the same light, then the tone of the reel.
 */
export function gradeFor(
  read: PictureRead,
  reel: ReelRead,
  mood: PictureMood | undefined,
  strength: number,
): Partial<Adjustments> {
  const peers = reel.pictures.filter((p) => p.read.light === read.light)
  const warmth = mean(peers.map((p) => p.read.warmth))
  const off = AIM[read.light] - read.brightness
  const lit: Partial<Adjustments> = {
    exposure: clamp(off * 55, -10, 16),
    temperature: clamp((warmth - read.warmth) * 30, -9, 9) + (read.light === 'golden' ? 5 : 0),
    contrast: clamp((0.5 - read.contrast) * 24, -4, 9),
    vibrance: read.colour < 0.35 ? (0.35 - read.colour) * 40 : 0,
    ...(read.light === 'night' ? { shadows: -5, highlights: -9 } : {}),
    ...(read.light === 'flash' ? { highlights: -12 } : {}),
  }
  const tone = mood ? TONE[mood] : {}
  const out: Partial<Adjustments> = {}
  for (const k of new Set([...Object.keys(lit), ...Object.keys(tone)]) as Set<keyof Adjustments>) {
    const v = Math.round(((lit[k] ?? 0) + (tone[k] ?? 0)) * strength)
    if (v) out[k] = v
  }
  return out
}

/* ------------------------------------------------------------------ movement */

/** A subject that can be held in one spot: a clear one that does not fill the picture. */
/** Two subjects that take the same place in their pictures, seen from as near. */
const sameStand = (a: PictureRead, b: PictureRead): boolean => {
  if (!a.subject || !b.subject || a.shot !== b.shot) return false
  const [x, y] = [a.subject, b.subject]
  const near = (p: number, q: number, most: number): boolean => Math.max(p / q, q / p) <= most
  return near(x.h, y.h, 1.35) && near(x.w / x.h, y.w / y.h, 1.5)
}

/** How many others stand like this one. */
const kinOf = (p: ReelPicture, among: readonly ReelPicture[]): number =>
  among.filter((x) => x !== p && sameStand(p.read, x.read)).length

const canPin = (r: PictureRead): boolean =>
  !!r.subject && r.subject.w * r.subject.h >= 0.02 && r.subject.w <= 0.8 && r.subject.h <= 0.92

/** The part of the canvas height a held subject takes, and where its middle is. */
const PIN = { size: 0.5, y: 0.5 } as const
const PIN_ZOOM = 1.7

/** A still framing that puts the subject on the pinned spot, as far as the picture reaches. */
export function pinned(
  subject: NonNullable<PictureRead['subject']>,
  width?: number,
  height?: number,
): { scale: number; x: number; y: number } {
  const { w, h } = coverSize(width, height)
  const wanted = Math.min((PIN.size * 1920) / (subject.h * h), (0.86 * 1080) / (subject.w * w))
  const scale = clamp(wanted, 1, PIN_ZOOM)
  const slackX = Math.max(0, (w * scale - 1080) / 2)
  const slackY = Math.max(0, (h * scale - 1920) / 2)
  const dx = -(subject.x + subject.w / 2 - 0.5) * w * scale
  const dy = (PIN.y - 0.5) * 1920 - (subject.y + subject.h / 2 - 0.5) * h * scale
  return {
    scale: Math.round(scale * 1000) / 1000,
    x: Math.round(540 + clamp(dx, -slackX, slackX)),
    y: Math.round(960 + clamp(dy, -slackY, slackY)),
  }
}

/** The move that belongs to the picture itself: along a view, up a tower, in on a face. */
const ownMove = (r: PictureRead, a: Asset | undefined): PhotoMove => {
  const size = coverSize(a?.width, a?.height)
  const roomX = size.w > 1080 * 1.2
  // A view is travelled toward what is in it, never away from it.
  const aside = r.subject ? r.subject.x + r.subject.w / 2 - 0.5 : 0
  if (r.shot === 'wide' && roomX)
    return Math.abs(aside) > 0.1 ? (aside > 0 ? 'right' : 'left') : (r.facing ?? 'right')
  if (r.lines === 'upright' && size.h > 1920 * 1.1) return 'up'
  if (r.shot === 'detail') return 'out'
  return 'in'
}

function moveOf(
  concept: Concept,
  i: number,
  read: PictureRead,
  asset: Asset | undefined,
  each: Us,
  before: readonly PhotoMove[],
): PhotoMove {
  const shot = concept.shots[i]!
  const own = ownMove(read, asset)
  const prev = before.at(-1)
  if (each * shot.weight < 0.55 * SEC) return 'still'
  switch (concept.id) {
    case 'closer':
      return shot.part === 'close' ? 'out' : 'in'
    case 'colours':
      return shot.part === 'close' ? own : 'still'
    case 'match':
      return shot.part === 'close' ? 'in' : 'still'
    case 'pulse':
      return own
    case 'collage':
    case 'zoom':
      // The paper is what moves, or the camera over all of them.
      return shot.part === 'close' ? 'in' : 'still'
    case 'daylight':
      // The camera turns one way, like the sun.
      return own === 'left' ? 'right' : own === 'out' ? 'in' : own
    case 'chapters':
      if (shot.part === 'open' || shot.part === 'peak' || shot.turn) return own
      if (shot.part === 'close') return prev === 'out' ? 'in' : 'out'
      // Inside a chapter every other shot stands still.
      return prev === 'still' ? own : 'still'
  }
}

/** A photo that fills the screen for longer than this and does not move looks frozen. */
const FROZEN: Us = 1.8 * SEC

/** Its own slow move, and not once more the one the camera made last. */
const slowly = (own: PhotoMove, before: readonly PhotoMove[]): PhotoMove => {
  const last = before.findLast((m) => m !== 'still')
  if (own !== last && own !== 'still') return own
  return before.findLast((m) => m === 'in' || m === 'out') === 'in' ? 'out' : 'in'
}

/** Shorter shots than this on average leave no time for a move each: the camera runs on instead. */
const RUSH: Us = 0.5 * SEC
/** What one run of shots zooms in all. */
const RUN_ZOOM = 0.26

type Push = Pick<ShotDirection, 'move' | 'push'>

/** One camera move through all these shots, in or back out. */
const run = (shots: readonly ConceptShot[], move: 'in' | 'out', zoom: number): Push[] => {
  const all = shots.reduce((sum, s) => sum + s.weight, 0)
  let at = 0
  return shots.map(({ weight }) => {
    const a = at / all
    at += weight
    const b = at / all
    const [lo, hi] = move === 'out' ? [1 - b, 1 - a] : [a, b]
    const base = 1 + zoom * lo
    return { move, push: { base, by: (1 + zoom * hi) / base - 1 } }
  })
}

/**
 * Many pictures in a short time: one push runs through a handful of them, the next run pulls
 * back out, as if the camera never stopped while the pictures change under it.
 */
const runs = (shots: readonly ConceptShot[]): Push[] => {
  const n = shots.length
  const many = Math.max(1, Math.round(n / 4))
  return Array.from({ length: many }, (_, k) =>
    run(
      shots.slice(Math.round((k * n) / many), Math.round(((k + 1) * n) / many)),
      k % 2 ? 'out' : 'in',
      RUN_ZOOM,
    ),
  ).flat()
}

/** The quick shots between two held ones share a push; the held ones move on their own. */
const bursts = (shots: readonly ConceptShot[]): (Push | undefined)[] => {
  const out: (Push | undefined)[] = shots.map(() => undefined)
  for (let from = 0, k = 0; from < shots.length; from++) {
    if (shots[from]!.weight >= 1) continue
    let to = from
    while (to < shots.length && shots[to]!.weight < 1) to++
    out.splice(from, to - from, ...run(shots.slice(from, to), k++ % 2 ? 'out' : 'in', 0.2))
    from = to
  }
  return out
}

/** Closer with every shot: each push goes further than the one before; the last one lets go. */
const deeper = (shots: readonly ConceptShot[]): (Push | undefined)[] =>
  shots.map((s, i) =>
    s.part === 'close' ? undefined : { push: { base: 1, by: 0.07 + (0.13 * i) / shots.length } },
  )

/** What each idea may be told with (reel/techniques.ts): nothing that works against it. */
const TOLD_WITH: Readonly<Record<ConceptId, readonly string[]>> = {
  chapters: ['inside', 'prints', 'depth', 'word-behind', 'poster-title'],
  daylight: ['inside', 'depth', 'word-behind', 'poster-title'],
  colours: ['inside', 'prints', 'match', 'poster-title'],
  closer: ['inside', 'closer', 'word-behind', 'poster-title'],
  match: ['match', 'whip', 'poster-title'],
  pulse: ['inside', 'whip', 'word-behind', 'poster-title'],
  collage: [],
  zoom: [],
}

/* ------------------------------------------------------------------ onto the plan */

/** Where the form of the idea (reel/signatures.ts) comes back between opening and ending. */
function turnsOf(concept: Concept, reel: ReelRead): number[] {
  const { shots, id } = concept
  const n = shots.length
  const inside = shots.flatMap((s, i) => (i >= 2 && i <= n - 3 ? [{ s, i }] : []))
  const middle = inside.toSorted((a, b) => Math.abs(a.i / n - 0.55) - Math.abs(b.i / n - 0.55))
  switch (id) {
    case 'chapters':
    case 'daylight':
    case 'pulse':
      return inside.flatMap(({ s, i }) => (s.turn ? [i] : [])).slice(0, 2)
    case 'colours': {
      // Where the colour changes most.
      const hue = (i: number) =>
        signature(reel.pictures.find((p) => p.assetId === shots[i]!.assetId)!.read)?.h ?? 0
      const jump = inside.toSorted(
        (a, b) => hueGap(hue(b.i), hue(b.i - 1)) - hueGap(hue(a.i), hue(a.i - 1)),
      )
      const [one] = jump
      const two = n >= 10 && one ? jump.find((x) => Math.abs(x.i - one.i) >= 3) : undefined
      return [one, two].flatMap((x) => (x ? [x.i] : []))
    }
    case 'closer': {
      // Where there is something small near the middle to look closer at.
      const off = (i: number): number => {
        const b = reel.pictures.find((p) => p.assetId === shots[i]!.assetId)!.read.subject
        if (!b) return 2
        return Math.hypot(b.x + b.w / 2 - 0.5, b.y + b.h / 2 - 0.5) + Math.abs(b.w * b.h - 0.12)
      }
      return middle
        .toSorted((a, b) => off(a.i) - off(b.i))
        .slice(0, 1)
        .map((x) => x.i)
    }
    case 'collage':
    case 'zoom':
      return []
    case 'match':
      return middle.slice(0, 1).map((x) => x.i)
  }
}

/** Below this per picture the form runs through the whole reel (signatures.ts). */
const FORM_LEAST: Us = 1.3 * SEC
/** The form that then runs through it: several ideas share one, and look alike. */
export const QUICK_FORM: Readonly<Record<ConceptId, 'wall' | 'pile' | 'bands' | 'paper' | 'zoom'>> =
  {
    chapters: 'wall',
    daylight: 'wall',
    colours: 'pile',
    closer: 'pile',
    match: 'bands',
    pulse: 'bands',
    collage: 'paper',
    zoom: 'zoom',
  }
/** What one sees of an idea in a reel with this long for each picture. */
export const formOf = (id: string, each: Us): string =>
  each < FORM_LEAST && id in QUICK_FORM ? QUICK_FORM[id as ConceptId] : id
/** Then the last picture is up this much longer than the others, for all of them together. */
const FAST_LAST: Readonly<Record<ConceptId, number>> = {
  chapters: 2.4,
  daylight: 2.4,
  colours: 1.6,
  closer: 1.6,
  match: 1.6,
  pulse: 1.6,
  collage: 4,
  zoom: 2.6,
}

/** The weights with time for the form at its places, taken evenly from the other shots. */
function withRoom(weights: readonly number[], target: Us, turns: readonly number[]): number[] {
  const n = weights.length
  const each = target / n
  const goal = (i: number): Us =>
    i === 0 ? 2.7 * SEC : i === n - 1 ? 2.9 * SEC : turns.includes(i) ? 2 * SEC : 0
  const sum = weights.reduce((a, b) => a + b, 0)
  const own = weights.map((w) => (w / sum) * target)
  const held = own.map((d, i) => Math.max(d, Math.min(goal(i), each * 2.2)))
  const more = held.reduce((a, b) => a + b, 0) - target
  const rest = own.reduce((a, d, i) => a + (goal(i) ? 0 : d), 0)
  // The others keep at least two thirds of their time.
  const give = Math.min(more, rest / 3)
  return own.map((d, i) =>
    goal(i) ? d + (held[i]! - d) * (more > 0 ? give / more : 1) : d * (1 - give / (rest || 1)),
  )
}

/** Styles that keep hard cuts throughout. */
const HARD: ReadonlySet<EditStyleId> = new Set(['energetic', 'hype', 'beatdrop', 'minimal'])

/**
 * The plan with the idea in it: the moments in its order, with their length, movement, colour
 * and cut. Undefined when the plan is not one shot per picture (a recording cut into parts):
 * those follow their own story.
 */
export function applyConcept(
  plan: AutoEditPlan,
  first: Concept,
  reel: ReelRead,
  assets: Readonly<Record<string, Asset>>,
): AutoEditPlan | undefined {
  const creative = plan.creative
  const take = ((creative?.seed ?? 0) - (first.seed ?? creative?.seed ?? 0)) >>> 0
  const target = creative?.target ?? 30 * SEC
  const another = anotherTake(first, reel, take)
  const given = {
    ...another,
    shots: spread(upAndDown(another.shots, reel, another.id), reel, target, another.id),
  }
  const byAsset = new Map(plan.moments.map((m) => [m.assetId, m]))
  if (!creative || byAsset.size !== plan.moments.length) return undefined
  if (byAsset.size !== given.shots.length || !given.shots.every((s) => byAsset.has(s.assetId)))
    return undefined
  const formed = !THROUGH.has(given.id) && target / given.shots.length >= FORM_LEAST
  const turns = formed
    ? turnsOf(given, reel)
    : THROUGH.has(given.id)
      ? given.shots.flatMap((s, i) => (s.part === 'peak' ? [i] : []))
      : []
  const weights = formed
    ? withRoom(
        given.shots.map((s) => s.weight),
        target,
        turns,
      )
    : given.shots.map((s, i, all) => (i === all.length - 1 ? FAST_LAST[given.id] : s.weight))
  const mid = weights.reduce((a, b) => a + b, 0) / weights.length
  const concept: Concept = {
    ...given,
    shots: given.shots.map((s, i) => ({ ...s, weight: weights[i]! / (formed ? mid : 1) })),
  }
  const each = target / concept.shots.reduce((n, s) => n + s.weight, 0)
  const tempo = tempoOf(creative.style, concept.mood)
  const natural = creative.style === 'natural'
  const reads = new Map(reel.pictures.map((p) => [p.assetId, p.read]))
  const moves: PhotoMove[] = []
  const soft = !HARD.has(creative.style) && tempo < 0.5
  const camera =
    concept.id === 'match'
      ? undefined
      : target / concept.shots.length < RUSH
        ? runs(concept.shots)
        : concept.id === 'pulse'
          ? bursts(concept.shots)
          : concept.id === 'closer'
            ? deeper(concept.shots)
            : undefined
  const moments = concept.shots.map((shot, i): AutoEditMoment => {
    const read = reads.get(shot.assetId)!
    const asset = assets[shot.assetId]
    const length = each * shot.weight
    const wanted = moveOf(concept, i, read, asset, each, moves)
    // The same move twice running is a habit, unless going closer is the whole idea.
    const zoomed = moves.findLast((m) => m === 'in' || m === 'out')
    const quick =
      concept.id === 'closer'
        ? wanted
        : wanted === moves.at(-1)
          ? 'still'
          : wanted === 'in' && zoomed === 'in' && shot.part === 'build'
            ? 'out'
            : wanted
    // (On the pages made by hand it is the paper that moves.)
    const slow = quick === 'still' && length > FROZEN && !THROUGH.has(concept.id)
    const move = slow ? slowly(ownMove(read, asset), moves) : quick
    moves.push(move)
    const before = concept.shots[i - 1]
    // A dissolve says that time has passed; anywhere else the cut is hard.
    const dissolve =
      formed &&
      concept.id === 'daylight' &&
      soft &&
      shot.turn &&
      before &&
      length >= 0.9 * SEC &&
      each * before.weight >= 0.5 * SEC
    // Between them the pictures travel through the bands; these two fill the canvas alone.
    const alone = concept.id === 'match' && !formed && (i === 0 || i === concept.shots.length - 1)
    const direction: ShotDirection = {
      move,
      ...(alone ? { move: 'in', push: { base: 1, by: 0.06 } } : camera?.[i]),
      grade: gradeFor(read, reel, concept.mood, natural ? 0.6 : 1),
      ...(concept.id === 'match' && !alone && read.subject && canPin(read)
        ? { frame: pinned(read.subject, asset?.width, asset?.height) }
        : {}),
      ...(dissolve ? { dissolve: Math.min(500_000, Math.round(length * 0.3)) } : {}),
    }
    return {
      ...byAsset.get(shot.assetId)!,
      role: i === 0 ? 'hook' : i === concept.shots.length - 1 ? 'payoff' : 'value',
      direction,
    }
  })
  const {
    montage: _montage,
    wrapOpening: _wrap,
    revealAt: _reveal,
    riseAt: _rise,
    ...rest
  } = creative
  const peak = concept.shots.findIndex((s) => s.part === 'peak')
  const slots = concept.shots.map((s) => each * s.weight)
  // So many by hand end on a wall of them that needs its time, where the others have enough.
  if (concept.id === 'collage' && slots.length >= WALL) {
    const quick = each < 0.55 * SEC ? 0.27 * SEC : 0.5 * SEC
    const end = clamp(target - 3 * SEC - quick * (slots.length - 4), 1.2 * SEC, 2.4 * SEC)
    const rest = slots.slice(0, -1).reduce((a, b) => a + b, 0)
    slots[slots.length - 1] = (end * rest) / (target - end)
  }
  return {
    ...plan,
    moments,
    creative: {
      ...rest,
      idea: concept.id,
      techniques: TOLD_WITH[concept.id],
      signature: {
        id: concept.id,
        turns,
        seed: creative.seed,
        take,
        ...(formed ? {} : { fast: true }),
      },
      template: {
        slots: concept.shots.map((s, i, all) => ({
          duration: Math.round(slots[i]!),
          // It opens, stops and ends for longer than the others are up, on beats or between them.
          ...(THROUGH.has(concept.id) && (s.weight > 1.5 || i === all.length - 1)
            ? { firm: true }
            : {}),
          ...(concept.id === 'zoom' && s.weight < 1 ? { dive: true } : {}),
        })),
      },
      ...(peak >= 2 && concept.id === 'chapters' ? { revealAt: peak } : {}),
      // The page of many after the one that is held: where a song opens up, if it says so.
      ...(peak >= 2 && concept.id === 'collage' ? { riseAt: peak + 1 } : {}),
    },
  }
}
