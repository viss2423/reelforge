/**
 * Pictures that move as one: a camera over photos that lie on each other. Each of them warped by
 * itself costs as much as the canvas, up to five times a frame, though most of it is under the
 * others. Here they are laid on each other once, as large as the camera will see them, and only
 * the finished picture is warped: as dear as one photo with a slow zoom.
 */
import type { MediaClip, StickerClip } from '../schema.ts'
import { activeBackground } from './visual.ts'
import { filter } from './escape.ts'
import { num } from './expr.ts'
import { perspectiveFilter, rotateZoomInverse } from './geometry.ts'
import { clipWindow, frameSpan, type ClipWindow, type FrameSpan } from './layout.ts'
import {
  CANVAS_H,
  CANVAS_W,
  clipMotion,
  croppedSize,
  decodeMedia,
  edgeOf,
  even,
  fitSize,
  framesToUs,
  holdStill,
  localTime,
  printedBorder,
  resolveSource,
  ROUNDING,
  solidPicture,
  type ClipMotion,
  type VideoEnv,
  type VisualSource,
} from './visual.ts'

/** How far (canvas px) a picture may be from where the others would take it. */
const APART = 0.8
/** A stretch in which the camera comes this much nearer is laid out in one size. */
const STEP = Math.SQRT2
/** Shorter ones are not worth a layout of their own. */
const LEAST = 5
/** The most pixels a layout has for each of the canvas, along one side. */
const DETAIL = 1.2

interface Member {
  clip: MediaClip
  src: VisualSource
  motion: ClipMotion
  /** Its middle and its size where they all lie, in canvas px as the lowest one has at first. */
  x: number
  y: number
  w: number
  h: number
  /** Canvas px of its own (scale 1) for one of those. */
  unit: number
}
/** Where the camera is in a frame: the point they lie around, and how near. */
interface Seen {
  x: number
  y: number
  k: number
}

/** One that nothing changes but its place and size, all the time, and that hides what is under it. */
function plain(
  env: VideoEnv,
  clip: MediaClip | StickerClip,
  part: FrameSpan,
):
  | { clip: MediaClip; src: VisualSource; motion: ClipMotion; base: { w: number; h: number } }
  | undefined {
  if (clip.type === 'sticker' || clip.backdrop || clip.blendMode !== 'normal') return undefined
  if (clip.effects.length || clip.chromaKey?.enabled) return undefined
  const span = frameSpan(clip.start, clip.duration, env.fps)
  if (span.start > part.start || span.end < part.end) return undefined
  const src = resolveSource(env.ctx, clip)
  if (!src || (src.kind === 'image' && !solidPicture(src.asset))) return undefined
  if (activeBackground(env.ctx, clip)) return undefined
  const cs = croppedSize(src, clip)
  const base = fitSize(clip.fit, cs.w, cs.h)
  const motion = clipMotion(clip, [], base.w, env.ctx)
  if (motion.rot.constant !== 0 || (motion.opacity.constant ?? 0) < 0.999) return undefined
  return { clip, src, motion, base }
}

/** The lowest of `clips` that lie still under one camera, with where it is in every frame. */
function under(
  env: VideoEnv,
  clips: readonly (MediaClip | StickerClip)[],
  part: FrameSpan,
): { members: Member[]; way: Seen[] } | undefined {
  const lowest = clips[0] && plain(env, clips[0], part)
  // (At one size a layer is worked out once anyway.)
  if (!lowest || lowest.motion.z.constant !== undefined) return undefined
  const frames = part.end - part.start
  /** The time in a clip at a frame of the part. */
  const timeOf = (clip: MediaClip): ((k: number) => number) => {
    const { head } = clipWindow(frameSpan(clip.start, clip.duration, env.fps), part)!
    return (k) => framesToUs(head + k, env.fps)
  }
  const at = timeOf(lowest.clip)
  const first = lowest.motion.z.at(at(0))
  const way = Array.from({ length: frames }, (_, k): Seen => {
    const t = at(k)
    const { cx, cy, z } = lowest.motion
    return { x: cx.at(t), y: cy.at(t), k: z.at(t) / first }
  })
  // Where they are largest their places are known best.
  const near = way.reduce((best, s, k) => (s.k > way[best]!.k ? k : best), 0)
  const members: Member[] = []
  for (const clip of clips) {
    const p = plain(env, clip, part)
    if (!p) break
    const { cx, cy, z } = p.motion
    const t = timeOf(p.clip)
    const from = way[near]!
    const unit = z.at(t(near)) / from.k
    const x = (cx.at(t(near)) - from.x) / from.k
    const y = (cy.at(t(near)) - from.y) / from.k
    const half = Math.max(p.base.w, p.base.h) / 2
    const together = way.every(
      (s, k) =>
        Math.abs(s.x + x * s.k - cx.at(t(k))) < APART &&
        Math.abs(s.y + y * s.k - cy.at(t(k))) < APART &&
        Math.abs(unit * s.k - z.at(t(k))) * half < APART,
    )
    if (!together) break
    members.push({
      clip: p.clip,
      src: p.src,
      motion: p.motion,
      x,
      y,
      unit,
      w: p.base.w * unit,
      h: p.base.h * unit,
    })
  }
  return members.length ? { members, way } : undefined
}

