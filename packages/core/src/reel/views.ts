/**
 * One, two or three photos do not make a reel of their own: a slow zoom on each, and every idea
 * the same. Here each is seen several times, as somebody with a camera would go around it: all of
 * it, nearer, a part beside it. So there are pictures enough for the ideas (reel/concept.ts).
 */
import type { AutoEditMoment } from '../ops/autoedit.ts'
import { coverSize } from '../ops/kenburns.ts'
import { partOf } from '../ops/part.ts'
import type { Asset, Crop, Us } from '../schema.ts'
import { LIVING, REEL_MIN } from './read.ts'

/** Most pictures that are made of so few photos. */
export const VIEWS_MOST = 8
/** About so long each of them is up: a few clear ones say more than many alike. */
const EACH: Us = 2_000_000
/** In a long reel they may come back, rather than one of them being up for longer than this. */
const LONGEST: Us = 5_000_000

/** A part shown full screen is not enlarged more than this. */
const SHARP = 1.15
/** Nor is any photo that is too small for that ever more than this, or it looks soft. */
export const SOFT = 1.35

const W = 1080
const SHAPE = 9 / 16
const NONE: Crop = { left: 0, top: 0, right: 0, bottom: 0 }

export interface Box {
  x: number
  y: number
  w: number
  h: number
}
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const r4 = (v: number): number => Math.round(v * 10_000) / 10_000

/** Somebody or an animal: what must not be cut off. */
export const isAlive = (a: Asset): boolean =>
  a.subject?.source === 'face' ||
  [...(a.read?.subjects.slice(0, 2) ?? []), ...(a.subject?.labels?.slice(0, 2) ?? [])].some((x) =>
    LIVING.has(x.replace(/^\d+ /, '')),
  )

/** What is in a view and in no other, 0..1. */
export const apart = (a: Box, b: Box): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  const both = Math.max(0, w) * Math.max(0, h)
  return 1 - both / (a.w * a.h + b.w * b.h - both)
}

/** Parts that differ less than this look like the same picture again. */
const DIFFERENT = 0.45

/** All of whoever is in the photo: hair is above the box that was found, shoulders beside it. */
export const roomFor = (s: Box): Box => {
  const x = Math.max(0, s.x - 0.06 * s.w)
  const y = Math.max(0, s.y - 0.14 * s.h)
  return { x, y, w: Math.min(1, s.x + 1.06 * s.w) - x, h: Math.min(1, s.y + 1.04 * s.h) - y }
}

export interface Parts {
  /** As much of the photo as this shape can hold, about what it is of. */
  whole: Box
  /**
   * What else there is to see, the one that says most first: whoever it is of from near, the paws
   * or hands below the head; of a view its middle and its sides. (What is beside somebody, or
   * all the way up or down, is most often empty.) Each is
   * unlike the others, and a head is in it with all of it or not at all.
   */
  others: Box[]
}

/**
 * The parts of a photo in the shape `ratio` (width by height) that say something by themselves.
 * `least`: as many of its pixels each is wide at least; `unlike`: how different they have to be.
 */
export function partsOf(a: Asset, ratio: number, least: number, unlike = DIFFERENT): Parts {
  const shape = ratio / (a.width! / a.height!)
  const full = { w: Math.min(1, shape), h: Math.min(1, 1 / shape) }
  const zoom = clamp((full.w * a.width!) / least, 1, 2.6)
  const s = a.subject ?? a.read?.subject
  const f = { x: a.subject?.fx ?? 0.5, y: a.subject?.fy ?? 0.45 }
  /** `z` times nearer than `whole`, with this point of the photo at `u`, `v` of it. */
  const at = (z: number, x: number, y: number, u = 0.5, v = 0.5): Box => {
    const [w, h] = [full.w / z, full.h / z]
    return { x: clamp(x - w * u, 0, 1 - w), y: clamp(y - h * v, 0, 1 - h), w, h }
  }
  const between = (k: number): number => 1 + (zoom - 1) * k
  const can: Box[] = []
  let whole = at(1, f.x, f.y)
  if (s && isAlive(a)) {
    const all = roomFor(s)
    /** Of a face what was found is head and shoulders, of an animal all of it. */
    const head = { ...all, h: all.h * (a.subject?.source === 'face' ? 0.85 : 0.62) }
    const [cx, foot] = [all.x + all.w / 2, head.y + head.h]
    whole = at(1, all.w <= full.w ? cx : f.x, all.h <= full.h ? all.y + all.h / 2 : all.y)
    if (all.h > full.h) whole.y = clamp(all.y, 0, 1 - full.h)
    // From near: all of the head, with a little room above it.
    const z = Math.min(zoom, full.w / (0.9 * head.w), full.h / head.h)
    if (z >= 1.12) can.push(at(z, cx, head.y, 0.5, 0))
    // Paws and hands: only of one who is upright, else it is a belly or a beard.
    const upright = all.h * a.height! > 1.7 * all.w * a.width!
    if (upright && a.subject?.source !== 'face')
      for (const k of [1, 0.6]) {
        const b = at(between(k), cx, foot, 0.5, 0)
        if (b.y >= foot - 0.01) can.push(b)
      }
    // Else all of them, but to one side.
    if (all.w < full.w * 0.8)
      for (const u of [all.w / 2 / full.w, 1 - all.w / 2 / full.w])
        can.push({ ...at(1, cx, 0, u), y: whole.y })
  } else {
    // What a view is of is most often below its middle: above it is sky.
    const low = Math.max(f.y, 0.6)
    can.push(at(zoom, f.x, a.read?.subject ? f.y : low))
    for (const z of [between(0.6), between(0.3), 1])
      for (const [x, y] of [
        [0, low],
        [1, low],
      ] as const)
        can.push(at(z, x, y))
  }
  const others: Box[] = []
  for (const b of can) if ([whole, ...others].every((o) => apart(b, o) >= unlike)) others.push(b)
  return { whole, others }
}

