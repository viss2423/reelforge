/**
 * Looks at a picture once, after the import, and writes down what an editor would notice
 * (`PictureRead` in core): its colours and light, how close it is, what it shows, the mood, and
 * which moment of which occasion it belongs to. Light and colour are measured on the pixels;
 * the rest comes from SigLIP 2 (Apache-2.0, 95 MB, on the CPU), whose image half is compared
 * with descriptions encoded beforehand. Without the model the measured half is kept.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import * as ort from 'onnxruntime-node'
import {
  PICTURE_LIGHTS,
  PICTURE_MOODS,
  PICTURE_OCCASIONS,
  PICTURE_SHOTS,
  PRINT_SIZE,
  READ_VERSION,
  type AssetSubject,
  type PictureLight,
  type PictureRead,
  type PictureShot,
} from '@reelforge/core'
import type { DataPaths } from '../contracts.ts'
import { rgbToTensor } from './matte/image.ts'
import { PHOTO_THREADS, withSession } from './onnx.ts'
import { PICTURE_DIM, PICTURE_SCALE, PICTURE_STATS, PICTURE_VECTORS } from './pictureVectors.ts'
import {
  ALL_PROMPTS,
  FESTIVE_PROMPTS,
  LIGHT_PROMPTS,
  MOOD_PROMPTS,
  OCCASION_PROMPTS,
  QUALITY_PROMPTS,
  SHOT_PROMPTS,
  HEAD_PROMPTS,
  SUBJECT_PROMPTS,
} from './pictureWords.ts'
import type { RgbFrame } from './reframe/frames.ts'
import { downscaleRgb } from './subject.ts'

type Frame = Omit<RgbFrame, 'index'>

export const pictureModel = (paths: DataPaths): string | undefined => {
  const file = path.join(paths.models, 'picture', 'siglip2-base-int8.onnx')
  return existsSync(file) ? file : undefined
}

const clamp = (x: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, x))
const r3 = (x: number): number => Math.round(x * 1000) / 1000

/* ------------------------------------------------------------------ pixels */

type Measured = Pick<
  PictureRead,
  'palette' | 'warmth' | 'contrast' | 'brightness' | 'colour' | 'horizon' | 'lines'
> & { sharp: number }

/** The main colours: k-means from fixed starting points, so a picture always reads the same. */
const paletteOf = (rgb: Float32Array): PictureRead['palette'] => {
  const n = rgb.length / 3
  const luma = (i: number): number =>
    0.299 * rgb[i * 3]! + 0.587 * rgb[i * 3 + 1]! + 0.114 * rgb[i * 3 + 2]!
  const chroma = (i: number): number =>
    Math.max(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!) -
    Math.min(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!)
  const order = Array.from({ length: n }, (_, i) => i).toSorted((a, b) => luma(a) - luma(b))
  const vivid = order.toSorted((a, b) => chroma(b) - chroma(a))[Math.floor(n * 0.02)]!
  let centres = [0.1, 0.4, 0.65, 0.9]
    .map((q) => order[Math.floor(q * (n - 1))]!)
    .concat(vivid)
    .map((i) => [rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!] as const)
  let size: number[] = []
  for (let round = 0; round < 8; round++) {
    const sum = centres.map(() => [0, 0, 0] as [number, number, number])
    size = centres.map(() => 0)
    for (let i = 0; i < n; i++) {
      let best = 0
      let near = Infinity
      centres.forEach(([r, g, b], k) => {
        const d = (rgb[i * 3]! - r) ** 2 + (rgb[i * 3 + 1]! - g) ** 2 + (rgb[i * 3 + 2]! - b) ** 2
        if (d < near) {
          near = d
          best = k
        }
      })
      for (const c of [0, 1, 2] as const) sum[best]![c] += rgb[i * 3 + c]!
      size[best]!++
    }
    centres = centres.map((c, k) =>
      size[k] ? [sum[k]![0] / size[k]!, sum[k]![1] / size[k]!, sum[k]![2] / size[k]!] : c,
    )
  }
  return centres
    .map((c, k) => ({
      hex: `#${c
        .map((v) =>
          Math.round(clamp(v, 0, 255))
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')}`,
      share: r3(size[k]! / n),
    }))
    .filter((c) => c.share > 0.02)
    .toSorted((a, b) => b.share - a.share)
}

