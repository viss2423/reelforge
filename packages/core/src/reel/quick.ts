/**
 * Reels in which the pictures go by faster than one a second or so. One after the other each
 * would be gone before it was seen, so they overlap in time instead: a cut every fraction of a
 * second, and still each photo is there, whole and large, for about half a second or more.
 *
 *   pages  photos in rows that fill the canvas to its edges, each as wide as the canvas or half
 *          of it. They come in one after the other over the page before, then the page stands
 *   roll   one long strip of all of them; the camera steps along it and stops at some
 *   pile   whole prints that land on each other, on a colour of their own
 *
 * The rhythm is that of groups and not of a metronome: quick, quick, quick, stop. The first
 * picture and the last have the canvas to themselves, the last one the longest.
 *
 * `planQuick` decides it before the shots are cut (when each begins follows from it), `layQuick`
 * lays it over the cut reel. One layer for each photo, so a phone can keep up.
 */
import { clone } from '../ops/errors.ts'
import { LOSS } from '../ops/framing.ts'
import type { MusicGrid } from '../ops/rhythm.ts'
import { hashSeed, seededRng, type Rng } from '../ops/seed.ts'
import type { MediaClip, Us } from '../schema.ts'
import type { ConceptId } from './concept.ts'
import { canJourney, JOURNEYS, layJourney, tablesOf, type Journey } from './journeys.ts'
import { clamp, H, layOnTop, RUNS, setPoses, W, wholeFrame, type Pose } from './layers.ts'
import {
  darkOf,
  fieldOf,
  paperOf,
  filling,
  FULL,
  placed,
  windowOn,
  type Rect,
  type Shot,
  type Stage,
} from './stage.ts'
import { arrive, lostBy, lostIn, rowsOf, wholePose, type Cell } from './whole.ts'

const SEC = 1_000_000

export const QUICK_FORMS = ['pages', 'roll', 'pile'] as const
type Dense = (typeof QUICK_FORMS)[number]
export type QuickForm = Dense | Journey

const isJourney = (f: QuickForm): f is Journey => (JOURNEYS as readonly string[]).includes(f)

export interface QuickItem {
  /** Width over height. */
  aspect: number
  moving: boolean
}

export interface Scene {
  /** Its shots: `n` of them from `at` on. */
  at: number
  n: number
  kind: 'solo' | 'page' | 'roll' | 'pile'
  /** One for each shot, in the order of the shots. */
  cells: Cell[]
}

export interface QuickPlan {
  form: QuickForm
  scenes: Scene[]
  /** When each shot begins, and at last the end of the reel. */
  cuts: Us[]
  seed: number
}

/** Longer than this for each picture, and it can stand alone (concept.ts, whole.ts). */
export const QUICK_MOST: Us = 1.3 * SEC
/** From here on every picture comes in on its own beat, also those of the first page. */
const CALM: Us = 0.42 * SEC
/** What a picture should be there for. */
const SEEN_FOR: Us = 0.62 * SEC

/** What each idea runs in, the most fitting first; `chance` between those that suit. */
const FORM_FOR: Readonly<Record<ConceptId, readonly Dense[]>> = {
  chapters: ['pages', 'roll'],
  daylight: ['roll', 'pages'],
  colours: ['pile', 'pages'],
  closer: ['pages', 'pile'],
  match: ['roll', 'pages'],
  pulse: ['pages', 'roll'],
  collage: ['pile', 'roll'],
}

const suits = (form: Dense, items: readonly QuickItem[], each: Us): boolean => {
  const videos = items.filter((i) => i.moving).length
  switch (form) {
    case 'pages':
      return true
    case 'roll':
      return !videos && items.length >= 5
    case 'pile':
      return !videos && items.length >= 5 && each >= 0.33 * SEC
  }
}

/* ------------------------------------------------------------------ which pictures go together */

/** The ways to put this many on one page, as pictures per row from the top. */
const PATTERNS: readonly (readonly number[])[] = [
  [1, 1],
  [1, 2],
  [2, 1],
  [1, 1, 1],
  [2, 2],
  [1, 2, 1],
  [2, 1, 2],
  [2, 2, 1],
  [1, 2, 2],
  [2, 2, 2],
  [2, 2, 1, 1],
  [1, 1, 2, 2],
  [2, 1, 2, 2],
  [2, 2, 2, 2],
]

