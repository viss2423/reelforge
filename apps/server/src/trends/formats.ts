/**
 * From "this format is going round" to a cut. An editors' roundup explains each format in
 * prose; `factsOf` keeps only what can be measured in it (how many pictures, how long each
 * stays, how they follow each other, what they show), and `recipeOf` turns those facts into a
 * `TrendRecipe`. The rules are about ways of cutting, never about one trend by name, so next
 * week's formats need no new code. The prose itself is not kept.
 *
 * Most formats that go round are performed for the camera (a dance, a lip-sync) or are not
 * videos at all. They cannot be made from pictures someone already has, so they give no recipe.
 */
import { TrendRecipe } from '@reelforge/core'
import { platformsOf } from './sources/platforms.ts'
import type { FormatCue, FormatFacts, SourceItem } from './types.ts'

const CUES: ReadonlyArray<[FormatCue, RegExp]> = [
  // How the pictures follow each other.
  ['zoom-through', /\b(?:zooms?|zooming) (?:through|into)\b|\binfinite zoom\b|\bphotos? inside\b/],
  [
    'pairs',
    /\bpair each\b|\bbefore[- ]and[- ]after\b|\bthen (?:and|vs\.?|&) now\b|\bvs\.? reality\b/,
  ],
  ['by-month', /\beach month\b|\bmonth[- ]by[- ]month\b|\bone month at a time\b/],
  ['switch', /\bopens? on\b.{0,120}\b(?:then )?cuts? to\b|\bthen cut to\b/],
  [
    'sequence',
    /\bstring together\b|\b(?:photo|camera roll) dump\b|\b(?:montage|slideshow) of\b|\bcouple (?:photos?|clips)\b/,
  ],
  // Whether it is made from pictures one has, or performed for it.
  [
    'own-pictures',
    /\bcamera roll\b|\bold (?:photos?|videos?|footage|clips?)\b|\bphotos? from (?:your|this|the)\b|\b(?:real|couple) photos?\b/,
  ],
  [
    'performed',
    /\blip[- ]?sync|\bchoreograph|\bdance (?:routine|challenge)|\bfilm yourself\b|\bstrik(?:e|ing) .{0,20}pose|\btoss(?:es|ing)?\b/,
  ],
  ['graphic', /\bstatic\b|\bgraphic\b|\bcut-?outs?\b|\bgradient\b/],
  // How it feels.
  ['on-beat', /\b(?:on|to|per|each|with) (?:the |each |every )?beat\b/],
  ['loop', /\bloops?\b/],
  ['gentle', /\bdreamy\b|\bcalm\b|\bcozy\b|\bslow(?:ly)?\b|\bsoft launch/],
  ['warm-light', /\bwarm light\b|\bgolden hour\b/],
  ['close', /\bcamera close\b|\bclose[- ]ups?\b/],
  ['labelled', /\blabel(?:l?ed|s)?\b/],
  ['opening-line', /\bopens? with (?:a|text|the)\b|\badd (?:the |on-screen )?text\b/],
]

/** What the format is about: a word counts when the explanation keeps coming back to it. */
const SUBJECTS: ReadonlyArray<[string, RegExp]> = [
  ['christmas', /\b(?:christmas|festive|holiday season|holiday drinks?|santa|ornaments?)\b/g],
  ['couple', /\b(?:couples?|relationships?|love stor(?:y|ies)|soft[- ]launch(?:es)?)\b/g],
  ['food', /\b(?:recipes?|cook(?:ing)?|baking|meals?|dish(?:es)?)\b/g],
  ['pets', /\b(?:pets?|dogs?|cats?|pupp(?:y|ies)|kittens?)\b/g],
  ['travel', /\b(?:travel(?:ling)?|trips?|vacations?|destinations?)\b/g],
  ['fashion', /\b(?:outfits?|wardrobe|fits?)\b/g],
  ['sport', /\b(?:gym|workouts?|marathon|training)\b/g],
  ['concert', /\b(?:concerts?|festivals?|gigs?)\b/g],
]
const OFTEN = 3

const NUMBER: Readonly<Record<string, number>> = {
  a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12,
} // prettier-ignore
const N = `(\\d{1,3}|${Object.keys(NUMBER).join('|')})`
const num = (s: string): number => NUMBER[s] ?? Number(s)

const range = (text: string, re: RegExp): [number, number] | undefined => {
  const m = re.exec(text)
  if (!m) return undefined
  const a = num(m[1]!)
  const b = m[2] ? num(m[2]) : a
  return a > 0 && a <= b ? [a, b] : undefined
}

