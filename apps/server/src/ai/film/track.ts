/**
 * Goes through a video once at a few small grey frames a second and writes down what the
 * camera and the picture do: light, focus, where the camera moves and how unsteadily, and how
 * much moves in front of it. No model; the numbers are what `parts.ts` chooses from.
 */
import type { Us } from '@reelforge/core'
import { FF_BASE } from '../media.ts'
import { runChecked } from '../proc.ts'

/** The longer side of a frame. */
export const TRACK_SIDE = 128
/** Furthest the camera is followed from one frame to the next, as a share of the side. */
const REACH = 0.16

export interface Sample {
  t: Us
  /** Mean luma 0..1. */
  light: number
  /** Spread of luma 0..1: next to none is a covered lens or a wall. */
  contrast: number
  /** Mean step between neighbouring pixels: how sharp, for this recording. */
  sharp: number
  /** Camera movement since the frame before, in frame sides per second. */
  x: number
  y: number
  /** What is left of the difference once the camera movement is taken out, 0..1. */
  action: number
  /** Another picture than the frame before: a cut in the recording. */
  cut: boolean
}

export interface Track {
  fps: number
  samples: Sample[]
}

interface Small {
  luma: Uint8Array
  cols: Float32Array
  rows: Float32Array
  light: number
}

const profiles = (luma: Uint8Array, w: number, h: number): Small => {
  const cols = new Float32Array(w)
  const rows = new Float32Array(h)
  let sum = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = luma[y * w + x]!
      cols[x]! += v / h
      rows[y]! += v / w
      sum += v
    }
  return { luma, cols, rows, light: sum / (w * h) }
}

/** How far `b` is shifted against `a`, in pixels with a fraction; 0 where nothing tells. Pure. */
export const shiftOf = (a: Float32Array, b: Float32Array, bias = 0): number => {
  const n = a.length
  const reach = Math.max(2, Math.round(n * REACH))
  const cost = (d: number): number => {
    let e = 0
    const from = Math.max(0, d)
    const to = Math.min(n, n + d)
    for (let i = from; i < to; i++) e += Math.abs(b[i]! - a[i - d]! - bias)
    return e / (to - from)
  }
  const costs = Array.from({ length: 2 * reach + 1 }, (_, i) => cost(i - reach))
  let best = reach
  // Nearer wins a draw.
  for (let i = 0; i < costs.length; i++)
    if (costs[i]! + 1e-6 < costs[best]! - 0.02 * (Math.abs(i - reach) - Math.abs(best - reach)))
      best = i
  // A profile without features fits anywhere.
  const usual = costs.reduce((s, c) => s + c, 0) / costs.length
  if (usual < 1.2 || costs[best]! > usual * 0.7) return 0
  if (best === 0 || best === costs.length - 1) return best - reach
  const [l, c, r] = [costs[best - 1]!, costs[best]!, costs[best + 1]!]
  const bend = l - 2 * c + r
  return best - reach + (bend > 0 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * bend))) : 0)
}

/** Mean difference of two frames, the second moved back by the camera's shift, 0..1. */
const difference = (a: Small, b: Small, w: number, h: number, dx: number, dy: number): number => {
  const bias = b.light - a.light
  const [sx, sy] = [Math.round(dx), Math.round(dy)]
  let sum = 0
  let n = 0
  for (let y = Math.max(0, sy); y < Math.min(h, h + sy); y++)
    for (let x = Math.max(0, sx); x < Math.min(w, w + sx); x++) {
      sum += Math.abs(b.luma[y * w + x]! - a.luma[(y - sy) * w + x - sx]! - bias)
      n++
    }
  return n ? sum / n / 255 : 1
}

/** A different picture, against how much the frames around it differ anyway. */
const CUT = 0.09
/** Cells of the coarse picture kept of each frame, a side. */
const COARSE = 8

const coarse = (luma: Uint8Array, w: number, h: number): Float32Array => {
  const out = new Float32Array(COARSE * COARSE)
  const each = new Float32Array(COARSE * COARSE)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = Math.floor((y * COARSE) / h) * COARSE + Math.floor((x * COARSE) / w)
      out[i]! += luma[y * w + x]!
      each[i]!++
    }
  return out.map((v, i) => v / each[i]! / 255)
}

const middle = (xs: readonly number[]): number => xs.toSorted((a, b) => a - b)[xs.length >> 1] ?? 0

/** Measures frames as they come. Pure apart from its own memory. */
export class TrackMeter {
  readonly samples: Sample[] = []
  readonly #w: number
  readonly #h: number
  readonly #fps: number
  #last: Small | undefined
  readonly #coarse: Float32Array[] = []