const cropOf = (b: Box): Crop => ({
  left: r4(b.x),
  top: r4(b.y),
  right: r4(Math.max(0, 1 - b.x - b.w)),
  bottom: r4(Math.max(0, 1 - b.y - b.h)),
})

/** The parts of a photo that can have all of the canvas. */
export function viewsOf(a: Asset): Crop[] {
  if (!a.width || !a.height) return []
  const now = W / Math.min(a.width, a.height * SHAPE)
  // Never past `SOFT`; and where there are pixels enough, not even past `SHARP`.
  const least = W / (now < SHARP ? SHARP : SOFT)
  return partsOf(a, SHAPE, least).others.slice(0, VIEWS_MOST).map(cropOf)
}

/**
 * Moments of one, two or three photos as a reel of four to eight pictures, for `target`. As they
 * were where there are more, a video, or one nobody has looked at. `seed`: other parts of them.
 */
export function inViews<M extends AutoEditMoment>(
  moments: readonly M[],
  assets: Readonly<Record<string, Asset>>,
  target: Us,
  seed = 0,
): (M | AutoEditMoment)[] {
  const photos = moments.map((m) => assets[m.assetId])
  if (
    !moments.length ||
    moments.length >= REEL_MIN ||
    photos.some((a) => a?.kind !== 'image' || !a.read?.seen)
  )
    return [...moments]
  const parts = photos.map((a) => viewsOf(a!))
  // Where there is not much to see, a longer reel stays longer on it: never many alike.
  const much = moments.length + 4 + parts.flat().length
  const most = Math.max(
    Math.min(VIEWS_MOST, much),
    target > VIEWS_MOST * LONGEST ? Math.min(Math.ceil(target / LONGEST), much + 4) : 0,
  )
  const n = clamp(Math.round(target / EACH), REEL_MIN, most)
  const left = parts.map(([near, ...others]) => {
    // The nearest one is always there, the others take turns.
    const k = others.length ? seed % others.length : 0
    return [...(near ? [near] : []), ...others.slice(k), ...others.slice(0, k)]
  })
  const seen = moments.map((m): (M | AutoEditMoment)[] => [{ ...m, view: NONE }])
  // One photo alone comes back to where it began.
  const back = moments.length === 1 ? 1 : 0
  let count = moments.length + back
  // Without anything nearer it is there once more: in a frame, or in parts (reel/around.ts).
  while (count < n)
    for (const [i, views] of left.entries())
      if (count < n) {
        seen[i]!.push({ ...moments[i]!, role: 'value', view: views.shift() ?? NONE })
        count++
      }
  // Photo after photo: first all of each, then nearer.
  const rounds = Math.max(...seen.map((v) => v.length))
  const out = Array.from({ length: rounds }, (_, k) => seen.flatMap((v) => v[k] ?? [])).flat()
  return back ? [...out, { ...moments[0]!, role: 'payoff', view: NONE }] : out
}

/** The photo as this moment shows it, with how near it is taken as its shot. */
export function seenAs(a: Asset, view: Crop | undefined): Asset {
  if (!view) return a
  const part = partOf(a, view)
  if (!part.read) return part
  const size = coverSize(a.width, a.height)
  const full = Math.min(1, W / size.w) * Math.min(1, W / SHAPE / size.h)
  const share = ((1 - view.left - view.right) * (1 - view.top - view.bottom)) / full
  return {
    ...part,
    read: {
      ...part.read,
      shot: share > 0.85 ? 'wide' : share > 0.5 ? 'medium' : share > 0.27 ? 'close' : 'detail',
    },
  }
}