/** The page these pictures make, whichever of them stands where. */
const pageOf = (
  items: readonly QuickItem[],
  at: number,
  pattern: readonly number[],
): Cell[] | undefined => {
  const n = pattern.reduce((a, b) => a + b, 0)
  const of = Array.from({ length: n }, (_, i) => i)
  const aspect = (i: number): number => items[at + i]!.aspect
  const wide = of.toSorted((a, b) => aspect(b) - aspect(a))
  // In their order if that works; else the wide ones where a row has one.
  const single = pattern.flatMap((k) => Array.from({ length: k }, () => k === 1))
  const [w, t] = [[...wide], wide.toReversed()]
  const orders = [
    of,
    wide,
    wide.toReversed(),
    single.map((s) => (s ? w : w.toReversed())).length ? pickBy(single, w) : of,
    pickBy(single, t),
  ]
  for (const o of orders) {
    const cells = rowsOf(o.map(aspect), pattern)
    if (cells) return cells.map((c) => ({ ...c, i: o[c.i]! })).toSorted((a, b) => a.i - b.i)
  }
  return undefined
}
/** Singles take from the front of `from`, the others from its back. */
const pickBy = (single: readonly boolean[], from: readonly number[]): number[] => {
  const left = [...from]
  const out = single.map(() => -1)
  single.forEach((s, k) => {
    if (s) out[k] = left.shift()!
  })
  single.forEach((s, k) => {
    if (!s) out[k] = left.pop()!
  })
  return out
}

/** Splits the pictures into pages: how many go on one follows from the time there is. */
const pagesOf = (
  items: readonly QuickItem[],
  from: number,
  to: number,
  ideal: number,
  each: Us,
  rng: Rng,
): Scene[] => {
  interface Way {
    cost: number
    scenes: Scene[]
    last: string
  }
  const liking = new Map(PATTERNS.map((p) => [p.join(''), rng.next() * 0.45]))
  let best: Way[] = [{ cost: 0, scenes: [], last: '' }]
  const at = new Map<number, Way[]>([[from, best]])
  for (let i = from; i < to; i++) {
    const ways = at.get(i)
    if (!ways) continue
    const add = (n: number, w: Way): void => {
      const list = [...(at.get(i + n) ?? []), w].toSorted((a, b) => a.cost - b.cost)
      // A few that end differently are enough to choose from.
      const kept: Way[] = []
      for (const x of list)
        if (kept.length < 5 && !kept.some((k) => k.last === x.last)) kept.push(x)
      at.set(i + n, kept)
    }
    const alone: Cell = { i: 0, x: 0, y: 0, w: W, h: H }
    for (const w of ways) {
      const bare = i === from && to - from > 1 && items[i]!.aspect > 0.68
      add(1, {
        cost: (bare ? 9 : 0) + w.cost + 0.5 * Math.abs(ideal - 1) + (w.last === '1' ? 0.6 : 0.15),
        scenes: [...w.scenes, { at: i, n: 1, kind: 'solo', cells: [alone] }],
        last: '1',
      })
      for (const p of PATTERNS) {
        const n = p.reduce((a, b) => a + b, 0)
        if (i + n > to) continue
        // A video plays in its own shot, which has to be the last of the page.
        if (items.slice(i, i + n - 1).some((x) => x.moving)) continue
        const cells = pageOf(items, i, p)
        if (!cells) continue
        const id = p.join('')
        const lost = Math.max(...cells.map((c) => lostIn(items[i + c.i]!.aspect, c)))
        add(n, {
          cost:
            w.cost +
            (0.5 * Math.abs(n - ideal)) / Math.sqrt(ideal) +
            2 * lost +
            // Halves are for when there is no time for more.
            (0.5 * Math.min(1, each / (0.4 * SEC)) * p.filter((k) => k === 2).length) / p.length +
            liking.get(id)! +
            (w.last === id ? 0.5 : 0),
          scenes: [...w.scenes, { at: i, n, kind: 'page', cells }],
          last: id,
        })
      }
    }
    best = at.get(i + 1) ?? best
  }
  return (at.get(to) ?? best)[0]?.scenes ?? []
}

