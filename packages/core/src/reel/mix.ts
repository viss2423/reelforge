/**
 * Several looks in one reel that feel like one piece. A mix is a row of parts, each with its look:
 * one that lies on a single shot (a contact sheet, a print on a field of colour, a window on a
 * detail) or one that runs through several (bands, a wall, a pile). Between them the pictures fill
 * the frame.
 *
 * What holds it together: every look comes out of a picture that fills the canvas and ends in one,
 * always at a cut and always the same way (`enter`, `leave`), there is one ground colour, and one
 * title in one place. Never more than three looks, and never two next to each other that say the
 * same (`BESIDE`).
 */
import { clone } from '../ops/errors.ts'
import { newId } from '../ids.ts'
import type { MediaClip, Us } from '../schema.ts'
import type { ConceptId } from './concept.ts'
import {
  clamp,
  H,
  isLaid,
  key,
  poseAt,
  PREFIX,
  RUNS,
  setPoses,
  W,
  wholeFrame,
  type Pose,
} from './layers.ts'
import {
  bands,
  BIG,
  FORMS,
  FULL,
  groundOf,
  land,
  pile,
  typeOver,
  wall,
  type Shot,
  type Stage,
} from './signatures.ts'

/** A look on one shot, and the idea whose form it is. */
const ON_ONE = {
  sheet: 'chapters',
  sky: 'daylight',
  field: 'colours',
  window: 'closer',
  same: 'match',
  strips: 'pulse',
} as const satisfies Record<string, ConceptId>
type OnOne = keyof typeof ON_ONE
type Running = 'bands' | 'wall' | 'pile'
export type MixLook = OnOne | Running

export interface MixPart {
  look: MixLook
  /** The shots it is on: from this one up to, not with, that one. */
  from: number
  to: number
}

const runs = (look: MixLook): look is Running => !(look in ON_ONE)

/** How long a look takes to come and to go. */
const PASS: Us = 360_000
const passOf = (s: Shot): Us => Math.min(PASS, Math.round(s.clip.duration * 0.45))

/** What lies on a shot when it ends, the lowest first. */
const laidAt = (st: Stage, s: Shot): MediaClip[] =>
  st.p.tracks.flatMap((t) =>
    t.kind === 'overlay'
      ? t.clips.filter(
          (c): c is MediaClip =>
            isLaid(c) &&
            c.type === 'image' &&
            c.start < s.e.end &&
            c.start + c.duration > s.e.end - 40_000 &&
            c.start + c.duration < s.e.end + 40_000,
        )
      : [],
  )

/** The part of the canvas a layer covers at a pose. */
const areaOf = (st: Stage, c: MediaClip, pose: Pose) => {
  const a = st.run.assets[c.assetId]
  const { left, right, top, bottom } = c.crop
  const shape = ((a?.width ?? W) * (1 - left - right)) / ((a?.height ?? H) * (1 - top - bottom))
  const w = Math.min(W, H * shape) * pose.s
  const h = w / shape
  return { x: pose.x - w / 2, y: pose.y - h / 2, w, h }
}

/** A layer of the shot before, going on over the next one from where it was. */
const carried = (st: Stage, c: MediaClip, on: Shot, long: Us): MediaClip => {
  const k = clone(c)
  k.id = newId('c_')
  k.name = PREFIX + RUNS.pass
  k.start = on.e.start
  k.duration = long
  setPoses(k, [{ t: 0, pose: poseAt(c, c.duration) }])
  const own = st.of.get(c.id)
  if (own) st.of.set(k.id, own)
  return k
}

