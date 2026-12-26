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

/** Share of the canvas height a fitted shot fills: a picture, not a strip between two bars. */
const WHOLE_H = 0.58
/** Air left past the head end of a body. */
const AIR = 0.03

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

/** Nobody's face at either end of a shot of an animal too wide for the canvas. */
export const isHeadless = (start: Focus | undefined, end: Focus | undefined): boolean =>
  !start?.head && !end?.head && !!(start ?? end)?.cut

/**
 * Which end of a body its head is likely at (-1 left, 1 right, 0 unknown). A single look can
 * take a tail for a head, so all looks at the take vote. A face near the middle of its body, turned to the camera, tells
 * nothing.
 */
export function headEnd(looks: readonly Sighting[], t: Us, scenes: readonly Us[] = []): -1 | 0 | 1 {
  let votes = 0
  for (const { at, focus } of looks) {
    if (!focus?.box || !(focus.cut || focus.head)) continue
    if (scenes.some((c) => c > Math.min(at, t) && c <= Math.max(at, t))) continue
    const x = focus.head ? focus.head.x + focus.head.w / 2 : focus.x
    const lean = x - (focus.box.x + focus.box.w / 2)
    if (Math.abs(lean) > focus.box.w * 0.15) votes += Math.sign(lean)
  }
  return votes < 0 ? -1 : votes > 0 ? 1 : 0
}

/** Centre of a view `visible` wide (share of the frame) on the head end of a body. */
const atEnd = (box: { x: number; w: number }, end: -1 | 0 | 1, visible: number): number => {
  if (!end || box.w <= visible) return box.x + box.w / 2
  return end < 0 ? box.x - AIR + visible / 2 : box.x + box.w + AIR - visible / 2
}

/**
 * Enlargement of a fitted shot. One value per footage shape, never 1 nor a close-up's, so a
 * re-run knows it from a fit the creator chose.
 */
export const wholeScale = (asset: Pick<Asset, 'width' | 'height'> | undefined): number => {
  const strip = CANVAS_W * ((asset?.height || 9) / (asset?.width || 16))
  const s = Math.round(Math.max(1.05, (CANVAS_H * WHOLE_H) / strip) * 100) / 100
  return CLOSE_UPS.includes(s) ? s + 0.01 : s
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
 * head was not found may be fitted, on a blurred backdrop; otherwise the `end` of it where the
 * head likely is fills the canvas.
 */
export function frameShot(
  asset: Asset | undefined,
  start: Focus | undefined,
  end: Focus | undefined,
  duration: Us,
  o: { close: boolean; whole: boolean; end?: -1 | 0 | 1 },
): Framing {
  const { w, h } = coverSize(asset?.width, asset?.height)
  const middle = { x: CANVAS_W / 2, y: CANVAS_H / 2 }
  const near = closeUp(asset)
  const known = start?.head ? start : end?.head ? end : (start ?? end)
  if (!known) {
    const s = o.close && near ? CLOSE_UPS.at(-1)! : 1
    return { fit: 'cover', scale: s, from: middle, to: middle }
  }
  if (isHeadless(start, end) && known.box) {
    const scale = o.whole ? wholeScale(asset) : 1
    const width = (o.whole ? CANVAS_W : w) * scale
    const room = (width - CANVAS_W) / 2
    const dx = -(atEnd(known.box, o.end ?? 0, CANVAS_W / width) - 0.5) * width
    const at = {
      x: Math.round(middle.x + Math.max(-room, Math.min(room, dx))),
      y: middle.y,
    }
    return { fit: o.whole ? 'contain' : 'cover', scale, from: at, to: at }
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
export const isOwnFraming = (c: MediaClip, asset?: Pick<Asset, 'width' | 'height'>): boolean =>
  c.type === 'video' &&
  c.motionOrigin?.by === 'autoedit' &&
  (c.fit === 'contain'
    ? c.transform.scale.value === wholeScale(asset)
    : [1, ...CLOSE_UPS].includes(c.transform.scale.value))

/** This much of its long side may be off the canvas without a photo reading as cut off. */
export const LOSS = 0.16
/**
 * A photo stands whole in the canvas when it is added, unless filling it costs next to nothing:
 * a wide one would lose more than half of itself. One whose size is not known yet does too.
 */
export const photoFit = (asset: Pick<Asset, 'width' | 'height'>): 'cover' | 'contain' => {
  if (!asset.width || !asset.height) return 'contain'
  const { w, h } = coverSize(asset.width, asset.height)
  return 1 - Math.min(CANVAS_W / w, CANVAS_H / h) > LOSS ? 'contain' : 'cover'
}
/** Just as it was added: nobody has framed it yet. */
export const isUntouchedPhoto = (c: MediaClip): boolean => {
  const t = c.transform
  return (
    c.type === 'image' &&
    c.fit === 'contain' &&
    !c.origin &&
    !Object.values(c.crop).some(Boolean) &&
    // An animation says nothing about the framing, and an edit does not take it over.
    t.x.value === CANVAS_W / 2 &&
    t.y.value === CANVAS_H / 2 &&
    t.scale.value === 1 &&
    t.rotation.value === 0
  )
}