/** The rows of the strip: one across, or two beside each other when there is little time. */
const rollOf = (items: readonly QuickItem[], from: number, to: number, two: boolean): Scene[] => {
  const out: Scene[] = []
  let y = 0
  for (let i = from; i < to;) {
    const [a, b] = [items[i]!.aspect, items[i + 1]?.aspect]
    const pair = two && b !== undefined && i + 2 <= to
    const w = pair ? (W - 6) / 2 : W
    const h = pair ? w / Math.sqrt(a * b) : W / a
    if (pair && Math.max(lostIn(a, { w, h }), lostIn(b, { w, h })) <= LOSS) {
      out.push({
        at: i,
        n: 2,
        kind: 'roll',
        cells: [
          { i: 0, x: 0, y, w, h },
          { i: 1, x: w + 6, y, w, h },
        ],
      })
      y += h + 6
      i += 2
      continue
    }
    const high = Math.min(H, W / a)
    out.push({ at: i, n: 1, kind: 'roll', cells: [{ i: 0, x: 0, y, w: W, h: high }] })
    y += high + 6
    i += 1
  }
  return out
}

/* ------------------------------------------------------------------ when */

/**
 * Puts the borders between scenes on the music: on beats first, then on their halves and
 * quarters, as near as they come to the time each scene should have.
 */
const onMusic = (wanted: readonly Us[], grid: MusicGrid, target: Us): Us[] => {
  const all: { t: Us; cost: number }[] = []
  const gap = target / Math.max(1, wanted.length + 1)
  grid.times.forEach((t, i) => {
    const next = grid.times[i + 1] ?? t + grid.beat
    if (t > 0) all.push({ t, cost: grid.bars.has(i) ? -0.02 : 0 })
    if (gap < 1.6 * grid.beat) all.push({ t: (t + next) / 2, cost: 0.03 })
    if (gap < 0.6 * grid.beat) {
      all.push({ t: t + (next - t) / 4, cost: 0.07 }, { t: t + ((next - t) * 3) / 4, cost: 0.07 })
    }
  })
  // The best way through all of them, each later than the last.
  const least = Math.min(gap * 0.45, 0.4 * SEC)
  let ways: { t: Us; cost: number; path: Us[] }[] = [{ t: 0, cost: 0, path: [] }]
  for (const w of wanted) {
    const cand = all.filter((c) => Math.abs(c.t - w) <= Math.max(gap * 0.7, 0.3 * SEC))
    if (!cand.length) cand.push({ t: w, cost: 0.1 })
    const next = [...cand, { t: w, cost: 0.12 }].flatMap((c) => {
      const from = ways
        .filter((x) => c.t - x.t >= least && target - c.t >= least)
        .toSorted((a, b) => a.cost - b.cost)[0]
      return from
        ? [{ t: c.t, cost: from.cost + c.cost + ((c.t - w) / gap) ** 2, path: [...from.path, c.t] }]
        : []
    })
    if (!next.length) return [...wanted]
    ways = next
  }
  return ways.toSorted((a, b) => a.cost - b.cost)[0]!.path
}

/** When the pictures of one scene come in: quickly after each other, and then it stands. */
const within = (
  from: Us,
  to: Us,
  n: number,
  beat: Us,
  kind: Scene['kind'],
  calm: boolean,
): Us[] => {
  if (n === 1) return [from]
  const long = to - from
  // The last print of a pile lies on top for a little longer.
  const most =
    kind === 'pile'
      ? long / (n + 0.5)
      : kind === 'roll' || calm
        ? long / n
        : (long * 0.52) / (n - 1)
  const step = [2, 1, 0.5, 0.25, 0.125]
    .map((k) => k * beat)
    .find((u) => u <= most * 1.04 && u >= 66_000)
  return Array.from({ length: n }, (_, i) => from + i * (step ?? most))
}

/** What each idea can be told as, by one camera. */
const JOURNEY_FOR: Readonly<Record<ConceptId, readonly Journey[]>> = {
  chapters: ['table', 'tour'],
  daylight: ['pulled', 'tour'],
  colours: ['table', 'pulled'],
  closer: ['pulled', 'table'],
  match: ['tour', 'pulled'],
  pulse: ['tour', 'table'],
  collage: [],
}
/** Longer than this for each photo, and a camera only waits. */
const JOURNEY_MOST: Us = 3.1 * SEC

const journeyFor = (
  items: readonly QuickItem[],
  each: Us,
  o: { seed: number; idea?: ConceptId },
): Journey | undefined => {
  if (each > JOURNEY_MOST || items.some((i) => i.moving)) return undefined
  const may = (o.idea ? JOURNEY_FOR[o.idea] : JOURNEYS).filter((f) =>
    canJourney(f, items.length, each),
  )
  // One take in three (two of a quick reel) is told with pages or prints, or with the form the idea
  // has of its own (signatures.ts). The next take is always another one.
  const all = [...may, ...Array.from({ length: each > QUICK_MOST ? 1 : 2 }, () => undefined)]
  return all[(o.seed + hashSeed(o.idea ?? 'none')) % all.length]
}