/** Whether they leave nothing of the canvas free, in any frame. */
function covered(members: readonly Member[], way: readonly Seen[]): boolean {
  return way.every((s) => {
    const boxes = members.map((m) => ({
      x0: Math.max(0, s.x + (m.x - m.w / 2) * s.k - ROUNDING),
      x1: Math.min(CANVAS_W, s.x + (m.x + m.w / 2) * s.k + ROUNDING),
      y0: Math.max(0, s.y + (m.y - m.h / 2) * s.k - ROUNDING),
      y1: Math.min(CANVAS_H, s.y + (m.y + m.h / 2) * s.k + ROUNDING),
    }))
    const cuts = [0, ...boxes.flatMap((b) => [b.x0, b.x1]), CANVAS_W].toSorted((a, b) => a - b)
    return cuts.every((x0, i) => {
      const x1 = cuts[i + 1] ?? x0
      if (x1 - x0 < 1e-6) return true
      const on = boxes.filter((b) => b.x0 <= x0 && b.x1 >= x1).toSorted((a, b) => a.y0 - b.y0)
      return on.reduce((y, b) => (b.y0 <= y ? Math.max(y, b.y1) : y), 0) >= CANVAS_H
    })
  })
}

/** Stretches of the way in which the size changes little enough for one layout. */
function stretches(way: readonly Seen[]): FrameSpan[] {
  const out: FrameSpan[] = []
  let [lo, hi] = [0, 0]
  way.forEach(({ k }, i) => {
    const last = out.at(-1)
    const [a, b] = [Math.min(lo, k), Math.max(hi, k)]
    if (last && b / a <= STEP) {
      last.end = i + 1
      lo = a
      hi = b
      return
    }
    out.push({ start: i, end: i + 1 })
    lo = hi = k
  })
  return out.reduce<FrameSpan[]>((done, s) => {
    const last = done.at(-1)
    if (last && (s.end - s.start < LEAST || last.end - last.start < LEAST)) last.end = s.end
    else done.push({ ...s })
    return done
  }, [])
}

/** The part of the layout that a member takes, and what of it can be seen. */
interface Place {
  m: Member
  x0: number
  y0: number
  x1: number
  y1: number
}

