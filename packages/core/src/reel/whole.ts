/**
 * How a photo is shown when it stands alone: all of it. Most photos are wider than a reel, and
 * filling the canvas with one shows less than half of it, which reads as a changed picture.
 *
 * The canvas is always full: a photo that leaves more than a third of it bare never stands there
 * by itself. What it leaves is filled by a large close-up of it, or by the photos next to it.
 *
 *   rest    the whole photo, slowly closer (one that is nearly as tall as the canvas)
 *   open    close on what it is of first, then out to all of it on the beat; a wide one makes room
 *           for a close-up that comes in below or above it
 *   near    closer on what it is of, only beside a view that shows all of it
 *   travel  the camera goes along a wide photo from one end to the other
 *   beside  the whole photo and one large close-up of it share the canvas
 *   stack   two or three wide photos: the one that is there makes room when the next comes in
 *
 * One that is up for longer gets several of these after each other. All of it is keyframes on
 * the clip itself, so nothing is cut off for good: a photo that loses next to nothing by filling
 * the canvas goes on filling it.
 */
import { clone } from '../ops/errors.ts'
import { LOSS } from '../ops/framing.ts'
import type { Asset, Easing, MediaClip, Origin, Project, Us } from '../schema.ts'
import {
  clamp,
  H,
  layerOf,
  layOnTop,
  poseAt,
  RUNS,
  setPoses,
  W,
  wholeFrame,
  type Pose,
} from './layers.ts'
import { filling, windowOn, type Rect, type Shot } from './stage.ts'

const SEC = 1_000_000
/** A photo is all there for at least this long, or for most of a shorter shot. */
export const WHOLE_LEAST: Us = 450_000

interface Size {
  w: number
  h: number
}

/** The share of a picture that is off the canvas when it fills it. */
export const lostBy = (s: Size): number => 1 - Math.min(W / s.w, H / s.h, 1)
/** All of the picture, as large as it goes. */
export const wholePose = (s: Size, zoom = 1): Pose => ({
  x: W / 2,
  y: H / 2,
  s: Math.min(W / s.w, H / s.h, 1) * zoom,
})
/** Whole and by itself it would leave more than a third of the canvas bare. */
export const isShort = (s: Size): boolean => s.h * wholePose(s).s < H * 0.66
/** The share of a picture that is lost in a cell of another shape. */
export const lostIn = (aspect: number, cell: { w: number; h: number }): number => {
  const c = cell.w / cell.h
  return 1 - Math.min(aspect / c, c / aspect)
}

/* ------------------------------------------------------------------ rows that fill the canvas */

export interface Cell extends Rect {
  /** Which of the given pictures it is for. */
  i: number
}

const GAP = 6

/**
 * The pictures (their aspects, in order) in rows of `rows[k]` each: every cell as wide as the
 * canvas or half of it, all rows together exactly as high. Undefined where that would cut more
 * than `LOSS` off one of them.
 */
export function rowsOf(
  aspects: readonly number[],
  rows: readonly number[],
  most = LOSS,
  /** The height to fill. */
  high = H,
): Cell[] | undefined {
  const cells: Cell[] = []
  let at = 0
  const own = rows.map((n) => {
    const row = aspects.slice(at, at + n)
    at += n
    const w = (W - GAP * (n - 1)) / n
    // The height at which the pictures of the row lose equally little.
    return w / Math.exp(row.reduce((a, x) => a + Math.log(x), 0) / n)
  })
  const k = (high - GAP * (rows.length - 1)) / own.reduce((a, b) => a + b, 0)
  let y = 0
  at = 0
  for (const [r, n] of rows.entries()) {
    const w = (W - GAP * (n - 1)) / n
    const h = own[r]! * k
    for (let c = 0; c < n; c++) {
      if (lostIn(aspects[at]!, { w, h }) > most + 0.002) return undefined
      cells.push({ i: at, x: c * (w + GAP), y, w, h })
      at++
    }
    y += h + GAP
  }
  return cells
}

