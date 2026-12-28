/**
 * What is known about a picture, and about a set of them. A `PictureRead` is made once by the
 * host, after the import, and stays with the asset; a `ReelRead` puts the reads of one reel
 * next to each other: what went on, the mood they share, which of them show the same thing.
 */
import { z } from 'zod'
import type { Asset } from '../schema.ts'

/** Reads made before this version are made again (`needsRead`). */
export const READ_VERSION = 2

const Unit = z.number().min(0).max(1)

export const PICTURE_MOODS = [
  'calm',
  'joyful',
  'romantic',
  'energetic',
  'dreamy',
  'moody',
  'cosy',
  'adventurous',
  'playful',
  'elegant',
  'nostalgic',
] as const
export type PictureMood = (typeof PICTURE_MOODS)[number]

export const PICTURE_LIGHTS = ['golden', 'day', 'overcast', 'night', 'flash', 'indoor'] as const
export type PictureLight = (typeof PICTURE_LIGHTS)[number]

export const PICTURE_SHOTS = ['wide', 'medium', 'close', 'detail'] as const
export type PictureShot = (typeof PICTURE_SHOTS)[number]

export const PICTURE_OCCASIONS = [
  'wedding',
  'hike',
  'beach',
  'food',
  'pets',
  'city',
  'party',
  'sport',
  'family',
] as const
export type PictureOccasion = (typeof PICTURE_OCCASIONS)[number]

