/**
 * Reels in which the pictures go by faster than one a second or so. One after the other each
 * would be gone before it was seen, so they overlap in time instead: a cut every fraction of a
 * second, and still each photo is there, whole and large, for about half a second or more.
 *
 *   pages  photos in rows that fill the canvas to its edges, each as wide as the canvas or half
 *          of it. They come in one after the other over the page before, then the page stands
 *   roll   one long strip of all of them; the camera steps along it and stops at some
 *   pile   whole prints that land on each other, on a colour of their own
 *   held   one photo has the canvas while others land on it, quick, quick, quick; the last of them
 *          takes the canvas on the beat and is what the next ones land on
 *   split  the canvas is two halves that change by turns; then they slide apart, and what stood
 *          behind them has it all
 *   relay  each one slides in whole over the one before, which has the canvas behind it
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
import type { MediaClip, Project, Us } from '../schema.ts'
import type { ConceptId } from './concept.ts'
import { clamp, H, layOnTop, poseAt, RUNS, setPoses, W, wholeFrame, type Pose } from './layers.ts'
import {
  darkOf,
  fieldOf,
  filling,
  FULL,
  placed,
  windowOn,
  type Rect,
  type Shot,
  type Stage,
} from './stage.ts'
import {
  arrive,
  growFull,
  isShort,
  lostBy,
  lostIn,
  rowsOf,
  showAlone,
  sweepOver,
  sweeps,
  wholePose,
  type Cell,
} from './whole.ts'

const SEC = 1_000_000

export const QUICK_FORMS = ['pages', 'roll', 'pile', 'held', 'split', 'relay'] as const
export type QuickForm = (typeof QUICK_FORMS)[number]

export interface QuickItem {
  /** Width over height. */
  aspect: number
  moving: boolean
}