/** The page opens on the next picture: what is above goes up, what is below down. */
const open = (st: Stage, before: Shot, on: Shot): void => {
  const to = wholeFrame(on.e.start + passOf(on), st.fps)
  if (on.e.overlap || !st.free(on.e.start, to)) return
  const all = laidAt(st, before).map((c) => ({ c, at: areaOf(st, c, poseAt(c, c.duration)) }))
  // One that is covered by the next one is not seen: it stays behind.
  const seen = all.filter(
    ({ at }, i) =>
      !all
        .slice(i + 1)
        .some((x) => Math.abs(x.at.y - at.y) < 8 && Math.abs(x.at.h - at.h) < 8 && x.at.w >= W),
  )
  const mid = (a: { y: number; h: number }): number => a.y + a.h / 2
  const [up, down] = [
    seen.filter(({ at }) => mid(at) < 800),
    seen.filter(({ at }) => mid(at) > 1060),
  ]
  const above = Math.max(0, ...up.map(({ at }) => at.y + at.h))
  const below = Math.max(0, ...down.map(({ at }) => H - at.y))
  st.lay(
    seen.map(({ c, at }) => {
      const k = carried(st, c, on, to - on.e.start)
      const from = poseAt(k, 0)
      const drift = Math.sign(poseAt(c, c.duration).x - poseAt(c, 0).x) || 1
      const way =
        mid(at) < 800
          ? { x: 0, y: -above - 4 }
          : mid(at) > 1060
            ? { x: 0, y: below + 4 }
            : { x: drift * (W + 60), y: 0 }
      setPoses(k, [
        { t: 0, pose: from },
        {
          t: k.duration,
          pose: { ...from, x: from.x + way.x, y: from.y + way.y },
          easing: 'easeOut',
        },
      ])
      return k
    }),
  )
}

/** The next picture lands on the pile like the others, and grows until it fills the canvas. */
const grow = (st: Stage, before: Shot, on: Shot): void => {
  const to = wholeFrame(on.e.start + Math.min(PASS + 120_000, on.clip.duration * 0.55), st.fps)
  if (on.moving || on.e.overlap || !st.free(on.e.start, to)) return
  const under = laidAt(st, before).slice(-3)
  if (!under.length) return
  const laid = under.map((c) => carried(st, c, on, to - on.e.start))
  const ground = laidAt(st, before)[0]!.backdrop
  if (ground) laid[0]!.backdrop = ground
  const c = st.layer(on, RUNS.pass, on.e.start, to)
  st.window(c, on, st.pose(on, to), FULL)
  const full = poseAt(c, 0)
  setPoses(c, [
    { t: 0, pose: { x: W / 2, y: H / 2 + 60, s: 0.6 } },
    { t: c.duration, pose: full, easing: 'easeInOut' },
  ])
  c.transform.rotation.value = 3
  c.transform.rotation.keyframes = [key(0, 3), key(c.duration, 0, 'easeInOut')]
  st.lay([...laid, c])
}

/** The wall comes down over the picture that filled the canvas while the next one comes up. */
const close = (st: Stage, on: Shot, before: Shot): void => {
  if (before.moving) return
  const own = laidAt(st, on).filter((c) => Math.abs(c.start - on.e.start) < 40_000)
  const big = own.at(-1)
  if (!big) return
  const edge = areaOf(st, big, poseAt(big, big.duration)).y
  for (const c of own.slice(0, -1)) {
    const there = poseAt(c, 0)
    if (areaOf(st, c, there).y < edge - 40) {
      const way = Math.sign(poseAt(c, c.duration).x - there.x)
      land(c, on, { ...there, y: there.y - edge - 4 }, { x: way, y: 0 })
    } else if (st.of.get(c.id) === before) st.window(c, before, st.pose(before, before.e.end), FULL)
  }
}

/** The first print of a pile fills the canvas on the cut and gets smaller until it lies there. */
const shrink = (st: Stage, on: Shot): void => {
  const top = laidAt(st, on).at(-1)
  if (!top) return
  const t = passOf(on)
  const [there, last] = [poseAt(top, t), poseAt(top, top.duration)]
  const at = areaOf(st, top, there)
  const turn = top.transform.rotation.value
  const full = Math.max(W / at.w, H / at.h) * 1.02
  setPoses(top, [
    { t: 0, pose: { x: W / 2, y: H / 2, s: there.s * full } },
    { t, pose: there, easing: 'easeOut' },
    { t: top.duration, pose: last },
  ])
  top.transform.rotation.keyframes = [key(0, 0), key(t, turn, 'easeOut')]
}

/** More small pictures than this beside other looks are stamps, and work for a phone. */
const TILES = 9

