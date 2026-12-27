/**
 * Paper made of pixels: a subject cut out by hand with a rim of paper left around it, a print
 * torn out of a page, and the sheets they are laid on. Pure functions of their input and a seed.
 */
// (Not all of core: the worker is loaded anew for most reels, and that alone took two seconds.)
import { PAPER_COLOURS, type PaperSheet } from '@reelforge/core/paper'
import { boxMean } from '../../ai/matte/image.ts'

/** Straight (not premultiplied) RGBA. */
export interface Piece {
  data: Uint8Array
  width: number
  height: number
}
export interface CutPiece extends Piece {
  /** The piece on the photo it is of, 0..1 of the photo; past its edges where the rim is. */
  box: { x: number; y: number; w: number; h: number }
}

type Noise = (x: number, y: number) => number

/** Smooth noise -1..1 with one bump per unit, the same for the same seed. */
export const noiseOf = (seed: number): Noise => {
  const at = (x: number, y: number): number => {
    let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ seed
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
    return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1
  }
  const soft = (t: number): number => t * t * (3 - 2 * t)
  return (x, y) => {
    const x0 = Math.floor(x)
    const y0 = Math.floor(y)
    const u = soft(x - x0)
    const v = soft(y - y0)
    const top = at(x0, y0) * (1 - u) + at(x0 + 1, y0) * u
    return top * (1 - v) + (at(x0, y0 + 1) * (1 - u) + at(x0 + 1, y0 + 1) * u) * v
  }
}

/** The grain of paper, -1..1: fine and coarser spots, made once and laid like tiles. */
const TILE = 256
let tile: Float32Array | undefined
const grainAt = (x: number, y: number): number => {
  if (!tile) {
    const noise = noiseOf(77)
    tile = new Float32Array(TILE * TILE)
    for (let j = 0, i = 0; j < TILE; j++)
      for (let k = 0; k < TILE; k++, i++)
        tile[i] = 0.6 * noise(k / 1.5, j / 1.5) + 0.4 * noise(k / 6 + 90, j / 6)
  }
  return tile[(y & (TILE - 1)) * TILE + (x & (TILE - 1))]!
}

/** Distance in px from each pixel to the nearest one that is set (Felzenszwalb, exact). */
export const distanceTo = (set: Uint8Array, w: number, h: number): Float32Array => {
  const far = 1e12
  const d = new Float32Array(w * h)
  for (let i = 0; i < d.length; i++) d[i] = set[i] ? 0 : far
  const n = Math.max(w, h)
  const f = new Float64Array(n)
  const v = new Int32Array(n)
  const z = new Float64Array(n + 1)
  const line = (from: number, step: number, len: number): void => {
    for (let q = 0; q < len; q++) f[q] = d[from + q * step]!
    let k = 0
    v[0] = 0
    z[0] = -Infinity
    z[1] = Infinity
    for (let q = 1; q < len; q++) {
      let s = 0
      for (;;) {
        const p = v[k]!
        s = (f[q]! + q * q - f[p]! - p * p) / (2 * (q - p))
        if (s > z[k]! || k === 0) break
        k--
      }
      if (s > z[k]!) k++
      v[k] = q
      z[k] = k ? s : -Infinity
      z[k + 1] = Infinity
    }
    for (let q = 0, j = 0; q < len; q++) {
      while (z[j + 1]! < q) j++
      const p = v[j]!
      d[from + q * step] = (q - p) * (q - p) + f[p]!
    }
  }
  for (let x = 0; x < w; x++) line(x, w, h)
  for (let y = 0; y < h; y++) line(y * w, 1, w)
  for (let i = 0; i < d.length; i++) d[i] = Math.sqrt(d[i]!)
  return d
}