/* ------------------------------------------------------------------ one photo by itself */

type View = 'rest' | 'open' | 'near' | 'travel' | 'beside'

/** The part of the canvas filled with the photo's subject; `zoom` times closer than needed. */
const closeOn = (s: Shot, zoom: number): Pose => filling(s, { x: 0, y: 0, w: W, h: H }, zoom)

interface Key {
  t: Us
  pose: Pose
  easing?: Easing
}

/** How fast a camera may go along a photo and still show it (canvas px per second). */
const TRAVEL_MOST = 1050
const canTravel = (s: Shot, long: Us): boolean =>
  s.w / s.h > 1.05 &&
  // What fills most of it is only an ear or a sleeve on the way.
  (s.subject?.w ?? 0) < 0.5 &&
  ((s.w - W) / long) * SEC <= TRAVEL_MOST

/** The beat nearest to `at`, no further from it than `off`; else `at`. */
const near = (beats: readonly Us[], at: Us, off: Us): Us =>
  beats.reduce<Us | undefined>(
    (best, b) =>
      Math.abs(b - at) <= off && (best === undefined || Math.abs(b - at) < Math.abs(best - at))
        ? b
        : best,
    undefined,
  ) ?? at

/** A close-up lower than this shows nothing. */
const ROW_LEAST = 620

interface Row {
  rect: Rect
  /** Where it looks at, 0..1 of the photo. */
  fx: number
  fy: number
  zoom: number
}

/** The room a whole photo leaves for one large close-up of it, below or above. `y`: its middle. */
const roomBeside = (s: Shot, n: number): { y: number; row: Row } | undefined => {
  const h = s.h * wholePose(s).s
  const high = H - h - GAP
  if (high < ROW_LEAST) return undefined
  const look = { fx: s.fx, fy: s.fy, zoom: 1.6 }
  return n % 2
    ? { y: H - h / 2, row: { ...look, rect: { x: 0, y: 0, w: W, h: high } } }
    : { y: h / 2, row: { ...look, rect: { x: 0, y: H - high, w: W, h: high } } }
}

interface Beside extends Row {
  from: Us
  to: Us
  /** Comes in from its edge of the canvas, in this time. */
  comes?: Us
}

