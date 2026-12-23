/**
 * Where the subject is in each chosen moment of a video, so a landscape recording is framed
 * on it in 9:16 instead of being cut down the middle. One proxy frame per moment through the
 * object detector auto-reframe installs, at half its size: enough for a person, an animal or
 * a vehicle, several times cheaper than a reframe pass. Bounded in time, and optional.
 */
import { existsSync } from 'node:fs'
import type { Asset, Us } from '@reelforge/core'
import type { JobContext } from '../../contracts.ts'
import { assetFile } from '../../paths.ts'
import { detectThings, objectModel } from '../labels.ts'
import { YunetDetector } from '../reframe/detector.ts'
import { PERSON, SALIENT_CLASSES, type Detection } from '../reframe/objects.ts'
import type { Face } from '../reframe/yunet.ts'
import { decodeFrame, faceModel } from '../subject.ts'

interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface MomentFocus {
  /** Centre, 0..1 of the frame. */
  x: number
  y: number
  box: Box
  /** The face of a subject that fills the frame, when it was found. */
  head?: Box
  /** An animal too wide for an upright crop, and no face found on it. */
  cut?: true
}

/** What was in shot at a source time; no focus: nobody. */
export interface Sighting {
  assetId: string
  at: Us
  focus?: MomentFocus
}

export type Locator = (
  assetId: string,
  at: Us,
  signal: AbortSignal,
) => Promise<MomentFocus | undefined>

interface Located {
  assetId: string
  start: Us
  end: Us
  focus?: MomentFocus
}

const SIZE = 320
const MIN_SCORE = 0.45
/** Smaller than this share of the frame is a passer-by or a speck. */
const MIN_AREA = 0.003
const PARTLY_IN = 0.16
/** Birds, cats, dogs, horses …: their head is at one end of them. */
const isAnimal = (label: number): boolean => label >= 14 && label <= 23
/** Below this YuNet sees faces in fur. */
const FACE_SCORE = 0.72
/** Good enough to tell which end of an animal its head is. */
const END_SCORE = 0.4
/** The most the whole pass may add to an edit (16 frames took 2.6 s with the model loaded). */
export const BUDGET_MS = 4_000
export const MAX_FRAMES = 16
/** The subject is looked for this long after a moment begins. */
const LOOK_AT: Us = 700_000

/** A subject larger than this is a close one (share of the frame). */
const CLOSE_W = 0.25
const CLOSE_H = 0.55

const r3 = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000

/** When a moment is looked at: early in it, as a cut rarely shows all of it. */
export const lookTime = (m: { start: Us; end: Us }): Us =>
  m.start + Math.min(LOOK_AT, Math.round((m.end - m.start) / 2))

/** The clearest face on a subject (frame px), big enough to be its own. */
const headOf = (faces: readonly Face[], s: Box, score = FACE_SCORE): Face | undefined =>
  faces
    .filter((f) => {
      const x = f.x + f.w / 2
      const y = f.y + f.h / 2
      return (
        f.score >= score &&
        x >= s.x &&
        x <= s.x + s.w &&
        y >= s.y &&
        y <= s.y + s.h * 0.75 &&
        f.w >= s.w * 0.12 &&
        f.w <= s.w * 0.75
      )
    })
    .toSorted((a, b) => b.score - a.score)[0]

/**
 * The person, animal or vehicle a frame is about, with its neighbours when they fit. One too
 * wide for an upright crop is framed on its face, with as much of the rest as fits. Pure.
 */
export const focusOf = (
  dets: readonly Detection[],
  width: number,
  height: number,
  faces: readonly Face[] = [],
): MomentFocus | undefined => {
  /** Share of the frame's width that a 9:16 crop shows. */
  const crop = Math.min(1, (9 / 16) * (height / width))
  const things = dets
    .filter((d) => d.label === PERSON || SALIENT_CLASSES.has(d.label))
    .map((d) => ({
      label: d.label,
      x: d.x / width,
      y: d.y / height,
      w: d.w / width,
      h: d.h / height,
      weight: ((d.w * d.h) / (width * height)) * d.score * (d.label === PERSON ? 1.5 : 1),
    }))
    .filter((d) => d.w * d.h >= MIN_AREA)
    // Half out of the picture and not large: a hand, or somebody passing by.
    .filter((d) => (d.x > 0.01 && d.x + d.w < 0.99) || d.w * d.h >= PARTLY_IN)
    // Filmed from inside it: the view is the subject, not the vehicle around it.
    .filter((d) => d.label === PERSON || isAnimal(d.label) || d.w < 0.6)
    .toSorted((a, b) => b.weight - a.weight)
  const main = things[0]
  if (!main) return undefined
  let { x, y } = main
  let right = main.x + main.w
  let bottom = main.y + main.h
  for (const d of things.slice(1)) {
    if (d.label !== main.label || d.weight < main.weight * 0.5) continue
    const l = Math.min(x, d.x)
    const r = Math.max(right, d.x + d.w)
    if (r - l > crop) continue
    x = l
    right = r
    y = Math.min(y, d.y)
    bottom = Math.max(bottom, d.y + d.h)
  }
  const box = { x: r3(x), y: r3(y), w: r3(right - x), h: r3(bottom - y) }
  const body = {
    x: x * width,
    y: y * height,
    w: (right - x) * width,
    h: (bottom - y) * height,
  }
  const face = headOf(faces, body)
  const middle = (x + right) / 2
  if (!face) {
    const cut = isAnimal(main.label) && right - x > crop * 1.1
    const hint = cut ? headOf(faces, body, END_SCORE) : undefined
    const left = !!hint && (hint.x + hint.w / 2) / width < middle
    // Leaning to the end of the body where something looks a little like a face.
    const lean = hint ? (left ? x + crop / 2 : right - crop / 2) : middle
    return {
      x: r3(lean),
      y: r3((y + bottom) / 2),
      box,
      ...(cut ? { cut: true as const } : {}),
    }
  }
  const head = {
    x: r3(face.x / width),
    y: r3(face.y / height),
    w: r3(face.w / width),
    h: r3(face.h / height),
  }
  // The crop nearest the subject's middle that has all of the face in it, with some air.
  const air = Math.min(head.w * 0.35, Math.max(0, (crop - head.w) / 2))
  const lo = head.x + head.w + air - crop / 2
  const hi = head.x - air + crop / 2
  const at = right - x > crop ? Math.min(hi, Math.max(lo, middle)) : middle
  return { x: r3(at), y: r3((y + bottom) / 2), box, head }
}

