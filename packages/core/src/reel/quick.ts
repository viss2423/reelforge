/**
 * Reels in which the pictures go by faster than one a second or so. One after the other each
 * would be gone before it was seen, so they overlap in time instead: a cut every fraction of a
 * second, and still each photo is there, whole and large, for about half a second or more.
 *
 *   pile   whole prints that land on each other, on a quiet paper and one colour of theirs. At the end
 *          they are swept away, and the last one stands there
 *   duo    one at a time, seen twice at once: all of it, and below or above that a close look at
 *          whoever it is of. The last of a group takes the canvas on the beat
 *   held   one photo has the canvas while others land on it; the last of them takes the canvas and
 *          is what the next ones land on. For many upright ones in a few seconds
 *
 * A reel is told in parts, each in another form. Late in it, on the beat, whoever a picture is of
 * may step out of it and stay in front of the next ones (accent.ts).
 *
 * How long the reel is decides how it is told: five seconds are one of these with one hit in the
 * middle; ten are two of them, the second one quicker; from fifteen on they are chapters, and each
 * begins with one picture that is held.
 *
 * The rhythm is that of groups and not of a metronome: quick, quick, quick, stop. The first
 * picture and the last have the canvas to themselves, the last one the longest. Each form has an
 * ending of its own.
 *
 * `planQuick` decides it before the shots are cut (when each begins follows from it), `layQuick`
 * lays it over the cut reel. One layer for each photo, so a phone can keep up.
 */
import { clone } from '../ops/errors.ts'
import { inFront } from './accent.ts'
import { LOSS } from '../ops/framing.ts'
import { hashSeed } from '../ops/seed.ts'
import type { MusicGrid } from '../ops/rhythm.ts'
import type { MediaClip, Project, Us } from '../schema.ts'
import { CONCEPT_IDS, stopping, type ConceptId } from './concept.ts'
import { clamp, H, layOnTop, poseAt, RUNS, setPoses, W, wholeFrame, type Pose } from './layers.ts'
import { hueOf, likeness, type PictureRead, type Presence } from './read.ts'
import {
  darkOf,
  fieldOf,
  paperOf,
  filling,
  FULL,
  hsl,
  placed,
  windowOn,
  type Rect,
  type Shot,
  type Stage,
} from './stage.ts'
import {
  growFull,
  isShort,
  lostBy,
  showAlone,
  sweepOver,
  sweeps,
  wholePose,
  type Cell,
} from './whole.ts'

const SEC = 1_000_000

export const QUICK_FORMS = ['pile', 'duo', 'held'] as const
export type QuickForm = (typeof QUICK_FORMS)[number]

export interface QuickItem {
  /** Width over height. */
  aspect: number
  moving: boolean
  read?: PictureRead | undefined
  presence?: Presence
  /** Whoever it is of can stand in front of others (accent.ts). */
  stands?: boolean
}

export interface Scene {
  /** Its shots: `n` of them from `at` on. */
  at: number
  n: number
  kind: 'solo' | 'front' | QuickForm
  /** One for each shot, in the order of the shots. */
  cells: Cell[]
  /** One picture a part of the reel begins with; what follows lands on it. */
  opens?: boolean
  /** Whoever it is of steps out of it, and stands in front of the next ones. */
  steps?: boolean
}

export interface QuickPlan {
  scenes: Scene[]
  /** When each shot begins, and at last the end of the reel. */
  cuts: Us[]
  /** So little time for each that three of them are up at once. */
  dense: boolean
  /** The items in the order they are shown in. */
  order: number[]
}

/** Longer than this for each picture, and it can stand alone (concept.ts, whole.ts). */
export const QUICK_MOST: Us = 1.3 * SEC
/** With less than this for each, three are up at once: alone each would be a flash. */
const DENSE: Us = 0.28 * SEC
/** A video that is there for less than this is a flicker. */
const FILM: Us = 0.5 * SEC
/** What each idea runs in; one take after the other uses the next that suits. */
const FORM_FOR: Readonly<Record<ConceptId, readonly QuickForm[]>> = {
  chapters: ['pile', 'duo'],
  daylight: ['duo', 'pile'],
  colours: ['pile'],
  closer: ['duo', 'pile'],
  match: ['duo', 'pile'],
  pulse: ['pile', 'duo'],
  collage: ['pile'],
}

/** From the one with the least to draw at once. */
const LIGHT: readonly QuickForm[] = ['pile', 'duo', 'held']

const suits = (form: QuickForm, items: readonly QuickItem[], each: Us): boolean => {
  const videos = items.filter((i) => i.moving).length
  switch (form) {
    case 'pile':
      // Three upright ones at once leave too much colour, or lie over each other.
      return each >= DENSE || items.filter((i) => i.aspect < 1.2).length <= items.length * 0.25
    case 'duo':
      // All of it above or below a close look at it: an upright one leaves no room for that.
      return (
        items.length - videos >= 4 &&
        each >= 0.3 * SEC &&
        items.filter((i) => !i.moving && i.aspect < 1.2).length <= items.length * 0.25 &&
        items.every((i) => i.moving || i.aspect >= 0.72)
      )
    case 'held':
      // Where there are too many upright ones for a pile.
      return items.length - videos >= 4 && !suits('pile', items, each)
  }
}

