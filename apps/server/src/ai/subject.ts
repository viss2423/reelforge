/**
 * Photo subject analysis for Auto edit: where the subject of a photo is, so pan/zoom and the
 * 9:16 crop frame it (not the geometric centre) and text stays off it.
 *
 * CPU only and cheap: FFmpeg decodes ONE frame at 640 px on the long side (most of the
 * cost); faces come from YuNet (75 k parameters, a few ms, already installed for reframe)
 * when its model is present; otherwise — and for photos without people — a saliency map on
 * a ≤ 128 px thumbnail combines
 *
 *   - centre-surround colour contrast (Lab, small blur vs large blur: what differs from its
 *     surroundings),
 *   - global colour contrast (what differs from the photo's mean colour),
 *   - edge density (subjects are in focus; bokeh backgrounds are smooth),
 *   - skin tone (YCbCr rule; ignored when most of the frame is skin-coloured, e.g. sunsets),
 *
 * under a mild centre prior. When U²-Netp (4.5 MB, installed for reframe) is present, its
 * salient-object map (a few hundred ms at 320²) is blended in at 70 %: it
 * isolates the object a person would call the subject where the hand-made cues also pick up
 * busy surroundings. The box is the mass-weighted centre ± 1.6 σ of the most salient
 * pixels; the focus point leans toward the peak. Results are cached on the asset
 * (`Asset.subject`) by the thumbnails job of every photo (media/jobs.ts); photos uploaded
 * before this existed are queued again at startup (`backfillSubjects`).
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { AssetSubject } from '@reelforge/core'
import * as ort from 'onnxruntime-node'
import type { DataPaths } from '../contracts.ts'
import { FFMPEG_BASE, run } from '../media/ffmpeg.ts'
import { LOOK_SIDE, lookScale } from '../media/photo.ts'
import { detectThings, labelsOf, mainThing } from './labels.ts'
import { PHOTO_THREADS, withSession } from './onnx.ts'
import { YunetDetector } from './reframe/detector.ts'
import { PpmStreamParser, type RgbFrame } from './reframe/frames.ts'
import { preprocessSaliency, SALIENCY_SIZE } from './reframe/saliency.ts'
import { PERSON, type Detection } from './reframe/objects.ts'
import type { Face } from './reframe/yunet.ts'

/** The YuNet model `pnpm bootstrap` installs (shared with reframe). */
export const faceModel = (paths: DataPaths): string => path.join(paths.models, 'face', 'yunet.onnx')

/** The U²-Netp salient-object model (shared with reframe; optional). */
export const saliencyModel = (paths: DataPaths): string =>
  path.join(paths.models, 'saliency', 'u2netp.onnx')

/** Share of the learned map in the blended saliency (the rest: the hand-made cues). */
export const MODEL_WEIGHT = 0.7

/** Long side of the decoded frame (face detection). */
export const DECODE_SIDE = LOOK_SIDE
/** Long side of the saliency thumbnail. */
export const SALIENCY_SIDE = 128

/* ------------------------------------------------------------------ pixels */

/** Area-average downscale of packed RGB to at most `side` px on the long side. */
export const downscaleRgb = (f: RgbFrame | Omit<RgbFrame, 'index'>, side: number) => {
  const k = Math.max(1, Math.max(f.width, f.height) / side)
  const w = Math.max(1, Math.round(f.width / k))
  const h = Math.max(1, Math.round(f.height / k))
  const out = new Float32Array(w * h * 3)
  const cnt = new Float32Array(w * h)
  for (let y = 0; y < f.height; y++) {
    const ty = Math.min(h - 1, Math.floor((y * h) / f.height))
    for (let x = 0; x < f.width; x++) {
      const tx = Math.min(w - 1, Math.floor((x * w) / f.width))
      const o = ty * w + tx
      const i = (y * f.width + x) * 3
      out[o * 3] = out[o * 3]! + f.data[i]!
      out[o * 3 + 1] = out[o * 3 + 1]! + f.data[i + 1]!
      out[o * 3 + 2] = out[o * 3 + 2]! + f.data[i + 2]!
      cnt[o] = cnt[o]! + 1
    }
  }
  for (let o = 0; o < w * h; o++) {
    const n = cnt[o] || 1
    out[o * 3] = out[o * 3]! / n
    out[o * 3 + 1] = out[o * 3 + 1]! / n
    out[o * 3 + 2] = out[o * 3 + 2]! / n
  }
  return { width: w, height: h, rgb: out }
}