/** Lays the looks of a mix over the reel. False when there is nothing to lay. */
export function mixed(st: Stage, parts: readonly MixPart[]): boolean {
  const { shots } = st
  if (parts.some((x) => x.look === 'pile' || x.look === 'field')) st.ground = groundOf(st)
  const own = (part: MixPart): boolean => part.from === 0 && !runs(part.look)
  const lay = (part: MixPart): void => {
    const [on, before, after] = [shots[part.from], shots[part.from - 1], shots[part.to]]
    if (!on) return
    if (!runs(part.look)) {
      st.only = on
      FORMS[ON_ONE[part.look]](st, on === shots[0] || on === shots.at(-1) ? [] : [on])
      st.only = undefined
      return
    }
    // Bands and piles leave the last of the shots they get alone; bands begin on the first one.
    if (part.look === 'bands') bands(st, shots.slice(part.from - 1, part.to + 1))
    else if (part.look === 'pile') {
      // What was seen last lies there already.
      const had = shots.slice(0, part.from).filter((s) => !s.moving)
      pile(st, shots.slice(part.from, part.to + 1), had.slice(-2))
    } else wall(st, shots.slice(part.from, part.to), TILES)
    if (part.look === 'wall' && before) close(st, on, before)
    if (part.look === 'pile' && before) shrink(st, on)
    if (!after || parts.some((x) => x.from === part.to)) return
    if (part.look === 'pile') grow(st, shots[part.to - 1]!, after)
    else open(st, shots[part.to - 1]!, after)
  }
  // The opening may set the title in its own way; else it stands over what follows.
  parts.filter(own).forEach(lay)
  const untold = st.untold
  if (untold) st.takeTitle()
  parts.filter((x) => !own(x)).forEach(lay)
  if (untold) typeOver(st, BIG.mix)
  return st.touched.size > 0
}

/* ------------------------------------------------------------------ which looks, and where */

/** Which looks may stand beside each other: they share one thing and differ in another. */
const BESIDE: Readonly<Record<MixLook, ReadonlySet<MixLook>>> = {
  sheet: new Set(['bands', 'field', 'window', 'same', 'strips']),
  sky: new Set(['field', 'window', 'same']),
  field: new Set(['sheet', 'sky', 'window', 'same', 'strips', 'bands', 'wall', 'pile']),
  window: new Set(['sheet', 'sky', 'field', 'same', 'strips', 'bands', 'wall', 'pile']),
  same: new Set(['sheet', 'sky', 'field', 'window', 'wall', 'pile']),
  strips: new Set(['sheet', 'field', 'window', 'wall', 'pile']),
  bands: new Set(['sheet', 'field', 'window', 'wall', 'pile']),
  wall: new Set(['field', 'window', 'same', 'strips', 'bands', 'pile']),
  pile: new Set(['field', 'window', 'same', 'strips', 'bands', 'wall']),
}
export const besideEachOther = (a: MixLook, b: MixLook): boolean => a === b || BESIDE[a].has(b)

export interface MixRecipe {
  id: string
  /** What lies on the opening; none: the picture itself. */
  open?: OnOne
  runs: readonly Running[]
  /** On one picture in the middle, where the frame is full. */
  mid?: OnOne
  /** `one`: one picture by itself; `all`: the wall runs on until all of them are in it. */
  end: OnOne | 'one' | 'all'
}

/** Two looks, for about 5 to 20 seconds; three for longer ones. */
export const MIXES: readonly MixRecipe[] = [
  { id: 'bands-wall', runs: ['bands', 'wall'], end: 'one' },
  { id: 'field-wall', open: 'field', runs: ['wall'], end: 'field' },
  { id: 'window-bands', open: 'window', runs: ['bands'], end: 'window' },
  { id: 'pile-wall', runs: ['pile', 'wall'], end: 'one' },
  { id: 'sheet-bands', open: 'sheet', runs: ['bands'], end: 'sheet' },
  { id: 'window-wall', open: 'window', runs: ['wall'], end: 'all' },
  { id: 'strips-pile', open: 'strips', runs: ['pile'], end: 'one' },
  { id: 'same-wall', open: 'same', runs: ['wall'], end: 'one' },
  { id: 'bands-pile', runs: ['bands', 'pile'], end: 'one' },
  { id: 'sheet-bands-window', open: 'sheet', runs: ['bands'], mid: 'window', end: 'sheet' },
  { id: 'field-wall-bands', open: 'field', runs: ['wall', 'bands'], end: 'field' },
  { id: 'window-pile-wall', open: 'window', runs: ['pile', 'wall'], end: 'all' },
  { id: 'field-bands-wall', open: 'field', runs: ['bands', 'wall'], end: 'field' },
  { id: 'strips-wall-field', open: 'strips', runs: ['wall'], mid: 'field', end: 'strips' },
  { id: 'sky-window-field', open: 'sky', runs: [], mid: 'window', end: 'sky' },
]
export const looksOf = (r: MixRecipe): MixLook[] =>
  [
    ...new Set([r.open, ...r.runs, r.mid, r.end].filter((x) => x && x !== 'one' && x !== 'all')),
  ] as MixLook[]

