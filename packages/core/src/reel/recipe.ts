/**
 * A trend as data: how a format that is going round is cut, what it is cut to and which
 * pictures it suits. The host works recipes out from what its sources report and sends them
 * with the trends, so a new one needs no new app version. Nothing in a recipe is code, copied
 * text or a media file, and each one says where and when it was seen.
 */
import { z } from 'zod'
import type { TemplatePreset } from '../packs.ts'
import type { Asset, TransitionType } from '../schema.ts'

const Slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lower-case words joined by dashes')
const Iso = z.iso.datetime()
const Unit = z.number().min(0).max(1)

export const RECIPE_PLATFORMS = ['instagram', 'tiktok', 'x'] as const
export const RECIPE_PARTS = ['open', 'build', 'peak', 'close'] as const
export type RecipePart = (typeof RECIPE_PARTS)[number]

const Section = z.strictObject({
  part: z.enum(RECIPE_PARTS),
  /** Part of the reel's shots that belong to it; `open` and `close` always get one. */
  share: Unit,
  /** Shot lengths in beats, repeated through the section. */
  beats: z.array(z.number().min(0.5).max(16)).min(1).max(8),
  /** Technique ids (techniques.ts). One this app does not know is left out. */
  techniques: z.array(Slug).max(4).default([]),
})

const words = z.array(z.string().trim().toLowerCase().min(2).max(30)).max(16)

const Range = z
  .tuple([z.number().positive(), z.number().positive()])
  .refine(([lo, hi]) => lo <= hi, 'the lower end comes first')

export const TrendRecipe = z
  .strictObject({
    /** Shape of this record; an app only reads the ones it knows. */
    v: z.literal(1),
    id: Slug.max(60),
    name: z.string().trim().min(2).max(60),
    platforms: z.array(z.enum(RECIPE_PLATFORMS)).min(1),
    firstSeen: Iso,
    lastSeen: Iso,
    /** How fast it is moving: -1 (going) .. 1 (climbing fast). */
    rising: z.number().min(-1).max(1),
    sound: z
      .strictObject({
        title: z.string().trim().min(1).max(120),
        artist: z.string().trim().min(1).max(120).optional(),
      })
      .optional(),
    bpm: Range.refine(([lo, hi]) => lo >= 50 && hi <= 220, 'a tempo music has'),
    pacing: z.array(Section).min(1).max(4),
    text: z.enum(['none', 'opening-line', 'label-per-shot', 'list', 'ending-line']),
    grade: z
      .strictObject({
        warmth: z.number().min(-1).max(1),
        contrast: z.number().min(-1).max(1),
        saturation: z.number().min(-1).max(1),
      })
      .optional(),
    suits: z.strictObject({
      kind: z.enum(['photos', 'videos', 'any']),
      count: z
        .tuple([z.number().int().min(1), z.number().int().max(200)])
        .refine(([lo, hi]) => lo <= hi, 'the lower end comes first'),
      /** Shots belong together in twos (then and now). */
      pairs: z.boolean().default(false),
      /** The pictures keep the order they were given in. */
      ordered: z.boolean().default(false),
      /** Made of many different moments, not of one occasion. */
      mixed: z.boolean().default(false),
      /** At least one picture must show one of these, or the person must say so. */
      needs: words.default([]),
      subjects: words.default([]),
      moods: words.default([]),
      shots: z.array(z.enum(['wide', 'medium', 'close', 'detail'])).default([]),
      light: words.default([]),
      /** Edit styles it goes with (`EditStyleId`). */
      vibes: words.default([]),
    }),
    evidence: z
      .array(
        z.strictObject({
          source: z.string().min(2).max(80),
          url: z.url({ protocol: /^https$/ }),
          date: Iso,
        }),
      )
      .min(1)
      .max(6),
  })
  .refine((r) => Date.parse(r.firstSeen) <= Date.parse(r.lastSeen), 'seen first before last')
  .refine(
    (r) => new Set(r.pacing.map((s) => s.part)).size === r.pacing.length,
    'each part of the reel once',
  )
  .refine(
    (r) => Math.abs(r.pacing.reduce((n, s) => n + s.share, 0) - 1) < 0.011,
    'the shares add up to 1',
  )