export const PictureRead = z.object({
  v: z.number().int().positive(),
  /** Whether the picture model looked at it; without it only light and colour are known. */
  seen: z.boolean(),
  /** Main colours, largest share first. */
  palette: z
    .array(z.object({ hex: z.string().regex(/^#[0-9a-f]{6}$/), share: Unit }))
    .min(1)
    .max(5),
  /** -1 (cold) .. 1 (warm). */
  warmth: z.number().min(-1).max(1),
  contrast: Unit,
  brightness: Unit,
  /** How strong the colours are. */
  colour: Unit,
  light: z.enum(PICTURE_LIGHTS),
  shot: z.enum(PICTURE_SHOTS),
  /** The subject box, 0..1 of the picture. */
  subject: z.object({ x: Unit, y: Unit, w: Unit, h: Unit }).optional(),
  /** The side the subject looks or moves to, where that can be told. */
  facing: z.enum(['left', 'right']).optional(),
  /** Height of a clear horizon, 0 (top) .. 1. */
  horizon: Unit.optional(),
  /** Direction most edges run in, when one stands out. */
  lines: z.enum(['level', 'upright', 'slanted']).optional(),
  /** How much is going on, 0 (still) .. 1. */
  motion: Unit,
  moods: z.partialRecord(z.enum(PICTURE_MOODS), Unit),
  /** What it shows, clearest first. */
  subjects: z.array(z.string().max(30)).max(6),
  occasions: z.partialRecord(z.enum(PICTURE_OCCASIONS), Unit),
  /** Per likely occasion, the moment it belongs to: 0 (how it begins) .. 1 (how it ends). */
  stages: z.partialRecord(z.enum(PICTURE_OCCASIONS), Unit),
  quality: Unit,
  /** Fingerprint for comparing pictures: `PRINT_SIZE` signed bytes, base64. */
  print: z.string().max(200).optional(),
})
export type PictureRead = z.infer<typeof PictureRead>

/** A face or a body can be held in one spot; a view or a plate has no such middle. */
export const LIVING: ReadonlySet<string> = new Set([
  'person',
  'people',
  'friends',
  'couple',
  'child',
  'baby',
  'selfie',
  'bride',
  'dog',
  'cat',
  'horse',
  'bird',
])

/** What one eats or drinks. */
export const FOOD: ReadonlySet<string> = new Set([
  'pizza',
  'burger',
  'pasta',
  'sushi',
  'soup',
  'salad',
  'meat',
  'breakfast',
  'fruit',
  'dessert',
  'cake',
  'coffee',
  'drinks',
])
/** Rooms, signs and things to read: what is around the subject of a reel, never the subject. */
export const SETTINGS: ReadonlySet<string> = new Set([
  'table',
  'kitchen',
  'neon',
  'lights',
  'street',
  'building',
  'shop',
  'museum',
  'market',
  'home',
  'stage',
  'screen',
  'document',
])

/** Bytes in `PictureRead.print`. */
export const PRINT_SIZE = 128

/** Whether the host should (still) look at a picture; `model`: it has the picture model. */
export const needsRead = (a: Pick<Asset, 'kind' | 'read'>, model: boolean): boolean =>
  a.kind !== 'audio' && (!a.read || a.read.v !== READ_VERSION || (model && !a.read.seen))

const bytes = (b64: string): Int8Array =>
  Int8Array.from(atob(b64), (c) => (c.charCodeAt(0) << 24) >> 24)

/** Likeness of two fingerprints, -1..1; undefined when one of them has none. */
export function likeness(
  a: Pick<PictureRead, 'print'>,
  b: Pick<PictureRead, 'print'>,
): number | undefined {
  if (!a.print || !b.print) return undefined
  const [x, y] = [bytes(a.print), bytes(b.print)]
  if (x.length !== y.length) return undefined
  let xy = 0
  let xx = 0
  let yy = 0
  for (let i = 0; i < x.length; i++) {
    xy += x[i]! * y[i]!
    xx += x[i]! ** 2
    yy += y[i]! ** 2
  }
  return xx && yy ? xy / Math.sqrt(xx * yy) : undefined
}

/* ------------------------------------------------------------------ a set of pictures */

/** From this likeness two pictures are the same moment, taken twice. */
export const SAME_MOMENT = 0.9
export const sameMoment = (a: PictureRead | undefined, b: PictureRead | undefined): boolean =>
  !!a && !!b && (likeness(a, b) ?? 0) >= SAME_MOMENT

/**
 * Whether two pictures can be from one scene: what the one is above all, the other is as well, and
 * night goes with night. Where nothing is known about one of them only the light says it.
 */
export function sameScene(a: PictureRead | undefined, b: PictureRead | undefined): boolean {
  if (!a || !b) return true
  if ((a.light === 'night') !== (b.light === 'night')) return false
  const main = (r: PictureRead) =>
    PICTURE_OCCASIONS.toSorted((x, y) => (r.occasions[y] ?? 0) - (r.occasions[x] ?? 0)).find(
      (o) => (r.occasions[o] ?? 0) >= 0.5 && o !== 'family',
    )
  const [x, y] = [main(a), main(b)]
  if (!x && !y) return !a.subjects.length || a.subjects.some((s) => b.subjects.includes(s))
  return (!!x && (b.occasions[x] ?? 0) >= 0.5) || (!!y && (a.occasions[y] ?? 0) >= 0.5)
}

/** Fewer pictures than this have no story to tell. */
export const REEL_MIN = 4

export interface Presence {
  /** A face was found. */
  faced: boolean
  /** The share of the subject's width that is left on an upright canvas, 0..1. */
  fits: number
}

export const presenceOf = (a: Pick<Asset, 'subject' | 'width' | 'height'>): Presence => ({
  faced: a.subject?.source === 'face',
  fits:
    a.subject && a.width && a.height
      ? Math.min(1, ((9 / 16) * a.height) / a.width / Math.max(0.05, a.subject.w))
      : 1,
})

export interface ReelPicture {
  assetId: string
  read: PictureRead
  /** Pictures of the same moment have the same number. */
  group: number
  /** A video, or part of one. */
  moving?: boolean
  /** How whoever it is of is seen where the photo fills the canvas. */
  presence?: Presence
  /** It is wider than high: by itself it cannot fill an upright canvas. */
  wide?: boolean
  /** Only a part of a photo (reel/views.ts). */
  part?: boolean
  /** When it was taken by the clock there, in ms as if that were Greenwich. */
  taken?: number
}

export interface ReelRead {
  /** In the order they were given. */
  pictures: readonly ReelPicture[]
  /** What went on, when the pictures agree on it. */
  occasion?: PictureOccasion
  /** How sure the occasion is, 0..1. */
  sure: number
  /** The moods of the set, strongest first, 0..1. */
  moods: readonly { mood: PictureMood; share: number }[]
}

const mean = (xs: readonly number[]): number =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0

const looked = (a: Asset): boolean => !!a.read?.seen && a.read.v === READ_VERSION

/**
 * A picture nobody could look at, as one of the set: it was there with the others. It has
 * nothing to open or close a reel with, and no colour or subject is claimed for it.
 */
const standIn = (a: Asset, reads: readonly PictureRead[]): PictureRead => {
  const all = <K extends string>(
    names: readonly K[],
    of: (r: PictureRead) => Partial<Record<K, number>>,
  ) =>
    Object.fromEntries(names.map((n) => [n, mean(reads.map((r) => of(r)[n] ?? 0))])) as Record<
      K,
      number
    >
  const light = a.read?.v === READ_VERSION ? a.read : undefined
  return {
    palette: [{ hex: '#808080', share: 1 }],
    warmth: mean(reads.map((r) => r.warmth)),
    contrast: mean(reads.map((r) => r.contrast)),
    brightness: mean(reads.map((r) => r.brightness)),
    colour: mean(reads.map((r) => r.colour)),
    light: reads[0]!.light,
    ...light,
    v: READ_VERSION,
    seen: false,
    shot: 'medium',
    motion: 0.3,
    moods: all(PICTURE_MOODS, (r) => r.moods),
    subjects: [],
    occasions: all(PICTURE_OCCASIONS, (r) => r.occasions),
    stages: {},
    quality: 0.3,
  }
}

/**
 * The reads of a reel's pictures put together; undefined when there are too few pictures, or
 * when more than a third of them have not been looked at (yet): Auto edit then works as it
 * does without. A few that could not be read do not cost a reel its idea.
 */
export function readReel(assets: readonly Asset[]): ReelRead | undefined {
  const seen = [...new Map(assets.map((a) => [a.id, a])).values()]
  if (seen.length < REEL_MIN) return undefined
  const known = seen.filter(looked).map((a) => a.read!)
  if (known.length < REEL_MIN || known.length * 3 < seen.length * 2) return undefined
  const pictures: ReelPicture[] = []
  for (const a of seen) {
    const read = looked(a) ? a.read! : standIn(a, known)
    const twin = pictures.find((p) => sameMoment(p.read, read))
    pictures.push({
      assetId: a.id,
      read,
      group: twin?.group ?? pictures.length,
      ...(a.kind === 'video' ? { moving: true } : {}),
      ...(a.subject ? { presence: presenceOf(a) } : {}),
      ...((a.width ?? 0) > (a.height ?? 1) ? { wide: true } : {}),
      ...(a.taken ? { taken: Date.parse(`${a.taken}Z`) } : {}),
    })
  }
  const score = (o: PictureOccasion): number => mean(pictures.map((p) => p.read.occasions[o] ?? 0))
  const [best, next] = PICTURE_OCCASIONS.map((o) => ({ o, s: score(o) })).toSorted(
    (a, b) => b.s - a.s,
  )
  // Clear only when it holds for most of them and nothing else fits about as well.
  const sure = Math.max(0, Math.min(1, best!.s * 1.2 - next!.s * 0.4))
  return {
    pictures,
    ...(best!.s >= 0.4 && best!.s >= next!.s * 1.25 ? { occasion: best!.o } : {}),
    sure,
    moods: PICTURE_MOODS.map((mood) => ({
      mood,
      share: mean(pictures.map((p) => p.read.moods[mood] ?? 0)),
    })).toSorted((a, b) => b.share - a.share),
  }
}

/* ------------------------------------------------------------------ colours */

/** Hue 0..360, saturation and lightness 0..1 of `#rrggbb`. */
export function hueOf(hex: string): { h: number; s: number; l: number } {
  const n = Number.parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] as const
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  const l = (max + min) / 2
  if (!d) return { h: 0, s: 0, l }
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: h * 60, s: d / (1 - Math.abs(2 * l - 1)), l }
}

/** The colour a picture is remembered by: its strongest one that takes up some room. */
export function signature(read: PictureRead): { h: number; weight: number } | undefined {
  let best: { h: number; weight: number } | undefined
  for (const c of read.palette) {
    const { h, s, l } = hueOf(c.hex)
    // Near black and near white have a hue in name only.
    const weight = s * (1 - Math.abs(2 * l - 1)) * Math.sqrt(c.share)
    if (weight > (best?.weight ?? 0.06)) best = { h, weight }
  }
  return best
}

export const hueGap = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360
  return Math.min(d, 360 - d)
}

/**
 * How well two pictures rhyme side by side, 0..1: the same colour, the horizon at one height,
 * lines or eyes in the same direction, a subject in the same place. Two takes of one moment
 * do not rhyme, they repeat.
 */
export function rhyme(a: ReelPicture, b: ReelPicture): number {
  if (a.group === b.group) return 0
  const [x, y] = [a.read, b.read]
  const [p, q] = [signature(x), signature(y)]
  let score = 0
  let of = 0
  const add = (weight: number, value: number): void => {
    score += weight * value
    of += weight
  }
  if (p && q) add(3, 1 - Math.min(1, hueGap(p.h, q.h) / 90))
  add(2, 1 - Math.min(1, Math.abs(x.brightness - y.brightness) * 2.5))
  if (x.horizon !== undefined && y.horizon !== undefined)
    add(2, 1 - Math.min(1, Math.abs(x.horizon - y.horizon) * 5))
  if (x.lines && y.lines) add(1, x.lines === y.lines ? 1 : 0)
  if (x.facing && y.facing) add(1.5, x.facing === y.facing ? 1 : 0)
  if (x.subject && y.subject) {
    const [s, t] = [x.subject, y.subject]
    const off = Math.hypot(s.x + s.w / 2 - t.x - t.w / 2, s.y + s.h / 2 - t.y - t.h / 2)
    add(1.5, 1 - Math.min(1, off * 3))
  }
  return of ? score / of : 0
}