/** Keeps the largest connected part and those nearly as large; returns how much of all that is. */
const mainParts = (set: Uint8Array, w: number, h: number): number => {
  const label = new Int32Array(w * h)
  const sizes = [0]
  const stack: number[] = []
  for (let i = 0; i < set.length; i++) {
    if (!set[i] || label[i]) continue
    const id = sizes.length
    let size = 0
    label[i] = id
    stack.push(i)
    while (stack.length) {
      const p = stack.pop()!
      size++
      const x = p % w
      const go = (q: number): void => {
        if (set[q] && !label[q]) {
          label[q] = id
          stack.push(q)
        }
      }
      if (x > 0) go(p - 1)
      if (x < w - 1) go(p + 1)
      if (p >= w) go(p - w)
      if (p < w * (h - 1)) go(p + w)
    }
    sizes.push(size)
  }
  const most = Math.max(...sizes)
  const all = sizes.reduce((a, b) => a + b, 0)
  let kept = 0
  for (let i = 0; i < set.length; i++) {
    if (set[i] && sizes[label[i]!]! < most * 0.6) set[i] = 0
    kept += set[i]!
  }
  return all ? kept / all : 0
}

/** Clears the parts that lie wholly inside and are smaller than `most` px: nobody cuts those out. */
const fillHoles = (set: Uint8Array, w: number, h: number, most: number): void => {
  const seen = new Uint8Array(w * h)
  for (let i = 0; i < set.length; i++) {
    if (!set[i] || seen[i]) continue
    const part = [i]
    let open = false
    seen[i] = 1
    for (let k = 0; k < part.length; k++) {
      const p = part[k]!
      const x = p % w
      if (x === 0 || x === w - 1 || p < w || p >= w * (h - 1)) open = true
      for (const q of [x > 0 ? p - 1 : p, x < w - 1 ? p + 1 : p, p - w, p + w])
        if (q >= 0 && q < set.length && set[q] && !seen[q]) {
          seen[q] = 1
          part.push(q)
        }
    }
    if (!open && part.length < most) for (const p of part) set[p] = 0
  }
}

const PAPER = [247, 243, 234] as const
/** Room around a piece for its shadow. */
const ROOM = 26
const DROP = { x: 5, y: 9, soft: 7, dark: 0.42 } as const

/** Puts the piece on its shadow. `cover`: how much of each pixel is paper, 0..1. */
const finish = (rgb: Uint8Array, cover: Float32Array, w: number, h: number): Piece => {
  const soft = new Float32Array(w * h)
  const tmp = new Float32Array(w * h)
  boxMean(cover, w, h, DROP.soft, soft, tmp)
  boxMean(Float32Array.from(soft), w, h, DROP.soft, soft, tmp)
  const data = new Uint8Array(w * h * 4)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      const c = cover[i]!
      const to = i * 4
      const from = i * 3
      if (c === 1) {
        data[to] = rgb[from]!
        data[to + 1] = rgb[from + 1]!
        data[to + 2] = rgb[from + 2]!
        data[to + 3] = 255
        continue
      }
      const s = x >= DROP.x && y >= DROP.y ? soft[i - DROP.y * w - DROP.x]! * DROP.dark : 0
      const a = c + s * (1 - c)
      // The shadow is nearly black: it only takes light away from the colour.
      const k = a ? c / a : 0
      const dark = 18 * (1 - k)
      data[to] = Math.round(rgb[from]! * k + dark)
      data[to + 1] = Math.round(rgb[from + 1]! * k + dark)
      data[to + 2] = Math.round(rgb[from + 2]! * k + dark)
      data[to + 3] = Math.round(a * 255)
    }
  return { data, width: w, height: h }
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

/**
 * The subject cut out with scissors: a rim of paper around it, never quite even, that does not
 * follow into narrow gaps. Undefined when the matte has no clear subject.
 */