export type TrendRecipe = z.infer<typeof TrendRecipe>

/** The valid ones of what a host sent; a broken or unknown one never takes the others along. */
export function readRecipes(raw: unknown): TrendRecipe[] {
  if (!Array.isArray(raw)) return []
  const out = new Map<string, TrendRecipe>()
  for (const r of raw) {
    const parsed = TrendRecipe.safeParse(r)
    if (parsed.success && !out.has(parsed.data.id)) out.set(parsed.data.id, parsed.data)
  }
  return [...out.values()]
}

/* ------------------------------------------------------------------ life */

const DAY = 86_400_000
/** Formats hold for three to four weeks; from here one fades out … */
const FADES_FROM = 21 * DAY
/** … and is gone here. */
export const RECIPE_LIFE = 35 * DAY
/** A trend no source has listed for this long is over, whatever its age. */
export const RECIPE_UNSEEN = 14 * DAY

/** How hot a recipe is now, 0 (over) .. 1 (climbing, reported today). */
export function recipeHeat(r: TrendRecipe, now: number): number {
  const age = Math.max(0, now - Date.parse(r.firstSeen))
  const unseen = Math.max(0, now - Date.parse(r.lastSeen))
  if (age >= RECIPE_LIFE || unseen >= RECIPE_UNSEEN) return 0
  const old = age <= FADES_FROM ? 1 : (RECIPE_LIFE - age) / (RECIPE_LIFE - FADES_FROM)
  return (0.6 + 0.4 * r.rising) * old * (1 - unseen / RECIPE_UNSEEN)
}

/* ------------------------------------------------------------------ as shots */

/** Transitions that stand in for a technique; the others are applied from techniques.ts. */
const AS_TRANSITION: Readonly<Record<string, { type: TransitionType; duration: number }>> = {
  'zoom-through': { type: 'zoomin', duration: 400_000 },
  dissolve: { type: 'dissolve', duration: 500_000 },
  'slow-fade': { type: 'fade', duration: 750_000 },
  whip: { type: 'whip', duration: 260_000 },
}

const PART_ORDER: Readonly<Record<RecipePart, number>> = { open: 0, build: 1, peak: 2, close: 3 }

/** How many of `count` shots each section gets: every shot in exactly one of them. */
function shareOut(sections: TrendRecipe['pacing'], count: number): number[] {
  const got = sections.map(() => 0)
  let left = count
  const single = (one: RecipePart) => {
    const i = sections.findIndex((s) => s.part === one)
    if (i < 0 || !left) return
    got[i] = 1
    left--
  }
  single('open')
  // The last shot is the payoff: a very short reel keeps it before the middle.
  single('close')
  const middle = sections.flatMap((s, i) => (s.part === 'build' || s.part === 'peak' ? [i] : []))
  // Without a middle the shots left over go to the longest section.
  const into = middle.length ? middle : [got.length - 1]
  const total = into.reduce((n, i) => n + sections[i]!.share, 0) || 1
  let given = 0
  for (const [k, i] of into.entries()) {
    const n =
      k === into.length - 1
        ? left - given
        : Math.min(left - given, Math.round((left * sections[i]!.share) / total))
    got[i]! += n
    given += n
  }
  return got
}

/** Where a recipe's templates come from (`<this>/<recipe id>`). */
export const RECIPE_REF = 'trend/'

/**
 * The recipe cut for `count` pictures: exactly one slot each, so none is left out or shown
 * twice. The lengths are proportions; the assembler scales them to the reel's own length.
 */
