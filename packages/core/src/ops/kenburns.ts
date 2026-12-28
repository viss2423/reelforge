/**
 * Photo motion for Auto edit: Ken Burns moves as ordinary transform keyframes (scale, x, y)
 * so the preview and the export already play them and the user can edit them. Moves are
 * framed on the photo's subject (a focus point when known, else a sensible default for the
 * image's shape) and never reveal an edge of a cover-fitted frame: start and end framings
 * both cover the canvas, and every keyframe track shares one easing, so each frame in
 * between is a convex mix of the two and covers it too.
 */
import type { AssetSubject, Easing, Keyframe, Us } from '../schema.ts'
const CANVAS_W = 1080
const CANVAS_H = 1920

export type PhotoMove = 'in' | 'out' | 'left' | 'right' | 'up' | 'down' | 'still'

/** Normalised point of interest in the photo (0..1 of its width / height). */
export interface Focus {
  x: number
  y: number
  /**
   * The subject's box (0..1, top-left + size). Every framing keeps as much of it on screen
   * as the canvas allows, and zoom-ins stop before cropping into it.
   */
  box?: { x: number; y: number; w: number; h: number }
  /** The face, when one was found. */
  head?: { x: number; y: number; w: number; h: number }
  /** An animal too wide for an upright frame, its head not found. */
  cut?: boolean
  /** The box is of faces: whoever is at its side is somebody. */
  people?: boolean
}

/** A focus from an asset's subject analysis (weak saliency results lean to the centre). */
export function subjectFocus(s: AssetSubject | undefined): Focus | undefined {
  if (!s) return undefined
  if (s.source === 'saliency' && s.confidence < 0.25) {
    // Nothing clearly stands out: only nudge toward it.
    return { x: (s.fx + DEFAULT_FOCUS.x) / 2, y: (s.fy + DEFAULT_FOCUS.y) / 2 }
  }
  return {
    x: s.fx,
    y: s.fy,
    box: { x: s.x, y: s.y, w: s.w, h: s.h },
    ...(s.source === 'face' ? { people: true } : {}),
  }
}

/** Margin (canvas px) kept between the subject box and the canvas edge where possible. */
const SUBJECT_MARGIN = 40
/**
 * How much further over an edge (canvas px) than in the photo standing still somebody may ever be:
 * the box begins well beside the face, so nothing of anybody is missing.
 */
const OUT_MOST = 24

export interface PhotoMotionInput {
  move: PhotoMove
  duration: Us
  /** Source size (unknown → assumed 9:16). */
  width?: number
  height?: number
  focus?: Focus
  /** Frame the subject from the start instead of drifting from the image centre. */
  lockFocus?: boolean
  /** Zoom change of in/out (e.g. 0.1 = 10 %). */
  zoom: number
  /** Pan travel in canvas px. */
  travel: number
  easing: Easing
  /** Scale the move starts from (a punch-in second half starts tighter). */
  base?: number
  /** Clip-relative time of a quick punch-in on a downbeat. */
  punchAt?: Us
}

export interface PhotoMotion {
  scale: Keyframe[]
  x: Keyframe[]
  y: Keyframe[]
}

const PUNCH: Us = 90_000
const PUNCH_FACTOR = 1.08
const r4 = (v: number): number => Math.round(v * 10_000) / 10_000
const r1 = (v: number): number => Math.round(v * 10) / 10

/** Scale-1 size of a cover-fitted frame on the canvas. */
export function coverSize(width?: number, height?: number): { w: number; h: number } {
  const w = width && width > 0 ? width : CANVAS_W
  const h = height && height > 0 ? height : CANVAS_H
  const k = Math.max(CANVAS_W / w, CANVAS_H / h)
  return { w: w * k, h: h * k }
}

/** Where a subject usually is when nothing was detected: centre, a little above middle. */
export const DEFAULT_FOCUS: Focus = { x: 0.5, y: 0.42 }