/** One shot for each photo, some held for longer, the last one the longest; all on the music. */
const planJourney = (
  items: readonly QuickItem[],
  form: Journey,
  o: { target: Us; grid: MusicGrid; seed: number; fps: number },
): QuickPlan | undefined => {
  const n = items.length
  const rng = seededRng(hashSeed(`${o.seed}|pace`))
  const phase = rng.int(4)
  const weights = items.map((_, i): number => {
    if (i === n - 1) return 1.75
    return i === 0 ? 1.25 : (i + phase) % 4 === 0 ? 1.35 : 0.9
  })
  // A full table is looked at.
  if (form === 'table') {
    let at = 0
    for (const k of tablesOf(n)) {
      at += k
      weights[at - 1] = Math.max(weights[at - 1]!, 1.6)
    }
  }
  const sum = weights.reduce((a, b) => a + b, 0)
  let t = 0
  const wanted = weights.slice(0, -1).map((w) => (t += (w / sum) * o.target))
  const cuts = [0, ...onMusic(wanted, o.grid, o.target)].map((c) => wholeFrame(c, o.fps))
  return { form, scenes: [], cuts: [...cuts, o.target], seed: o.seed }
}

export function planQuick(
  items: readonly QuickItem[],
  o: { target: Us; grid: MusicGrid; seed: number; idea?: ConceptId; fps: number },
): QuickPlan | undefined {
  const n = items.length
  const each = o.target / n
  if (n < 4) return undefined
  const journey = journeyFor(items, each, o)
  if (journey) return planJourney(items, journey, o)
  if (each > QUICK_MOST) return undefined
  // Videos have the canvas to themselves; a reel of mostly videos is not made of pages.
  if (items.filter((i) => i.moving).length > n * 0.6) return undefined
  const rng = seededRng(hashSeed(`${o.seed}|quick`))
  const may = (o.idea ? FORM_FOR[o.idea] : QUICK_FORMS).filter((f) => suits(f, items, each))
  const form = may[(o.seed + (o.idea ? 0 : rng.int(may.length))) % may.length]!
  const alone = (i: number): Scene => ({
    at: i,
    n: 1,
    kind: 'solo',
    cells: [{ i: 0, x: 0, y: 0, w: W, h: H }],
  })
  // The last picture has the canvas to itself; pages open on a whole page, the others on one.
  const from = form === 'pages' ? 0 : 1
  const to = n - 1
  const middle = ((): Scene[] => {
    if (form === 'roll') return rollOf(items, from, to, each < 0.34 * SEC)
    if (form === 'pile') {
      const per = clamp(Math.round((2.1 * SEC) / each), 3, 6)
      const many = Math.max(1, Math.round((to - from) / per))
      return Array.from({ length: many }, (_, k): Scene => {
        const a = from + Math.round((k * (to - from)) / many)
        const b = from + Math.round(((k + 1) * (to - from)) / many)
        return { at: a, n: b - a, kind: 'pile', cells: [] }
      })
    }
    const ideal = clamp(SEEN_FOR / each, 1.7, 6)
    return pagesOf(items, from, to, ideal, each, rng)
  })()
  const scenes = [...(from ? [alone(0)] : []), ...middle, alone(to)]
  // Time for each: more for more pictures, but not as much more; the first and the last held.
  const own = (s: Scene): number =>
    s.kind === 'solo'
      ? clamp((0.36 * SEC) / each, 1, 1.7)
      : s.kind === 'roll'
        ? s.n
        : s.kind === 'pile'
          ? s.n + 0.5
          : 0.55 + 0.62 * s.n
  const held = clamp(o.target * 0.17, 0.75 * SEC, 1.7 * SEC)
  const open = from ? clamp(o.target * 0.1, 0.42 * SEC, 1.2 * SEC) : 0
  const rest = scenes.slice(from, -1)
  const units = rest.map((s, k) => {
    // On the strip the camera stops at every fourth or so.
    const stop = s.kind === 'roll' && k % 4 === 3 ? 2 : 1
    return own(s) * stop
  })
  const sum = units.reduce((a, b) => a + b, 0) || 1
  const left = o.target - held - open
  let t = open
  const wanted: Us[] = from ? [open] : []
  units.forEach((u) => {
    t += (u / sum) * left
    wanted.push(t)
  })
  const borders = [0, ...onMusic(wanted, o.grid, o.target), o.target]
  const cuts = scenes.flatMap((s, k) =>
    within(borders[k]!, borders[k + 1]!, s.n, o.grid.beat, s.kind, each > CALM),
  )
  const frames = cuts.map((c) => wholeFrame(c, o.fps))
  const frame = SEC / o.fps
  // Two in one frame would lose one of them.
  for (let i = 1; i < frames.length; i++)
    if (frames[i]! - frames[i - 1]! < frame * 1.5)
      frames[i] = wholeFrame(frames[i - 1]! + 2 * frame, o.fps)
  if (frames.at(-1)! > o.target - 0.3 * SEC) return undefined
  return { form, scenes, cuts: [...frames, o.target], seed: o.seed }
}