  constructor(width: number, height: number, fps: number) {
    this.#w = width
    this.#h = height
    this.#fps = fps
  }

  push(luma: Uint8Array): void {
    const [w, h] = [this.#w, this.#h]
    const now = profiles(luma, w, h)
    let spread = 0
    let edge = 0
    for (let y = 0; y < h - 1; y++)
      for (let x = 0; x < w - 1; x++) {
        const v = luma[y * w + x]!
        spread += (v - now.light) ** 2
        edge += Math.abs(luma[y * w + x + 1]! - v) + Math.abs(luma[(y + 1) * w + x]! - v)
      }
    const n = (w - 1) * (h - 1)
    const last = this.#last
    const bias = last ? now.light - last.light : 0
    const dx = last ? shiftOf(last.cols, now.cols, bias) : 0
    const dy = last ? shiftOf(last.rows, now.rows, bias) : 0
    const side = Math.max(w, h)
    this.samples.push({
      t: Math.round((this.samples.length * 1e6) / this.#fps),
      light: now.light / 255,
      contrast: Math.sqrt(spread / n) / 255,
      sharp: edge / (2 * n) / 255,
      x: (dx * this.#fps) / side,
      y: (dy * this.#fps) / side,
      action: last
        ? Math.min(difference(last, now, w, h, dx, dy), difference(last, now, w, h, 0, 0))
        : 0,
      cut: false,
    })
    this.#coarse.push(coarse(luma, w, h))
    this.#last = now
  }

  done(): Track {
    const s = this.samples
    if (s.length > 1) s[0]!.action = s[1]!.action
    const near = Math.max(4, Math.round(this.#fps * 0.8))
    /** How different the picture is from two frames before to two frames after. */
    const across = s.map((_, i) => {
      const [a, b] = [
        this.#coarse[Math.max(0, i - 2)]!,
        this.#coarse[Math.min(s.length - 1, i + 1)]!,
      ]
      return a.reduce((n, v, k) => n + Math.abs(v - b[k]!), 0) / a.length
    })
    const cuts = s.map((p, i) => {
      if (i === 0 || p.action < CUT) return false
      const around = Array.from({ length: 2 * near + 1 }, (_, k) => i - near + k).filter(
        (k) => k > 0 && k < s.length && Math.abs(k - i) > 2,
      )
      // A pole passing the window differs too, but not from before it to after it.
      return (
        p.action > 3 * middle(around.map((k) => s[k]!.action)) &&
        across[i]! > 0.04 &&
        across[i]! > 2.5 * middle(around.map((k) => across[k]!))
      )
    })
    cuts.forEach((cut, i) => {
      if (!cut) return
      s[i]!.cut = true
      // The jump from one picture to the other is nobody's movement.
      s[i]!.x = s[i]!.y = 0
      s[i]!.action = s[i + 1]?.action ?? 0
    })
    return { fps: this.#fps, samples: s }
  }
}

export interface TrackOptions {
  ffmpeg: string
  file: string
  width: number
  height: number
  fps: number
  signal?: AbortSignal
}

/** Size of the small frames of a video this large. */
export const trackSize = (width: number, height: number): { width: number; height: number } => {
  const k = TRACK_SIDE / Math.max(width, height, 1)
  const even = (v: number): number => Math.max(16, 2 * Math.round((v * k) / 2))
  return { width: even(width), height: even(height) }
}

export const trackVideo = async (o: TrackOptions): Promise<Track> => {
  const { width: w, height: h } = trackSize(o.width, o.height)
  const meter = new TrackMeter(w, h, o.fps)
  let frame = new Uint8Array(w * h)
  let filled = 0
  await runChecked(
    'ffmpeg track',
    o.ffmpeg,
    [
      ...FF_BASE,
      '-threads',
      '2',
      '-filter_threads',
      '1',
      '-i',
      o.file,
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      `fps=${o.fps},scale=${w}:${h}:flags=area,format=gray`,
      '-f',
      'rawvideo',
      '-',
    ],
    {
      ...(o.signal ? { signal: o.signal } : {}),
      onStdoutData: (chunk) => {
        for (let at = 0; at < chunk.length;) {
          const n = Math.min(chunk.length - at, frame.length - filled)
          frame.set(chunk.subarray(at, at + n), filled)
          at += n
          filled += n
          if (filled < frame.length) continue
          meter.push(frame)
          frame = new Uint8Array(w * h)
          filled = 0
        }
      },
    },
  )
  return meter.done()
}