export function recipeTemplate(r: TrendRecipe, count: number): TemplatePreset {
  const bpm = Math.round((r.bpm[0] + r.bpm[1]) / 2)
  const sections = r.pacing.toSorted((a, b) => PART_ORDER[a.part] - PART_ORDER[b.part])
  const got = shareOut(sections, Math.max(1, count))
  const slots = sections.flatMap((s, i) =>
    Array.from({ length: got[i]! }, (_, k) => {
      const look = s.techniques.map((t) => AS_TRANSITION[t]).find((t) => t)
      return {
        duration: Math.round((s.beats[k % s.beats.length]! * 60_000_000) / bpm),
        kind: 'any' as const,
        effects: [],
        speed: 1,
        ...(look ? { transitionIn: { ...look } } : {}),
      }
    }),
  )
  delete slots[0]!.transitionIn
  for (const [i, slot] of slots.entries()) {
    const room = Math.min(slot.duration, slots[i - 1]?.duration ?? slot.duration) / 2
    if (slot.transitionIn)
      slot.transitionIn.duration = Math.max(
        50_000,
        Math.round(Math.min(slot.transitionIn.duration, room)),
      )
  }
  return {
    id: r.id,
    name: r.name,
    tags: [
      'trend',
      ...r.platforms,
      ...(r.pacing.some((p) => p.techniques.includes('loop')) ? ['loop'] : []),
    ],
    trendScore: Math.round(50 + 50 * Math.max(0, r.rising)),
    description: '',
    fps: 30,
    slots,
    musicHint: { title: r.sound?.title ?? `Any track at ~${bpm} BPM`, bpm },
  }
}

/* ------------------------------------------------------------------ which one for these */

/**
 * What the ranking needs to know of one picture. A `PictureRead` (read.ts) has all of it;
 * `footageOf` gives the little the older analysis knows.
 */
export interface FootageRead {
  kind: 'image' | 'video'
  shot?: 'wide' | 'medium' | 'close' | 'detail' | undefined
  light?: string | undefined
  /** 0..1 per mood. */
  moods?: Readonly<Record<string, number>> | undefined
  subjects?: readonly string[] | undefined
  /** When it was taken, `YYYY-MM-DDTHH:MM:SS`. */
  taken?: string | undefined
}

/** What the picture model names, under the words trends use for it. */
const KIND: ReadonlyArray<[string, ReadonlySet<string>]> = [
  [
    'food',
    new Set(
      'food breakfast dessert cake pizza burger pasta sushi soup salad fruit coffee drinks'.split(
        ' ',
      ),
    ),
  ],
  ['pets', new Set(['dog', 'cat'])],
  [
    'travel',
    new Set(
      'mountains forest waterfall lake river beach sea waves boat tower bridge train plane'.split(
        ' ',
      ),
    ),
  ],
]
/** A mood or an occasion has to be this clear to count as seen. */
const CLEAR = 0.5

const SCENE: Readonly<Record<string, readonly string[]>> = {
  landscape: ['landscape', 'nature', 'travel'],
  city: ['city', 'travel'],
  food: ['food'],
  pets: ['pets'],
  sport: ['sport'],
  concert: ['concert', 'party'],
}

/** A picture as the scene and subject analysis left it on the asset. */
export function footageOf(
  a: Pick<Asset, 'kind' | 'subject' | 'sceneHint' | 'read' | 'taken'>,
): FootageRead {
  const s = a.subject
  const people = s?.faces ? ['people', ...(s.faces === 2 ? ['couple'] : [])] : []
  const subjects = [
    ...(SCENE[a.sceneHint ?? ''] ?? []),
    ...people,
    ...(s?.labels ?? []).map((l) => l.toLowerCase()),
  ]
  const kind = a.kind === 'video' ? 'video' : 'image'
  const taken = a.taken ? { taken: a.taken } : {}
  const read = a.read
  if (read?.seen) {
    // The first two are what the picture is of; the rest only stands in it.
    const seen = read.subjects.slice(0, 2)
    const at = Object.entries(read.occasions).filter(([, v]) => v >= CLEAR)
    return {
      kind,
      shot: read.shot,
      light: read.light,
      moods: read.moods,
      subjects: [
        ...new Set([
          ...KIND.flatMap(([word, of]) => (seen.some((x) => of.has(x)) ? [word] : [])),
          ...at.map(([o]) => o),
          ...people,
          ...seen,
        ]),
      ],
      ...taken,
    }
  }
  // Only a face says how close the camera was: a salient spot can be any size.
  const area = s?.faces ? s.w * s.h : undefined
  return {
    kind,
    ...(area !== undefined
      ? { shot: area > 0.18 ? 'close' : area > 0.04 ? 'medium' : 'wide' }
      : {}),
    ...(subjects.length ? { subjects } : {}),
    ...taken,
  }
}