/* ------------------------------------------------------------------ over the reel */

/** A layer of the photo from its own cut until `to`. */
const layerFrom = (st: Stage, s: Shot, name: string, to: Us): MediaClip =>
  st.layer(s, name, s.e.start, to)

/** The clip itself in this cell, on the ground of the scene. */
const put = (c: MediaClip, s: Shot, r: Rect, ground: string): void => {
  windowOn(c, s, filling(s, r), r)
  c.backdrop = ground
}

/** The layers of a page that are up when `at` comes. */
const standing = (st: Stage, at: Us): MediaClip[] =>
  st.p.tracks.flatMap((t) =>
    t.kind === 'overlay'
      ? t.clips.filter(
          (c): c is MediaClip =>
            c.type === 'image' &&
            !!c.name?.endsWith(RUNS.page) &&
            Math.abs(c.start + c.duration - at) < 1000,
        )
      : [],
  )

/** One picture with the canvas to itself: whole, and it settles. */
const solo = (st: Stage, s: Shot, last: boolean, ground: string): void => {
  if (s.moving) return
  const c = s.clip
  c.motionOrigin = clone(st.run.origin)
  const all = wholePose(s)
  const fills = lostBy(s) <= LOSS
  const long = c.duration
  const land = Math.min(220_000, Math.round(long * 0.4))
  if (!fills) {
    c.backdrop = ground
    // On top of the page before it, like one more print: no bare canvas around it.
    const under = standing(st, s.e.start)
    if (under.length) {
      for (const u of under) u.duration = s.e.end - u.start
      const own = layerFrom(st, s, RUNS.page, s.e.end)
      own.border = { width: 14, color: '#FBFAF6' }
      const there = { ...all, s: all.s * 0.95 }
      setPoses(own, [
        { t: 0, pose: { ...there, s: there.s * 1.3 } },
        { t: land, pose: there, easing: 'easeOut' },
        { t: long, pose: { ...there, s: there.s * 1.03 } },
      ])
      layOnTop(st.p, own)
      setPoses(c, [{ t: 0, pose: all }])
      return
    }
  }
  if (last && long >= 0.85 * SEC) {
    // The end: close, and with the music out to all of it.
    const at = wholeFrame(long * 0.26, st.fps)
    const near = filling(s, FULL, fills ? 1.2 : 1.06)
    setPoses(c, [
      { t: 0, pose: near },
      { t: at, pose: near },
      { t: at + Math.min(330_000, long * 0.25), pose: all, easing: 'easeOut' },
      { t: long, pose: { ...all, s: all.s * 1.02 } },
    ])
    return
  }
  setPoses(c, [
    { t: 0, pose: { ...all, s: all.s * (fills ? 1.1 : 1.05) } },
    { t: long, pose: all, easing: 'easeOut' },
  ])
}

const holds = (r: Rect, x: number, y: number): boolean =>
  x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h
/** Which cell is the last to cover a part of this one. */
const coveredBy = (r: Rect, cells: readonly Cell[]): number => {
  let last = 0
  for (let i = 0; i < 5; i++)
    for (let k = 0; k < 7; k++) {
      const [x, y] = [r.x + (r.w * (i + 0.5)) / 5, r.y + (r.h * (k + 0.5)) / 7]
      last = Math.max(
        last,
        cells.findIndex((c) => holds(c, x, y)),
      )
    }
  return last
}