export interface Scene {
  /** Its shots: `n` of them from `at` on. */
  at: number
  n: number
  kind: 'solo' | 'page' | 'roll' | 'pile' | 'held' | 'split' | 'relay'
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
/** A video that is there for less than this is a flicker. */
const FILM: Us = 0.5 * SEC
/** What each idea runs in; one take after the other uses the next that suits. */
const FORM_FOR: Readonly<Record<ConceptId, readonly QuickForm[]>> = {
  chapters: ['roll', 'split', 'relay', 'pages'],
  daylight: ['relay', 'split', 'roll'],
  colours: ['pile'],
  closer: ['held', 'split'],
  match: ['relay', 'split', 'held'],
  pulse: ['split', 'held', 'pages'],
  collage: ['pile', 'held'],
}

/** From the one with the least to draw at once. */
const LIGHT: readonly QuickForm[] = ['pile', 'split', 'held', 'relay', 'roll', 'pages']

const suits = (form: QuickForm, items: readonly QuickItem[], each: Us): boolean => {
  const videos = items.filter((i) => i.moving).length
  switch (form) {
    case 'pages':
      // A page is complete, stands, and one of its pictures takes the canvas: that needs time.
      return each >= 0.45 * SEC
    case 'roll':
      // Two beside each other would be a wall of small ones, and all of them to draw at once.
      return !videos && items.length >= 5 && each >= 0.34 * SEC
    case 'pile':
      return items.length >= 5
    case 'held':
      return items.length - videos >= 6 && each >= 0.22 * SEC
    case 'split':
      // A half is as wide as a landscape photo needs it; an upright one would lose its ends.
      return (
        items.length - videos >= 6 &&
        each >= 0.22 * SEC &&
        items.every((i) => i.moving || i.aspect >= 1.2)
      )
    case 'relay':
      // One at a time on a close-up of another: with less time that is only confusion.
      return each >= 0.6 * SEC
  }
}

/* ------------------------------------------------------------------ which pictures go together */

/** The ways to put this many on one page, as pictures per row from the top. No more than three: a
 * phone draws each of them. */
const PATTERNS: readonly (readonly number[])[] = [
  [1, 1],
  [1, 2],
  [2, 1],
  [1, 1, 1],
]

/** The page these pictures make, whichever of them stands where. */
export const pageOf = (
  items: readonly Pick<QuickItem, 'aspect'>[],
  at: number,
  pattern: readonly number[],
  most = LOSS,
  high = H,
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
    const cells = rowsOf(o.map(aspect), pattern, most, high)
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
      // A video has the canvas to itself (the frame follows who is in it) while there is time.
      const film = items[i]!.moving ? -0.5 * Math.min(1, each / (0.4 * SEC)) : 0
      add(1, {
        cost:
          (bare ? 9 : 0) +
          film +
          w.cost +
          0.5 * Math.abs(ideal - 1) +
          (w.last === '1' ? 0.6 : 0.15),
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

/** The strip: every photo as wide as the canvas, one below the other. */
const rollOf = (items: readonly QuickItem[], from: number, to: number): Scene[] => {
  let y = 0
  return items.slice(from, to).map(({ aspect }, k) => {
    const h = Math.min(H, W / aspect)
    const cell = { i: 0, x: 0, y, w: W, h }
    y += h + 6
    return { at: from + k, n: 1, kind: 'roll', cells: [cell] }
  })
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
  film: boolean,
): Us[] => {
  if (n === 1) return [from]
  const long = to - from
  if (kind === 'held' || kind === 'split') {
    // Quick ones on parts of a beat, and a stop on the last.
    const unit = [1, 0.5, 0.25]
      .map((k) => k * beat)
      .find((u) => u >= 85_000 && Math.floor(long / (n + 0.9) / u) * u >= 130_000)
    if (!unit) {
      // Too many for one step each: long and short ones, still on parts of a beat.
      const even = long / (n + 1.4)
      const part = [0.5, 0.25].map((k) => k * beat).find((u) => u >= 85_000 && even >= 1.45 * u)
      return Array.from(
        { length: n },
        (_, i) => from + (part ? Math.round((i * even) / part) * part : i * even),
      )
    }
    const step = Math.floor(long / (n + 0.9) / unit) * unit
    // What is over after a stop of two goes to the ones before it, the later first.
    const more = Math.max(0, Math.floor((long - (n + 1.4) * step) / unit))
    const some = Math.min(n - 1, more)
    return Array.from(
      { length: n },
      (_, i) => from + i * step + Math.max(0, i - (n - 1 - some)) * unit,
    )
  }
  if (kind === 'pile' || kind === 'relay') {
    // Prints land on beats, or on parts of one, and what is over goes to the later ones: quick
    // ones first, then longer looks, and none that eats the time of the others.
    const unit = [2, 1, 0.5, 0.25]
      .map((k) => k * beat)
      .find((u) => long / u >= n * 0.98 && u >= 155_000)
    const units = unit ? Math.max(n, Math.floor(long / unit + 0.02)) : n
    // The last one has no time after its own, while the others are still there under the next.
    const tail = kind === 'relay' ? 0 : 0.45
    if (!unit) return Array.from({ length: n }, (_, i) => from + (i * long) / (n + tail))
    if (kind === 'pile' && units === n && long - (n - 1) * unit < 0.27 * SEC) {
      const last = Math.max((n - 1.4) * unit, long - 0.27 * SEC)
      return Array.from({ length: n }, (_, i) => from + (i < n - 1 ? i * unit : last))
    }
    const [each, over] = [Math.floor(units / n), units % n]
    return Array.from(
      { length: n },
      (_, i) => from + (i * each + Math.max(0, i - (n - over))) * unit,
    )
  }
  const most =
    kind === 'roll' || calm
      ? long / n
      : // A video comes in last and nothing of it is there before.
        Math.min(long * 0.42, film ? Math.max(0.3 * long, long - FILM) : long) / (n - 1)
  const step = [2, 1, 0.5, 0.25, 0.125]
    .map((k) => k * beat)
    .find((u) => u <= most * 1.04 && u >= 66_000)
  return Array.from({ length: n }, (_, i) => from + i * (step ?? most))
}

export function planQuick(
  items: readonly QuickItem[],
  o: { target: Us; grid: MusicGrid; seed: number; idea?: ConceptId; fps: number },
): QuickPlan | undefined {
  const n = items.length
  const each = o.target / n
  if (n < 4 || each > QUICK_MOST) return undefined
  // Videos have the canvas to themselves; a reel of mostly videos is not made of pages.
  if (items.filter((i) => i.moving).length > n * 0.6) return undefined
  const rng = seededRng(hashSeed(`${o.seed}|quick`))
  const fit = QUICK_FORMS.filter((f) => suits(f, items, each))
  const liked = o.idea ? FORM_FOR[o.idea].filter((f) => fit.includes(f)) : fit
  // An idea that has fewer forms left for so many pictures takes others besides, so that the next
  // take is another reel; colours are told on colours.
  const more =
    o.idea === 'colours' ? [] : LIGHT.filter((f) => fit.includes(f) && !liked.includes(f))
  const all = [...liked, ...more.slice(0, Math.max(0, 3 - liked.length))]
  const may = all.length ? all : fit.length ? fit : (['pages'] as const)
  // Two takes with one idea still run in different forms.
  const form = may[(hashSeed(o.idea ?? 'quick') + o.seed) % may.length]!
  const alone = (i: number): Scene => ({
    at: i,
    n: 1,
    kind: 'solo',
    cells: [{ i: 0, x: 0, y: 0, w: W, h: H }],
  })
  // The last picture has the canvas to itself; pages open on a whole page, the others on one.
  const from = form === 'pages' ? 0 : 1
  const to = n - 1
  // The first one is part of the strip or the pile, and has the canvas until that begins.
  const strip = form === 'roll' ? rollOf(items, 0, to) : []
  const head: Scene =
    strip[0] ??
    ((form === 'pile' || form === 'held' || form === 'split') &&
    !items[0]!.moving &&
    !items[1]!.moving
      ? { at: 0, n: 1, kind: form, cells: [] }
      : alone(0))
  const middle = ((): Scene[] => {
    if (form === 'roll') return strip.slice(1)
    if (form === 'pile' || form === 'held' || form === 'split' || form === 'relay') {
      const per =
        form === 'held' || form === 'split'
          ? clamp(Math.round((1.7 * SEC) / each), 3, 6)
          : clamp(Math.round((2.1 * SEC) / each), form === 'relay' ? 2 : 3, 6)
      const out: Scene[] = []
      // A video has the canvas to itself; between them the prints go in groups.
      for (let a = from; a < to;) {
        if (items[a]!.moving) {
          out.push(alone(a++))
          continue
        }
        let b = a
        while (b < to && !items[b]!.moving) b++
        // One print by itself would lie on bare ground; on a video it is fine.
        if (
          form === 'pile' &&
          b - a === 1 &&
          !items[a - 1]?.moving &&
          !(a === from && head.kind === 'pile')
        ) {
          out.push(alone(a++))
          continue
        }
        const many = Math.max(1, Math.round((b - a) / per))
        for (let k = 0; k < many; k++) {
          const at = a + Math.round((k * (b - a)) / many)
          const n = a + Math.round(((k + 1) * (b - a)) / many) - at
          out.push({ at, n, kind: form, cells: [] })
        }
        a = b
      }
      return out
    }
    const ideal = clamp((1.8 * SEC) / each, 1.7, 4)
    const out: Scene[] = []
    // A video is not one row of a page: it has the canvas for a moment.
    for (let a = from; a < to;) {
      let b = a
      while (b < to && !items[b]!.moving) b++
      if (b - a > 1) out.push(...pagesOf(items, a, b, ideal, each, rng))
      else if (b > a) out.push(alone(a))
      if (b < to) out.push(alone(b))
      a = b + 1
    }
    return out
  })()
  const scenes = [...(from ? [head] : []), ...middle, alone(to)]
  // Time for each: more for more pictures, but not as much more; the first and the last held.
  const own = (s: Scene): number =>
    s.kind === 'solo'
      ? clamp((0.36 * SEC) / each, 1, 1.7)
      : s.kind === 'roll'
        ? s.n
        : s.kind === 'held' || s.kind === 'split'
          ? s.n + 1.6
          : s.kind === 'pile'
            ? // The last one before a video has no time after its own.
              s.n + 0.8
            : 0.55 + 0.62 * s.n
  // It comes in, and with a beat it takes the canvas; with many of them in a few seconds it does
  // not eat the time of the others.
  const held = clamp(
    o.target * 0.23,
    Math.min(1.5 * SEC, Math.max(o.target * (n > 16 ? 0.19 : 0.215), each * 2.2)),
    2.4 * SEC,
  )
  const open = from ? clamp(o.target * 0.1, 0.42 * SEC, 1.2 * SEC) : 0
  const rest = scenes.slice(from, -1)
  const units = rest.map((s, k) => {
    // On the strip the camera stops at every fourth or so.
    const stop = s.kind === 'roll' && k % 4 === 3 ? 2 : 1
    // A video has had its time already.
    return own(s) * stop * (s.n === 1 && items[s.at]!.moving ? 0.4 : 1)
  })
  const sum = units.reduce((a, b) => a + b, 0) || 1
  const left = o.target - held - open
  let t = open
  const wanted: Us[] = from ? [open] : []
  // Videos first get what they need to be seen, all share the rest.
  const need = rest.map((s, k) => {
    if (!items[s.at + s.n - 1]!.moving) return 0
    // It goes on under the prints that land on it.
    return (
      (['pile', 'held', 'split', 'relay'].includes(rest[k + 1]?.kind ?? '') ? 0.7 * FILM : FILM) +
      0.1 * SEC * (s.n - 1)
    )
  })
  const taken = need.reduce((a, b) => a + b, 0)
  // But never at the cost of a photo that is only a flash.
  const stills = rest.reduce((a, s) => a + s.n, 0) - need.filter(Boolean).length
  const share = clamp(Math.min(0.45 * left, left - stills * 0.21 * SEC) / (taken || 1), 0.4, 1)
  units.forEach((u, k) => {
    t += need[k]! * share + (u / sum) * (left - taken * share)
    wanted.push(t)
  })
  const borders = [0, ...onMusic(wanted, o.grid, o.target), o.target]
  const cuts = scenes.flatMap((s, k) =>
    within(
      borders[k]!,
      borders[k + 1]!,
      s.n,
      o.grid.beat,
      s.kind,
      each > CALM,
      items[s.at + s.n - 1]!.moving,
    ),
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

/**
 * A photo that lies on the canvas takes all of it, in the layer it is in: nothing more to draw. One
 * that is not all of its picture there needs a second layer.
 */
const takeAll = (
  st: Stage,
  s: Shot,
  c: MediaClip,
  there: Pose,
  go: Us,
  end: Us,
  name: string,
): MediaClip => {
  if (Object.values(c.crop).some((x) => x > 0.004)) {
    const own = growFull(st.p, s, there, go, end, st.run, name)
    // Until that is the whole canvas.
    c.duration = Math.min(c.duration, go + 300_000 - c.start)
    return own
  }
  const at = go - c.start
  const stood = poseAt(c, at)
  // A clip that is fitted is measured by the size at which all of it shows.
  const unit = c.fit === 'contain' ? Math.min(W / s.w, H / s.h) : 1
  const full = (zoom: number): Pose => {
    const p = filling(s, FULL, zoom)
    return { ...p, s: p.s / unit }
  }
  const turn = c.transform.rotation
  const takes = Math.min(280_000, wholeFrame((end - go) * 0.45, st.fps))
  const keys = c.transform.x.keyframes.filter((k) => k.t < at)
  const before = keys.length
    ? keys.map((k) => ({ t: k.t, pose: poseAt(c, k.t), easing: k.easing }))
    : [{ t: 0, pose: poseAt(c, 0) }]
  c.duration = end - c.start
  setPoses(c, [
    ...before,
    { t: at, pose: stood },
    { t: at + takes, pose: full(1), easing: 'easeOut' },
    { t: c.duration, pose: full(1.05) },
  ])
  if (turn.value)
    turn.keyframes = [
      { t: 0, value: turn.value, easing: 'linear' },
      { t: at, value: turn.value, easing: 'linear' },
      { t: at + takes, value: 0, easing: 'easeOut' },
    ]
  return c
}

/** Layers that have taken the whole canvas and have nothing on them any more. */
const whole = new WeakSet<MediaClip>()

/** The layers of a page or a pile that are up when `at` comes. */
const standing = (st: Stage, at: Us): MediaClip[] => {
  const all = st.p.tracks.flatMap((t) =>
    t.kind === 'overlay'
      ? t.clips.filter(
          (c): c is MediaClip =>
            c.type === 'image' &&
            [RUNS.page, RUNS.print].some((n) => c.name?.endsWith(n)) &&
            Math.abs(c.start + c.duration - at) < 1000,
        )
      : [],
  )
  // One that has the canvas hides the rest: they need not go on.
  const full = all.find((c) => whole.has(c))
  return full ? [full] : all
}

/** The last word: on the beat the last picture takes the whole canvas from where it stands. */
const endOn = (
  st: Stage,
  s: Shot,
  there: Pose,
  own: MediaClip | undefined,
  behind: readonly MediaClip[],
): void => {
  const { start, end } = s.e
  const go = beatFrom(st, start + clamp((end - start) * 0.26, 0.4 * SEC, 0.6 * SEC))
  if (end - go < 0.35 * SEC) return
  if (own) takeAll(st, s, own, there, go, end, RUNS.page)
  else growFull(st.p, s, there, go, end, st.run, RUNS.page)
  for (const c of behind) c.duration = Math.min(end, go + 300_000) - c.start
}

/** One picture with the canvas to itself: whole, and it settles. */
const solo = (st: Stage, s: Shot, last: boolean, ground: string, onPage = true): void => {
  if (s.moving) return
  const c = s.clip
  c.motionOrigin = clone(st.run.origin)
  const fills = lostBy(s) <= LOSS
  // Where next to nothing is lost by it, it fills the canvas: no bars for a few pixels.
  const all = fills ? { x: W / 2, y: H / 2, s: 1 } : wholePose(s)
  const long = c.duration
  const land = Math.min(140_000, Math.round(long * 0.4))
  if (!fills) {
    c.backdrop = ground
    // On top of the page before it, like one more print: no bare canvas around it.
    const under = onPage ? standing(st, s.e.start) : []
    if (under.length) {
      for (const u of under) u.duration = s.e.end - u.start
      const own = layerFrom(st, s, RUNS.page, s.e.end)
      own.border = { width: 14, color: '#FBFAF6' }
      // A video of that page is gone with its cut: the print lies where it was, edge to edge.
      const left = under.map((u) => cellOf.get(u) ?? FULL)
      const top = Math.min(...left.map((r) => r.y))
      const foot = H - Math.max(...left.map((r) => r.y + r.h))
      const high = s.h * all.s
      const bare = Math.max(top, foot) > 40
      const there = bare
        ? { ...all, y: top > foot ? high / 2 : H - high / 2 }
        : { ...all, s: all.s * 0.95 }
      setPoses(own, [
        { t: 0, pose: { ...there, s: there.s * 1.3 } },
        { t: land, pose: there, easing: 'easeOut' },
        { t: long, pose: { ...there, s: there.s * 1.03 } },
      ])
      layOnTop(st.p, own)
      setPoses(c, [{ t: 0, pose: all }])
      if (last) endOn(st, s, { ...there, s: there.s * 1.02 }, own, under)
      return
    }
    if (isShort(s) && !last) {
      showAlone(st.p, s, long >= 1.3 * SEC ? 'open' : 'beside', st.run, s.e.index)
      return
    }
    if (sweeps(s)) {
      // Upright: all of the canvas, and the camera goes over it; at the end it comes closer.
      setPoses(c, sweepOver(s, 0, long, last ? [1, 1.05] : [1, 1]))
      return
    }
    // What it is of needs all of its width, or it is a wide one that ends the reel: the photo
    // before it is still there behind it.
    const before = st.under(s, s.e.start, s.e.end, RUNS.under)
    if (before) {
      layOnTop(st.p, before)
      const own = layerFrom(st, s, RUNS.page, s.e.end)
      own.border = { width: 14, color: '#FBFAF6' }
      setPoses(own, [
        { t: 0, pose: { ...all, s: all.s * 1.3 } },
        { t: land, pose: all, easing: 'easeOut' },
        { t: long, pose: { ...all, s: all.s * 1.03 } },
      ])
      layOnTop(st.p, own)
      setPoses(c, [{ t: 0, pose: all }])
      if (last) endOn(st, s, all, own, [before])
      return
    }
    if (isShort(s)) {
      showAlone(st.p, s, 'beside', st.run, s.e.index)
      endOn(st, s, poseAt(c, 0), undefined, [])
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
  // The page before stays until the new pictures lie over it: no bare canvas in between. A video
  // plays below all layers, so there it cannot.
  const below = shots.every((s) => !s.moving) ? standing(st, shots[0]!.e.start) : []
  // On nothing at all the first picture has the canvas until the others have come in.
  const alone = opens || (!first && !below.length)
  for (const c of below) {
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
    if (alone && !i) {
      // Close on the first one; it lies under the others until the last of them is there.
      const last = shots.at(-1)!
      if (last.moving) {
        // The video plays below all layers: from its cut on the first one keeps to its own place.
        c.duration = last.e.start - c.start
        setPoses(c, [
          { t: 0, pose: filling(s, FULL, 1) },
          { t: c.duration, pose: filling(s, FULL, 1.05) },
        ])
        layOnTop(st.p, c)
        const rest = st.layer(s, RUNS.page, last.e.start, end)
        windowOn(rest, s, filling(s, cell), cell)
        cellOf.set(rest, cell)
        layOnTop(st.p, rest)
        return
      }
      // With little time left it is all there as soon as the last one lands.
      const quick = end - last.e.start < 0.75 * SEC
      const at = last.e.start + (quick ? 30_000 : 170_000) - c.start
      setPoses(c, [
        { t: 0, pose: filling(s, FULL, 1) },
        { t: at, pose: filling(s, FULL, 1.05) },
        { t: at + (quick ? 170_000 : 240_000), pose: filling(s, cell), easing: 'easeOut' },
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
  playPage(st, scene, shots, end)
}
const cellOf = new WeakMap<MediaClip, Rect>()

/** A page is left alone for this long once the last picture is in, so that each is seen. */
const STAND: Us = 0.32 * SEC
/** The first beat, or half of one, from `at` on. */
const beatFrom = (st: Stage, at: Us): Us => {
  const { beats, beat } = st.run
  const all = beats.flatMap((b) => [b, b + beat / 2])
  return st.frame(all.find((b) => b >= at - 20_000) ?? at)
}

/** Which picture of a page is worth the canvas: a good one, that has a row to itself. */
const starOf = (shots: readonly Shot[], cells: readonly Cell[]): number => {
  const worth = (i: number): number =>
    shots[i]!.moving
      ? -1
      : (shots[i]!.read?.quality ?? 0.5) +
        (cells[i]!.w > W * 0.75 ? 0.4 : 0) +
        // Not the one that came in last or is there longest already.
        (i > 0 && i < shots.length - 1 ? 0.1 : 0)
  return shots.reduce((best, _, i) => (worth(i) > worth(best) ? i : best), 0)
}

/** A picture grows out of its place on the page until it is all there is. */
const growOut = (st: Stage, s: Shot, cell: Rect, from: Us, end: Us): void => {
  const c = st.layer(s, RUNS.page, from, end)
  const takes = Math.min(260_000, st.frame((end - from) * 0.45))
  setPoses(c, [
    { t: 0, pose: filling(s, cell) },
    { t: takes, pose: filling(s, FULL), easing: 'easeOut' },
    { t: end - from, pose: filling(s, FULL, 1.05) },
  ])
  cellOf.set(c, FULL)
  layOnTop(st.p, c)
}

/**
 * A page that is complete does not just stand there. On the beat one picture takes the whole
 * canvas, and what it covers is not drawn any more.
 */
const playPage = (st: Stage, scene: Scene, shots: readonly Shot[], end: Us): void => {
  const last = shots.at(-1)!
  const go = beatFrom(st, last.e.start + 0.2 * SEC + STAND)
  if (last.moving || end - go < 0.36 * SEC) return
  const mine = st.p.tracks.flatMap((t) =>
    t.kind === 'overlay'
      ? t.clips.filter(
          (c): c is MediaClip =>
            c.type === 'image' &&
            !!c.name?.endsWith(RUNS.page) &&
            c.start < go &&
            c.start + c.duration === end,
        )
      : [],
  )
  const i = starOf(shots, scene.cells)
  // With time left the ones after it follow, close, every other beat.
  const step = Math.max(2 * st.run.beat, 0.8 * SEC)
  const more = clamp(Math.floor((end - go) / step - 0.4), 0, Math.min(2, shots.length - 1))
  growOut(st, shots[i]!, scene.cells[i]!, go, more ? st.frame(go + step) : end)
  for (let m = 1; m <= more; m++) {
    const s = shots[(i + m) % shots.length]!
    const from = st.frame(go + m * step)
    const to = m === more ? end : st.frame(go + (m + 1) * step)
    const c = st.layer(s, RUNS.page, from, to)
    setPoses(c, [
      { t: 0, pose: filling(s, FULL, 1.16) },
      { t: to - from, pose: filling(s, FULL, 1.04) },
    ])
    cellOf.set(c, FULL)
    layOnTop(st.p, c)
  }
  // Out of sight behind it.
  for (const c of mine) c.duration = Math.min(end, go + 300_000) - c.start
}

/** The shot under a layer moves with it. */
const arriveLike = (under: MediaClip, over: MediaClip): void => {
  for (const k of ['x', 'y', 'scale'] as const) {
    under.transform[k].value = over.transform[k].value
    under.transform[k].keyframes = clone(over.transform[k].keyframes).filter(
      (f) => f.t <= under.duration,
    )
  }
}

/**
 * Where the camera is over the strip while a row has its turn. The first photo has the canvas and
 * becomes the top of the strip; where the camera stops for longer the photo there takes it again.
 */
const roll = (st: Stage, rows: readonly Scene[], ground: string): void => {
  const starts = rows.map((r) => st.shots[r.at]!.e.start)
  const end = st.shots[rows.at(-1)!.at + rows.at(-1)!.n - 1]!.e.end
  const middle = (r: Scene): number => r.cells[0]!.y + r.cells[0]!.h / 2
  const [top, foot] = [rows[0]!.cells[0]!.y, rows.at(-1)!.cells[0]!.y + rows.at(-1)!.cells[0]!.h]
  // From the first row at the top of the canvas to the last one at its foot: no step shows more
  // than the strip, and every step goes on. A little ahead, so that the last row, which has the
  // least time, is in view a step before its turn.
  const cam = rows.map((r, k) =>
    foot - top <= H
      ? middle(r)
      : top + H / 2 + (foot - top - H) * Math.min(1, k / Math.max(1, rows.length - 1.5)),
  )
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
  // On a beat the first one goes to its place, and the strip is there below it.
  const [head, second] = [st.shots[rows[0]!.at]!, starts[1]]
  if (second !== undefined) {
    const from = starts[0]!
    const long = second - from
    const go = beatFrom(st, from + long * 0.5)
    const takes = Math.min(240_000, wholeFrame(long * 0.22, st.fps))
    const at = go + takes <= second ? go : wholeFrame(second - takes, st.fps)
    const cell = rows[0]!.cells[0]!
    const c = st.layer(head, RUNS.roll, from, at + takes)
    setPoses(c, [
      { t: 0, pose: filling(head, FULL, 1.05) },
      { t: at - from, pose: filling(head, FULL) },
      {
        t: at + takes - from,
        pose: filling(head, { ...cell, y: cell.y - cam[0]! + H / 2 }),
        easing: 'easeOut',
      },
    ])
    layOnTop(st.p, c)
  }
  rows.forEach((row, k) => {
    const next = starts[k + 1]
    if (k % 4 !== 3 || next === undefined) return
    const go = beatFrom(st, starts[k]! + land(k) + 0.3 * SEC)
    if (next - go < 0.34 * SEC) return
    const [s, cell] = [st.shots[row.at]!, row.cells[0]!]
    growFull(
      st.p,
      s,
      filling(s, { ...cell, y: cell.y - cam[k]! + H / 2 }),
      go,
      next,
      st.run,
      RUNS.roll,
    )
  })
}

/** A print covers this share of the canvas, so that two of them leave a rim of colour. */
const PRINT = 0.37
/** How the prints of a pile are turned, one after the other. */
const TURNS = [-2, 2.5, 1.5, -3, 2, -1.5] as const

/** Where the `i`th print lies: high and low by turns, each on the one before the last. */
const spotOf = (s: Shot, i: number): Rect => {
  const own = s.w / s.h
  // A very wide one loses a little at its sides and is higher for it.
  const a = own > 1.53 ? Math.max(1.5, own * (1 - LOSS)) : Math.max(own, W / H)
  // Two narrow ones lie further over each other: larger, or too much around them is bare.
  const w = Math.min(1016, Math.sqrt((a < 0.66 ? 0.46 : PRINT) * W * H * a))
  const h = w / a
  const low = i % 2 === 1
  const x = low ? W - w - 26 : 26
  const y = low ? Math.min(H * 0.745 - h / 2, H - h - 50) : Math.max(H * 0.255 - h / 2, 50)
  return { x: w > 940 ? (W - w) / 2 : x, y, w, h }
}

/** A video before this shot goes on under what lands on it, for a while. */
const filmUnder = (st: Stage, s: Shot, to: Us): MediaClip | undefined => {
  const film = st.shots[st.shots.indexOf(s) - 1]
  if (!film?.moving || film.fixed) return undefined
  const from = s.e.start
  const c = st.layer(film, RUNS.under, from, Math.min(to, from + 1.6 * SEC))
  c.fit = film.clip.fit
  c.crop = clone(film.clip.crop)
  setPoses(c, [{ t: 0, pose: poseAt(film.clip, film.clip.duration) }])
  return c
}

/** A close look that begins on what the photo is of and goes along the longer part of the rest. */
const goAlong = (c: MediaClip, s: Shot): void => {
  const room = Math.max(0, s.w - W) / 2
  const from = clamp((0.5 - s.fx) * s.w, -room, room)
  const far = from > 0 ? -room : room
  const way = clamp(far - from, (-620 * c.duration) / SEC, (620 * c.duration) / SEC)
  const at = (x: number): Pose => ({ x: W / 2 + x, y: H / 2, s: 1.02 })
  setPoses(c, [
    { t: 0, pose: at(from) },
    { t: c.duration, pose: at(from + way) },
  ])
}

/** One photo holds the canvas and the others land on it; those of `stars` take it over. */
const heldOn = (st: Stage, shots: readonly Shot[], stars: ReadonlySet<Shot>): void => {
  const end = shots.at(-1)!.e.end
  const first = shots[0]!
  /** When each of them has the canvas. */
  const taken = new Map<Shot, Us>()
  for (const s of shots) {
    if (!stars.has(s)) continue
    const long = s.clip.duration
    const go = beatFrom(st, s.e.start + clamp(long * 0.4, 0.3 * SEC, 0.8 * SEC))
    const last = wholeFrame(s.e.end - Math.min(0.3 * SEC, long * 0.45), st.fps)
    taken.set(s, Math.min(go, last))
  }
  let ground = filmUnder(st, first, end)
  let filmed = ground
  if (!ground) {
    // It opens on this one, close, and goes along all of it while the first others land.
    ground = layerFrom(st, first, RUNS.print, end)
    layOnTop(st.p, ground)
    put(first.clip, first, FULL, fieldOf(first))
    first.clip.motionOrigin = clone(st.run.origin)
  } else layOnTop(st.p, ground)
  const opens = filmed ? undefined : ground
  let k = 0
  if (opens && lostBy(first) > LOSS) {
    // All of it lands on its own close-up, the first of the prints.
    const r = spotOf(first, k++)
    const from = beatFrom(st, first.e.start + Math.min(0.2 * SEC, first.clip.duration * 0.4))
    const to = shots[2]?.e.start ?? end
    const c = st.layer(first, RUNS.print, from, to)
    c.border = { width: 12, color: '#FBFAF6' }
    windowOn(c, first, filling(first, r), r)
    const there = placed(r)
    setPoses(c, [
      { t: 0, pose: { ...there, s: there.s * 1.25 } },
      { t: 120_000, pose: there, easing: 'easeOut' },
    ])
    layOnTop(st.p, c)
  }
  shots.forEach((s, i) => {
    if (!i && !filmed) return
    const star = taken.get(s)
    // The film is over: what lands next has the canvas.
    const r = spotOf(s, k++)
    const next = [...taken].find(([x]) => x.e.start > s.e.start)?.[1]
    const over = shots[i + 2]?.e.start ?? end
    const gone = next === undefined ? over : Math.min(over, next + 280_000)
    const c = layerFrom(st, s, RUNS.print, star === undefined ? wholeFrame(gone, st.fps) : end)
    c.border = { width: 12, color: '#FBFAF6' }
    windowOn(c, s, filling(s, r), r)
    const there = placed(r)
    setPoses(c, [
      { t: 0, pose: { ...there, s: there.s * 1.25 } },
      { t: Math.min(120_000, Math.round(s.clip.duration * 0.5)), pose: there, easing: 'easeOut' },
    ])
    layOnTop(st.p, c)
    put(s.clip, s, r, fieldOf(s))
    s.clip.motionOrigin = clone(st.run.origin)
    if (star === undefined) return
    const full = takeAll(st, s, c, filling(s, r), star, end, RUNS.print)
    if (ground)
      ground.duration =
        Math.min(ground.start + ground.duration, star + 280_000, s.e.end) - ground.start
    ground = full
    whole.add(full)
    filmed = undefined
    k = 0
  })
  if (opens) goAlong(opens, first)
}

/** Over everything that is there now, and gone from where it was. */
const raise = (p: Project, c: MediaClip): void => {
  for (const t of p.tracks) if (t.kind === 'overlay') t.clips = t.clips.filter((o) => o.id !== c.id)
  layOnTop(p, c)
}

/** Its place in the upper or the lower half: all of it, or the half full where that costs little. */
const halfOf = (s: Shot, low: boolean): Rect => {
  const own = s.w / s.h
  const fills = W / (H / 2)
  const h = 1 - Math.min(own, fills) / Math.max(own, fills) <= LOSS ? H / 2 : W / own
  return { x: 0, y: low ? H / 2 : H / 2 - h, w: W, h: Math.min(h, H / 2) }
}

/**
 * Two halves that change by turns, each with a hard cut. The last of a group stands behind them:
 * they slide apart as far as it is high, so that all of it is seen, and then it takes the canvas.
 */
const split = (st: Stage, shots: readonly Shot[], stars: ReadonlySet<Shot>): void => {
  const end = shots.at(-1)!.e.end
  const first = shots[0]!
  let ground = filmUnder(st, first, end)
  const filmed = !!ground
  if (!ground) {
    ground = layerFrom(st, first, RUNS.page, end)
    put(first.clip, first, FULL, darkOf(first))
    first.clip.motionOrigin = clone(st.run.origin)
  }
  layOnTop(st.p, ground)
  const opens = filmed ? undefined : ground
  /** What stands in the upper and in the lower half. */
  let halves: { c: MediaClip; r: Rect }[] = []
  let k = 0
  const lands = (s: Shot, from: Us): void => {
    const low = k++ % 2 === 1
    const r = halfOf(s, low)
    const c = st.layer(s, RUNS.page, from, end)
    windowOn(c, s, filling(s, r), r)
    const there = placed(r)
    setPoses(c, [{ t: 0, pose: there }])
    layOnTop(st.p, c)
    const was = halves[low ? 1 : 0]
    if (was) was.c.duration = from - was.c.start
    halves[low ? 1 : 0] = { c, r }
  }
  if (opens && lostBy(first) > LOSS)
    lands(first, beatFrom(st, first.e.start + Math.min(0.2 * SEC, first.clip.duration * 0.4)))
  shots.forEach((s, i) => {
    if (!i && !filmed) return
    s.clip.motionOrigin = clone(st.run.origin)
    if (!stars.has(s)) {
      const r = halfOf(s, k % 2 === 1)
      lands(s, s.e.start)
      put(s.clip, s, r, darkOf(s))
      return
    }
    const long = s.clip.duration
    const all = wholePose(s)
    const c = layerFrom(st, s, RUNS.page, end)
    c.crop = { left: 0, right: 0, top: 0, bottom: 0 }
    setPoses(c, [{ t: 0, pose: all }])
    // Under the halves, which go on over it.
    layOnTop(st.p, c)
    const apart = Math.min(200_000, wholeFrame(long * 0.32, st.fps))
    const go = Math.min(
      beatFrom(st, s.e.start + clamp(long * 0.5, 0.36 * SEC, 0.9 * SEC)),
      wholeFrame(s.e.end - Math.min(0.28 * SEC, long * 0.4), st.fps),
    )
    const gap = (s.h * all.s) / 2
    halves.forEach(({ c: h, r }, low) => {
      const at = s.e.start - h.start
      const there = placed(r)
      const off = { ...there, y: there.y + (low ? gap : -gap) }
      h.duration = Math.min(go + 260_000, s.e.end) - h.start
      setPoses(h, [
        { t: 0, pose: there },
        { t: at, pose: there },
        { t: at + apart, pose: off, easing: 'easeOut' },
        // It takes the canvas from under them.
        { t: go - h.start, pose: off },
        {
          t: h.duration,
          pose: { ...there, y: there.y + (low ? H / 2 : -H / 2) },
          easing: 'easeOut',
        },
      ])
      raise(st.p, h)
    })
    put(s.clip, s, FULL, darkOf(s))
    const full = takeAll(st, s, c, all, go, end, RUNS.page)
    if (ground)
      ground.duration = Math.min(ground.start + ground.duration, go + 280_000) - ground.start
    ground = full
    whole.add(full)
    halves = []
    k = 0
  })
  if (opens) goAlong(opens, first)
}

/** Each slides in whole over the one before; now and then one takes the canvas. */
const relay = (st: Stage, shots: readonly Shot[]): void => {
  shots.forEach((s, i) => {
    const { start, end } = s.e
    const c = s.clip
    c.motionOrigin = clone(st.run.origin)
    if (lostBy(s) <= LOSS) {
      setPoses(c, [
        { t: 0, pose: { x: W / 2, y: H / 2, s: 1.12 } },
        { t: c.duration, pose: { x: W / 2, y: H / 2, s: 1 }, easing: 'easeOut' },
      ])
      return
    }
    const under = filmUnder(st, s, end) ?? st.under(s, start, end, RUNS.under)
    const all = wholePose(s)
    if (!under) {
      solo(st, s, false, darkOf(s))
      return
    }
    layOnTop(st.p, under)
    const own = layerFrom(st, s, RUNS.page, end)
    // Its edge tells it from the one behind it, which may be of the same thing.
    own.border = { width: 12, color: '#FBFAF6' }
    const h = s.h * all.s
    const from = [H + h / 2, -h / 2][i % 2]!
    const comes = Math.min(180_000, wholeFrame(c.duration * 0.3, st.fps))
    setPoses(own, [
      { t: 0, pose: { ...all, y: from + (all.y - from) * 0.35 } },
      { t: comes, pose: all, easing: 'easeOut' },
      { t: c.duration, pose: { ...all, s: all.s * 1.03 } },
    ])
    layOnTop(st.p, own)
    c.backdrop = darkOf(s)
    setPoses(c, [{ t: 0, pose: all }])
    if (c.duration < 1.1 * SEC && i % 3 !== 1) return
    const go = beatFrom(st, start + Math.max(0.42 * SEC, c.duration * 0.42))
    if (end - go < 0.26 * SEC) return
    takeAll(st, s, own, all, go, end, RUNS.page)
    under.duration = Math.min(under.duration, go + 300_000 - start)
  })
}

/**
 * Whole prints that land on each other, high and low by turns, and with every one of them the
 * colour behind changes to its own. No more than three are there at once. The first one has all
 * of the canvas until the next lands.
 */
const pile = (st: Stage, shots: readonly Shot[]): void => {
  const end = shots.at(-1)!.e.end
  const over = shots[2]
  const film = filmUnder(
    st,
    shots[0]!,
    over ? wholeFrame(over.e.start + Math.min(140_000, over.clip.duration / 2), st.fps) : end,
  )
  const below = film ?? st.under(shots[0]!, shots[0]!.e.start, shots[1]?.e.start ?? end, RUNS.under)
  // It goes on while the first two land on it.
  if (film) layOnTop(st.p, film)
  else if (below) {
    below.duration =
      Math.min(end, wholeFrame(below.start + below.duration + 200_000, st.fps)) - below.start
    layOnTop(st.p, below)
  }
  const laid: MediaClip[] = []
  shots.forEach((s, i) => {
    const r = spotOf(s, i)
    const turn = TURNS[i % TURNS.length]!
    const field = fieldOf(s)
    // It lies there until the one after the next has landed on it.
    const over = shots[i + 2]
    const to = over
      ? wholeFrame(over.e.start + Math.min(180_000, over.clip.duration * 0.7), st.fps)
      : end
    const c = layerFrom(st, s, RUNS.print, to)
    c.border = { width: 14, color: '#FBFAF6' }
    const next = shots[i + 1]
    if (!i && !below && next) {
      // In its place when the next one lands beside it.
      const takes = Math.min(180_000, s.clip.duration * 0.4)
      const at = next.e.start - s.e.start - takes * 0.8
      setPoses(c, [
        { t: 0, pose: filling(s, FULL, 1.06) },
        { t: at, pose: filling(s, FULL) },
        {
          t: at + takes,
          pose: filling(s, r),
          easing: 'easeOut',
        },
      ])
    } else {
      windowOn(c, s, filling(s, r), r)
      c.transform.rotation.value = turn
      const there = placed(r)
      setPoses(c, [
        { t: 0, pose: { ...there, s: there.s * 1.32 } },
        {
          t: Math.min(140_000, Math.round(s.clip.duration * 0.5)),
          pose: there,
          easing: 'easeOut',
        },
      ])
    }
    layOnTop(st.p, c)
    // Now and then one of them takes the canvas, and the next ones land on it. So does one the
    // music holds: nothing else would happen until the next.
    const held = s.clip.duration >= 1.4 * SEC
    const until = next?.e.start ?? end
    if (held || (i % 4 === 2 && s.clip.duration >= 0.62 * SEC)) {
      const go = beatFrom(st, s.e.start + Math.max(0.46 * SEC, s.clip.duration * 0.4))
      if (until - go >= 0.24 * SEC) {
        takeAll(st, s, c, filling(s, r), go, to, RUNS.print)
        for (const x of laid) x.duration = Math.min(x.duration, go + 300_000 - x.start)
      }
    }
    laid.push(c)
    put(s.clip, s, r, field)
    s.clip.transform.rotation.value = !i && !below ? 0 : turn
    s.clip.motionOrigin = clone(st.run.origin)
  })
}

export function layQuick(st: Stage, plan: QuickPlan, hard: boolean): void {
  const { scenes } = plan
  const rows = scenes.filter((s) => s.kind === 'roll')
  const dark = darkOf(st.shots[0]!)
  const calm = plan.cuts.at(-1)! / st.shots.length > CALM
  let pages = 0
  // Prints go on landing over the borders between groups.
  let run: Shot[] = []
  let stars = new Set<Shot>()
  const land = (kind: Scene['kind'] | undefined): void => {
    if (!run.length) return
    if (kind === 'held') heldOn(st, run, stars)
    else if (kind === 'split') split(st, run, stars)
    else if (kind === 'relay') relay(st, run)
    else pile(st, run)
    run = []
    stars = new Set()
  }
  scenes.forEach((s, k) => {
    const shots = st.shots.slice(s.at, s.at + s.n)
    if (s.kind !== 'solo' && s.kind !== 'page' && s.kind !== 'roll') {
      run.push(...shots)
      // It opens on the first one; after that the last of each group takes the canvas.
      if (s.at) stars.add(shots.at(-1)!)
    } else land(scenes[k - 1]?.kind)
    if (s.kind === 'solo') {
      const ground = scenes[k - 1]?.kind === 'pile' ? fieldOf(shots[0]!) : darkOf(shots[0]!)
      // What the relay leaves is one print: the photo itself is what this one lands on.
      solo(st, shots[0]!, k === scenes.length - 1, ground, scenes[k - 1]?.kind !== 'relay')
    }
    if (s.kind === 'page') page(st, s, hard, pages++, !k && !calm, !k && calm)
    for (const x of shots) st.touched.add(x.clip.id)
  })
  land(scenes.at(-1)?.kind)
  if (rows.length) roll(st, rows, dark)
}