/** One view of the photo from `from` to `to`; the first key says where it begins. */
const viewOf = (
  s: Shot,
  view: View,
  from: Us,
  to: Us,
  beats: readonly Us[],
  n: number,
  /** Where it stands already when this begins. */
  begin?: Pose,
): { keys: Key[]; beside: Beside[] } => {
  const long = to - from
  const short = isShort(s)
  // One that loses next to nothing by it fills the canvas: no bars for the sake of a few pixels.
  const all = lostBy(s) <= LOSS ? { x: W / 2, y: H / 2, s: 1 } : wholePose(s)
  const later = { ...all, s: all.s * (1 + Math.min(0.07, (0.03 * long) / SEC)) }
  switch (view) {
    case 'beside': {
      const room = roomBeside(s, n)
      if (!room) return viewOf(s, 'open', from, to, beats, n)
      const there = { ...all, y: room.y }
      const { row } = room
      const second = near(beats, from + long * 0.5, long * 0.16)
      return {
        keys: [
          { t: from, pose: there },
          { t: to, pose: there },
        ],
        beside: [
          { ...row, from, to },
          // On the beat it comes closer once more.
          ...(long > 1.5 * SEC
            ? [
                {
                  ...row,
                  zoom: 2.5,
                  from: second,
                  to,
                },
              ]
            : []),
        ],
      }
    }
    case 'rest':
      if (short) return viewOf(s, 'beside', from, to, beats, n)
      return {
        keys: [
          { t: from, pose: n % 2 ? later : all },
          { t: to, pose: n % 2 ? all : later },
        ],
        beside: [],
      }
    case 'open': {
      const at = near(beats, from + clamp(long * 0.36, 0.25 * SEC, 1.1 * SEC), long * 0.14)
      const takes = Math.min(380_000, (to - at) * 0.45)
      const near0 = begin ?? closeOn(s, 1.16)
      const room = short ? roomBeside(s, n) : undefined
      if (room) {
        // It makes room, and the close-up follows its edge in: nothing is bare on the way.
        const second = near(beats, at + (to - at) * 0.55, (to - at) * 0.16)
        const there = { ...all, y: room.y }
        return {
          keys: [
            { t: from, pose: near0 },
            { t: at, pose: begin ? { ...begin, s: begin.s * 1.02 } : closeOn(s, 1.08) },
            { t: at + takes, pose: there, easing: 'easeOut' },
            { t: to, pose: there },
          ],
          beside: [
            { ...room.row, from: at, to, comes: takes },
            ...(to - second > 0.7 * SEC && second - at - takes > 0.4 * SEC
              ? [{ ...room.row, zoom: 2.5, from: second, to }]
              : []),
          ],
        }
      }
      return {
        keys: [
          { t: from, pose: near0 },
          { t: at, pose: closeOn(s, 1.08) },
          { t: at + takes, pose: all, easing: 'easeOut' },
          { t: to, pose: later },
        ],
        beside: [],
      }
    }
    case 'near':
      return {
        keys: [
          { t: from, pose: closeOn(s, 1.25) },
          { t: to, pose: closeOn(s, 1.36) },
        ],
        beside: [],
      }
    case 'travel': {
      const room = (s.w - W) / 2
      // Toward what the photo is of.
      const side = s.fx >= 0.5 ? 1 : -1
      return {
        keys: [
          { t: from, pose: { x: W / 2 + side * room, y: H / 2, s: 1 } },
          { t: to, pose: { x: W / 2 - side * room, y: H / 2, s: 1 }, easing: 'easeInOut' },
        ],
        beside: [],
      }
    }
  }
}

/** Longer than this on one view, and nothing happens. */
const VIEW_MOST: Us = 2.9 * SEC

/** How the photos of a reel take turns; which of these it is follows from the seed. */
const SCRIPTS: readonly (readonly (View | 'stack')[])[] = [
  ['open', 'stack', 'travel', 'rest', 'stack', 'beside'],
  ['stack', 'travel', 'open', 'stack', 'rest'],
  ['travel', 'stack', 'beside', 'rest', 'stack', 'open'],
  ['rest', 'stack', 'open', 'travel', 'stack'],
]

/** Which views a photo gets in `long`, beginning with `first`; the last one shows all of it. */
const viewsFor = (s: Shot, long: Us, first: View, travels: boolean, turn: number): View[] => {
  const n = Math.max(1, Math.round(long / (2.3 * SEC)))
  const each = long / n
  if (each < 0.95 * SEC) return ['rest']
  const goes = travels && canTravel(s, each)
  const may = (v: View): View =>
    (v === 'travel' && !goes) || (v === 'beside' && !roomBeside(s, 0)) ? 'open' : v
  if (n === 1) return [may(first)]
  const run: View[] = goes ? ['open', 'near', 'travel', 'beside'] : ['open', 'near', 'beside']
  // What stands still at first is for one view; else each photo begins with another one.
  const from = run.includes(first) ? run.indexOf(first) : turn
  const views = Array.from({ length: n }, (_, i) => may(run[(from + i) % run.length]!))
  // Two of the same in a row are one long look.
  for (let i = 1; i < n; i++) if (views[i] === views[i - 1]) views[i] = 'near'
  if (views.at(-1) === 'near') views[n - 1] = views[n - 2] === 'rest' ? 'open' : 'rest'
  return views
}