export interface MixAsk {
  target: Us
  /** Per picture, in the order of the reel. */
  shots: readonly {
    moving: boolean
    /** 1 lies down, -1 stands, 0 as good as square. */
    lies: number
    /** Something new begins with it. */
    turn: boolean
    /** One of the best: it has the canvas to itself. */
    peak: boolean
  }[]
  /** The beat of the song, when there is one. */
  beat?: Us
  /** How well each idea suits the pictures (`ideaFits`). */
  fits: Readonly<Partial<Record<ConceptId, number>>>
  /** Another number gives another mix. */
  seed: number
  /** This one. */
  recipe?: string
}

export interface MixPlan {
  id: string
  parts: MixPart[]
  /** Seconds for each shot. */
  seconds: number[]
  /** Where the pictures fill the frame again after the last run: on the rise of the song. */
  reveal?: number
  fit: number
}

/** More of one look in a row than this is a reel of that look. */
const RUN_MOST = 7
const RUN_LEAST: Readonly<Record<Running, number>> = { bands: 2, wall: 3, pile: 3 }
const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / (xs.length || 1)

/** The least a picture with a look of its own is up, in seconds. */
const PLACED = 1.6

/** Lays out one mix over the shots, where it suits them best. */
const layOut = (r: MixRecipe, a: MixAsk): MixPlan | undefined => {
  const { shots } = a
  const n = shots.length
  const secs = a.target / 1_000_000
  const all = r.end === 'all'
  const first = clamp(secs * (r.open ? 0.17 : 0.12), r.open ? 2.05 : 1.1, r.open ? 2.7 : 2.2)
  const last = clamp(secs * 0.18, 1.6, 3)
  const inner = n - 2
  const time = secs - first - last
  /** Pictures that fill the frame: between two looks, and before one that ends the reel. */
  const between = (k: number): number =>
    Math.max(0, k - 1) + (r.mid && k < 2 ? 1 : 0) + (!all && r.end !== 'one' ? 1 : 0)
  const share = (row: readonly Running[]): number => {
    const some = row.reduce((m, x) => m + RUN_LEAST[x], 0)
    const most = inner - between(row.length)
    if (!row.length || some > most) return row.length ? -1 : 0
    // Never so few of them, however long the reel is, that its looks are an exception.
    const enough = Math.min(most, Math.max(some, Math.round((secs > 40 ? 0.6 : 0.45) * inner)))
    return clamp(Math.round((1.9 * inner - time) / 1.15), enough, most)
  }
  // Nobody watches eight of the same in a row: then the looks take turns.
  let line = [...r.runs]
  let dense = share(line)
  while (line.length && line.length < 5 && dense > RUN_MOST * line.length) {
    const more = [...line, ...r.runs]
    if (share(more) < 0) break
    line = more
    dense = share(line)
  }
  if (dense < 0) return undefined
  const k = line.length
  const full = inner - dense
  let unit = time / (dense + 1.9 * full)
  let long = 1.9 * unit
  // On every beat or every second one, not on one and a half: that limps.
  const even = [0.5, 1, 2, 4]
    .map((m) => (m * (a.beat ?? 0)) / 1_000_000)
    .map((d) => ({ d, long: full ? (time - dense * d) / full : d }))
    .filter((x) => x.d >= 0.4 && x.d <= 1.3 && x.long >= Math.max(0.9, 0.95 * x.d) && x.long <= 3)
    .toSorted((x, y) => Math.abs(Math.log(x.d / unit)) - Math.abs(Math.log(y.d / unit)))[0]
  if (dense && full && even) [unit, long] = [even.d, even.long]
  if ((k ? unit : long) < 0.34 || shots[0]!.moving || shots[n - 1]!.moving) return undefined
  // The runs share the quick ones, the later one takes what is left over.
  const lengths = line.map(
    (_, i) => Math.floor((dense * (i + 1)) / k) - Math.floor((dense * i) / k),
  )
  if (line.some((x, i) => lengths[i]! < RUN_LEAST[x])) return undefined
  const parts = (at: readonly number[]): MixPart[] => [
    ...(r.open ? [{ look: r.open, from: 0, to: 1 }] : []),
    ...line.map((look, i) => ({
      look,
      from: at[i]!,
      to: at[i]! + lengths[i]! + (all && i === k - 1 ? 1 : 0),
    })),
    ...(all || r.end === 'one' ? [] : [{ look: r.end as OnOne, from: n - 1, to: n }]),
  ]
  /** How well the runs stand there. */
  const worth = (at: readonly number[]): number => {
    let sum = 0
    line.forEach((look, i) => {
      const [from, to] = [at[i]!, at[i]! + lengths[i]!]
      for (let j = from; j < to; j++) {
        const s = shots[j]!
        if (look === 'bands') sum += 0.5 * s.lies
        if (look === 'pile') sum -= 0.4 * s.lies
        // A video goes on in bands; the others would let it break their page.
        if (s.moving) sum -= look === 'bands' ? 0.3 : 2
        if (s.peak) sum -= 0.6
      }
      // A look changes where the pictures do.
      if (shots[from]?.turn) sum += 0.5
      if (shots[to]?.turn) sum += 1
      if (shots[to]?.moving && look === 'pile') sum -= 1
      // Bands begin on a picture that stays in them.
      if (shots[from - 1]?.moving && look === 'bands') sum -= 1.5
    })
    return sum
  }
  let best: { at: number[]; worth: number } | undefined
  /** Where the frame is full besides: as even as it goes, unless the pictures say otherwise. */
  const spare = full - Math.max(0, k - 1)
  const see = (at: number[], from: number, left: number): void => {
    const i = at.length
    if (i === k) {
      if (all ? left : !all && r.end !== 'one' && !left) return
      const gaps = at.map((x, j) => x - (j ? at[j - 1]! + lengths[j - 1]! : 1))
      const even = spare / (k + (r.end === 'one' || all ? 0 : 1) || 1)
      const tail = r.end === 'one' || all ? 0 : Math.abs(left - even)
      const off = gaps.reduce((m, g, j) => m + Math.abs(g - (j ? 1 : 0) - even), tail)
      const w = worth(at) - 0.35 * off
      if (!best || w > best.worth) best = { at, worth: w }
      return
    }
    for (let g = 0; g <= left; g++) {
      const start = from + g
      see([...at, start], start + lengths[i]! + 1, left - g)
    }
  }
  if (k) see([], 1, spare)
  else best = { at: [], worth: 0 }
  if (!best) return undefined
  const row = parts(best.at)
  const quick = new Set<number>()
  for (const x of row)
    if (runs(x.look)) for (let j = x.from; j < Math.min(x.to, n - 1); j++) quick.add(j)
  const free = shots.flatMap((s, i) => (i > 0 && i < n - 1 && !quick.has(i) ? [{ s, i }] : []))
  if (r.mid) {
    const [a0, b0] =
      k > 1
        ? [best.at[0]! + lengths[0]!, best.at[1]! - 1]
        : [(best.at[0] ?? 0) + (lengths[0] ?? 0), n - 1]
    const goal = (a0 + b0) / 2
    const spot = free
      .filter(({ s }) => !s.moving)
      .toSorted((x, y) => Math.abs(x.i - goal) - Math.abs(y.i - goal))[0]
    if (!spot) return undefined
    row.push({ look: r.mid, from: spot.i, to: spot.i + 1 })
    row.sort((x, y) => x.from - y.from)
  }
  // Four full pictures in a row are a slide show: the look it opened with comes back in between.
  const back = [r.open, r.mid].find((x) => x === 'sheet' || x === 'field' || x === 'window')
  if (back)
    for (let i = 0; i <= row.length; i++) {
      const [from, to] = [row[i - 1]?.to ?? 1, row[i]?.from ?? n - 1]
      if (to - from < 4 || from >= n - 1) continue
      const spot = free
        .filter((x) => x.i > from && x.i < to - 1 && !x.s.moving)
        .toSorted(
          (x, y) =>
            Math.abs(x.i - (from + to - 1) / 2) -
            Number(x.s.turn) -
            (Math.abs(y.i - (from + to - 1) / 2) - Number(y.s.turn)),
        )[0]
      if (spot) row.splice(i++, 0, { look: back, from: spot.i, to: spot.i + 1 })
    }
  if (row.some((x, i) => i > 0 && !besideEachOther(row[i - 1]!.look, x.look))) return undefined
  const held = k ? best.at.at(-1)! + lengths.at(-1)! : undefined
  const seconds = shots.map((_, i) =>
    i === 0 ? first : i === n - 1 ? last : quick.has(i) ? unit : long,
  )
  // A look on one picture needs time to be seen, and the picture time without it.
  const placed = new Set(row.flatMap((x) => (runs(x.look) ? [] : [x.from])))
  const more = seconds.reduce((m, x, i) => m + (placed.has(i) ? Math.max(0, PLACED - x) : 0), 0)
  const rest = seconds.reduce((m, x, i) => m + (placed.has(i) || i === n - 1 ? 0 : x), 0)
  if (more > 0.25 * rest) return undefined
  seconds.forEach((x, i) => {
    if (placed.has(i)) seconds[i] = Math.max(PLACED, x)
    else if (i < n - 1) seconds[i] = x * (1 - more / rest)
  })
  const at = seconds.slice(0, held).reduce((x, y) => x + y, 0) / secs
  return {
    id: r.id,
    parts: row,
    seconds,
    // (Near the end there is too little left to be moved.)
    ...(held && secs < 24 && at > 0.3 && at < 0.66 ? { reveal: held } : {}),
    fit: 0,
  }
}