export const cutPiece = (
  rgb: Uint8Array,
  alpha: Uint8Array,
  w: number,
  h: number,
  seed: number,
): CutPiece | undefined => {
  const set = new Uint8Array(w * h)
  for (let i = 0; i < set.length; i++) set[i] = alpha[i]! >= 128 ? 1 : 0
  const whole = mainParts(set, w, h)
  let [x0, y0, x1, y1, area] = [w, h, -1, -1, 0]
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++)
      if (set[i]) {
        area++
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  const share = area / (w * h)
  // Specks, and pictures that are all subject, are not something to cut out.
  if (whole < 0.7 || share < 0.035 || share > 0.8) return undefined
  const [bw, bh] = [x1 - x0 + 1, y1 - y0 + 1]
  const rim = Math.min(20, Math.max(7, 0.026 * Math.sqrt(bw * bh)))
  const close = rim * 2.4
  const pad = Math.ceil(rim * 1.5) + ROOM
  // Closing needs its own room around the shape, given back below.
  const [cw, ch] = [bw + 2 * pad, bh + 2 * pad]
  const at = (x: number, y: number): number => {
    const sx = x + x0 - pad
    const sy = y + y0 - pad
    return sx < 0 || sy < 0 || sx >= w || sy >= h ? -1 : sy * w + sx
  }
  const shape = new Uint8Array(cw * ch)
  for (let y = 0, i = 0; y < ch; y++)
    for (let x = 0; x < cw; x++, i++) {
      const p = at(x, y)
      shape[i] = p >= 0 ? set[p]! : 0
    }
  const out = distanceTo(shape, cw, ch)
  const beyond = new Uint8Array(cw * ch)
  for (let i = 0; i < beyond.length; i++) beyond[i] = out[i]! > close ? 1 : 0
  fillHoles(beyond, cw, ch, (rim * 7) ** 2)
  const inside = distanceTo(beyond, cw, ch)
  const noise = noiseOf(seed)
  const cover = new Float32Array(cw * ch)
  const paper = new Uint8Array(cw * ch * 3)
  for (let y = 0, i = 0; y < ch; y++)
    for (let x = 0; x < cw; x++, i++) {
      if (beyond[i]) continue
      // Long uneven snips, and a little of the hand in between.
      const wide = shape[i]
        ? rim
        : rim * (1 + 0.34 * noise(x / (rim * 5), y / (rim * 5)) + 0.1 * noise(x / 9, y / 9))
      const deep = Math.max(inside[i]! - (close - wide), wide - out[i]!)
      const c = clamp01(deep + 0.5)
      if (!c) continue
      cover[i] = c
      const p = at(x, y)
      const m = p >= 0 && (set[p] || out[i]! < 2.5) ? alpha[p]! / 255 : 0
      const grain = 5 * grainAt(x, y)
      // The edge of the sheet catches a little less light.
      const edge = deep < 2.2 ? -13 * (1 - deep / 2.2) : 0
      for (let j = 0; j < 3; j++) {
        const sheet = PAPER[j]! + grain + edge
        const ink = p >= 0 ? rgb[p * 3 + j]! + grain * 0.5 : sheet
        paper[i * 3 + j] = Math.max(0, Math.min(255, Math.round(sheet + (ink - sheet) * m)))
      }
    }
  return {
    ...finish(paper, cover, cw, ch),
    box: { x: (x0 - pad) / w, y: (y0 - pad) / h, w: cw / w, h: ch / h },
  }
}

/** The part of a photo a print shows: no slimmer or wider than a print is, around `focus`. */
export const printCrop = (
  w: number,
  h: number,
  focus: { x: number; y: number },
  widest = 1.25,
): { x: number; y: number; w: number; h: number } => {
  const cw = Math.min(w, Math.round(h * widest))
  const ch = Math.min(h, Math.round(w * 1.3))
  const from = (all: number, part: number, f: number): number =>
    Math.round(Math.min(all - part, Math.max(0, f * all - part / 2)))
  return { x: from(w, cw, focus.x), y: from(h, ch, focus.y), w: cw, h: ch }
}