/** Sets the views one after the other; `from`..`to` in clip time. */
const show = (
  s: Shot,
  views: readonly View[],
  from: Us,
  to: Us,
  beats: readonly Us[],
  turn: number,
  begin?: Pose,
): { keys: Key[]; beside: Beside[] } => {
  const each = (to - from) / views.length
  const cuts = views.map((_, i) => (i ? near(beats, from + each * i, each * 0.2) : from))
  const keys: Key[] = []
  const beside: Beside[] = []
  views.forEach((v, i) => {
    const own = viewOf(s, v, cuts[i]!, cuts[i + 1] ?? to, beats, turn + i, i ? undefined : begin)
    // One view cuts to the next, like one shot to another.
    if (i) own.keys[0] = { ...own.keys[0]!, easing: 'hold' }
    keys.push(...own.keys)
    beside.push(...own.beside)
  })
  return { keys, beside }
}

/* ------------------------------------------------------------------ the whole reel */

/** Whether a clip shows nearly all of its photo, large enough to be looked at. */
const isWhole = (c: MediaClip, a: Asset, t: Us): boolean => {
  const crop = (1 - c.crop.left - c.crop.right) * (1 - c.crop.top - c.crop.bottom)
  const [cw, ch] = [
    a.width! * (1 - c.crop.left - c.crop.right),
    a.height! * (1 - c.crop.top - c.crop.bottom),
  ]
  const p = poseAt(c, t)
  const k = (c.fit === 'cover' ? Math.max(W / cw, H / ch) : Math.min(W / cw, H / ch)) * p.s
  const [w, h] = [cw * k, ch * k]
  const on = (at: number, size: number, all: number): number =>
    Math.max(0, Math.min(all, at + size / 2) - Math.max(0, at - size / 2)) / size
  return crop * on(p.x, w, W) * on(p.y, h, H) >= 1 - LOSS - 0.03 && a.width! * k >= W * 0.48
}

/** How long a clip shows all of its photo. */
const wholeFor = (c: MediaClip, a: Asset, from: Us, to: Us): Us => {
  const n = Math.max(1, Math.round((to - from) / 66_000))
  let sum = 0
  for (let i = 0; i < n; i++)
    if (isWhole(c, a, from + ((i + 0.5) * (to - from)) / n)) sum += (to - from) / n
  return sum
}

export interface WholeRun {
  assets: Readonly<Record<string, Asset>>
  beats: readonly Us[]
  origin: Origin
  /** What a photo that does not fill the canvas lies on. */
  ground: (s: Shot) => string
  seed: number
  /** Shots a form has framed itself. */
  kept?: ReadonlySet<string> | undefined
  /** Photos may share the canvas. */
  pairs: boolean
  /** The camera may go along a photo. */
  travels: boolean
}

/** The clip is framed by the edit and not by the creator. */
export const isFilling = (c: MediaClip): boolean =>
  c.fit === 'cover' &&
  !Object.values(c.crop).some(Boolean) &&
  !c.transform.rotation.value &&
  !c.transform.rotation.keyframes.length &&
  (c.motionOrigin?.by === 'autoedit' ||
    (![c.transform.x, c.transform.y, c.transform.scale].some((a) => a.keyframes.length) &&
      c.transform.scale.value === 1))

/**
 * Goes through the finished edit: a photo no part of it shows whole for long enough gets a shot
 * that does. What lies over a shot stays, and the shot is where it expects it at its edges.
 */