/** Light, colour and geometry of a frame. Pure. */
export function measure(frame: Frame): Measured {
  const { width: w, height: h, rgb } = downscaleRgb(frame, 96)
  const n = w * h
  const luma = new Float32Array(n)
  let light = 0
  let chroma = 0
  let warm = 0
  for (let i = 0; i < n; i++) {
    const [r, g, b] = [rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!]
    luma[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255
    light += luma[i]!
    chroma += (Math.max(r, g, b) - Math.min(r, g, b)) / 255
    warm += (r - b) / 255
  }
  light /= n
  const spread = Math.sqrt(luma.reduce((a, l) => a + (l - light) ** 2, 0) / n)
  // Edges by direction, and the row that has one all the way across.
  let level = 0
  let upright = 0
  let slanted = 0
  let edges = 0
  const across = new Float32Array(h)
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const gx = luma[i + 1]! - luma[i - 1]!
      const gy = luma[i + w]! - luma[i - w]!
      const size = Math.hypot(gx, gy)
      edges += size
      if (size < 0.06) continue
      const lean = Math.abs(gy) / size
      if (lean > 0.94) {
        level += size
        across[y]! += 1
      } else if (lean < 0.34) upright += size
      else slanted += size
    }
  const all = level + upright + slanted
  let horizon: number | undefined
  let widest = 0.5
  for (let y = 2; y < h - 2; y++) {
    const run = Math.min(1, (across[y - 1]! + across[y]! + across[y + 1]!) / 2 / w)
    if (run > widest) {
      widest = run
      horizon = y / h
    }
  }
  // Slanted edges fill most of the circle, so they need a larger share to stand out.
  const lines =
    all / n < 0.01
      ? undefined
      : level / all > 0.45
        ? 'level'
        : upright / all > 0.45
          ? 'upright'
          : slanted / all > 0.72
            ? 'slanted'
            : undefined
  return {
    palette: paletteOf(rgb),
    warmth: r3(clamp((warm / n) * 2.5, -1, 1)),
    contrast: r3(clamp(spread / 0.32)),
    brightness: r3(clamp(light)),
    colour: r3(clamp(chroma / n / 0.45)),
    ...(horizon !== undefined && horizon > 0.12 && horizon < 0.88 ? { horizon: r3(horizon) } : {}),
    ...(lines ? { lines } : {}),
    sharp: clamp(edges / n / 0.06),
  }
}

/** The light by the numbers alone. */
const measuredLight = (m: Measured): PictureLight =>
  m.brightness < 0.24 ? 'night' : m.warmth > 0.45 ? 'golden' : m.colour < 0.15 ? 'overcast' : 'day'

/* ------------------------------------------------------------------ model */

const SIDE = 224
const HALF = [0.5, 0.5, 0.5] as const
const at = new Map(ALL_PROMPTS.map((p, i) => [p, i]))

let table: Int8Array | undefined
const vectors = (): Int8Array => {
  const raw = (table ??= new Int8Array(Buffer.from(PICTURE_VECTORS, 'base64')))
  if (raw.length !== ALL_PROMPTS.length * PICTURE_DIM)
    throw new Error('The picture descriptions changed: run node bench/picture-words.ts')
  return raw
}

/** A frame as the model sees it: a unit vector. */
export const look = (model: string, frame: Frame): Promise<Float32Array> =>
  withSession(model, { provider: 'cpu', threads: PHOTO_THREADS, spin: false }, async (s) => {
    const values = new Float32Array(3 * SIDE * SIDE)
    rgbToTensor(frame.data, frame.width, frame.height, SIDE, SIDE, HALF, HALF, values)
    const input = new ort.Tensor('float32', values, [1, 3, SIDE, SIDE])
    try {
      const out = await s.run({ [s.inputNames[0] ?? 'pixel_values']: input })
      try {
        const v = out.pooler_output?.data
        if (!(v instanceof Float32Array) || v.length !== PICTURE_DIM)
          throw new Error('Unexpected answer of the picture model')
        const norm = Math.hypot(...v)
        if (!Number.isFinite(norm) || !norm) throw new Error('Empty answer of the picture model')
        return v.map((x) => x / norm)
      } finally {
        for (const t of Object.values(out)) t.dispose()
      }
    } finally {
      input.dispose()
    }
  })