/** The pictures of a page, over those of the page before. */
const page = (
  st: Stage,
  scene: Scene,
  hard: boolean,
  k: number,
  first: boolean,
  opens: boolean,
): void => {
  const shots = scene.cells.map((_, i) => st.shots[scene.at + i]!)
  const end = shots.at(-1)!.e.end
  const ground = darkOf(shots[0]!)
  // The page before stays until the new pictures lie over it: no bare canvas in between.
  if (shots.every((s) => !s.moving))
    for (const c of standing(st, shots[0]!.e.start)) {
      const at = cellOf.get(c) ?? FULL
      const by = shots[coveredBy(at, scene.cells)]!
      c.duration = Math.min(end, wholeFrame(by.e.start + 200_000, st.fps)) - c.start
    }
  scene.cells.forEach((cell, i) => {
    const s = shots[i]!
    put(s.clip, s, cell, ground)
    s.clip.motionOrigin = clone(st.run.origin)
    if (s.moving) return
    // The reel opens on a whole page; its pictures close up to each other.
    const c = first ? st.layer(s, RUNS.page, 0, end) : layerFrom(st, s, RUNS.page, end)
    if (opens && !i) {
      // Close on the first one; it lies under the others until the last of them is there.
      const at = shots.at(-1)!.e.start + 170_000
      setPoses(c, [
        { t: 0, pose: filling(s, FULL, 1) },
        { t: at, pose: filling(s, FULL, 1.05) },
        { t: at + 240_000, pose: filling(s, cell), easing: 'easeOut' },
      ])
      cellOf.set(c, FULL)
      layOnTop(st.p, c)
      return
    }
    windowOn(c, s, filling(s, cell), cell)
    cellOf.set(c, cell)
    const wide = cell.w > W * 0.75
    // In from the side it is nearer to; a hard edit just cuts.
    if (!hard || first)
      arrive(
        c,
        wide ? ((i + k) % 2 ? 'left' : 'right') : cell.x > W / 3 ? 'right' : 'left',
        first ? 0.22 : 1,
      )
    if (!first) arriveLike(s.clip, c)
    layOnTop(st.p, c)
  })
}
const cellOf = new WeakMap<MediaClip, Rect>()

/** The shot under a layer moves with it. */
const arriveLike = (under: MediaClip, over: MediaClip): void => {
  for (const k of ['x', 'y', 'scale'] as const) {
    under.transform[k].value = over.transform[k].value
    under.transform[k].keyframes = clone(over.transform[k].keyframes).filter(
      (f) => f.t <= under.duration,
    )
  }
}

/** Where the camera is over the strip while a row has its turn: the row in the middle. */
const roll = (st: Stage, rows: readonly Scene[], ground: string): void => {
  const starts = rows.map((r) => st.shots[r.at]!.e.start)
  const end = st.shots[rows.at(-1)!.at + rows.at(-1)!.n - 1]!.e.end
  const middle = (r: Scene): number => r.cells[0]!.y + r.cells[0]!.h / 2
  const cam = rows.map(middle)
  const land = (k: number): Us =>
    Math.min(240_000, Math.round(((starts[k + 1] ?? end) - starts[k]!) * 0.55))
  rows.forEach((row, k) => {
    for (const [i, cell] of row.cells.entries()) {
      const s = st.shots[row.at + i]!
      const seenAt = (m: number): boolean => {
        const y = middle(row) - cam[m]! + H / 2
        return y + cell.h / 2 > 0 && y - cell.h / 2 < H
      }
      let a = k
      let b = k
      while (a > 0 && seenAt(a - 1)) a--
      while (b < rows.length - 1 && seenAt(b + 1)) b++
      // It is there from the first step on which any of it shows until the last has gone by.
      const from = starts[a]!
      const gone = b + 1 < rows.length ? starts[b + 1]! + land(b + 1) : end
      const c = st.layer(s, RUNS.roll, from, Math.min(end, wholeFrame(gone, st.fps)))
      const at = (m: number): Pose => {
        const p = placed(cell)
        return { ...p, y: p.y - cam[m]! + H / 2 }
      }
      windowOn(c, s, filling(s, cell), cell)
      const poses: { t: Us; pose: Pose; easing?: 'easeOut' | 'linear' }[] = []
      const begin = Math.max(0, a - 1)
      poses.push({ t: 0, pose: at(begin) })
      for (let m = a; m < rows.length && starts[m]! < c.start + c.duration; m++) {
        if (m > a) poses.push({ t: starts[m]! - from, pose: at(m - 1) })
        poses.push({ t: starts[m]! - from + land(m), pose: at(m), easing: 'easeOut' })
      }
      setPoses(c, poses)
      st.lay([c], s)
      // The shot itself is what its layer shows.
      s.clip.motionOrigin = clone(st.run.origin)
      put(s.clip, s, cell, ground)
      const own = poses
        .map((q) => ({ ...q, t: q.t + from - s.e.start }))
        .filter((q) => q.t >= 0 && q.t <= s.clip.duration)
      const first = i ? at(k) : at(Math.max(0, k - 1))
      setPoses(s.clip, own.length && own[0]!.t === 0 ? own : [{ t: 0, pose: first }, ...own])
    }
  })
}

