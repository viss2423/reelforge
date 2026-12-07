/**
 * Photo motion for Auto edit: Ken Burns moves as ordinary transform keyframes (scale, x, y)
 * so the preview and the export already play them and the user can edit them. Moves are
 * framed on the photo's subject (a focus point when known, else a sensible default for the
 * image's shape) and never reveal an edge of a cover-fitted frame: start and end framings
 * both cover the canvas, and every keyframe track shares one easing, so each frame in
 * between is a convex mix of the two and covers it too.
 */
import type { Easing, Keyframe, Us } from '../schema.ts'
const CANVAS_W = 1080
const CANVAS_H = 1920

export type PhotoMove = 'in' | 'out' | 'left' | 'right' | 'up' | 'down' | 'still'

/** Normalised point of interest in the photo (0..1 of its width / height). */
export interface Focus {
  x: number
  y: number
}

export interface PhotoMotionInput {
  move: PhotoMove
  duration: Us
  /** Source size (unknown → assumed 9:16). */
  width?: number
  height?: number
  focus?: Focus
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

/** Keyframes for one photo move. */
export function photoMotion(i: PhotoMotionInput): PhotoMotion {
  const { w, h } = coverSize(i.width, i.height)
  const f = i.focus ?? DEFAULT_FOCUS
  const base = Math.max(1, i.base ?? 1)
  const slackX = (s: number): number => Math.max(0, (w * s - CANVAS_W) / 2)
  const slackY = (s: number): number => Math.max(0, (h * s - CANVAS_H) / 2)
  const clampX = (dx: number, s: number): number => Math.max(-slackX(s), Math.min(slackX(s), dx))
  const clampY = (dy: number, s: number): number => Math.max(-slackY(s), Math.min(slackY(s), dy))
  /** Framing at scale `s` that brings the focus toward the centre (by `amount` 0..1). */
  const onFocus = (s: number, amount = 1): Frame => ({
    s,
    dx: clampX(-(f.x - 0.5) * w * s * amount, s),
    dy: clampY(-(f.y - 0.5) * h * s * amount, s),
  })
  const zoom = Math.max(0, i.zoom)
  let a: Frame
  let b: Frame
  switch (i.move) {
    case 'in':
      a = onFocus(base, 0.35)
      b = onFocus(base * (1 + zoom))
      break
    case 'out':
      a = onFocus(base * (1 + zoom))
      b = onFocus(base, 0.35)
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
      const start = clampX(end + dir * i.travel, s)
      if (Math.abs(start - end) < i.travel * 0.9) end = clampX(start - dir * i.travel, s)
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
      a = onFocus(base, 0.6)
      b = a
      break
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
  if (i.punchAt !== undefined && i.punchAt > PUNCH && i.punchAt < d - 2 * PUNCH) {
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