/** Separable box blur (radius r, edge-clamped) of a single-channel map, in place. */
const boxBlur = (m: Float32Array, w: number, h: number, r: number): void => {
  if (r < 1) return
  const tmp = new Float32Array(Math.max(w, h))
  const n = 2 * r + 1
  for (let y = 0; y < h; y++) {
    let acc = 0
    for (let k = -r; k <= r; k++) acc += m[y * w + Math.min(w - 1, Math.max(0, k))]!
    for (let x = 0; x < w; x++) {
      tmp[x] = acc / n
      acc +=
        m[y * w + Math.min(w - 1, x + r + 1)]! - m[y * w + Math.min(w - 1, Math.max(0, x - r))]!
    }
    for (let x = 0; x < w; x++) m[y * w + x] = tmp[x]!
  }
  for (let x = 0; x < w; x++) {
    let acc = 0
    for (let k = -r; k <= r; k++) acc += m[Math.min(h - 1, Math.max(0, k)) * w + x]!
    for (let y = 0; y < h; y++) {
      tmp[y] = acc / n
      acc +=
        m[Math.min(h - 1, y + r + 1) * w + x]! - m[Math.min(h - 1, Math.max(0, y - r)) * w + x]!
    }
    for (let y = 0; y < h; y++) m[y * w + x] = tmp[y]!
  }
}

/** Three box passes ≈ a Gaussian. */
const smooth = (m: Float32Array, w: number, h: number, r: number): void => {
  for (let i = 0; i < 3; i++) boxBlur(m, w, h, r)
}

/** sRGB (0..255) → CIE Lab (D65). */
const toLab = (r: number, g: number, b: number): [number, number, number] => {
  const lin = (v: number): number => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const R = lin(r)
  const G = lin(g)
  const B = lin(b)
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const X = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047)
  const Y = f(0.2126 * R + 0.7152 * G + 0.0722 * B)
  const Z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883)
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)]
}

/**
 * Divides by the `q` quantile and clamps to 0..1 (robust normalisation). `floor`: the
 * smallest reference, so a flat map (rounding noise) stays near 0 instead of being blown up.
 */
const normalise = (m: Float32Array, q = 0.99, floor = 1e-6): void => {
  const sorted = Float32Array.from(m).sort()
  const ref = Math.max(floor, sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!)
  for (let i = 0; i < m.length; i++) m[i] = Math.min(1, m[i]! / ref)
}

/** Skin-tone likelihood 0..1 (YCbCr rule with soft edges). */
const skinOf = (r: number, g: number, b: number): number => {
  const y = 0.299 * r + 0.587 * g + 0.114 * b
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
  if (y < 45 || y > 245) return 0
  const soft = (v: number, lo: number, hi: number, edge: number): number =>
    Math.max(0, Math.min(1, (v - lo + edge) / edge, (hi + edge - v) / edge))
  return soft(cr, 138, 170, 6) * soft(cb, 82, 125, 6)
}

/**
 * Saliency 0..1 per pixel of a downscaled float RGB image (`rgb` packed, w·h·3). Pure
 * (unit-tested).
 */