/** A print out of a page: torn along two sides or three, where its white core shows, else cut. */
export const tornPiece = (
  rgb: Uint8Array,
  w: number,
  h: number,
  focus: { x: number; y: number },
  seed: number,
  /** The most it may be wider than high. */
  widest = 1.25,
): Piece => {
  const crop = printCrop(w, h, focus, widest)
  const [cw, ch] = [crop.w + 2 * ROOM, crop.h + 2 * ROOM]
  const noise = noiseOf(seed)
  const size = Math.sqrt(crop.w * crop.h)
  // Which sides were torn, not cut: top and bottom always differ from the others.
  const torn = [seed & 1, 1, (seed >> 1) & 1, (seed >> 2) & 1 || !(seed & 1)].map(Boolean)
  /** How far the paper and the picture on it reach in from a side, along that side. */
  const reach = (side: number, t: number): [number, number] => {
    const s = side * 37 + 11
    if (!torn[side]) return [1.5 + 2 * noise(t / 260, s), size * 0.014]
    const edge =
      size * 0.016 * (1 + noise(t / 95, s)) + 4 * noise(t / 21, s + 5) + 1.6 * noise(t / 5, s + 9)
    const core = size * 0.017 * (1.1 + noise(t / 48, s + 14)) + 3 * noise(t / 8, s + 21)
    return [edge, Math.max(1.5, core)]
  }
  /** Both for every place along a side, one after the other. */
  const along = (side: number, len: number): Float64Array => {
    const out = new Float64Array(len * 2)
    for (let t = 0; t < len; t++) out.set(reach(side, t), t * 2)
    return out
  }
  const top = along(0, cw)
  const bottom = along(1, cw)
  const left = along(2, ch)
  const right = along(3, ch)
  const cover = new Float32Array(cw * ch)
  const paper = new Uint8Array(cw * ch * 3)
  for (let y = 0, i = 0; y < ch; y++)
    for (let x = 0; x < cw; x++, i++) {
      const px = x - ROOM
      const py = y - ROOM
      const up = py - top[x * 2]!
      const down = crop.h - 1 - py - bottom[x * 2]!
      const fore = px - left[y * 2]!
      const aft = crop.w - 1 - px - right[y * 2]!
      const deep = Math.min(up, down, fore, aft)
      const c = clamp01(deep + 0.5)
      if (!c) continue
      cover[i] = c
      const ink = Math.min(
        up - top[x * 2 + 1]!,
        down - bottom[x * 2 + 1]!,
        fore - left[y * 2 + 1]!,
        aft - right[y * 2 + 1]!,
      )
      const fibre = 8 * grainAt(x, y)
      const m = clamp01(ink * 0.7 + 0.5)
      const p =
        Math.min(h - 1, Math.max(0, py + crop.y)) * w + Math.min(w - 1, Math.max(0, px + crop.x))
      for (let j = 0; j < 3; j++) {
        const sheet = PAPER[j]! - 3 + fibre
        const photo = rgb[p * 3 + j]! + fibre * 0.35
        paper[i * 3 + j] = Math.max(0, Math.min(255, Math.round(sheet + (photo - sheet) * m)))
      }
    }
  return finish(paper, cover, cw, ch)
}

/** How uneven the surface is. */
const ROUGH: Partial<Record<PaperSheet, number>> = { cream: 1, kraft: 1.9, grid: 0.8 }

/** A sheet of paper as wide and high as asked, as packed RGB. */
export const sheetOf = (name: PaperSheet, w: number, h: number): Uint8Array => {
  const base = [1, 3, 5].map((i) => Number.parseInt(PAPER_COLOURS[name].slice(i, i + 2), 16))
  const rough = ROUGH[name] ?? 1.1
  const noise = noiseOf(name.length * 7919 + 3)
  const out = new Uint8Array(w * h * 3)
  const cell = w / 18
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      const cloud = 4.5 * noise(x / 210, y / 260) + 2.5 * noise(x / 60 + 7, y / 70)
      const grain = 5.5 * grainAt(x, y)
      // Long fibres lying mostly one way.
      const fibre = Math.max(0, noise(x / 26, y / 2.4 + 400) - 0.62) * -26
      let v = (cloud + grain + (name === 'kraft' ? fibre : fibre * 0.35)) * rough
      // Darker toward the edges, as if lit from above the middle.
      v -= 15 * ((x / w - 0.5) ** 2 + (y / h - 0.42) ** 2) * (name === 'black' ? 0.4 : 1)
      let ink = 0
      if (name === 'grid') {
        const wob = 0.8 * noise(x / 160, y / 160 + 60)
        const line = (t: number): number => {
          const r = (((t + wob) % cell) + cell) % cell
          return clamp01(1.9 - Math.min(r, cell - r))
        }
        ink = Math.max(line(x), line(y)) * (0.75 + 0.25 * noise(x / 7, y / 7))
      }
      for (let j = 0; j < 3; j++) {
        const c = base[j]! + v
        const blue = [146, 174, 198][j]!
        out[i * 3 + j] = Math.max(0, Math.min(255, Math.round(c + (blue - c) * ink * 0.75)))
      }
    }
  return out
}

/** A piece torn off such a sheet, wider than high. */
export const scrapOf = (name: PaperSheet, w: number, h: number): Piece =>
  tornPiece(sheetOf(name, w, h), w, h, { x: 0.5, y: 0.5 }, 6 + name.length * 8, 2.4)