export interface RecipeWish {
  /** Edit style asked for. `natural` is the default and says nothing about taste. */
  vibe?: string | undefined
  /** What the person wrote about the reel. */
  topic?: string | undefined
  /** Seconds. */
  length?: number | undefined
  now: number
}

export interface RecipePick {
  recipe: TrendRecipe
  score: number
  /** 0..1 how well the pictures suit it. */
  fit: number
  /** Said only when the pictures themselves decided it. */
  reason?: string
}

/** Below this a trend is not suggested, however hot it is. */
const MIN_FIT = 0.5
/** Shorter than this on average, pictures only flicker. */
const MIN_SHOT_S = 0.35

const says = (text: string, word: string): boolean =>
  ` ${text.replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${word} `)

/** A subject as it reads after "Mostly"; others are matched but not talked about. */
const PLAIN: Readonly<Record<string, string>> = {
  couple: 'the two of you',
  food: 'food',
  pets: 'pets',
  travel: 'travel',
  fashion: 'outfits',
  sport: 'sport',
  concert: 'live music',
}

/** People are on pictures of anything. */
const ANYBODY: ReadonlySet<string> = new Set(['people', 'person', 'couple', 'friends'])

/** Whether a picture shows it: "christmas tree" shows "christmas". */
const shows = (f: FootageRead, word: string): boolean =>
  f.subjects?.some((s) => says(s, word)) === true

/** Part of the pictures (of those that were looked at) for which `is` holds; none known: -1. */
function part(
  footage: readonly FootageRead[],
  known: (f: FootageRead) => boolean,
  is: (f: FootageRead) => boolean,
): number {
  const seen = footage.filter(known)
  // One classified picture in ten says nothing about the set.
  return seen.length * 2 < footage.length ? -1 : seen.filter(is).length / seen.length
}

/** How many different months the pictures are from; undefined: not known of all of them. */
const monthsOf = (footage: readonly FootageRead[]): number | undefined =>
  footage.length && footage.every((f) => f.taken)
    ? new Set(footage.map((f) => f.taken!.slice(0, 7))).size
    : undefined

const PAIR_WORDS = /\b(before|after|then|now|throwback|vs|glow ?up|transformation|years? ago)\b/