/**
 * Where the prints of a pile come to lie (middle, share of the canvas) and how they are turned:
 * high and low by turns, so each stays in view while the next one lands.
 */
const SPOTS = [
  { x: 0.42, y: 0.31, turn: -2 },
  { x: 0.58, y: 0.69, turn: 2.5 },
  { x: 0.55, y: 0.34, turn: 3 },
  { x: 0.45, y: 0.65, turn: -3 },
  { x: 0.47, y: 0.29, turn: -1.5 },
  { x: 0.54, y: 0.71, turn: 1.5 },
] as const

const pile = (st: Stage, scene: Scene, ground: string, k: number): void => {
  const shots = Array.from({ length: scene.n }, (_, i) => st.shots[scene.at + i]!)
  const end = shots.at(-1)!.e.end
  const light = ground === '#FAFAF8'
  shots.forEach((s, i) => {
    const spot = SPOTS[(i + 2 * (k % 2)) % SPOTS.length]!
    const a = s.w / s.h
    // A tall one is as high as leaves most of the one before it in view.
    const w = a > 1.05 ? 940 : a > 0.9 ? 840 : Math.max(620, 1060 * a)
    const h = w / a
    const x = clamp(W * (a > 0.9 ? 0.5 + (spot.x - 0.5) / 3 : spot.x), w / 2 + 24, W - w / 2 - 24)
    const r = {
      x: x - w / 2,
      y: clamp(H * spot.y, h / 2 + 60, H - h / 2 - 60) - h / 2,
      w,
      h,
    }
    const turn = spot.turn * (k % 2 ? -1 : 1)
    const c = layerFrom(st, s, RUNS.print, end)
    windowOn(c, s, filling(s, r), r)
    c.transform.rotation.value = turn
    c.border = { width: light ? 10 : 16, color: light ? '#E7E3DA' : '#FBFAF6' }
    const there = placed(r)
    setPoses(c, [
      { t: 0, pose: { ...there, s: there.s * 1.32 } },
      { t: Math.min(170_000, Math.round(s.clip.duration * 0.6)), pose: there, easing: 'easeOut' },
    ])
    layOnTop(st.p, c)
    put(s.clip, s, r, ground)
    s.clip.transform.rotation.value = turn
    s.clip.motionOrigin = clone(st.run.origin)
  })
}

export function layQuick(st: Stage, plan: QuickPlan, hard: boolean): void {
  const { scenes, form } = plan
  if (isJourney(form)) {
    const one = paperOf(st)
    layJourney(st, form, {
      hard,
      seed: plan.seed,
      ground: plan.seed % 2 ? darkOf : () => one,
      grounds: [one, darkOf(st.shots[0]!), fieldOf(st.shots.at(-1)!)],
    })
    return
  }
  const rows = scenes.filter((s) => s.kind === 'roll')
  const dark = darkOf(st.shots[0]!)
  const calm = plan.cuts.at(-1)! / st.shots.length > CALM
  let piles = 0
  let pages = 0
  scenes.forEach((s, k) => {
    const first = st.shots[s.at]!
    if (s.kind === 'solo') solo(st, first, k === scenes.length - 1, darkOf(first))
    if (s.kind === 'page') page(st, s, hard, pages++, !k && !calm, !k && calm)
    if (s.kind === 'pile') {
      const ground = [fieldOf(first), dark, '#FAFAF8'][(piles + (plan.seed % 3)) % 3]!
      pile(st, s, ground, piles++)
    }
    for (let i = 0; i < s.n; i++) st.touched.add(st.shots[s.at + i]!.clip.id)
  })
  if (rows.length) roll(st, rows, dark)
}
