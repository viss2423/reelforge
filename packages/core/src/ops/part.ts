/** A photo of which only a part is shown, as a picture of its own. */
import type { Asset, Crop, MediaClip } from '../schema.ts'

export const isWhole = (c: Crop): boolean => !c.left && !c.right && !c.top && !c.bottom

const EPS = 1e-6
export const sameCrop = (a: Crop, b: Crop): boolean =>
  (['left', 'right', 'top', 'bottom'] as const).every((k) => Math.abs(a[k] - b[k]) < EPS)

/** Auto edit chose this part (reel/views.ts), and nobody has changed it since. */
export const isView = (c: MediaClip): boolean => !!c.view && sameCrop(c.crop, c.view)

interface Box {
  x: number
  y: number
  w: number
  h: number
}
const unit = (v: number): number => Math.min(1, Math.max(0, v))

/** A box of the whole photo as it lies in the part; undefined when hardly any of it is there. */
export const boxIn = (b: Box, c: Crop): Box | undefined => {
  const [w, h] = [1 - c.left - c.right, 1 - c.top - c.bottom]
  if (w <= 0 || h <= 0) return undefined
  const x0 = unit((b.x - c.left) / w)
  const x1 = unit((b.x + b.w - c.left) / w)
  const y0 = unit((b.y - c.top) / h)
  const y1 = unit((b.y + b.h - c.top) / h)
  const seen = (x1 - x0) * w * (y1 - y0) * h
  return seen > 0.25 * b.w * b.h ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : undefined
}

/** The photo as if it had been taken of this part alone. */
export function partOf(a: Asset, c: Crop): Asset {
  if (isWhole(c) || !a.width || !a.height) return a
  const [w, h] = [1 - c.left - c.right, 1 - c.top - c.bottom]
  const { subject: _s, read: _r, ...rest } = a
  const s = a.subject
  const box = s && boxIn(s, c)
  const seen = a.read?.subject && boxIn(a.read.subject, c)
  const { subject: _was, print: _print, horizon, ...read } = a.read ?? {}
  const level = horizon === undefined ? undefined : (horizon - c.top) / h
  return {
    ...rest,
    width: Math.max(1, Math.round(a.width * w)),
    height: Math.max(1, Math.round(a.height * h)),
    ...(s && box
      ? { subject: { ...s, ...box, fx: unit((s.fx - c.left) / w), fy: unit((s.fy - c.top) / h) } }
      : {}),
    ...(a.read
      ? {
          read: {
            ...(read as NonNullable<Asset['read']>),
            ...(seen ? { subject: seen } : {}),
            ...(level !== undefined && level > 0 && level < 1 ? { horizon: level } : {}),
          },
        }
      : {}),
  }
}