/* ------------------------------------------------------------------ when */

/**
 * Puts the borders between scenes on the music: on beats first, then on their halves and
 * quarters, as near as they come to the time each scene should have.
 */
const onMusic = (
  wanted: readonly Us[],
  grid: MusicGrid,
  target: Us,
  /** How many pictures come in between each and the one before. */
  many: readonly number[],
): Us[] => {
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
  for (const [k, w] of wanted.entries()) {
    // Half a beat too little for a whole group would make flashes of it.
    const own = Math.min(
      Math.max(least, (many[k] ?? 1) * Math.min(0.235 * SEC, gap)),
      (w - (wanted[k - 1] ?? 0)) * 0.98,
    )
    const cand = all.filter((c) => Math.abs(c.t - w) <= Math.max(gap * 0.7, 0.3 * SEC))
    if (!cand.length) cand.push({ t: w, cost: 0.1 })
    const next = [...cand, { t: w, cost: 0.12 }].flatMap((c) => {
      const from = ways
        .filter((x) => c.t - x.t >= own && target - c.t >= least)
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
const within = (from: Us, to: Us, n: number, beat: Us, kind: Scene['kind']): Us[] => {
  if (n === 1) return [from]
  const long = to - from
  if (kind === 'held') {
    // Quick ones on parts of a beat, and a stop on the last.
    const unit = [1, 0.5, 0.25]
      .map((k) => k * beat)
      .find((u) => u >= 85_000 && Math.floor(long / (n + 0.9) / u) * u >= 130_000)
    if (!unit) {
      // Too many for one step each: long and short ones, still on parts of a beat.
      const even = long / (n + 1.4)
      const part = [0.5, 0.25].map((k) => k * beat).find((u) => u >= 85_000 && even >= 1.3 * u)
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
  if (kind !== 'solo') {
    // Prints land on beats, or on parts of one, and what is over goes to the later ones: quick
    // ones first, then longer looks, and none that eats the time of the others.
    const unit = [2, 1, 0.5, 0.25]
      .map((k) => k * beat)
      .find((u) => long / u >= n * 0.98 && u >= 155_000)
    const units = unit ? Math.max(n, Math.floor(long / unit + 0.02)) : n
    // The last one has no time after its own, while the others are still there under the next.
    if (!unit) {
      const even = long / (kind === 'pile' ? n + 0.45 : n)
      const part = [0.5, 0.25].map((k) => k * beat).find((u) => u >= 85_000 && even >= 1.2 * u)
      return Array.from(
        { length: n },
        (_, i) => from + (part ? Math.round((i * even) / part) * part : i * even),
      )
    }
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
  return Array.from({ length: n }, (_, i) => from + (i * long) / n)
}

/** Up to here a reel is one thing with one hit. */
const SHORT: Us = 7.5 * SEC

/** One of the pictures, and how well it carries a moment by itself. */
interface Ranked extends QuickItem {
  i: number
  worth: number
}

const swap = <T>(list: T[], a: number, b: number): void => {
  ;[list[a], list[b]] = [list[b]!, list[a]!]
}

interface Part {
  from: number
  to: number
  form: QuickForm
  /** Whoever the first one is of stays in front of the next ones. */
  front?: boolean
}

/** With fewer in a part than this there is nothing to stand in front of. */
const FRONT_LEAST = 6

/** How long a picture needs in each: two prints lie there at once, a picture alone has only its turn. */
const NEEDS: Readonly<Record<QuickForm | 'front', number>> = {
  pile: 1,
  held: 1,
  duo: 2.1,
  front: 2.1,
}

/** The parts a reel is told in: which pictures each has, and the form it runs in. */
const partsOf = (
  list: Ranked[],
  forms: readonly QuickForm[],
  { target, told, turn }: { target: Us; told: boolean; turn: number },
): Part[] => {
  const n = list.length
  const each = target / n
  const want =
    target < SHORT ? 1 : target < 12.5 * SEC ? 2 : clamp(Math.round(target / (5.2 * SEC)), 3, 7)
  // A part needs enough of them to be one, and time for the look it begins with.
  const many = Math.max(1, Math.min(want, Math.floor(n / 4), each < DENSE ? 1 : want))
  // A part of quick ones has more of them; the one somebody steps out of in needs some for that.
  const step = many > 1 && n >= 12 ? 4 : 0
  const room = Array.from({ length: many }, (_, k) => 1 / NEEDS[forms[k % forms.length]!])
  const sum = room.reduce((a, b) => a + b, 0)
  const cuts = [0]
  let upTo = 0
  for (let k = 1; k < many; k++) {
    // A good one near there begins it.
    upTo += ((n - step) * room[k - 1]!) / sum
    const mid = clamp(upTo, 4, n - 4)
    const near = list
      .map((x, i) => ({ i, x, cost: Math.abs(i - mid) * (told ? 0.25 : 2) - x.worth }))
      .filter(({ i, x }) => !x.moving && Math.abs(i - mid) <= Math.max(1, n / many / 3))
      .filter(({ i }) => i - cuts.at(-1)! >= 4 && n - i >= 4 * (many - k))
      .toSorted((a, b) => a.cost - b.cost)[0]
    if (near) cuts.push(near.i)
  }
  // In no order of time or likeness, the best of each part begins it.
  if (!told)
    cuts.slice(1).forEach((from, k) => {
      const to = cuts[k + 2] ?? n - 1
      const own = list.slice(from, to)
      const best = own.reduce((a, b) => (!b.moving && b.worth > a.worth ? b : a))
      swap(list, from, from + own.indexOf(best))
    })
  // Another take of it goes another way through them.
  if (!told) {
    const place = new Map(
      list.map((x, i) => [x, i + ((hashSeed(`${turn}|${x.i}|way`) % 1000) / 1000) * 5]),
    )
    cuts.forEach((from, k) => {
      const [a, b] = [from + 1, cuts[k + 1] ?? n - 1]
      if (list.slice(a, b).some((x) => x.moving)) return
      const own = list.slice(a, b).toSorted((x, y) => place.get(x)! - place.get(y)!)
      list.splice(a, b - a, ...own)
    })
  }
  // Once in a reel somebody steps out of a picture: late in it, or where it is short at once.
  const long = (k: number): number => (cuts[k + 1] ?? n) - cuts[k]!
  const at = cuts.length > 1 ? cuts.findLastIndex((_, k) => k > 0 && long(k) >= FRONT_LEAST) : -1
  let front = -1
  const luck = (x: Ranked): number => ((hashSeed(`${turn}|${x.i}|front`) % 1000) / 1000) * 0.4
  if (at > 0) {
    const from = cuts[at]!
    const [low, high] = told ? [cuts[at - 1]! + 1, cuts[at + 1] ?? n - 1] : [1, n - 1]
    const best = list
      .map((x, i) => ({ i, x }))
      .filter(({ i, x }) => i >= low && i < high && x.stands && !cuts.includes(i, 1))
      .concat(list[from]!.stands ? [{ i: from, x: list[from]! }] : [])
      .toSorted((a, b) => b.x.worth + luck(b.x) - a.x.worth - luck(a.x))[0]
    if (best) {
      swap(list, best.i, from)
      front = at
    }
  } else if (list[0]!.stands && turn % 2 === 0 && n >= FRONT_LEAST) front = 0
  let last: QuickForm | undefined
  return cuts.map((from, k) => {
    const to = cuts[k + 1] ?? n
    const own = list.slice(from, to)
    // Each part in the next form that suits it.
    const turned = [...forms.slice(k % forms.length), ...forms, ...LIGHT]
    last = turned.find((f) => f !== last && suits(f, own, each)) ?? 'pile'
    return { from, to, form: last, ...(k === front ? { front: true } : {}) }
  })
}

export function planQuick(
  given: readonly QuickItem[],
  o: {
    target: Us
    grid: MusicGrid
    seed: number
    idea?: ConceptId
    fps: number
  },
): QuickPlan | undefined {
  const items: Ranked[] = given.map((x, i) => ({
    ...x,
    i,
    worth: x.read ? stopping(x.read, x.presence) : 0,
  }))
  const n = items.length
  const each = o.target / n
  if (n < 4 || each > QUICK_MOST) return undefined
  // Videos have the canvas to themselves; a reel of mostly videos is not made of pages.
  if (items.filter((i) => i.moving).length > n * 0.6) return undefined
  const dense = each < DENSE
  const fit = QUICK_FORMS.filter((f) => suits(f, items, each))
  const liked = o.idea ? FORM_FOR[o.idea].filter((f) => fit.includes(f)) : fit
  // An idea takes others besides its own, so that the next take is another reel; colours are told
  // on colours.
  const more =
    o.idea === 'colours' ? [] : LIGHT.filter((f) => fit.includes(f) && !liked.includes(f))
  const some = [...liked, ...more.slice(0, Math.max(0, 3 - liked.length))]
  const may = some.length ? some : fit.length ? fit : (['pile'] as const)
  // Two takes with one idea still run in different forms.
  const turn = (o.idea ? CONCEPT_IDS.indexOf(o.idea) : 0) + o.seed
  const forms = [...may.slice(turn % may.length), ...may.slice(0, turn % may.length)]
  /** These are about the order itself. */
  const told = o.idea === 'daylight' || o.idea === 'match'
  const parts = partsOf(items, forms, { target: o.target, told, turn: o.seed })
  const alone = (i: number): Scene => ({
    at: i,
    n: 1,
    kind: 'solo',
    cells: [{ i: 0, x: 0, y: 0, w: W, h: H }],
  })
  /** One picture that opens or closes a form. */
  const one = (i: number, form: QuickForm): Scene =>
    items[i]!.moving ? alone(i) : { at: i, n: 1, kind: form, cells: [] }
  const short = o.target < SHORT
  const scenes = parts.flatMap(({ from, to, form, front }, k): Scene[] => {
    const ends = k === parts.length - 1
    // The first one has the canvas until the form begins; the last one is what the reel ends on.
    const until = ends ? to - 1 : to
    const per = clamp(Math.round(((form === 'pile' ? 2.1 : 1.7) * SEC) / each), 3, 6)
    const out: Scene[] = [{ ...one(from, form), opens: true }]
    let begin = from + 1
    if (front) {
      // It stays there while three others change behind it, and is gone with the next one.
      const three = Math.min(3, until - begin - 1)
      if (items.slice(begin, begin + three).every((i) => !i.moving) && three > 1) {
        out[0]!.steps = true
        out.push({ at: begin, n: three, kind: 'front', cells: [] })
        begin += three
        out.push({ ...one(begin, form), opens: true })
        begin++
      }
    }
    // A video has the canvas to itself; between them the photos go in groups.
    for (let a = begin; a < until;) {
      if (items[a]!.moving) {
        out.push(alone(a++))
        continue
      }
      let b = a
      while (b < until && !items[b]!.moving) b++
      const many = Math.max(1, Math.min(Math.round((b - a) / per), short ? 2 : Infinity))
      for (let m = 0; m < many; m++) {
        const at = a + Math.round((m * (b - a)) / many)
        const next = a + Math.round(((m + 1) * (b - a)) / many)
        out.push({ at, n: next - at, kind: form, cells: [] })
      }
      a = b
    }
    return ends ? [...out, one(to - 1, form)] : out
  })
  // What one looks at longest is the best of its group.
  for (const s of scenes) {
    if (s.n < 2 || s.kind === 'front') continue
    const own = items.slice(s.at, s.at + s.n)
    const best = own.reduce((a, b) => (b.worth > a.worth ? b : a))
    swap(items, s.at + own.indexOf(best), s.at + s.n - 1)
  }
  // Two views of one moment have others between them.
  const fixed = new Set(scenes.flatMap((s) => (s.opens ? [s.at] : [s.at + s.n - 1])))
  const alike = (a: number, b: number): boolean =>
    !!items[a]?.read && !!items[b]?.read && (likeness(items[a].read, items[b].read) ?? 0) > 0.93
  if (!told)
    for (let i = 1; i < n - 1; i++) {
      if (!alike(i - 1, i) || fixed.has(i) || items[i]!.moving) continue
      const j = items.findIndex(
        (x, k) =>
          k > i && k < n - 1 && !fixed.has(k) && !x.moving && !alike(k, i - 1) && !alike(k, i + 1),
      )
      if (j > 0) swap(items, i, j)
    }
  // Time for each: more for more pictures, but not as much more; the first and the last held.
  const own = (s: Scene): number =>
    s.kind === 'solo'
      ? clamp((0.36 * SEC) / each, 1, 1.7)
      : // The last print before a video has no time after its own.
        s.n * NEEDS[s.kind] + (s.kind === 'pile' ? 0.8 : s.kind === 'held' ? 1.6 : 0)
  // It comes in, and with a beat it takes the canvas; with many of them in a few seconds it does
  // not eat the time of the others.
  const held = clamp(
    o.target * 0.16,
    Math.min(1.5 * SEC, Math.max(o.target * (n > 16 ? 0.19 : 0.215), each * 2.2)),
    2.4 * SEC,
  )
  const open = clamp(o.target * 0.1, 0.42 * SEC, 1.2 * SEC)
  const rest = scenes.slice(1, -1)
  /** A new part begins with a look at one picture, the longer the more time there is. */
  const calm = clamp(o.target * 0.105, 0.8 * SEC, 1.9 * SEC)
  /** What comes in as somebody leaves has no look of its own to hold: it goes on. */
  const after = (k: number): boolean => rest[k - 1]?.kind === 'front'
  const units = rest.map((s, k) => {
    if (s.opens) return after(k) ? 1.8 : 0
    // A video has had its time already.
    return own(s) * (s.n === 1 && items[s.at]!.moving ? 0.4 : 1)
  })
  const sum = units.reduce((a, b) => a + b, 0) || 1
  const left = o.target - held - open
  let t = open
  const wanted: Us[] = [open]
  // Videos first get what they need to be seen, all share the rest.
  const need = rest.map((s, k) => {
    if (s.opens && !items[s.at]!.moving) return after(k) ? 0 : s.steps ? 1.25 * calm : calm
    if (!items[s.at + s.n - 1]!.moving) return 0
    // It goes on under the prints that land on it.
    return rest[k + 1] && rest[k + 1]!.kind !== 'solo' ? 0.7 * FILM : FILM
  })
  const taken = need.reduce((a, b) => a + b, 0)
  // But never at the cost of a photo that is only a flash.
  const stills = rest.reduce((a, s) => a + s.n, 0) - need.filter(Boolean).length
  const share = clamp(Math.min(0.45 * left, left - stills * 0.21 * SEC) / (taken || 1), 0.4, 1)
  units.forEach((u, k) => {
    t += need[k]! * share + (u / sum) * (left - taken * share)
    wanted.push(t)
  })
  const borders = [
    0,
    ...onMusic(
      wanted,
      o.grid,
      o.target,
      scenes.map((s) => s.n),
    ),
    o.target,
  ]
  const cuts = scenes.flatMap((s, k) =>
    within(borders[k]!, borders[k + 1]!, s.n, o.grid.beat, s.kind),
  )
  const frames = cuts.map((c) => wholeFrame(c, o.fps))
  const frame = SEC / o.fps
  // Two in one frame would lose one of them.
  for (let i = 1; i < frames.length; i++)
    if (frames[i]! - frames[i - 1]! < frame * 1.5)
      frames[i] = wholeFrame(frames[i - 1]! + 2 * frame, o.fps)
  if (frames.at(-1)! > o.target - 0.3 * SEC) return undefined
  return { scenes, cuts: [...frames, o.target], dense, order: items.map((x) => x.i) }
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

/** What a layer does before `at`. */
const until = (c: MediaClip, at: Us) => {
  const keys = c.transform.x.keyframes.filter((k) => k.t < at)
  return keys.length
    ? keys.map((k) => ({ t: k.t, pose: poseAt(c, k.t), easing: k.easing }))
    : [{ t: 0, pose: poseAt(c, 0) }]
}

/** The photo on all of the canvas, with a white edge this wide outside of it. */
const noEdge = (s: Shot, edge: number, zoom: number): Pose => {
  const least = 1 + (2.2 * edge) / (s.w > s.h * (W / H) ? H : W)
  const p = filling(s, FULL, least * zoom)
  const [w, h, m] = [s.w * p.s, s.h * p.s, edge * p.s]
  return { ...p, x: clamp(p.x, W - w / 2 + m, w / 2 - m), y: clamp(p.y, H - h / 2 + m, h / 2 - m) }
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
    const p = noEdge(s, (c.border?.width ?? 0) / unit, zoom)
    return { ...p, s: p.s / unit }
  }
  const turn = c.transform.rotation
  const takes = Math.min(280_000, wholeFrame((end - go) * 0.45, st.fps))
  const before = until(c, at)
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

/** The first beat, or half of one, from `at` on. */
const beatFrom = (st: Stage, at: Us): Us => {
  const { beats, beat } = st.run
  const all = beats.flatMap((b) => [b, b + beat / 2])
  return st.frame(all.find((b) => b >= at - 20_000) ?? at)
}

/** A print covers this share of the canvas, so that two of them leave a rim of colour. */
const PRINT = 0.37
/** How the prints of a pile are turned, one after the other. */
const TURNS = [-2, 2.5, 1.5, -3, 2, -1.5] as const

/** How the prints of a run lie. */
interface Spread {
  /** How many are up at once: each stays until as many more have landed. */
  up: number
  /** Upright ones are among many: they go corner by corner. */
  corners: boolean
}

/** Where the `i`th print lies: high and low by turns; with three at once also in the middle. */
const spotOf = (s: Shot, i: number, { up, corners }: Spread): Rect => {
  const own = s.w / s.h
  // A very wide one loses a little at its sides and is higher for it.
  const a = own > 1.53 ? Math.max(1.5, own * (1 - LOSS)) : Math.max(own, W / H)
  if (corners && a < 0.9) {
    // Upright ones have room beside each other, corner by corner: none lies on the one before.
    const w = Math.min(560, 940 * a)
    const h = w / a
    const [right, low] = [i % 4 === 1 || i % 4 === 2, i % 4 === 1 || i % 4 === 3]
    return { x: right ? W - w - 14 : 14, y: low ? H - h - 60 : 60, w, h }
  }
  // Two narrow ones lie further over each other: larger, or too much around them is bare.
  const share = a < 0.66 ? 0.46 : PRINT
  const w = Math.min(1016, Math.sqrt((up > 2 && !corners ? share * 0.84 : share) * W * H * a))
  const h = w / a
  // Beside corners the wide ones keep to a half, so that none lies on the one just before.
  const place = i % (corners ? 2 : up)
  const [low, middle] = [place === 1, place === 2]
  const x = middle ? (W - w) / 2 : low ? W - w - 26 : 26
  const y = middle
    ? (H - h) / 2
    : low
      ? Math.min(H * 0.745 - h / 2, H - h - 50)
      : Math.max(H * 0.255 - h / 2, 50)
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

const isLast = (st: Stage, s: Shot): boolean => s === st.shots.at(-1)

/** All of a photo, as a print on its own close-up. */
const allOf = (st: Stage, s: Shot, r: Rect, from: Us, to: Us): MediaClip => {
  const c = st.layer(s, RUNS.print, from, to)
  c.border = { width: 12, color: '#FBFAF6' }
  windowOn(c, s, filling(s, r), r)
  const there = placed(r)
  setPoses(c, [
    { t: 0, pose: { ...there, s: there.s * 1.25 } },
    { t: 120_000, pose: there, easing: 'easeOut' },
  ])
  layOnTop(st.p, c)
  return c
}

/** Until when the prints of a run lie there: those that had little time a moment longer, over the
 * beginning of the video after them. */
const lieUntil = (st: Stage, last: Shot): Us => {
  const next = st.shots[last.e.index + 1]
  if (!next?.moving || next.clip.duration < 0.4 * SEC) return last.e.end
  const more = Math.min(0.42 * SEC - last.clip.duration, next.clip.duration * 0.45)
  return more > 40_000 ? wholeFrame(last.e.end + more, st.fps) : last.e.end
}

/** One photo holds the canvas and the others land on it; those of `stars` take it over. */
const heldOn = (
  st: Stage,
  shots: readonly Shot[],
  stars: ReadonlySet<Shot>,
  spread: Spread,
): void => {
  const end = shots.at(-1)!.e.end
  const first = shots[0]!
  const { up } = spread
  /** When each of them has the canvas. */
  const taken = new Map<Shot, Us>()
  for (const s of shots) {
    if (!stars.has(s)) continue
    const long = s.clip.duration
    const go = beatFrom(st, s.e.start + clamp(long * 0.4, 0.3 * SEC, 0.8 * SEC))
    // The last of the reel has the longest look, first at all of it and then on all of the canvas.
    const rest = isLast(st, s) ? long * 0.5 : Math.min(0.3 * SEC, long * 0.45)
    taken.set(s, Math.min(go, wholeFrame(s.e.end - rest, st.fps)))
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
    const from = beatFrom(st, first.e.start + Math.min(0.2 * SEC, first.clip.duration * 0.4))
    allOf(st, first, spotOf(first, k++, spread), from, shots[up]?.e.start ?? end)
  }
  shots.forEach((s, i) => {
    if (!i && !filmed) return
    const star = taken.get(s)
    const r = spotOf(s, k++, spread)
    const next = [...taken].find(([x]) => x.e.start > s.e.start)?.[1]
    const over = shots[i + up]?.e.start ?? lieUntil(st, shots.at(-1)!)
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
    filmed = undefined
    k = 0
  })
  if (opens) goAlong(opens, first)
}

/** All of a photo as wide as the canvas, and in the rest of it a close look at the same one. */
const duoOf = (s: Shot, low: boolean): { all: Rect; near: Rect } => {
  const h = (W * s.h) / s.w
  const all = { x: 0, y: low ? H - h : 0, w: W, h }
  return { all, near: { x: 0, y: low ? 0 : h, w: W, h: H - h } }
}

/** The close look: all of whoever it is of and closer than the picture beside it, or, where they are
 * too long for that, their face. */
const closeOn = (s: Shot, r: Rect): Pose => {
  const b = s.subject
  if (!b) return filling(s, r, 1.35)
  const k = Math.max(r.w / s.w, r.h / s.h)
  const fits = Math.min(r.w / (b.w * s.w * k), r.h / (b.h * s.h * k)) * 0.94
  if (fits < 1.05) return filling(s, r, 1.12)
  return filling({ ...s, fx: b.x + b.w / 2, fy: b.y + b.h / 2 }, r, Math.min(fits, 2))
}

/**
 * One picture at a time and seen twice at once: all of it, and close. They change with hard cuts;
 * the last of a group takes the canvas on the beat.
 */
const duo = (st: Stage, shots: readonly Shot[], stars: ReadonlySet<Shot>, turn: number): void => {
  const end = shots.at(-1)!.e.end
  let k = turn
  shots.forEach((s, i) => {
    const long = s.clip.duration
    const low = k % 2 === 1
    const { all, near } = duoOf(s, low)
    s.clip.motionOrigin = clone(st.run.origin)
    put(s.clip, s, all, darkOf(s))
    if (!i && long >= 0.6 * SEC && !stars.has(s)) {
      // The first one has the canvas, and all of it lands on that.
      const c = st.layer(s, RUNS.page, s.e.start, s.e.end)
      goAlong(c, s)
      layOnTop(st.p, c)
      const r = spotOf(s, 0, { up: 2, corners: false })
      const lands = Math.min(
        beatFrom(st, s.e.start + long * 0.4),
        wholeFrame(s.e.start + long * 0.55, st.fps),
      )
      allOf(st, s, r, lands, s.e.end)
      return
    }
    const c = st.layer(s, RUNS.page, s.e.start, s.e.end)
    windowOn(c, s, closeOn(s, near), near)
    const there = placed(near)
    setPoses(c, [{ t: 0, pose: there }])
    layOnTop(st.p, c)
    if (!stars.has(s)) return
    const rest = isLast(st, s) ? long * 0.55 : Math.min(0.3 * SEC, long * 0.45)
    const go = Math.min(
      beatFrom(st, s.e.start + clamp(long * 0.4, 0.24 * SEC, 0.8 * SEC)),
      wholeFrame(s.e.end - rest, st.fps),
    )
    growFull(
      st.p,
      s,
      filling(s, all),
      go,
      i === shots.length - 1 ? end : s.e.end,
      st.run,
      RUNS.page,
    )
    // The next group stands the other way up.
    k++
  })
}

/** A colour nobody would choose for a wall: brown, olive, mud. */
const dull = ({ h, s, l }: { h: number; s: number; l: number }): boolean =>
  s < 0.22 || (h > 8 && h < 75 && (s < 0.6 || l < 0.5))

/**
 * What prints lie on: one quiet paper of their own light, and for a while one strong colour out of
 * them where they have one. `groups`: which group each photo is in; it changes with the group.
 */
const groundsOf = (st: Stage, shots: readonly Shot[], groups: readonly number[]): string[] => {
  const paper = paperOf(st)
  const accent = shots
    .map((s) => fieldOf(s))
    .map((hex) => ({ hex, ...hueOf(hex) }))
    .filter((c) => !dull(c))
    .toSorted((a, b) => b.s - a.s)[0]
  return groups.map((g) =>
    accent && g % 3 === 2
      ? hsl(accent.h, Math.min(accent.s, 0.5), Math.max(accent.l, 0.68))
      : paper,
  )
}

/** Whole prints, one on the other. At the end they are swept away, and there the last one is. */
const pile = (
  st: Stage,
  shots: readonly Shot[],
  grounds: ReadonlyMap<Shot, string>,
  spread: Spread,
): void => {
  const end = shots.at(-1)!.e.end
  const { up } = spread
  const over = shots[up]
  const film = filmUnder(
    st,
    shots[0]!,
    over ? wholeFrame(over.e.start + Math.min(140_000, over.clip.duration / 2), st.fps) : end,
  )
  // It goes on while the first ones land on it.
  if (film) layOnTop(st.p, film)
  let laid: MediaClip[] = []
  /** The one that has taken the canvas, under the prints after it. */
  let ground = film
  shots.forEach((s, i) => {
    const r = spotOf(s, i, spread)
    const turn = TURNS[i % TURNS.length]!
    // It lies there until the ones after it have landed on it.
    const after = shots[i + up]
    const to = after
      ? wholeFrame(after.e.start + Math.min(180_000, after.clip.duration * 0.7), st.fps)
      : lieUntil(st, shots.at(-1)!)
    const c = layerFrom(st, s, RUNS.print, to)
    c.border = { width: 14, color: '#FBFAF6' }
    const next = shots[i + 1]
    const calm = !i && !film && !!next && s.clip.duration >= 0.75 * SEC && lostBy(s) > LOSS
    if (calm) {
      // There is time for a close look and then all of it, the first of the prints. The close look
      // is what they lie on until there are enough of them.
      c.duration = (shots[up - 1] ?? next).e.start - s.e.start
      goAlong(c, s)
    } else if (!i && !film && next) {
      // It goes to its place while the next one lands: there is no half of a canvas without one.
      const at = next.e.start - s.e.start
      setPoses(c, [
        { t: 0, pose: noEdge(s, c.border.width, 1.06) },
        { t: at, pose: noEdge(s, c.border.width, 1) },
        {
          t: at + Math.min(140_000, next.clip.duration * 0.7),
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
    put(s.clip, s, r, grounds.get(s)!)
    s.clip.transform.rotation.value = !i && !film ? 0 : turn
    s.clip.motionOrigin = clone(st.run.origin)
    if (calm) {
      laid.push(allOf(st, s, r, beatFrom(st, s.e.start + s.clip.duration * 0.4), to))
      return
    }
    laid.push(c)
    if (isLast(st, s)) {
      const go = sweepAway(st, s, laid, r, grounds.get(s)!)
      // What they lie on goes with them.
      if (ground) ground.duration = Math.min(ground.duration, go - ground.start)
      return
    }
    // Now and then one of them takes the canvas, and the next ones land on it. So does one the
    // music holds: nothing else would happen until the next.
    const held = i > 0 && s.clip.duration >= 1.4 * SEC
    const until = next?.e.start ?? end
    if (held || (i % 4 === 2 && s.clip.duration >= 0.62 * SEC)) {
      const go = beatFrom(st, s.e.start + Math.max(0.46 * SEC, s.clip.duration * 0.4))
      if (until - go >= 0.24 * SEC) {
        ground = takeAll(st, s, c, filling(s, r), go, to, RUNS.print)
        for (const x of laid) if (x !== c) x.duration = Math.min(x.duration, go + 300_000 - x.start)
        laid = laid.filter((x) => x !== ground)
      }
    }
  })
}

/** On the beat every print leaves the canvas, and behind them is the last one, as large as it.
 * Returns when. */
const sweepAway = (st: Stage, s: Shot, laid: readonly MediaClip[], r: Rect, ground: string): Us => {
  const { start, end } = s.e
  const long = end - start
  const go = Math.min(
    beatFrom(st, start + clamp(long * 0.3, 0.36 * SEC, 0.6 * SEC)),
    wholeFrame(start + long * 0.5, st.fps),
  )
  const takes = Math.min(260_000, wholeFrame((end - go) * 0.4, st.fps))
  laid
    .filter((c) => c.start < go && c.start + c.duration > go)
    .forEach((c, i, all) => {
      const at = go - c.start
      const stood = poseAt(c, at)
      const turn = c.transform.rotation.value
      // The last of them leaves last.
      const wait = wholeFrame((takes * 0.25 * i) / all.length, st.fps)
      const side = i % 2 ? 1 : -1
      c.duration = at + wait + takes
      setPoses(c, [
        ...until(c, at),
        { t: at + wait, pose: stood },
        {
          t: at + wait + takes,
          pose: { ...stood, x: stood.x + side * W * 1.25 },
          easing: 'easeIn',
        },
      ])
      c.transform.rotation.keyframes = [
        { t: 0, value: turn, easing: 'linear' },
        { t: at + wait, value: turn, easing: 'linear' },
        { t: at + wait + takes, value: turn + side * 9, easing: 'easeIn' },
      ]
    })
  // Until then it lies out of sight below its own print.
  const c = s.clip
  c.fit = 'cover'
  c.crop = { left: 0, right: 0, top: 0, bottom: 0 }
  c.transform.rotation.value = 0
  c.backdrop = ground
  const at = go - start
  setPoses(c, [
    { t: 0, pose: filling(s, r, 0.86) },
    { t: at, pose: filling(s, FULL, 1.12), easing: 'hold' },
    { t: c.duration, pose: filling(s, FULL), easing: 'easeOut' },
  ])
  return go
}

/** A photo that opens the reel by itself, before a video. */
const alone = (st: Stage, s: Shot): void => {
  if (s.moving) return
  const c = s.clip
  c.motionOrigin = clone(st.run.origin)
  if (lostBy(s) > LOSS) {
    if (isShort(s) && c.duration >= 1.3 * SEC) {
      showAlone(st.p, s, 'open', st.run, s.e.index)
      return
    }
    if (isShort(s)) {
      // Close, and on the beat all of it.
      const r = spotOf(s, 0, { up: 2, corners: false })
      const from = beatFrom(st, s.e.start + c.duration * 0.35)
      goAlong(c, s)
      allOf(
        st,
        s,
        { ...r, x: (W - r.w) / 2, y: (H - r.h) / 2 },
        Math.min(from, s.e.start + c.duration * 0.5),
        s.e.end,
      )
      return
    }
    c.backdrop = darkOf(s)
    if (sweeps(s)) {
      setPoses(c, sweepOver(s, 0, c.duration, [1, 1]))
      return
    }
  }
  const all = lostBy(s) <= LOSS ? filling(s, FULL) : wholePose(s)
  setPoses(c, [
    { t: 0, pose: { ...all, s: all.s * 1.06 } },
    { t: c.duration, pose: all, easing: 'easeOut' },
  ])
}

/** Lays the scenes over the reel, once its shots are cut and before anything else is. */
export function layQuick(st: Stage, plan: QuickPlan): void {
  const { scenes, dense } = plan
  const spread: Spread = {
    up: dense ? 3 : 2,
    corners: dense && st.shots.some((s) => !s.moving && s.w / s.h < 0.9),
  }
  for (const s of st.shots) st.touched.add(s.clip.id)
  /** Which group each photo is in: from the second scene on; a reel opens on its first. */
  const all = scenes.flatMap((scene, k) =>
    Array.from({ length: scene.n }, (_, i) => ({
      s: st.shots[scene.at + i]!,
      group: Math.max(0, k - 1),
      scene,
      star:
        !scene.opens &&
        i === scene.n - 1 &&
        // The last one of the reel lands on others, and not on one that has just had the canvas.
        !(k === scenes.length - 2 && scene.n > 1),
    })),
  )
  const photos = all.filter((x) => !x.s.moving)
  const grounds = new Map<Shot, string>()
  const prints = photos.filter((x) => x.scene.kind === 'pile')
  const paper = paperOf(st)
  let turn = 1
  groundsOf(
    st,
    prints.map((x) => x.s),
    prints.map((x) => x.group),
  ).forEach((hex, i) => grounds.set(prints[i]!.s, hex))
  // Prints go on landing over the borders between groups; only a video parts them, or
  // a new part of the reel.
  let run: typeof all = []
  const land = (): void => {
    const shots = run.map((x) => x.s)
    const stars = new Set(run.filter((x) => x.star).map((x) => x.s))
    const rows = run.map((x) => x.scene)
    run = []
    if (!shots.length) return
    const form = rows[0]!.kind
    if (rows[0]!.steps) {
      // Seen whole and close, then it has the canvas, and whoever it is of stays.
      if (lostBy(shots[0]!) > LOSS && shots[0]!.w / shots[0]!.h > 0.9)
        duo(st, shots.slice(0, 1), new Set(shots), 0)
      else alone(st, shots[0]!)
      return
    }
    if (form === 'front') {
      inFront(st, st.shots[shots[0]!.e.index - 1]!, shots, paper)
      return
    }
    const before = st.shots[shots[0]!.e.index - 1]
    if (shots.length === 1 && !before?.moving && !isLast(st, shots[0]!)) alone(st, shots[0]!)
    else if (form === 'duo') duo(st, shots, stars, turn++)
    else if (form === 'held') heldOn(st, shots, stars, spread)
    else pile(st, shots, grounds, spread)
  }
  for (const x of all) {
    if (x.s.moving || x.scene.opens || (x.scene.kind === 'front' && run[0]?.scene.steps)) land()
    if (!x.s.moving) run.push(x)
  }
  land()
}