export function showWhole(p: Project, shots: readonly Shot[], run: WholeRun): void {
  const fps = p.settings.fps
  const over = p.tracks.flatMap((t) =>
    t.kind === 'overlay' && !t.hidden
      ? t.clips.filter((c): c is MediaClip => c.type === 'image' || c.type === 'video')
      : [],
  )
  const enough = (s: Shot): Us => Math.min(WHOLE_LEAST, s.clip.duration * 0.6)
  const inLayers = (s: Shot): boolean => {
    const a = run.assets[s.clip.assetId]!
    // On a sheet of them it is one of many: that is not its own showing.
    return over.some(
      (c) =>
        c.assetId === s.clip.assetId &&
        !c.name?.endsWith('Contact sheet') &&
        wholeFor(c, a, 0, c.duration) >= enough(s),
    )
  }
  /** The longest part of the shot with nothing over it. */
  const free = (s: Shot): { from: Us; to: Us } => {
    const { start, end } = s.e
    const spans = over
      .filter((c) => c.start < end && c.start + c.duration > start)
      .map((c) => [c.start, c.start + c.duration] as const)
      .toSorted((a, b) => a[0] - b[0])
    let best = { from: start, to: start }
    let at = start
    for (const [a, b] of [...spans, [end, end] as const]) {
      if (a - at > best.to - best.from) best = { from: at, to: Math.min(a, end) }
      at = Math.max(at, b)
    }
    return { from: best.from - start, to: best.to - start }
  }
  const script = SCRIPTS[run.seed % SCRIPTS.length]!
  /** What the last photo began with: the next one never begins the same way. */
  let begun: View | undefined
  const last = shots.at(-1)!.e.end
  const words = p.tracks
    .flatMap((t) => (t.hidden ? [] : t.clips))
    .filter((c) => c.type === 'text' && c.duration < last * 0.6)
  /** Words stand beside a photo that is whole, and not on the face a close-up begins with. */
  const isRead = (s: Shot): boolean =>
    words.some(
      (c) =>
        Math.min(c.start + c.duration, s.e.end) - Math.max(c.start, s.e.start) >
        s.clip.duration * 0.3,
    )
  const viewsOf = (s: Shot, long: Us, first: View): View[] => {
    const views = viewsFor(s, long, first, run.travels, turn)
    if (isRead(s) && lostBy(s) > LOSS && (views[0] === 'open' || views[0] === 'near')) {
      views[0] = isShort(s) ? 'beside' : 'rest'
      if (views[1] === views[0]) views[1] = 'near'
      if (views.length > 1 && views.at(-1) === 'near') views[views.length - 1] = 'open'
    }
    if (views[0] === begun) {
      const other = begun === 'rest' ? 'open' : 'rest'
      if (views[1] === other) views[1] = views[0]!
      views[0] = other
    }
    begun = views[0]
    return views
  }
  let turn = 0
  const done = new Set<Shot>()
  const beatsIn = (s: Shot): Us[] => run.beats.map((b) => b - s.e.start)
  /** The shot and the one or two after it that can share the canvas. */
  const together = (i: number): Shot[] => {
    const out: Shot[] = []
    for (const s of shots.slice(i, i + 3)) {
      const own = free(s)
      const long = s.clip.duration
      const fits =
        !s.moving &&
        !s.e.overlap &&
        !(shots[shots.indexOf(s) + 1]?.e.overlap ?? 0) &&
        isFilling(s.clip) &&
        !done.has(s) &&
        s.w / s.h > 1.2 &&
        long <= 3.4 * SEC &&
        own.to - own.from >= long - 1000
      // One more would make all of them narrower than the canvas.
      const high = [...out, s].reduce((sum, x) => sum + (W * x.h) / x.w, ROOM * (out.length + 2))
      if (!fits || (out.length > 1 && high > H * 1.04)) break
      out.push(s)
    }
    // The last picture of a reel has the canvas to itself, and so has at least one other.
    if (out.at(-1) === shots.at(-1)) out.pop()
    return out.length < shots.length - 1 ? out : out.slice(0, 2)
  }
  for (const [i, s] of shots.entries()) {
    if (done.has(s) || s.moving || !isFilling(s.clip)) continue
    // A form has set it out already, with a close-up of its own beside it.
    if (
      over.some(
        (c) =>
          c.assetId === s.clip.assetId &&
          c.name?.endsWith(RUNS.detail) &&
          c.start >= s.e.start &&
          c.start < s.e.end,
      )
    )
      continue
    const a = run.assets[s.clip.assetId]!
    const long = s.clip.duration
    const fills = lostBy(s) <= LOSS
    const own = free(s)
    const bare = own.to - own.from >= long - 1000
    // Filling costs next to nothing: only a long look needs more than its slow move.
    if (fills && own.to - own.from <= VIEW_MOST * 1.25) continue
    // Seen whole in what lies over it; where the shot itself is whole, only the rows are missing.
    if (!fills && !bare && !isWhole(s.clip, a, own.from) && inLayers(s)) continue
    if (!fills && bare && long <= VIEW_MOST * 1.25)
      if (inLayers(s) || (run.kept?.has(s.clip.id) && wholeFor(s.clip, a, 0, long) >= enough(s)))
        continue
    s.clip.motionOrigin = clone(run.origin)
    const next = shots[i + 1]
    // While one picture dissolves into the other nothing lies over them.
    const blends = s.e.overlap > 0 || (next?.e.overlap ?? 0) > 0
    let step = script[turn % script.length]!
    if (step === 'stack' || (script[(turn + 1) % script.length] === 'stack' && turn > 0)) {
      const group = run.pairs && bare ? together(i) : []
      if (group.length > 1) {
        stack(p, group, run, turn)
        for (const x of group) done.add(x)
        turn += step === 'stack' ? 1 : 2
        continue
      }
    }
    if (step === 'stack') step = script[++turn % script.length]!
    const first = step === 'stack' ? 'rest' : step
    const ground = run.ground(s)
    const paper = !!s.clip.backdrop
    if (!fills) s.clip.backdrop ??= ground
    if (bare) {
      const { keys, beside } = show(s, viewsOf(s, long, first), 0, long, beatsIn(s), turn)
      setPoses(s.clip, keysOf(keys, fps))
      if (!blends) putBeside(p, s, beside, run)
      turn++
      continue
    }
    const span = own.to - own.from
    if (isShort(s) && span >= 0.25 * SEC) {
      // Whatever lies over the rest of it, by itself it fills the canvas.
      const views: View[] = span < 0.95 * SEC ? ['beside'] : viewsOf(s, span, first)
      const { keys, beside } = show(
        s,
        views,
        own.from,
        own.to,
        beatsIn(s),
        turn,
        own.from > 1000 ? poseAt(s.clip, own.from) : undefined,
      )
      const rest = own.to < long - 1000 ? poseAt(s.clip, own.to) : undefined
      setPoses(
        s.clip,
        keysOf(
          [
            // Out of sight until then.
            ...(own.from > 1000 ? [{ t: own.from - SEC / fps, pose: poseAt(s.clip, 0) }] : []),
            ...keys.map((k, i) => (i || own.from <= 1000 ? k : { ...k, easing: 'hold' as const })),
            ...(rest ? [{ t: own.to, pose: rest, easing: 'hold' as const }] : []),
          ],
          fps,
        ),
      )
      if (!blends) putBeside(p, s, beside, run)
      turn++
      continue
    }
    if (span < 0.6 * SEC) {
      // No time to move: it stands whole under what lies over it.
      if (!fills && span >= 0.25 * SEC && !inLayers(s))
        setPoses(s.clip, [{ t: 0, pose: wholePose(s) }])
      continue
    }
    // In from what lies over its beginning, out to what lies over its end.
    const before = own.from > 1000 ? poseAt(s.clip, own.from) : undefined
    const after = own.to < long - 1000 ? poseAt(s.clip, own.to) : undefined
    const all = wholePose(s)
    const move = Math.min(380_000, span * 0.3)
    const keep = (from: Us, to: Us): Key[] => {
      const n = Math.max(1, Math.round((to - from) / 100_000))
      return Array.from({ length: n + 1 }, (_, k) => {
        const t = from + ((to - from) * k) / n
        return { t, pose: poseAt(s.clip, t) }
      })
    }
    if (span > VIEW_MOST * 1.25) {
      const end = after ? own.to - move : own.to
      const views = viewsOf(s, end - own.from, first)
      const { keys, beside } = show(s, views, own.from, end, beatsIn(s), turn)
      if (before) keys[0] = { ...keys[0]!, easing: 'hold' }
      const out = after
        ? [{ t: own.to, pose: after, easing: 'easeInOut' as const }, ...keep(own.to, long).slice(1)]
        : []
      setPoses(s.clip, keysOf([...(before ? keep(0, own.from) : []), ...keys, ...out], fps))
      if (!blends) putBeside(p, s, beside, run)
      turn++
      continue
    }
    // Where it is whole already, nothing has to move for the rows to come in.
    const same = (q: Pose | undefined): boolean => !!q && Math.abs(q.s - all.s) < 0.03 * all.s
    // A form has put it on its own paper: it stands there as it is.
    if (paper && (same(before) || same(after))) continue
    const wait = before && !same(before) ? Math.min(180_000, span * 0.12) : 0
    const mid: Key[] = [
      ...(before
        ? [
            { t: own.from + wait, pose: before },
            { t: own.from + wait + move, pose: all, easing: 'easeOut' as const },
          ]
        : [{ t: own.from, pose: all }]),
      ...(after
        ? [
            { t: own.to - move, pose: all },
            { t: own.to, pose: after, easing: 'easeInOut' as const },
          ]
        : [{ t: own.to, pose: all }]),
    ]
    setPoses(
      s.clip,
      keysOf(
        [
          ...(before ? keep(0, own.from) : []),
          ...mid,
          ...(after ? keep(own.to, long).slice(1) : []),
        ],
        fps,
      ),
    )
    turn++
  }
}