export const saliencyMap = (rgb: Float32Array, w: number, h: number): Float32Array => {
  const n = w * h
  const L = new Float32Array(n)
  const A = new Float32Array(n)
  const B = new Float32Array(n)
  const skin = new Float32Array(n)
  let mL = 0
  let mA = 0
  let mB = 0
  for (let i = 0; i < n; i++) {
    const [l, a, b] = toLab(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!)
    L[i] = l
    A[i] = a
    B[i] = b
    mL += l
    mA += a
    mB += b
    skin[i] = skinOf(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!)
  }
  mL /= n
  mA /= n
  mB /= n
  // Edge density on the unblurred luminance (Sobel), then local density.
  const edge = new Float32Array(n)
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const at = (dx: number, dy: number): number => L[(y + dy) * w + x + dx]!
      const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1)
      const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1)
      edge[y * w + x] = Math.hypot(gx, gy)
    }
  const side = Math.max(w, h)
  smooth(edge, w, h, Math.max(1, Math.round(side / 40)))
  // Centre-surround and global contrast in Lab.
  const blur = (m: Float32Array, r: number): Float32Array => {
    const c = Float32Array.from(m)
    smooth(c, w, h, r)
    return c
  }
  const rs = Math.max(1, Math.round(side / 64))
  const rl = Math.max(2, Math.round(side / 10))
  const [sL, sA, sB] = [blur(L, rs), blur(A, rs), blur(B, rs)]
  const [lL, lA, lB] = [blur(L, rl), blur(A, rl), blur(B, rl)]
  const cs = new Float32Array(n)
  const glob = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    // Lightness counts half: a bright sky is not a subject; colour and local change are.
    cs[i] = Math.hypot(0.5 * (sL[i]! - lL[i]!), sA[i]! - lA[i]!, sB[i]! - lB[i]!)
    glob[i] = Math.hypot(0.5 * (sL[i]! - mL), sA[i]! - mA, sB[i]! - mB)
  }
  // Floors: a few ΔE of colour difference, a soft luminance edge (Lab L units).
  normalise(cs, 0.99, 6)
  normalise(glob, 0.99, 6)
  normalise(edge, 0.99, 10)
  smooth(skin, w, h, Math.max(1, Math.round(side / 64)))
  let skinArea = 0
  for (let i = 0; i < n; i++) skinArea += skin[i]! > 0.5 ? 1 : 0
  // Warm light (sunsets, sand, wood) is "skin" everywhere: then it says nothing.
  const skinWeight = skinArea / n > 0.3 ? 0 : skinArea / n > 0.15 ? 0.15 : 0.35
  const out = new Float32Array(n)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const dx = (x + 0.5) / w - 0.5
      const dy = (y + 0.5) / h - 0.45
      const prior = Math.exp(-(dx * dx) / (2 * 0.32 ** 2) - (dy * dy) / (2 * 0.36 ** 2))
      const s = 0.4 * cs[i]! + 0.2 * glob[i]! + 0.25 * edge[i]! + skinWeight * skin[i]!
      out[i] = s * (0.6 + 0.4 * prior)
    }
  normalise(out, 0.995, 0.08)
  return out
}

