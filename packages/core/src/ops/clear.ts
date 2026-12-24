/**
 * Where a generated line may go: never over a sticker or a photo the creator laid on the reel.
 * It takes a free height, else a shorter time in which one is free, else it is left out. What
 * the creator put there never moves for it.
 */
import type { Asset, Clip, Project, TextClip, Us } from '../schema.ts'
import { isGenerated } from './origin.ts'
import { coverSize } from './kenburns.ts'
import { sweep, type Rect } from './textfit.ts'

/** The sizes of the pictures. */
export type Sizes = Readonly<Record<string, Pick<Asset, 'width' | 'height'>>>

const CANVAS = { w: 1080, h: 1920 }
/** A sticker fits this square at scale 1 (`STICKER_BOX` of the export). */
const STICKER = { w: 540, h: 540 }

const fills = (r: Rect): boolean => r.x0 <= 0 && r.y0 <= 0 && r.x1 >= CANVAS.w && r.y1 >= CANVAS.h

export interface Layer {
  start: Us
  end: Us
  area: Rect
}

/**
 * The creator's visible stickers and overlay clips, and where on the canvas they are. A video
 * over the whole canvas is not one: it is the picture for that time, with the lines on it.
 */
export function ownLayers(p: Project, assets: Sizes): Array<Layer & { clip: Clip }> {
  const out: Array<Layer & { clip: Clip }> = []
  for (const t of p.tracks) {
    if (t.kind !== 'overlay' || t.hidden) continue
    for (const c of t.clips) {
      if (c.type === 'text' || c.type === 'audio' || isGenerated(c, 'autoedit')) continue
      let size = c.type === 'sticker' ? STICKER : CANVAS
      if (c.type !== 'sticker' && c.fit !== 'fill') {
        const a = assets[c.assetId]
        const w = (a?.width || CANVAS.w) * Math.max(0.01, 1 - c.crop.left - c.crop.right)
        const h = (a?.height || CANVAS.h) * Math.max(0.01, 1 - c.crop.top - c.crop.bottom)
        const k = Math.min(CANVAS.w / w, CANVAS.h / h)
        size = c.fit === 'cover' ? coverSize(w, h) : { w: w * k, h: h * k }
      }
      const area = sweep(c.transform, size)
      if (c.type === 'video' && fills(area)) continue
      out.push({ clip: c, start: c.start, end: c.start + c.duration, area })
    }
  }
  return out
}

/** The areas of `layers` on screen at some point of [from, to). */
export const areasIn = (layers: readonly Layer[], from: Us, to: Us): Rect[] =>
  layers.flatMap((l) => (l.start < to && l.end > from ? [l.area] : []))

export interface Spot {
  start: Us
  duration: Us
  y: number
}

/**
 * The longest part of [from, to) in which `height` finds a free height: all of it when it can,
 * else at least `min`. Undefined when there is none.
 */
export function clearSpot(
  layers: readonly Layer[],
  from: Us,
  to: Us,
  min: Us,
  height: (from: Us, to: Us) => number | undefined,
): Spot | undefined {
  const inside = (t: Us): boolean => t > from && t < to
  const cuts = [
    ...new Set([from, to, ...layers.flatMap((l) => [l.start, l.end]).filter(inside)]),
  ].toSorted((a, b) => a - b)
  const parts = cuts
    .flatMap((a, i) => cuts.slice(i + 1).map((b) => [a, b] as const))
    .filter(([a, b]) => b - a >= Math.min(min, to - from))
    .toSorted((a, b) => b[1] - b[0] - (a[1] - a[0]))
  for (const [a, b] of parts) {
    const y = height(a, b)
    if (y !== undefined) return { start: a, duration: b - a, y }
  }
  return undefined
}

/** Puts the text at `spot`; its animations stay shorter than it is. */
export const moveTo = (c: TextClip, spot: Spot): void => {
  c.start = spot.start
  c.duration = spot.duration
  c.transform.y.value = spot.y
  for (const a of [c.animationIn, c.animationOut])
    if (a) a.duration = Math.min(a.duration, Math.floor(c.duration / 2))
}
