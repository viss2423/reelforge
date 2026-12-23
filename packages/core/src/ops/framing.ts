/**
 * Framing of footage in the upright canvas: which part of a wide frame a shot shows, and how
 * close. A shot follows its subject, frames the head of one that is too wide for the canvas,
 * and is closer or wider than the previous shot of the same recording, so two cuts of one take
 * read as two shots.
 */
import type { Asset, MediaClip, Us } from '../schema.ts'
import { coverSize, photoMotion, type Focus } from './kenburns.ts'

/** What was in shot at a source time; no focus: nobody. */
export interface Sighting {
  assetId: string
  at: Us
  focus?: Focus
}

const CANVAS_W = 1080
const CANVAS_H = 1920
/** Two looks this far apart still describe the time between them. */
const BETWEEN: Us = 3_600_000
/** How long a single look stays true. */
const NEAR: Us = 2_600_000
/** Fastest the frame follows a subject (canvas px per second). */
const FOLLOW = 420
/** Smaller changes of place are left alone. */
const STEADY = 70
/** Closer framings, best first. Fixed steps, so a re-run recognises its own. */
export const CLOSE_UPS: readonly number[] = [1.35, 1.2]
/** Footage enlarged more than this looks soft on a phone. */
const MAX_ENLARGE = 2.5

const mix = (a: number, b: number, p: number): number => a + (b - a) * p

/** The subject at source time `t`, from the looks taken around it. */
export function focusAt(
  looks: readonly Sighting[],
  t: Us,
  scenes: readonly Us[] = [],
): Focus | undefined {
  const same = (s: Sighting): boolean =>
    !scenes.some((c) => c > Math.min(s.at, t) && c <= Math.max(s.at, t))
  let before: Sighting | undefined
  let after: Sighting | undefined
  for (const s of looks) {
    if (!same(s)) continue
    if (s.at <= t) before = !before || s.at > before.at ? s : before
    else after = !after || s.at < after.at ? s : after
  }
  const a = before?.focus
  const b = after?.focus
  if (before && after && after.at - before.at <= BETWEEN && a?.box && b?.box)
    if (!a.cut && !b.cut && !a.head && !b.head && Math.abs(a.x - b.x) < 0.35) {
      const p = (t - before.at) / (after.at - before.at)
      return {
        x: mix(a.x, b.x, p),
        y: mix(a.y, b.y, p),
        box: {
          x: mix(a.box.x, b.box.x, p),
          y: mix(a.box.y, b.box.y, p),
          w: mix(a.box.w, b.box.w, p),
          h: mix(a.box.h, b.box.h, p),
        },
      }
    }
  const near = [before, after]
    .filter((s) => s !== undefined)
    .toSorted((x, y) => Math.abs(x.at - t) - Math.abs(y.at - t))[0]
  return near && Math.abs(near.at - t) <= NEAR ? near.focus : undefined
}

export interface Framing {
  fit: 'cover' | 'contain'
  scale: number
  /** Picture centre on the canvas at the start and the end of the shot. */
  from: { x: number; y: number }
  to: { x: number; y: number }
}

/** The closest framing the footage is sharp enough for; undefined when it is not. */
const closeUp = (asset: Asset | undefined): number | undefined => {
  if (!asset?.width) return undefined
  const enlarged = coverSize(asset.width, asset.height).w / asset.width
  return CLOSE_UPS.find((s) => s * enlarged <= MAX_ENLARGE)
}

/**
 * How to show a shot whose subject is at `start` when it begins and at `end` when it ends.
 * `close`: come closer, when the subject and the footage allow it. `whole`: a subject whose
 * head was not found may be shown whole, on a blurred backdrop.
 */
export function frameShot(
  asset: Asset | undefined,
  start: Focus | undefined,
  end: Focus | undefined,
  duration: Us,
  o: { close: boolean; whole: boolean },
): Framing {
  const { w, h } = coverSize(asset?.width, asset?.height)
  const middle = { x: CANVAS_W / 2, y: CANVAS_H / 2 }
  const near = closeUp(asset)
  const known = start?.head ? start : end?.head ? end : (start ?? end)
  if (!known) {
    const s = o.close && near ? CLOSE_UPS.at(-1)! : 1
    return { fit: 'cover', scale: s, from: middle, to: middle }
  }
  if (known.cut && o.whole && known.box) {
    // Whole, and only a little larger: it moves, and its head must not leave the picture.
    const scale = Math.round(Math.max(1, Math.min(1.15, 0.94 / known.box.w)) * 100) / 100
    const room = (CANVAS_W * (scale - 1)) / 2
    const dx = -(known.box.x + known.box.w / 2 - 0.5) * CANVAS_W * scale
    const at = {
      x: Math.round(middle.x + Math.max(-room, Math.min(room, dx))),
      y: middle.y,
    }
    return { fit: 'contain', scale, from: at, to: at }
  }
  const { head, box } = known
  let scale = 1
  let a = start && !start.cut ? start : known
  let b = end && !end.cut ? end : known
  if (head) {
    a = known
    b = known
  }
  if (o.close && near && !known.cut) {
    const fits = (f: Focus): boolean =>
      !!f.box && f.box.w * w * near <= CANVAS_W * 0.92 && f.box.h * h * near <= CANVAS_H * 0.92
    if (head) {
      scale = near
      // Room around the head, and the body under it.
      const pad = { x: head.x - head.w * 0.3, y: head.y - head.h * 0.35 }
      a = {
        x: head.x + head.w / 2,
        y: head.y + head.h,
        box: {
          x: Math.max(0, pad.x),
          y: Math.max(0, pad.y),
          w: head.w * 1.6,
          h: head.h * 1.7,
        },
      }
      b = a
    } else if (box && fits(a) && fits(b)) scale = near
  }
  const place = (focus: Focus): { x: number; y: number } => {
    const m = photoMotion({
      move: 'still',
      lockFocus: true,
      duration,
      ...(asset?.width ? { width: asset.width } : {}),
      ...(asset?.height ? { height: asset.height } : {}),
      focus,
      base: scale,
      zoom: 0,
      travel: 0,
      easing: 'linear',
    })
    return { x: m.x[0]!.value, y: m.y[0]!.value }
  }
  let from = place(a)
  let to = place(b)
  const shift = Math.hypot(to.x - from.x, to.y - from.y)
  const mid = { x: Math.round((from.x + to.x) / 2), y: Math.round((from.y + to.y) / 2) }
  if (shift < STEADY) from = to = shift ? mid : from
  else {
    const most = (FOLLOW * duration) / 1_000_000
    if (shift > most) {
      const k = most / shift / 2
      const [f, t] = [from, to]
      from = { x: Math.round(mid.x + (f.x - t.x) * k), y: Math.round(mid.y + (f.y - t.y) * k) }
      to = { x: Math.round(mid.x + (t.x - f.x) * k), y: Math.round(mid.y + (t.y - f.y) * k) }
    }
  }
  return { fit: 'cover', scale, from, to }
}

/** True for a framing an earlier run chose (not one the creator set). */
export const isOwnFraming = (c: MediaClip): boolean =>
  c.type === 'video' &&
  c.motionOrigin?.by === 'autoedit' &&
  (c.fit === 'contain'
    ? c.transform.scale.value > 1
    : [1, ...CLOSE_UPS].includes(c.transform.scale.value))