/** How well the pictures suit a recipe; undefined: it cannot be made from them. */
export function recipeFit(
  r: TrendRecipe,
  footage: readonly FootageRead[],
  wish: RecipeWish,
): { fit: number; reason?: string } | undefined {
  const s = r.suits
  const n = footage.length
  const topic = (wish.topic ?? '').toLowerCase()
  if (n < s.count[0] || n > s.count[1]) return undefined
  if (wish.length && wish.length / n < MIN_SHOT_S) return undefined
  const photos = footage.filter((f) => f.kind === 'image').length
  if (s.kind === 'photos' && photos < n) return undefined
  if (s.kind === 'videos' && photos > 0) return undefined
  // Which picture is the "before" is the person's to know: offered only when they said so.
  if (s.pairs && (n % 2 || !PAIR_WORDS.test(topic))) return undefined
  const needed = s.needs.find((w) => says(topic, w) || footage.some((f) => shows(f, w)))
  if (s.needs.length && !needed) return undefined

  const marks: Array<{ value: number; weight: number }> = []
  let reason: string | undefined
  if (s.subjects.length) {
    const p = part(
      footage,
      (f) => !!f.subjects?.length,
      (f) => s.subjects.some((w) => shows(f, w)),
    )
    const asked = s.subjects.some((w) => says(topic, w))
    // Looked at, and none shows what the trend is about.
    if (p === 0 && !asked) return undefined
    marks.push({ value: asked ? 1 : p < 0 ? 0.4 : p, weight: 3 })
    if (p >= 0.6) {
      const most = s.subjects
        .map((w) => ({ w, n: footage.filter((f) => shows(f, w)).length }))
        .toSorted((a, b) => b.n - a.n)[0]!
      if (PLAIN[most.w]) reason = `Mostly ${PLAIN[most.w]}`
    }
  }
  const months = monthsOf(footage)
  if (s.mixed && months !== undefined) {
    // The cameras say whether these are different times: a recap of one evening is none.
    if (months < 3) return undefined
    marks.push({ value: Math.min(1, 0.5 + months / 12), weight: 3 })
    if (!reason) reason = `Across ${months} months`
  } else if (s.mixed) {
    // One word on most pictures is one occasion ("wedding"), however much else is on them.
    const telling = footage
      .map((f) => new Set(f.subjects?.filter((w) => !ANYBODY.has(w))))
      .filter((w) => w.size > 0)
    const said = telling.flatMap((w) => [...w])
    const most = Math.max(0, ...said.map((w) => said.filter((x) => x === w).length))
    const variety = telling.length * 2 < n ? 0.4 : Math.min(1, 1.3 * (1 - most / telling.length))
    marks.push({ value: variety, weight: 3 })
    if (!reason && variety >= 0.75) reason = 'Many different moments'
  }
  // A mood nobody scored says nothing about the pictures.
  const moods = s.moods.filter((m) => footage.some((f) => f.moods?.[m] !== undefined))
  if (moods.length) {
    const seen = footage.filter((f) => f.moods && Object.keys(f.moods).length)
    const mean =
      seen.reduce((sum, f) => sum + Math.max(...moods.map((m) => f.moods![m] ?? 0)), 0) /
      (seen.length || 1)
    marks.push({ value: seen.length * 2 < n ? 0.4 : mean, weight: 2 })
  }
  if (s.shots.length) {
    const p = part(
      footage,
      (f) => !!f.shot,
      (f) => s.shots.includes(f.shot!),
    )
    marks.push({ value: p < 0 ? 0.4 : p, weight: 1.5 })
    if (!reason && p >= 0.7 && s.shots.includes('close')) reason = 'Mostly close-ups'
  }
  if (s.light.length) {
    const p = part(
      footage,
      (f) => !!f.light,
      (f) => s.light.includes(f.light!),
    )
    marks.push({ value: p < 0 ? 0.4 : p, weight: 1 })
  }
  if (s.vibes.length && wish.vibe && wish.vibe !== 'natural')
    marks.push({ value: s.vibes.includes(wish.vibe) ? 1 : 0.1, weight: 2 })
  // The middle of the range it was made for beats its edges.
  const middle = Math.sqrt(s.count[0] * Math.min(s.count[1], 40))
  marks.push({ value: 1 / (1 + Math.abs(Math.log2(n / middle))), weight: 1 })
  // One that works with anything is a fair offer, behind one made for just these pictures.
  if (!s.subjects.length && !s.needs.length && !s.mixed && !s.pairs)
    marks.push({ value: 0.5, weight: 2.5 })
  if (needed) marks.push({ value: 1, weight: 2 })
  const weight = marks.reduce((sum, m) => sum + m.weight, 0)
  const fit = marks.reduce((sum, m) => sum + m.value * m.weight, 0) / weight
  return { fit, ...(reason ? { reason } : {}) }
}

/** The way it cuts, to keep two names for one edit out of the same three suggestions. */
const cutOf = (r: TrendRecipe): string =>
  r.pacing.map((s) => [s.part, ...s.beats, ...s.techniques].join(' ')).join('|')

/**
 * The trends worth offering for these pictures, best first: the fit counts most, how hot the
 * trend is decides between those that fit. Few or none is a fair answer.
 */
export function suggestRecipes(
  recipes: readonly TrendRecipe[],
  footage: readonly FootageRead[],
  wish: RecipeWish,
  max = 3,
): RecipePick[] {
  const picks: RecipePick[] = []
  for (const recipe of recipes) {
    const heat = recipeHeat(recipe, wish.now)
    const match = heat > 0.1 ? recipeFit(recipe, footage, wish) : undefined
    if (!match || match.fit < MIN_FIT) continue
    picks.push({ recipe, ...match, score: 0.7 * match.fit + 0.3 * heat })
  }
  const cuts = new Set<string>()
  return picks
    .toSorted((a, b) => b.score - a.score || a.recipe.id.localeCompare(b.recipe.id))
    .filter(({ recipe }) => !cuts.has(cutOf(recipe)) && !!cuts.add(cutOf(recipe)))
    .slice(0, max)
}