/** Subject box + focus from a saliency map. Pure (unit-tested). */
export const subjectFromSaliency = (map: Float32Array, w: number, h: number): AssetSubject => {
  const n = w * h
  const sorted = Float32Array.from(map).sort()
  const q = (p: number): number => sorted[Math.min(n - 1, Math.floor(p * n))]!
  const threshold = Math.max(0.35, q(0.85))
  const peakAt = q(0.97)
  let mass = 0
  let sx = 0
  let sy = 0
  let sxx = 0
  let syy = 0
  let pm = 0
  let px = 0
  let py = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = map[y * w + x]!
      if (v < threshold) continue
      const cx = (x + 0.5) / w
      const cy = (y + 0.5) / h
      const m = v - threshold * 0.5
      mass += m
      sx += m * cx
      sy += m * cy
      sxx += m * cx * cx
      syy += m * cy * cy
      if (v >= peakAt) {
        pm += v
        px += v * cx
        py += v * cy
      }
    }
  if (mass <= 0) {
    return {
      x: 0.25,
      y: 0.2,
      w: 0.5,
      h: 0.5,
      fx: 0.5,
      fy: 0.42,
      source: 'saliency',
      faces: 0,
      confidence: 0,
    }
  }
  const mx = sx / mass
  const my = sy / mass
  const dx = 1.6 * Math.sqrt(Math.max(0, sxx / mass - mx * mx))
  const dy = 1.6 * Math.sqrt(Math.max(0, syy / mass - my * my))
  const box = clampBox(mx - dx, my - dy, mx + dx, my + dy)
  const peakX = pm > 0 ? px / pm : mx
  const peakY = pm > 0 ? py / pm : my
  // Confidence: how much more salient the box is than the rest of the photo.
  let inside = 0
  let insideN = 0
  let outside = 0
  let outsideN = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const cx = (x + 0.5) / w
      const cy = (y + 0.5) / h
      const v = map[y * w + x]!
      if (cx >= box.x && cx <= box.x + box.w && cy >= box.y && cy <= box.y + box.h) {
        inside += v
        insideN++
      } else {
        outside += v
        outsideN++
      }
    }
  const contrast = insideN ? inside / insideN - (outsideN ? outside / outsideN : 0) : 0
  return {
    ...box,
    fx: r3(Math.min(box.x + box.w, Math.max(box.x, 0.6 * peakX + 0.4 * mx))),
    fy: r3(Math.min(box.y + box.h, Math.max(box.y, 0.6 * peakY + 0.4 * my))),
    source: 'saliency',
    faces: 0,
    confidence: r3(Math.max(0, Math.min(1, contrast * 2.5))),
  }
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000