/** `name` and the explanation, reduced to facts. */
export function factsOf(name: string, what: string, how: string): FormatFacts {
  const text = `${name}. ${what} ${how}`.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ')
  const pictures = range(
    text,
    new RegExp(`\\b${N}(?: to | or |-|–)${N} (?:photos?|pictures|clips|shots|that)\\b`),
  )
  const seconds = range(text, new RegExp(`\\b${N}(?: to | or |-|–)${N}[ -]seconds?\\b`))
  const perPair = /\b(?:a|one|1) second per pair\b/.test(text)
  const each =
    range(
      text,
      new RegExp(
        `\\beach (?:clip|photo|one|shot) (?:to|for) (?:about )?${N} (?:to|or) ${N} seconds?\\b`,
      ),
    ) ??
    (/\beach (?:clip|photo|one|shot) (?:to|for) (?:about )?a second or two\b/.test(text)
      ? ([1, 2] as [number, number])
      : undefined)
  return {
    cues: CUES.filter(([, re]) => re.test(text)).map(([id]) => id),
    about: SUBJECTS.filter(([, re]) => [...text.matchAll(re)].length >= OFTEN).map(([id]) => id),
    ...(pictures ? { pictures } : {}),
    ...(seconds ? { seconds } : {}),
    ...(each ? { each } : perPair ? { each: [0.5, 0.5] as [number, number] } : {}),
  }
}

/* ------------------------------------------------------------------ facts → recipe */

type Pacing = TrendRecipe['pacing']
interface Cut {
  bpm: [number, number]
  pacing: Pacing
  count: [number, number]
  text: TrendRecipe['text']
  pairs?: boolean
  mixed?: boolean
  needs?: string[]
  ordered?: boolean
}

const section = (
  part: Pacing[number]['part'],
  share: number,
  beats: number[],
  techniques: string[] = [],
): Pacing[number] => ({ part, share, beats, techniques })

/** The way of cutting the facts describe; undefined when they describe none. */
function cutOf(f: FormatFacts): Cut | undefined {
  const has = (c: FormatCue): boolean => f.cues.includes(c)
  const line = has('opening-line') ? 'opening-line' : 'none'
  const bpm: [number, number] = has('gentle') ? [84, 96] : [112, 128]
  /** Seconds → beats at the middle of the tempo, in halves. */
  const beats = (s: number): number =>
    Math.min(16, Math.max(0.5, Math.round((s * (bpm[0] + bpm[1])) / 60) / 2))
  if (has('zoom-through')) {
    const go = ['zoom-through']
    return {
      bpm,
      count: f.pictures ?? [6, 14],
      text: line,
      pacing: [
        section('open', 0.1, [2]),
        section('build', 0.8, [2], go),
        section('close', 0.1, [2], has('loop') ? [...go, 'loop'] : go),
      ],
    }
  }
  if (has('pairs')) {
    const half = beats(f.each ? (f.each[0] + f.each[1]) / 2 : 1)
    const pairs = f.pictures ?? [2, 8]
    return {
      bpm,
      count: [pairs[0] * 2, pairs[1] * 2],
      text: 'label-per-shot',
      pairs: true,
      ordered: true,
      pacing: [section('build', 0.9, [half]), section('close', 0.1, [half * 2])],
    }
  }
  if (has('by-month')) {
    const [lo, hi] = f.each ?? [1, 2]
    const mid = (lo + hi) / 2
    return {
      bpm,
      // One a month; a few months can be missing or have two.
      count: [8, 16],
      text: 'label-per-shot',
      ordered: true,
      mixed: true,
      pacing: [
        section('open', 0.1, [beats(hi)]),
        section('build', 0.8, [beats(mid), beats(mid), beats(lo), beats(mid)]),
        section('close', 0.1, [beats(hi) * 1.5]),
      ],
    }
  }
  if (has('switch'))
    return {
      bpm,
      count: [2, 8],
      text: line,
      ordered: true,
      // Two times of something: only the person knows whether these pictures are that.
      needs: ['throwback', 'then and now', 'before and after', 'old photos', 'years ago'],
      pacing: [
        section('open', 0.3, [5]),
        section('peak', 0.4, [1, 1, 2]),
        section('close', 0.3, [6]),
      ],
    }
  if (has('sequence')) {
    const soft = has('gentle')
    return {
      bpm,
      count: f.pictures ?? [4, 14],
      text: 'none',
      pacing: [
        section('open', 0.15, [soft ? 5 : 3]),
        section('build', 0.7, soft ? [4, 3, 4] : [2, 2, 1, 1], soft ? ['dissolve'] : []),
        section('close', 0.15, [6], soft ? ['slow-fade'] : []),
      ],
    }
  }
  return undefined
}