/** How well the looks of a mix suit the pictures. */
const suits = (r: MixRecipe, a: MixAsk): number => {
  const { fits, shots } = a
  const lying = mean(shots.map((s) => s.lies))
  return mean(
    looksOf(r).map((x) =>
      x === 'bands'
        ? 0.5 + 0.25 * lying
        : x === 'pile'
          ? Math.max(0.45, fits.colours ?? 0) - 0.15 * lying
          : x === 'wall'
            ? 0.55
            : (fits[ON_ONE[x]] ?? (x === 'same' || x === 'sky' ? 0 : 0.3)),
    ),
  )
}

/** The mixes that can be made of these pictures in this time, the one to take first. */
export function planMixes(a: MixAsk): MixPlan[] {
  const { shots } = a
  const n = shots.length
  const secs = a.target / 1_000_000
  // Too few pictures for sections, or so few that each is up for a long time.
  if (n < 6 || secs < 8 || secs / n > 2.6) return []
  const three = secs >= 24 && n >= 12
  const all = MIXES.flatMap((r): MixPlan[] => {
    if (a.recipe && r.id !== a.recipe) return []
    if (!a.recipe && looksOf(r).length > 2 !== three) return []
    const sheet = r.open === 'sheet' && a.shots.filter((s) => !s.moving).length < 6
    if (sheet || looksOf(r).some((x) => (x === 'same' || x === 'sky') && !a.fits[ON_ONE[x]]))
      return []
    // Three steps from picture to picture, or the bands of a day, take their time.
    if (secs < 14 && (r.open === 'same' || r.open === 'sky')) return []
    const plan = layOut(r, a)
    if (!plan) return []
    // Strict rows and loose prints go together where some lie down and others stand.
    const both = [1, -1].every((x) => shots.filter((s) => s.lies === x).length >= 0.25 * n)
    const odd = r.runs.includes('bands') && r.runs.includes('pile') && !both
    return [{ ...plan, fit: suits(r, a) - (odd ? 0.2 : 0) }]
  }).toSorted((x, y) => y.fit - x.fit)
  // Those that suit as good as the best take turns.
  const near = all.filter((x) => x.fit > all[0]!.fit - 0.16)
  const at = near.length ? a.seed % near.length : 0
  return [...near.slice(at), ...near.slice(0, at), ...all.slice(near.length)]
}