const clampBox = (
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { x: number; y: number; w: number; h: number } => {
  const a = Math.max(0, Math.min(1, x0))
  const b = Math.max(0, Math.min(1, y0))
  const c = Math.max(a, Math.min(1, x1))
  const d = Math.max(b, Math.min(1, y1))
  return { x: r3(a), y: r3(b), w: r3(c - a), h: r3(d - b) }
}

/** Minimum YuNet score for a face in a still photo. */
export const PHOTO_FACE_SCORE = 0.75

/** Where a face is turned: its nose is nearer to one eye than to the other. */
const facingOf = (l: Face['landmarks'] | undefined): AssetSubject['facing'] => {
  if (!l) return undefined
  const [a, b, nose] = [l[0]!, l[2]!, l[4]!]
  const apart = Math.abs(b - a)
  if (apart < 1) return undefined
  const off = (nose - (a + b) / 2) / apart
  return Math.abs(off) < 0.22 ? undefined : off > 0 ? 'right' : 'left'
}

/**
 * Subject from detected faces (frame px): the faces that matter (at least a quarter of the
 * largest one's area), head and shoulders around them, focus on their area-weighted centre.
 * Undefined when no face is usable. Pure (unit-tested).
 */
export const subjectFromFaces = (
  faces: readonly (Pick<Face, 'x' | 'y' | 'w' | 'h' | 'score'> &
    Partial<Pick<Face, 'landmarks'>>)[],
  width: number,
  height: number,
): AssetSubject | undefined => {
  const good = faces.filter(
    (f) => f.score >= PHOTO_FACE_SCORE && f.w >= width * 0.02 && f.h >= height * 0.02,
  )
  if (!good.length) return undefined
  const largest = Math.max(...good.map((f) => f.w * f.h))
  const kept = good.filter((f) => f.w * f.h >= largest * 0.25)
  let x0 = 1
  let y0 = 1
  let x1 = 0
  let y1 = 0
  let area = 0
  let cx = 0
  let cy = 0
  for (const f of kept) {
    x0 = Math.min(x0, (f.x - 0.45 * f.w) / width)
    x1 = Math.max(x1, (f.x + 1.45 * f.w) / width)
    y0 = Math.min(y0, (f.y - 0.35 * f.h) / height)
    y1 = Math.max(y1, (f.y + 1.9 * f.h) / height)
    const a = f.w * f.h
    area += a
    cx += a * (f.x + f.w / 2)
    cy += a * (f.y + f.h / 2)
  }
  const box = clampBox(x0, y0, x1, y1)
  const facing = facingOf(kept.find((f) => f.w * f.h === largest)?.landmarks)
  return {
    ...box,
    ...(facing ? { facing } : {}),
    fx: r3(Math.max(0, Math.min(1, cx / area / width))),
    fy: r3(Math.max(0, Math.min(1, cy / area / height))),
    source: 'face',
    faces: kept.length,
    confidence: r3(Math.max(...kept.map((f) => f.score))),
  }
}

/**
 * `found` (faces / saliency) corrected by what the detector recognised: without people, the
 * clearest animal or vehicle is the subject, whole. A face found on it (a cat's) stays the
 * point to frame on. Pure (unit-tested).
 */
export const withThings = (
  found: AssetSubject,
  dets: readonly Detection[],
  width: number,
  height: number,
): AssetSubject => {
  const labels = labelsOf(dets, width, height)
  const thing = dets.some((d) => d.label === PERSON) ? undefined : mainThing(dets, width, height)
  if (!thing) return { ...found, labels }
  const box = clampBox(
    thing.x / width,
    thing.y / height,
    (thing.x + thing.w) / width,
    (thing.y + thing.h) / height,
  )
  const inside =
    found.fx >= box.x && found.fx <= box.x + box.w && found.fy >= box.y && found.fy <= box.y + box.h
  const face = found.source === 'face' && inside
  return {
    ...box,
    fx: face ? found.fx : r3(box.x + box.w / 2),
    // Heads are in the upper part.
    fy: face ? found.fy : r3(box.y + box.h * 0.4),
    source: face ? 'face' : 'saliency',
    faces: face ? found.faces : 0,
    confidence: r3(thing.score),
    labels,
  }
}

/* ------------------------------------------------------------------ analysis */

/** FFmpeg argv decoding one frame (photos: the image; videos: 10 % in) as a PPM. Pure. */
export const decodeArgs = (file: string, seek?: number): string[] => [
  ...FFMPEG_BASE,
  ...(seek !== undefined && seek > 0 ? ['-ss', seek.toFixed(3)] : []),
  '-i',
  file,
  '-frames:v',
  '1',
  '-vf',
  `${lookScale(DECODE_SIDE)},format=rgb24`,
  '-f',
  'image2pipe',
  '-c:v',
  'ppm',
  'pipe:1',
]

/** Decodes one frame of `file` (seconds `seek` in, for videos) as packed RGB. */
export const decodeFrame = async (
  ffmpeg: string,
  file: string,
  o: { seek?: number; signal?: AbortSignal } = {},
): Promise<RgbFrame> => {
  let frame: RgbFrame | undefined
  const parser = new PpmStreamParser((f) => (frame ??= f))
  await run(ffmpeg, decodeArgs(file, o.seek), {
    ...(o.signal ? { signal: o.signal } : {}),
    onStdout: (c) => parser.push(c),
    timeoutMs: 30_000,
  })
  if (!frame) throw new Error('no frame decoded')
  return frame
}

/**
 * Blends a learned square map (`size`², stretched over the frame) into the hand-made map
 * of `w`×`h`, in place. Pure (unit-tested).
 */
export const blendModelMap = (
  map: Float32Array,
  w: number,
  h: number,
  model: Float32Array,
  size: number,
  weight = MODEL_WEIGHT,
): void => {
  for (let y = 0; y < h; y++) {
    const my = Math.min(size - 1, Math.floor(((y + 0.5) * size) / h))
    for (let x = 0; x < w; x++) {
      const mx = Math.min(size - 1, Math.floor(((x + 0.5) * size) / w))
      const i = y * w + x
      map[i] = (1 - weight) * map[i]! + weight * (model[my * size + mx] ?? 0)
    }
  }
}

/** A learned saliency map (`SALIENCY_SIZE`², 0..1) of a frame, or undefined. */
export type SaliencyModel = (frame: RgbFrame) => Promise<Float32Array | undefined>

/** U²-Netp through the shared session cache (CPU). */
export const u2netp =
  (model: string): SaliencyModel =>
  (frame) =>
    withSession(model, { provider: 'cpu', threads: PHOTO_THREADS, spin: false }, async (s) => {
      const input = new Float32Array(3 * SALIENCY_SIZE * SALIENCY_SIZE)
      preprocessSaliency(frame.data, frame.width, frame.height, input)
      const out = await s.run({
        [s.inputNames[0] ?? 'input']: new ort.Tensor('float32', input, [
          1,
          3,
          SALIENCY_SIZE,
          SALIENCY_SIZE,
        ]),
      })
      const first = out[s.outputNames[0] ?? '']
      const data = first?.data
      return data instanceof Float32Array && data.length === SALIENCY_SIZE * SALIENCY_SIZE
        ? data
        : undefined
    })

/**
 * Subject of a decoded frame: faces first (when a detector is given), else saliency (with
 * the learned map blended in when a model is given).
 */
export const subjectOfFrame = async (
  frame: RgbFrame,
  detector?: Pick<YunetDetector, 'detect'>,
  model?: SaliencyModel,
): Promise<AssetSubject> => {
  if (detector) {
    const faces = await detector.detect(frame.data, frame.width, frame.height)
    const s = subjectFromFaces(faces, frame.width, frame.height)
    if (s) return s
  }
  const small = downscaleRgb(frame, SALIENCY_SIDE)
  const map = saliencyMap(small.rgb, small.width, small.height)
  if (model) {
    const learned = await model(frame).catch(() => undefined)
    if (learned) blendModelMap(map, small.width, small.height, learned, SALIENCY_SIZE)
  }
  return subjectFromSaliency(map, small.width, small.height)
}

/** Decode + analyse a photo (or a video's opening frame). */
export const analyzeSubject = async (o: {
  ffmpeg: string
  file: string
  /** YuNet model path (faces); absent → saliency only. */
  faceModel?: string
  /** U²-Netp model path (learned saliency); absent → the hand-made cues only. */
  saliencyModel?: string
  /** D-FINE model path (what the photo shows); absent → not looked at. */
  objectModel?: string
  /** Optional analysis that reuses this decode. */
  onFrame?: (frame: RgbFrame) => Promise<void>
  /** Seconds into a video. */
  seek?: number
  /** The picture, when it was read already. */
  frame?: RgbFrame | undefined
  signal?: AbortSignal
}): Promise<AssetSubject> => {
  const frame =
    o.frame ??
    (await decodeFrame(o.ffmpeg, o.file, {
      ...(o.seek !== undefined ? { seek: o.seek } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
    }))
  // Side by side: each of them leaves most of the processor idle.
  const also = o.onFrame?.(frame)
  const things = o.objectModel
    ? detectThings(o.objectModel, frame).catch(() => undefined)
    : undefined
  let detector: YunetDetector | undefined
  if (o.faceModel && existsSync(o.faceModel)) {
    try {
      detector = await YunetDetector.create(o.faceModel, {
        provider: 'cpu',
        scoreThreshold: PHOTO_FACE_SCORE,
        spin: false,
      })
    } catch {
      // A broken model install must not cost the photo its framing: saliency still works.
    }
  }
  const model = o.saliencyModel && existsSync(o.saliencyModel) ? u2netp(o.saliencyModel) : undefined
  const [found, dets] = await Promise.all([subjectOfFrame(frame, detector, model), things, also])
  if (!o.objectModel) return found
  // Looked at, nothing to say: a broken model must not bring the photo back every start.
  return dets ? withThings(found, dets, frame.width, frame.height) : { ...found, labels: [] }
}