/** The least spread a description is judged by: some hardly vary between ordinary photos. */
const SPREAD_MIN = 0.025

/** One frame against every description: `like` as such, `above` compared with usual photos. */
interface Compared {
  like: Float32Array
  above: Float32Array
}

/** Pure. */
export const compare = (seen: Float32Array): Compared => {
  const raw = vectors()
  const like = new Float32Array(ALL_PROMPTS.length)
  const above = new Float32Array(ALL_PROMPTS.length)
  for (let k = 0; k < ALL_PROMPTS.length; k++) {
    let dot = 0
    for (let i = 0; i < PICTURE_DIM; i++) dot += seen[i]! * raw[k * PICTURE_DIM + i]!
    const [usual, spread] = PICTURE_STATS[k]!
    like[k] = dot / PICTURE_SCALE
    above[k] = (like[k]! - usual) / Math.max(SPREAD_MIN, spread)
  }
  return { like, above }
}

/** The fingerprint: the vector on fixed random directions, which keeps angles between pictures. */
export const printOf = (seen: Float32Array): string => {
  const out = new Int8Array(PRINT_SIZE)
  let s = 0x2f6e2b1
  for (let k = 0; k < PRINT_SIZE; k++) {
    let sum = 0
    for (let i = 0; i < seen.length; i++) {
      s ^= s << 13
      s ^= s >>> 17
      s ^= s << 5
      sum += s & 0x10000 ? seen[i]! : -seen[i]!
    }
    out[k] = Math.round(clamp(sum * 40, -127, 127))
  }
  return Buffer.from(out.buffer).toString('base64')
}

/* ------------------------------------------------------------------ the read */

type Picture = Pick<
  PictureRead,
  'light' | 'shot' | 'moods' | 'subjects' | 'occasions' | 'stages' | 'motion' | 'quality'
>

const best = <T extends string>(of: readonly T[], score: (x: T) => number): T =>
  of.reduce((a, b) => (score(b) > score(a) ? b : a))

/** How large the subject is in the picture, when it is a clear one. */
const subjectSize = (s: AssetSubject | undefined): number | undefined =>
  s && (s.source === 'face' || s.confidence >= 0.5) ? Math.sqrt(s.w * s.h) : undefined

/** How far above usual a festive thing has to be. */
const FESTIVE_MIN = 2