/** One photo by itself for the time of its shot, the canvas full. */
export const showAlone = (
  p: Project,
  s: Shot,
  view: 'open' | 'beside',
  run: { beats: readonly Us[]; origin: Origin },
  n: number,
): void => {
  const beats = run.beats.map((b) => b - s.e.start)
  const { keys, beside } = viewOf(s, view, 0, s.clip.duration, beats, n)
  s.clip.motionOrigin = clone(run.origin)
  setPoses(s.clip, keysOf(keys, p.settings.fps))
  putBeside(p, s, beside, run)
}

/** Lays the close-ups over the shot. */
const putBeside = (
  p: Project,
  s: Shot,
  beside: readonly Beside[],
  run: Pick<WholeRun, 'origin'>,
): void => {
  const fps = p.settings.fps
  for (const b of beside) {
    const from = b.from > 0 ? wholeFrame(s.e.start + b.from, fps) : s.e.start
    const to = b.to >= s.clip.duration ? s.e.end : wholeFrame(s.e.start + b.to, fps)
    if (to - from < 200_000) continue
    const c = layerOf(s.clip, RUNS.detail, run.origin, from, to - from)
    windowOn(c, s, filling({ ...s, fx: b.fx, fy: b.fy }, b.rect, b.zoom), b.rect)
    if (b.comes) {
      const there = poseAt(c, 0)
      const away = b.rect.y > 0 ? H - b.rect.y : -(b.rect.y + b.rect.h)
      setPoses(c, [
        { t: 0, pose: { ...there, y: there.y + away } },
        { t: wholeFrame(b.comes, fps), pose: there, easing: 'easeOut' },
      ])
    }
    layOnTop(p, c)
  }
}