/** Moves that suit the photo's shape, best first (pans need room to travel). */
export function movesFor(
  width?: number,
  height?: number,
  focus: Focus = DEFAULT_FOCUS,
): PhotoMove[] {
  const { w, h } = coverSize(width, height)
  const side: PhotoMove = focus.x >= 0.5 ? 'right' : 'left'
  const other: PhotoMove = side === 'right' ? 'left' : 'right'
  if (w > CANVAS_W * 1.15) return [side, 'in', other, 'out']
  const vert: PhotoMove = focus.y >= 0.5 ? 'down' : 'up'
  if (h > CANVAS_H * 1.15) return [vert, 'in', vert === 'up' ? 'down' : 'up', 'out']
  return ['in', 'out', side, other]
}

interface Frame {
  s: number
  dx: number
  dy: number
}

/** How near (`most`) and where the photo may be for whoever is in `box` to stay as whole as at `rest`. */
function holdFor(box: NonNullable<Focus['box']>, w: number, h: number, rest: Frame) {
  // Shoulders may go out below, a chin may not.
  const [x0, x1, y0, y1] = [
    box.x - 0.5,
    box.x + box.w - 0.5,
    box.y - 0.5,
    box.y + 0.8 * box.h - 0.5,
  ]
  const [X, Y] = [CANVAS_W / 2, CANVAS_H / 2]
  const may = (over: number): number => Math.max(0, over) + OUT_MOST
  const left = may(-X - rest.dx - x0 * w * rest.s)
  const right = may(rest.dx + x1 * w * rest.s - X)
  const above = may(-Y - rest.dy - y0 * h * rest.s)
  const below = may(rest.dy + y1 * h * rest.s - Y)
  const at = (s: number) => ({
    x: [-X - x0 * w * s - left, X - x1 * w * s + right] as const,
    y: [-Y - y0 * h * s - above, Y - y1 * h * s + below] as const,
  })
  const within = (v: number, [lo, hi]: readonly [number, number]): boolean =>
    v >= lo - 1 && v <= hi + 1
  return {
    at,
    has: ({ s, dx, dy }: Frame): boolean => within(dx, at(s).x) && within(dy, at(s).y),
    most: Math.max(
      1,
      Math.min(
        (CANVAS_W + left + right) / (box.w * w),
        (CANVAS_H + above + below) / (0.8 * box.h * h),
      ),
    ),
  }
}