/** What the descriptions say about a frame. Pure. */
export function interpret(c: Compared, m: Measured, subject?: AssetSubject): Picture {
  const above = (p: string): number => c.above[at.get(p)!]!
  const like = (p: string): number => c.like[at.get(p)!]!
  const top = (ps: readonly string[]): number => Math.max(...ps.map(above))
  const avg = (ps: readonly string[]): number => ps.reduce((n, p) => n + above(p), 0) / ps.length

  const lights: Record<PictureLight, number> = {
    golden: avg(LIGHT_PROMPTS.golden) + 1.2 * m.warmth,
    day: avg(LIGHT_PROMPTS.day) + 1.5 * (m.brightness - 0.4),
    overcast: avg(LIGHT_PROMPTS.overcast) + 1.2 * (0.35 - m.colour),
    night: avg(LIGHT_PROMPTS.night) + 3 * (0.36 - m.brightness),
    // Every night picture looks a little like a flash one.
    flash: avg(LIGHT_PROMPTS.flash) - 0.8,
    indoor: avg(LIGHT_PROMPTS.indoor),
  }
  const size = subjectSize(subject)
  const shots: Record<PictureShot, number> = {
    wide: avg(SHOT_PROMPTS.wide) + (size === undefined ? 0.3 : 1.2 * (0.4 - size)),
    medium: avg(SHOT_PROMPTS.medium) + 0.2,
    close: avg(SHOT_PROMPTS.close) + (size === undefined ? -0.3 : 1.6 * (size - 0.45)),
    detail: avg(SHOT_PROMPTS.detail) - (subject?.source === 'face' ? 0.8 : 0),
  }

  const occasions: Picture['occasions'] = {}
  const stages: Picture['stages'] = {}
  for (const o of PICTURE_OCCASIONS) {
    const [is, steps] = OCCASION_PROMPTS[o]
    const sure = clamp((Math.max(top(is), top(steps) - 0.4) - 0.5) / 2)
    if (sure < 0.1) continue
    occasions[o] = r3(sure)
    if (sure < 0.2) continue
    // The moments it resembles, weighed steeply: between two of them it lies in between.
    const weights = steps.map((p) => Math.exp(60 * like(p) + above(p)))
    const total = weights.reduce((a, b) => a + b, 0)
    stages[o] = r3(weights.reduce((n, w, i) => n + (w * i) / (steps.length - 1), 0) / total)
  }

  const moods: Picture['moods'] = {}
  for (const mood of PICTURE_MOODS) {
    const v = clamp((avg(MOOD_PROMPTS[mood]) + 0.1) / 2.2)
    if (v >= 0.05) moods[mood] = r3(v)
  }
  const [good, bad] = QUALITY_PROMPTS
  const clear = (list: readonly (readonly [string, string])[], from: number, most: number) =>
    list
      .map(([word, ask]) => ({ word, like: like(ask), above: above(ask) }))
      .filter((s) => s.like >= 0.08 && s.above >= from)
      .toSorted((a, b) => b.like - a.like)
      .slice(0, most)
      .map((s) => s.word)
  return {
    light: best(PICTURE_LIGHTS, (l) => lights[l]),
    shot: best(PICTURE_SHOTS, (s) => shots[s]),
    moods,
    subjects: [...clear(SUBJECT_PROMPTS, 1.4, 5), ...clear(FESTIVE_PROMPTS, FESTIVE_MIN, 1)],
    occasions,
    stages,
    motion: r3(clamp((avg(MOOD_PROMPTS.energetic) + 0.2) / 2.4)),
    quality: r3(clamp(0.5 + 0.16 * (avg(good) - avg(bad)) + 0.25 * (m.sharp - 0.5))),
  }
}

/** What can be told without the model. */
const unseen = (m: Measured, subject?: AssetSubject): Picture => {
  const size = subjectSize(subject)
  return {
    light: measuredLight(m),
    shot: size === undefined || size < 0.3 ? 'wide' : size < 0.6 ? 'medium' : 'close',
    moods: {},
    subjects: subject?.labels ?? [],
    occasions: {},
    stages: {},
    motion: 0.5,
    quality: r3(m.sharp),
  }
}

/* ------------------------------------------------------------------ heads */

const ANIMALS = /^(\d+ )?(dog|cat|horse|bird|sheep|cow|elephant|bear|zebra|giraffe)s?$/
/** An upright cut of the picture has to be this much better before the framing moves. */
const HEAD_GAIN = 0.01

/**
 * Where the face is, from how much of one each cut shows (`x`: its middle, 0..1); undefined
 * when the framing at `now` shows it about as well. Every cut with the face in it scores, also
 * the ones that have it at their edge: it is in the middle of those next to the best one, not
 * in the middle of the best.
 */
export function headAt(
  cuts: readonly { x: number; face: number }[],
  now: number,
): number | undefined {
  if (!cuts.length) return undefined
  const top = cuts.reduce((a, b, i) => (b.face > cuts[a]!.face ? i : a), 0)
  const shown = cuts.reduce((a, b) => (Math.abs(b.x - now) < Math.abs(a.x - now) ? b : a))
  const mean = cuts.reduce((n, c) => n + c.face, 0) / cuts.length
  let from = top
  let to = top
  while (from > 0 && cuts[from - 1]!.face > mean) from--
  while (to < cuts.length - 1 && cuts[to + 1]!.face > mean) to++
  const near = cuts.slice(from, to + 1)
  const sum = near.reduce((n, c) => n + c.face - mean, 0)
  if (sum <= 0) return undefined
  const x = near.reduce((n, c) => n + c.x * (c.face - mean), 0) / sum
  const gain = cuts[top]!.face - shown.face >= HEAD_GAIN
  // The same cut wins, but the face is well to one side of it; or a big face is in several.
  const off = Math.abs(x - now)
  return gain || off > 0.1 || (shown === cuts[top] && off > 0.05) ? x : undefined
}

