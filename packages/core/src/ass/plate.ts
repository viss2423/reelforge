/**
 * Rounded text boxes. libass only has square per-line boxes (BorderStyle 3), so a box with a
 * corner radius is a vector drawing: one shape around all lines, with its steps rounded too.
 * It needs the exact width libass sets each line in, which comes from the bundled fonts' glyph
 * advances; text in another font, or with an emoji, keeps the square box.
 */
import type { TextStyle } from '../schema.ts'
import { ADVANCE_CHARS, ADVANCES } from './advances.ts'

const CHAR_INDEX = new Map(Array.from(ADVANCE_CHARS, (c, i) => [c, i]))

type Measured = Pick<
  TextStyle,
  'fontFamily' | 'fontWeight' | 'fontSize' | 'italic' | 'letterSpacing'
>

/** Width (canvas px) libass sets `text` in, or undefined when it cannot be known. */
export function exactWidth(text: string, s: Measured): number | undefined {
  const faces = ADVANCES[s.fontFamily]
  if (!faces) return undefined
  // An ASS style is regular or bold (700): libass takes the nearest face, then the slant.
  const weight = s.fontWeight === 400 ? 400 : 700
  const italic = s.italic ? 1 : 0
  const face = faces.reduce((best, f) => {
    const cost = (x: (typeof faces)[number]) =>
      Math.abs(x[0] - weight) + (x[1] === italic ? 0 : 10_000)
    return cost(f) <= cost(best) ? f : best
  })
  let sum = 0
  let n = 0
  for (const ch of text) {
    const i = CHAR_INDEX.get(ch)
    if (i === undefined) return undefined
    const w = Number.parseInt(face[2].slice(i * 2, i * 2 + 2), 36)
    if (Number.isNaN(w)) return undefined
    sum += w
    n++
  }
  return (sum * s.fontSize) / 1000 + n * s.letterSpacing
}

/** One line's box (canvas px, any origin). */
export interface PlateLine {
  x0: number
  x1: number
  y0: number
  y1: number
}

export interface Plate {
  /** ASS drawing (scale 1 = canvas px, `\p4` units). */
  path: string
  /** Centre of the drawing in the lines' coordinates. */
  cx: number
  cy: number
}

/** `\p4`: eight drawing units per pixel. */
const UNITS = 8
export const PLATE_SCALE = 4
/** Bezier handle length for a quarter circle. */
const KAPPA = 0.5523

/** Rounded outline around `lines` (top to bottom, overlapping or not). */
export function platePath(lines: readonly PlateLine[], radius: number): Plate {
  const rows = lines.map((l) => ({ ...l }))
  for (let i = 1; i < rows.length; i++) {
    // Lines whose boxes touch meet halfway; near-equal edges line up instead of making a nick.
    const a = rows[i - 1]!
    const b = rows[i]!
    if (b.y0 > a.y1) continue
    a.y1 = b.y0 = (a.y1 + b.y0) / 2
  }
  const joined = (i: number): boolean => i > 0 && rows[i]!.y0 === rows[i - 1]!.y1
  for (let pass = 0; pass < rows.length; pass++) {
    for (let i = 1; i < rows.length; i++) {
      if (!joined(i)) continue
      const a = rows[i - 1]!
      const b = rows[i]!
      if (Math.abs(a.x0 - b.x0) < radius * 1.5) a.x0 = b.x0 = Math.min(a.x0, b.x0)
      if (Math.abs(a.x1 - b.x1) < radius * 1.5) a.x1 = b.x1 = Math.max(a.x1, b.x1)
    }
  }
  const x0 = Math.min(...rows.map((r) => r.x0))
  const x1 = Math.max(...rows.map((r) => r.x1))
  const y0 = rows[0]!.y0
  const y1 = rows.at(-1)!.y1
  const u = (v: number): number => Math.round(v * UNITS)
  const at = (x: number, y: number): string => `${u(x - x0)} ${u(y - y0)}`

  const shapes: string[] = []
  for (let i = 0; i < rows.length;) {
    let end = i + 1
    while (end < rows.length && joined(end)) end++
    const group = rows.slice(i, end)
    i = end
    // Down the right side, up the left; equal neighbours add no corner.
    const pts: [number, number][] = []
    for (const r of group) pts.push([r.x1, r.y0], [r.x1, r.y1])
    for (const r of group.toReversed()) pts.push([r.x0, r.y1], [r.x0, r.y0])
    const corners = pts.filter((p, k) => {
      const q = pts[(k + pts.length - 1) % pts.length]!
      const n = pts[(k + 1) % pts.length]!
      return !((q[0] === p[0] && p[0] === n[0]) || (q[1] === p[1] && p[1] === n[1]))
    })
    let path = ''
    corners.forEach((p, k) => {
      const q = corners[(k + corners.length - 1) % corners.length]!
      const n = corners[(k + 1) % corners.length]!
      const inLen = Math.hypot(p[0] - q[0], p[1] - q[1])
      const outLen = Math.hypot(n[0] - p[0], n[1] - p[1])
      const r = Math.min(radius, inLen / 2, outLen / 2)
      const toward = (o: readonly [number, number], len: number, d: number): [number, number] => [
        p[0] + ((o[0] - p[0]) * d) / len,
        p[1] + ((o[1] - p[1]) * d) / len,
      ]
      const from = toward(q, inLen, r)
      const to = toward(n, outLen, r)
      const c1 = toward(q, inLen, r * (1 - KAPPA))
      const c2 = toward(n, outLen, r * (1 - KAPPA))
      path += `${path === '' ? 'm' : ' l'} ${at(...from)} b ${at(...c1)} ${at(...c2)} ${at(...to)}`
    })
    shapes.push(path)
  }
  return { path: shapes.join(' '), cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 }
}