/** One stretch: they are laid out once (with a video among them once a frame), then warped. */
function drawStretch(
  env: VideoEnv,
  members: readonly Member[],
  way: readonly Seen[],
  part: FrameSpan,
  span: FrameSpan,
): string {
  const { g, W, H, S, fps } = env
  const frames = span.end - span.start
  const seen = way.slice(span.start, span.end)
  const reach = {
    x0: Math.min(...seen.map((s) => -s.x / s.k)),
    x1: Math.max(...seen.map((s) => (CANVAS_W - s.x) / s.k)),
    y0: Math.min(...seen.map((s) => -s.y / s.k)),
    y1: Math.max(...seen.map((s) => (CANVAS_H - s.y) / s.k)),
  }
  const near = Math.max(...seen.map((s) => s.k))
  const far = Math.min(...seen.map((s) => s.k))
  /** Layout px (of the export) for each canvas px where they lie. */
  const q =
    S *
    Math.max(
      far,
      Math.min(
        near,
        (DETAIL * CANVAS_W) / (reach.x1 - reach.x0),
        (DETAIL * CANVAS_H) / (reach.y1 - reach.y0),
      ),
    )
  // (Two pixels round it for the warp.)
  const [ox, oy] = [2 * Math.floor((reach.x0 * q) / 2) - 2, 2 * Math.floor((reach.y0 * q) / 2) - 2]
  const FW = Math.max(W, even(reach.x1 * q - ox + 3))
  const FH = Math.max(H, even(reach.y1 * q - oy + 3))
  const snap = (v: number): number => 2 * Math.round(v / 2)
  const places = members.map((m): Place => ({
    m,
    x0: snap((m.x - m.w / 2) * q - ox),
    x1: snap((m.x + m.w / 2) * q - ox),
    y0: snap((m.y - m.h / 2) * q - oy),
    y1: snap((m.y + m.h / 2) * q - oy),
  }))
  const on = places
    .map((p) => ({
      p,
      x0: Math.max(0, p.x0),
      x1: Math.min(FW, p.x1),
      y0: Math.max(0, p.y0),
      y1: Math.min(FH, p.y1),
    }))
    .filter((v) => v.x1 > v.x0 && v.y1 > v.y0)
  const visible = on.filter(
    (v, i) =>
      !on.slice(i + 1).some((o) => o.x0 <= v.x0 && o.x1 >= v.x1 && o.y0 <= v.y0 && o.y1 >= v.y1),
  )
  const draw = ({ p, x0, y0, x1, y1 }: (typeof on)[number]): string => {
    const { m } = p
    const whole = clipWindow(frameSpan(m.clip.start, m.clip.duration, fps), part)!
    const win: ClipWindow = {
      start: part.start + span.start,
      frames: m.src.kind === 'image' ? 1 : frames,
      head: whole.head + span.start,
    }
    const [PW, PH] = [p.x1 - p.x0, p.y1 - p.y0]
    const cut = { PW, PH, ox: x0 - p.x0, oy: y0 - p.y0, w: x1 - x0, h: y1 - y0 }
    const region = {
      x0: cut.ox / PW,
      y0: cut.oy / PH,
      x1: (cut.ox + cut.w) / PW,
      y1: (cut.oy + cut.h) / PH,
    }
    const label = decodeMedia(env, m.clip, m.src, win, { w: cut.w, h: cut.h, region })
    const border = printedBorder(env, m.clip)
    return border ? g.chain(label, edgeOf(border, m.unit * q, cut)) : label
  }
  const hold = (l: string): string => g.chain(l, holdStill(frames, fps))
  const [lowest, ...others] = visible
  const fills = lowest && lowest.x0 === 0 && lowest.y0 === 0 && lowest.x1 === FW && lowest.y1 === FH
  /** A still so far: once a video is laid on it, it is there in every frame. */
  let still = !fills || lowest.p.m.src.kind === 'image'
  let label = fills
    ? draw(lowest)
    : g.source([
        filter('color', { c: 'black', s: `${FW}x${FH}`, r: fps }),
        'format=yuv420p',
        'trim=end_frame=1',
      ])
  for (const v of fills ? others : visible) {
    if (still && v.p.m.src.kind !== 'image') {
      label = hold(label)
      still = false
    }
    label = g.add(
      [label, draw(v)],
      [filter('overlay', { x: v.x0, y: v.y0, eval: 'init', format: 'yuv420' })],
    )[0]!
  }
  if (still) label = hold(label)
  const { motion: m, clip } = members[0]!
  const head = clipWindow(frameSpan(clip.start, clip.duration, fps), part)!.head + span.start
  const T = localTime(framesToUs(head, fps), `((in-1)/${fps})`)
  const first = m.z.at(framesToUs(head - span.start, fps))
  return g.chain(label, [
    perspectiveFilter(
      FW,
      FH,
      rotateZoomInverse({
        ocx: `(${m.cx.expr(T)}*${num(S)})`,
        ocy: `(${m.cy.expr(T)}*${num(S)})`,
        scx: num(-ox),
        scy: num(-oy),
        z: `(${m.z.expr(T)}*${num(S / (q * first), 9)})`,
        theta: undefined,
      }),
      { interpolation: 'linear' },
    ),
    FW === W && FH === H ? undefined : `crop=${W}:${H}:0:0`,
    'setsar=1',
    'format=yuv420p',
  ])
}

/**
 * Draws the lowest of `clips` (bottom one first) that move as one and fill the canvas in the whole
 * of `part`, and says how many they are. Undefined when there are none.
 */
export function drawTogether(
  env: VideoEnv,
  clips: readonly (MediaClip | StickerClip)[],
  part: FrameSpan,
): { label: string; many: number } | undefined {
  const all = under(env, clips, part)
  if (!all || !covered(all.members, all.way)) return undefined
  const { members, way } = all
  const label = env.g.concatCfr(
    stretches(way).map((span) => drawStretch(env, members, way, part, span)),
    env.fps,
  )
  return { label, many: members.length }
}