/** Half of a head at the end of an animal. */
const HALF_HEAD = 0.06

/**
 * The subject looked at in its face. The cuts are wide and only tell the side; how far it can
 * be is known from the outline: a head is not in the grass before the animal.
 */
export function facingHead(
  subject: AssetSubject,
  cuts: readonly { x: number; face: number }[],
): AssetSubject {
  const head = headAt(cuts, subject.fx)
  if (head === undefined) return subject
  // The outline is of one of them; the face may be another's.
  if (subject.labels?.some((l) => /^\d/.test(l))) {
    const x = Math.max(0, Math.min(subject.x, head - 0.1))
    const right = Math.min(1, Math.max(subject.x + subject.w, head + 0.1))
    return { ...subject, x: r3(x), w: r3(right - x), fx: r3(head) }
  }
  const half = Math.min(HALF_HEAD, subject.w / 2)
  const fx = Math.max(subject.x + half, Math.min(subject.x + subject.w - half, head))
  return { ...subject, fx: r3(fx) }
}

/** Whether `findHead` has anything to look for. */
export const maybeHead = (subject: AssetSubject, seen: readonly string[]): boolean =>
  subject.source !== 'face' && [...(subject.labels ?? []), ...seen].some((l) => ANIMALS.test(l))

/**
 * The face detector knows people. For an animal in a picture wider than the reel the upright
 * cuts of it are compared instead: the one that shows a face is where to look. Returns the
 * subject with that point, or as it was.
 */
export async function findHead(
  frame: Frame,
  subject: AssetSubject,
  seen: readonly string[],
  model: string,
): Promise<AssetSubject> {
  const { width, height, data } = frame
  const cut = Math.round((height * 9) / 16)
  if (!maybeHead(subject, seen) || width < cut * 1.15) return subject
  const steps = Math.min(6, Math.ceil((width - cut) / (cut * 0.4)) + 1)
  const [there, not] = HEAD_PROMPTS
  const cuts: { x: number; face: number }[] = []
  for (let i = 0; i < steps; i++) {
    const from = Math.round(((width - cut) * i) / (steps - 1))
    const part = new Uint8Array(cut * height * 3)
    for (let y = 0; y < height; y++) {
      const row = (y * width + from) * 3
      part.set(data.subarray(row, row + cut * 3), y * cut * 3)
    }
    const { like } = compare(await look(model, { width: cut, height, data: part }))
    const sum = (ps: readonly string[]): number => ps.reduce((n, p) => n + like[at.get(p)!]!, 0)
    cuts.push({ x: (from + cut / 2) / width, face: sum(there) - sum(not) })
  }
  return facingHead(subject, cuts)
}

/** The read of one decoded frame; without a model (or when it fails) of its light and colour. */
export async function readPicture(
  frame: Frame,
  o: {
    subject?: AssetSubject | undefined
    model?: string | undefined
    onError?: (e: unknown) => void
  },
): Promise<PictureRead> {
  const m = measure(frame)
  const vector = o.model
    ? await look(o.model, frame).catch((err: unknown) => {
        o.onError?.(err)
        return undefined
      })
    : undefined
  const { sharp: _sharp, ...measured } = m
  const s = o.subject
  return {
    v: READ_VERSION,
    seen: !!vector,
    ...measured,
    ...(vector ? interpret(compare(vector), m, s) : unseen(m, s)),
    ...(s && (s.source === 'face' || s.confidence >= 0.4) && s.w > 0 && s.h > 0
      ? { subject: { x: s.x, y: s.y, w: s.w, h: s.h } }
      : {}),
    ...(s?.facing ? { facing: s.facing } : {}),
    ...(vector ? { print: printOf(vector) } : {}),
  }
}