export const slugOf = (name: string): string =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f'’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '')

export interface Seen {
  source: string
  item: SourceItem
}

/** -1..1 from what changed since the source's list before (nothing, without one). */
const risingOf = (s: Seen): number => {
  const moved = s.item.moved ?? 0
  const stage = s.item.stage === 'rising' ? 0.5 : s.item.stage === 'fading' ? -0.5 : 0
  return Math.max(-1, Math.min(1, moved / 10 + stage))
}

/** The recipe one listed format makes, or undefined when it cannot be cut from own pictures. */
export function recipeOf(s: Seen): TrendRecipe | undefined {
  const f = s.item.format
  const from = s.item.from
  if (!f || !from) return undefined
  const has = (c: FormatCue): boolean => f.cues.includes(c)
  if (has('graphic') && !has('own-pictures')) return undefined
  if (has('performed') && !has('own-pictures')) return undefined
  const cut = cutOf(f)
  if (!cut) return undefined
  const parsed = TrendRecipe.safeParse({
    v: 1,
    id: slugOf(s.item.title),
    name: s.item.title.slice(0, 60).trim(),
    platforms: platformsOf([s.source]).filter((p) => p !== 'youtube'),
    firstSeen: from.date,
    lastSeen: from.date,
    rising: risingOf(s),
    ...(f.sound ? { sound: f.sound } : {}),
    bpm: cut.bpm,
    pacing: cut.pacing,
    text: cut.text,
    ...(has('warm-light') ? { grade: { warmth: 0.25, contrast: 0, saturation: 0 } } : {}),
    suits: {
      kind: 'any',
      count: cut.count,
      pairs: cut.pairs ?? false,
      ordered: cut.ordered ?? false,
      mixed: cut.mixed ?? false,
      // A Christmas edit of a beach holiday is no use to anybody.
      needs: f.about.includes('christmas') ? ['christmas'] : (cut.needs ?? []),
      subjects: f.about.filter((a) => a !== 'christmas'),
      shots: has('close') ? ['close', 'detail'] : [],
      light: has('warm-light') ? ['golden', 'warm'] : [],
      vibes: has('gentle')
        ? ['chill', 'aesthetic', 'cinematic', 'story']
        : has('by-month')
          ? ['story', 'vlog', 'retro', 'natural']
          : ['energetic', 'hype', 'beatdrop', 'travel'],
    },
    evidence: [{ source: from.name, url: from.url, date: from.date }],
  })
  return parsed.success ? parsed.data : undefined
}

/**
 * The recipes to serve: those the current lists make, merged with the ones served before. The
 * same format on two platforms is one recipe with both as evidence; one that left every list
 * stays with its last date and fades out by itself (`recipeHeat`).
 */
export function mergeRecipes(before: readonly TrendRecipe[], seen: readonly Seen[]): TrendRecipe[] {
  const now = new Map<string, TrendRecipe>()
  for (const s of seen) {
    const r = recipeOf(s)
    if (!r) continue
    const other = now.get(r.id)
    now.set(r.id, other ? join(other, r, Math.max(other.rising, r.rising)) : r)
  }
  const out = new Map<string, TrendRecipe>()
  for (const old of before) {
    const cur = now.get(old.id)
    // Off the list now: it is going, but what is known about it stays true.
    out.set(
      old.id,
      cur ? join(cur, old, cur.rising) : { ...old, rising: Math.min(old.rising, -0.3) },
    )
  }
  for (const [id, r] of now) if (!out.has(id)) out.set(id, r)
  return [...out.values()]
}

const join = (a: TrendRecipe, b: TrendRecipe, rising: number): TrendRecipe => {
  const evidence = new Map(
    // Newest date per page.
    [...b.evidence, ...a.evidence]
      .toSorted((x, y) => x.date.localeCompare(y.date))
      .map((e) => [e.url, e]),
  )
  return {
    ...a,
    platforms: [...new Set([...a.platforms, ...b.platforms])],
    firstSeen: a.firstSeen < b.firstSeen ? a.firstSeen : b.firstSeen,
    lastSeen: a.lastSeen > b.lastSeen ? a.lastSeen : b.lastSeen,
    rising,
    evidence: [...evidence.values()].slice(-6),
  }
}