/** Keyframes for one photo move. */
export function photoMotion(i: PhotoMotionInput): PhotoMotion {
  const { w, h } = coverSize(i.width, i.height)
  const f = i.focus ?? DEFAULT_FOCUS
  const base = Math.max(1, i.base ?? 1)
  const slackX = (s: number): number => Math.max(0, (w * s - CANVAS_W) / 2)
  const slackY = (s: number): number => Math.max(0, (h * s - CANVAS_H) / 2)
  const clampX = (dx: number, s: number): number => Math.max(-slackX(s), Math.min(slackX(s), dx))
  const clampY = (dy: number, s: number): number => Math.max(-slackY(s), Math.min(slackY(s), dy))
  const box = f.box
  /**
   * Offset `d` moved just enough that the box [u0, u1] (0..1 of `size`) sits on the canvas
   * with a margin; a box larger than the canvas is centred on the focus (`centred`).
   */
  const keep = (
    d: number,
    s: number,
    size: number,
    canvas: number,
    u0: number,
    u1: number,
    centred: number,
  ): number => {
    const span = (u1 - u0) * size * s
    if (span > canvas) return centred
    const m = Math.min(SUBJECT_MARGIN, (canvas - span) / 2)
    const lo = m - canvas / 2 - (u0 - 0.5) * size * s
    const hi = canvas / 2 - m - (u1 - 0.5) * size * s
    return Math.min(hi, Math.max(lo, d))
  }
  /**
   * Framing at scale `s` that brings the focus toward the centre (by `amount` 0..1) while
   * keeping the subject box on screen, never past the photo's edges.
   */
  const onFocus = (s: number, amount = 1): Frame => {
    const cx = -(f.x - 0.5) * w * s
    const cy = -(f.y - 0.5) * h * s
    let dx = cx * amount
    let dy = cy * amount
    if (box) {
      dx = keep(dx, s, w, CANVAS_W, box.x, box.x + box.w, cx)
      dy = keep(dy, s, h, CANVAS_H, box.y, box.y + box.h, cy)
    }
    return { s, dx: clampX(dx, s), dy: clampY(dy, s) }
  }
  const zoom = Math.max(0, i.zoom)
  /** The camera may go this near, and there from here to there, without cutting anybody off. */
  const held =
    box && (f.people || box.w * w <= CANVAS_W) ? holdFor(box, w, h, onFocus(1)) : undefined
  // A zoom-in stops before it crops into the subject (a small push always remains).
  const fits = box
    ? Math.min(CANVAS_W / Math.max(1, box.w * w), CANVAS_H / Math.max(1, box.h * h))
    : Infinity
  const tight = Math.max(base * (1 + Math.min(zoom, 0.04)), Math.min(base * (1 + zoom), fits))
  let a: Frame
  let b: Frame
  switch (i.move) {
    case 'in':
      a = onFocus(base, i.lockFocus ? 1 : 0.35)
      b = onFocus(tight)
      break
    case 'out':
      a = onFocus(tight)
      b = onFocus(base, i.lockFocus ? 1 : 0.35)
      break
    case 'left':
    case 'right': {
      // Enough zoom for the travel, then end on the subject and start `travel` away.
      const need = (CANVAS_W + Math.max(0, i.travel)) / w
      const s = Math.max(base * 1.04, Math.min(base * 1.25, need))
      const dir = i.move === 'right' ? 1 : -1
      // Camera moves right → the photo slides left: dx falls over the shot. End on the
      // subject; when the edge is in the way, keep the travel and end as close as it allows.
      let end = onFocus(s).dx
      let start = clampX(end + dir * i.travel, s)
      if (Math.abs(start - end) < i.travel * 0.9) end = clampX(start - dir * i.travel, s)
      const over = box && !f.people ? box.w * w * s - CANVAS_W : 0
      if (box && over > 0) {
        // A subject wider than the canvas: travel along it, from one end toward the other.
        const mid = -(box.x + box.w / 2 - 0.5) * w * s
        const half = Math.min(over / 2 + SUBJECT_MARGIN, ((i.duration / 1_000_000) * 600) / 2)
        start = clampX(mid + dir * half, s)
        end = clampX(mid - dir * half, s)
      }
      a = { s, dx: start, dy: onFocus(s).dy }
      b = { s, dx: end, dy: onFocus(s).dy }
      break
    }
    case 'up':
    case 'down': {
      const need = (CANVAS_H + Math.max(0, i.travel)) / h
      const s = Math.max(base * 1.04, Math.min(base * 1.25, need))
      const dir = i.move === 'down' ? 1 : -1
      let end = onFocus(s).dy
      const start = clampY(end + dir * i.travel, s)
      if (Math.abs(start - end) < i.travel * 0.9) end = clampY(start - dir * i.travel, s)
      a = { s, dx: onFocus(s).dx, dy: start }
      b = { s, dx: onFocus(s).dx, dy: end }
      break
    }
    case 'still':
      a = onFocus(base, i.lockFocus ? 1 : 0.6)
      b = a
      break
  }
  if (held) {
    // As much of the zoom as there is room for, from further away when it began too near.
    const near = Math.min(Math.max(a.s, b.s), held.most)
    const far = Math.max(1, near * (Math.min(a.s, b.s) / Math.max(a.s, b.s)))
    const at = (from: Frame, s: number, slide = 0): Frame => {
      const { x, y } = held.at(s)
      const k = s / from.s
      const within = (v: number, [lo, hi]: readonly [number, number]) =>
        Math.min(hi, Math.max(lo, v))
      const across = i.move === 'left' || i.move === 'right'
      return {
        s,
        dx: clampX(within(from.dx * k + (across ? slide : 0), x), s),
        dy: clampY(within(from.dy * k + (across ? 0 : slide), y), s),
      }
    }
    const [from, to] = [a, b]
    a = at(from, from.s <= to.s ? far : near)
    b = at(to, from.s <= to.s ? near : far)
    if (i.move !== 'in' && i.move !== 'out' && i.move !== 'still') {
      // The same way along, on the side where there is room for it.
      const way = Math.hypot(to.dx - from.dx, to.dy - from.dy)
      const go = i.move === 'left' || i.move === 'up' ? way : -way
      b = at(a, a.s, go)
      a = at(b, b.s, -go)
      if (Math.hypot(b.dx - a.dx, b.dy - a.dy) < way * 0.4)
        return photoMotion({ ...i, move: i.move === 'left' || i.move === 'up' ? 'out' : 'in' })
    }
  }
  const d = Math.max(1, i.duration)
  // A punch keeps every track linear so the punched scale stays above the plain move's.
  const easing: Easing = i.punchAt !== undefined ? 'linear' : i.easing
  const key = (t: Us, v: number, easing: Easing): Keyframe => ({ t, value: v, easing })
  const track = (va: number, vb: number, round: (v: number) => number): Keyframe[] => [
    key(0, round(va), 'linear'),
    key(d, round(vb), easing),
  ]
  const out: PhotoMotion = {
    scale: track(a.s, b.s, r4),
    x: track(CANVAS_W / 2 + a.dx, CANVAS_W / 2 + b.dx, r1),
    y: track(CANVAS_H / 2 + a.dy, CANVAS_H / 2 + b.dy, r1),
  }
  const punch =
    i.punchAt !== undefined &&
    i.punchAt > PUNCH &&
    i.punchAt < d - 2 * PUNCH &&
    // The step on the beat only where everybody stays in the picture.
    (!held || [a, b].every((at) => held.has({ ...at, s: at.s * PUNCH_FACTOR })))
  if (punch && i.punchAt !== undefined) {
    // A quick punch-in on the downbeat: scale steps up and keeps moving from there. Only
    // ever zooms further in, so the frame still covers the canvas.
    const t = Math.round(i.punchAt)
    const p = t / d
    const at = a.s + (b.s - a.s) * p
    const after = at * PUNCH_FACTOR
    const endS = b.s * PUNCH_FACTOR
    out.scale = [
      key(0, r4(a.s), 'linear'),
      key(t, r4(at), 'linear'),
      key(t + PUNCH, r4(after), 'linear'),
      key(d, r4(endS), 'linear'),
    ]
  }
  return out
}