/** Keys on whole frames, each later than the one before. */
const keysOf = (keys: readonly Key[], fps: number): Key[] => {
  const out: Key[] = []
  for (const k of keys) {
    const t = Math.max(0, wholeFrame(k.t, fps))
    const last = out.at(-1)
    // A cut from one view to the next: the old one has gone all its way a frame before.
    if (last && t <= last.t) {
      if (k.easing !== 'hold') continue
      const before = wholeFrame(t - SEC / fps, fps)
      if (before > (out.at(-2)?.t ?? -1)) out[out.length - 1] = { ...last, t: before }
      else out.pop()
    }
    out.push({ ...k, t })
  }
  return out
}

/** Space between and around the photos of a stack. */
const ROOM = 18

/**
 * Whole photos in a column, uncut: the first stands alone in the middle, and with every cut the
 * ones that are there move up (or down) and the next one comes in beside them.
 */
const stack = (p: Project, group: readonly Shot[], run: WholeRun, n: number): void => {
  const up = (run.seed + n) % 2 === 0
  const fps = p.settings.fps
  const end = group.at(-1)!.e.end
  const ground = run.ground(group[0]!)
  /** Where each of the first `k` stands when there are `k` of them. */
  const column = (k: number): Pose[] => {
    const all = group.slice(0, k)
    const high = all.reduce((sum, s) => sum + (W * s.h) / s.w, 0)
    // Wider than the canvas by what may be off it, where that fills more of its height.
    const w = Math.min(W * 1.17, ((H - ROOM * (k + 1)) / high) * W)
    const total = (high * w) / W + ROOM * (k - 1)
    let y = (H - total) / 2
    return (up ? all : all.toReversed())
      .map((s) => {
        const h = (w * s.h) / s.w
        const pose: Pose = { x: W / 2, y: y + h / 2, s: w / s.w }
        y += h + ROOM
        return { s, pose }
      })
      .toSorted((a, b) => group.indexOf(a.s) - group.indexOf(b.s))
      .map((x) => x.pose)
  }
  group.forEach((s, i) => {
    // The first one has all of the canvas until there is a second.
    const here = i ? column(i + 1)[i]! : closeOn(s, 1.02)
    const land = Math.min(260_000, Math.round(s.clip.duration * 0.4))
    // In from the open end of the column, or for the first one from close by.
    const from: Pose = i ? { ...here, y: here.y + (up ? 1 : -1) * H * 0.62 } : closeOn(s, 1.14)
    const keys: Key[] = [
      { t: 0, pose: from },
      { t: land, pose: here, easing: 'easeOut' },
    ]
    group.slice(i + 1).forEach((next, k) => {
      const at = next.e.start - s.e.start
      const takes = Math.min(260_000, Math.round(next.clip.duration * 0.4))
      keys.push(
        { t: at, pose: i + k ? column(i + 1 + k)[i]! : here },
        { t: at + takes, pose: column(i + 2 + k)[i]!, easing: 'easeOut' },
      )
    })
    s.clip.backdrop = ground
    s.clip.motionOrigin = clone(run.origin)
    if (i < group.length - 1) {
      // It stays over the shots that follow; its own shot shows the same.
      const c = layerOf(s.clip, RUNS.page, run.origin, s.e.end, end - s.e.end)
      c.fit = 'cover'
      const off = s.e.end - s.e.start
      setPoses(
        c,
        keysOf(
          keys.filter((k) => k.t >= off - 1000).map((k) => ({ ...k, t: Math.max(0, k.t - off) })),
          fps,
        ),
      )
      layOnTop(p, c)
    }
    setPoses(
      s.clip,
      keysOf(
        keys.filter((k) => k.t < s.clip.duration - 1000),
        fps,
      ),
    )
  })
}

/** Into its place from the side, quick and on the cut. */
export const arrive = (
  c: MediaClip,
  side: 'left' | 'right' | 'up' | 'down',
  far = 1,
  takes = 200_000,
): void => {
  const there = poseAt(c, 0)
  const from: Pose =
    side === 'left' || side === 'right'
      ? { ...there, x: there.x + (side === 'left' ? -W : W) * far }
      : { ...there, y: there.y + (side === 'up' ? -H : H) * far }
  setPoses(c, [
    { t: 0, pose: from },
    { t: Math.min(takes, Math.round(c.duration * 0.4)), pose: there, easing: 'easeOut' },
  ])
}