/** Fills in `focus` for the moments, first come first served, until the budget is spent. */
export const locateSubjects = async (
  moments: readonly Located[],
  locate: Locator,
  signal?: AbortSignal,
  budgetMs = BUDGET_MS,
  maxFrames = MAX_FRAMES,
): Promise<void> => {
  const groups = new Map<string, Located[]>()
  for (const m of moments) {
    const key = `${m.assetId}:${m.start}`
    const group = groups.get(key)
    if (group) group.push(m)
    else groups.set(key, [m])
  }
  const limit = AbortSignal.timeout(budgetMs)
  const stop = signal ? AbortSignal.any([signal, limit]) : limit
  const queue = [...groups.values()].slice(0, maxFrames).values()
  // Frames decode ahead of the detector, which looks at one at a time.
  const worker = async (): Promise<void> => {
    for (const group of queue) {
      if (stop.aborted) return
      const m = group[0]!
      // oxlint-disable-next-line no-await-in-loop
      const focus = await locate(m.assetId, lookTime(m), stop).catch(() => undefined)
      if (focus && !stop.aborted) for (const x of group) x.focus = focus
    }
  }
  // A detection already running finishes on its own; the edit does not wait for it.
  const over = new Promise<void>((resolve) => {
    if (stop.aborted) resolve()
    else stop.addEventListener('abort', () => resolve(), { once: true })
  })
  await Promise.race([Promise.all([worker(), worker(), worker(), worker()]), over])
  signal?.throwIfAborted()
}

const recent = new Map<string, MomentFocus | null>()
const MAX_RECENT = 512

const upright = (a: Asset): boolean => !a.width || !a.height || a.width / a.height < 0.7

/**
 * The detector-backed locator, when its model is installed and there is wide footage to
 * frame. The model loads while the footage is being ranked.
 */
export const subjectLocator = (
  ctx: JobContext,
  assetIds: readonly string[],
): { locate?: Locator; wide?: ReadonlySet<string> } => {
  const model = objectModel(ctx.paths)
  // An upright recording already fills the canvas.
  const wide = new Set(
    assetIds.filter((id) => {
      const a = ctx.store.getAsset(id)
      return a?.kind === 'video' && !upright(a)
    }),
  )
  if (!model || !wide.size) return {}
  const face = faceModel(ctx.paths)
  const detector = existsSync(face)
    ? YunetDetector.create(face, { provider: 'cpu', scoreThreshold: END_SCORE })
    : undefined
  detector?.catch(() => undefined)
  const blank = { data: Buffer.alloc(12), width: 2, height: 2, index: 0 }
  detectThings(model, blank, SIZE).catch(() => undefined)
  return {
    wide,
    locate: async (assetId, at, signal) => {
      const key = `${assetId}:${at}`
      const known = recent.get(key)
      if (known !== undefined) return known ?? undefined
      const asset = ctx.store.getAsset(assetId)
      if (!asset || !wide.has(assetId)) return undefined
      const proxy = assetFile(ctx.paths, asset, 'proxy')
      const file = existsSync(proxy) ? proxy : assetFile(ctx.paths, asset, 'original')
      const frame = await decodeFrame(ctx.tools.ffmpeg, file, { seek: at / 1_000_000, signal })
      if (signal.aborted) return undefined
      const dets = await detectThings(model, frame, SIZE, MIN_SCORE)
      let focus = focusOf(dets, frame.width, frame.height)
      // Only a subject that fills the frame can lose its head.
      if (focus && detector && (focus.box.w > CLOSE_W || focus.box.h > CLOSE_H)) {
        const faces = await detector
          .then((d) => d.detect(frame.data, frame.width, frame.height))
          .catch(() => [])
        focus = focusOf(dets, frame.width, frame.height, faces)
      }
      recent.set(key, focus ?? null)
      if (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value!)
      return focus
    },
  }
}