/** Whether whoever is in the photo is in it as much at every one of these framings as when it stands still. */
export function staysIn(
  f: Focus | undefined,
  size: { width?: number | undefined; height?: number | undefined },
  framings: readonly { scale: number; x: number; y: number }[],
): boolean {
  const { w, h } = coverSize(size.width, size.height)
  if (!f?.box || !(f.people || f.box.w * w <= CANVAS_W)) return true
  const still = photoMotion({
    move: 'still',
    lockFocus: true,
    duration: 1,
    ...(size.width ? { width: size.width } : {}),
    ...(size.height ? { height: size.height } : {}),
    focus: f,
    zoom: 0,
    travel: 0,
    easing: 'linear',
  })
  const rest = {
    s: 1,
    dx: still.x[0]!.value - CANVAS_W / 2,
    dy: still.y[0]!.value - CANVAS_H / 2,
  }
  const held = holdFor(f.box, w, h, rest)
  return framings.every(({ scale, x, y }) =>
    held.has({ s: scale, dx: x - CANVAS_W / 2, dy: y - CANVAS_H / 2 }),
  )
}

/** Classifies keyframed motion back into a move (variety report, tests). */
export function classifyMove(m: {
  scale: readonly Keyframe[]
  x: readonly Keyframe[]
  y: readonly Keyframe[]
}): PhotoMove {
  const delta = (k: readonly Keyframe[]): number =>
    k.length >= 2 ? k.at(-1)!.value - k[0]!.value : 0
  // A punch-in (4 scale keys: move, step, move) is not part of the move itself.
  const k = m.scale
  const ds = k.length === 4 ? k[1]!.value - k[0]!.value + (k[3]!.value - k[2]!.value) : delta(k)
  const dx = delta(m.x)
  const dy = delta(m.y)
  // Pans hold their scale; a zoom (with the drift that frames the subject) is a zoom.
  if (Math.abs(ds) >= 0.02) return ds > 0 ? 'in' : 'out'
  if (Math.abs(dx) >= 12 && Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? 'right' : 'left'
  if (Math.abs(dy) >= 12) return dy < 0 ? 'down' : 'up'
  return 'still'
}
