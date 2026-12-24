/**
 * What a skilled editor does with a shot beyond a cut and a zoom. A technique says how well it
 * suits a shot (`fits`, 0 = not at all) from what is known about the pictures, and `apply` then
 * writes ordinary clips and keyframes: they can be changed or deleted in Pro mode, they play in
 * the preview and the export through the same path as anything placed by hand, and they carry
 * Auto edit's origin, so the next run replaces them.
 *
 * Nothing here is laid on for its own sake: a reel gets one main idea and, when it is long
 * enough, a second, smaller one (`applyTechniques`). No picture is taken out and the length of
 * the reel never changes.
 */
import { evaluate } from '../animation.ts'
import { newId } from '../ids.ts'
import { areasIn, ownLayers } from '../ops/clear.ts'
import { fontSpec, measureText } from '../ass/layout.ts'
import { coverSize } from '../ops/kenburns.ts'
import { clone } from '../ops/errors.ts'
import { makeMediaClip } from '../ops/insert.ts'
import { normalizeMainTrack } from '../ops/main.ts'
import {
  addTrack,
  isFree,
  isMediaClip,
  mainTrackLayout,
  sortTrack,
  type MainLayoutEntry,
} from '../ops/project.ts'
import { hashSeed, seededRng, type Rng } from '../ops/seed.ts'
import { scaleClipContent, subClip } from '../ops/slice.ts'
import {
  capHeight,
  chooseTextY,
  fitText,
  subjectRects,
  textBlock,
  textRect,
  type Rect,
} from '../ops/textfit.ts'
import { textSpans } from '../ops/textlayout.ts'
import type {
  Asset,
  Easing,
  Keyframe,
  MediaClip,
  Origin,
  Project,
  TextClip,
  Track,
  TransitionType,
  Us,
} from '../schema.ts'

const W = 1080
const H = 1920
const SEC = 1_000_000
const PREFIX = 'Auto edit · '

/* ------------------------------------------------------------------ what is known */

/** What the techniques need to know about one picture. */
export interface TechniqueRead {
  image: boolean
  width: number
  height: number
  /** Its subject can be cut out: the matte is there. */
  cutout: boolean
  /** Subject box and the point to look at, 0..1 of the picture. */
  subject?: { x: number; y: number; w: number; h: number; fx: number; fy: number; face: boolean }
  /** The subject is somebody or something by itself (a person, a pet, a car), not part of a view. */
  thing: boolean
  /** Somebody or an animal: one closed shape, that a cut-out can hold together. */
  alive?: boolean
  /** How clearly the subject stands out, 0..1. */
  confidence: number
  /** 0..1; absent: not judged. */
  quality?: number
}

export type TechniqueReads = Readonly<Record<string, TechniqueRead>>

const ALIVE = /^(\d+ )?(person|people|dogs?|cats?|horses?|birds?|sheep|cows?|elephants?|bears?)$/

/** The reads as far as the host's own analysis goes. */
export const readsOfAssets = (assets: Readonly<Record<string, Asset>>): TechniqueReads =>
  Object.fromEntries(
    Object.values(assets).flatMap((a) => {
      if (a.kind === 'audio' || !a.width || !a.height) return []
      const s = a.subject
      const read: TechniqueRead = {
        image: a.kind === 'image',
        width: a.width,
        height: a.height,
        cutout: a.matte?.status === 'ready',
        thing: s?.source === 'face' || !!s?.labels?.length,
        alive: s?.source === 'face' || !!s?.labels?.some((l) => ALIVE.test(l)),
        confidence: s?.confidence ?? 0,
        ...(s && s.w > 0 && s.h > 0
          ? {
              subject: {
                x: s.x,
                y: s.y,
                w: s.w,
                h: s.h,
                fx: s.fx,
                fy: s.fy,
                face: s.source === 'face',
              },
            }
          : {}),
      }
      return [[a.id, read]]
    }),
  )

/** One shot of the reel, seen from the technique's side. */
export interface TechniqueSlot {
  shots: readonly MainLayoutEntry[]
  index: number
  /** Beat times on the timeline. */
  beats: readonly Us[]
  /** Length of a beat. */
  beat: Us
  /** One frame. */
  frame: Us
  /** 0 = calm, 1 = fast and loud. */
  lively: number
  /** Nothing else lies over the pictures in [from, to). */
  free: (from: Us, to: Us) => boolean
  /** A line of text is on screen somewhere in [from, to). */
  worded: (from: Us, to: Us) => boolean
  /** The title over the opening, when Auto edit wrote it. */
  title?: TextClip
  /** The title is the only text of the reel. */
  alone: boolean
}

export interface TechniqueParams {
  reads: TechniqueReads
  assets: Readonly<Record<string, Asset>>
  origin: Origin
}

export interface Technique {
  id: string
  /** Name of the clips it adds. */
  name: string
  /** `main`: the idea of a reel. `accent`: a small thing beside it. `title`: sets the title. */
  role: 'main' | 'accent' | 'title'
  needs: readonly ('subject' | 'cutout')[]
  /** Pictures drawn at once on top of the shot, at most. */
  layers: number
  /** How often one reel may have it. */
  max: number
  /** How well it suits the shot, 0..1. */
  fits(reads: TechniqueReads, slot: TechniqueSlot): number
  /** Writes it. False when it could not be done; the project is then as it was. */
  apply(p: Project, slot: TechniqueSlot, params: TechniqueParams, rng: Rng): boolean
}

/* ------------------------------------------------------------------ helpers */

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const r1 = (v: number): number => Math.round(v * 10) / 10
const r4 = (v: number): number => Math.round(v * 10_000) / 10_000

/** Where a clip's whole picture is at clip time `t`: centre and scale. */
interface Pose {
  x: number
  y: number
  s: number
}
const poseAt = (c: MediaClip, t: Us): Pose => ({
  x: evaluate(c.transform.x, t),
  y: evaluate(c.transform.y, t),
  s: evaluate(c.transform.scale, t),
})

/** A photo or video filling the canvas, upright and uncropped: the geometry below holds. */
const isPlain = (c: MediaClip): boolean =>
  c.fit === 'cover' &&
  !Object.values(c.crop).some(Boolean) &&
  !c.transform.rotation.value &&
  !c.transform.rotation.keyframes.length &&
  !c.transform.opacity.keyframes.length &&
  c.transform.opacity.value === 1 &&
  !c.transform.flipH &&
  !c.transform.flipV &&
  c.autoMotion === 'none' &&
  (!c.background || c.background.mode === 'keep')

/** Its motion is not the creator's. */
const isOurs = (c: MediaClip): boolean =>
  c.motionOrigin?.by === 'autoedit' ||
  (![c.transform.x, c.transform.y, c.transform.scale].some((a) => a.keyframes.length) &&
    c.transform.scale.value === 1)

/** The subject's box on the canvas. */
const boxOn = (r: TechniqueRead, pose: Pose): Rect | undefined => {
  const b = r.subject
  if (!b) return undefined
  const size = coverSize(r.width, r.height)
  const w = size.w * pose.s
  const h = size.h * pose.s
  return {
    x0: pose.x + (b.x - 0.5) * w,
    x1: pose.x + (b.x + b.w - 0.5) * w,
    y0: pose.y + (b.y - 0.5) * h,
    y1: pose.y + (b.y + b.h - 0.5) * h,
  }
}
const focusOn = (r: TechniqueRead, pose: Pose): { x: number; y: number } => {
  const size = coverSize(r.width, r.height)
  const f = r.subject ?? { fx: 0.5, fy: 0.45 }
  return {
    x: pose.x + (f.fx - 0.5) * size.w * pose.s,
    y: pose.y + (f.fy - 0.5) * size.h * pose.s,
  }
}

/** The pose moved as little as needed to leave no edge of the canvas bare. */
const covering = (r: TechniqueRead, pose: Pose): Pose => {
  const size = coverSize(r.width, r.height)
  const s = Math.max(1, pose.s)
  const dx = Math.max(0, (size.w * s - W) / 2)
  const dy = Math.max(0, (size.h * s - H) / 2)
  return { s, x: clamp(pose.x, W / 2 - dx, W / 2 + dx), y: clamp(pose.y, H / 2 - dy, H / 2 + dy) }
}

/** The picture at scale `s` with its subject in the middle, as far as it reaches. */
const framed = (r: TechniqueRead, s: number): Pose => {
  const size = coverSize(r.width, r.height)
  const b = r.subject
  if (!b) return covering(r, { x: W / 2, y: H / 2, s })
  // Wider than the canvas: its face, not its middle.
  const u = b.w * size.w * s > W * 1.05 ? b.fx : b.x + b.w / 2
  const v = b.h * size.h * s > H * 0.95 ? b.fy + 0.05 : b.y + b.h / 2
  return covering(r, { s, x: W / 2 - (u - 0.5) * size.w * s, y: H / 2 - (v - 0.5) * size.h * s })
}

/** `pose` scaled by `k` about a point of the canvas. */
const about = (pose: Pose, k: number, at: { x: number; y: number }): Pose => ({
  s: pose.s * k,
  x: at.x + (pose.x - at.x) * k,
  y: at.y + (pose.y - at.y) * k,
})

/**
 * The nearest whole frame. The export starts a layer on one, the preview at the exact time:
 * a layer with a fast move of its own has to start on a frame to look the same in both.
 */
const onFrame = (slot: TechniqueSlot, t: Us): Us => {
  const fps = Math.round(SEC / slot.frame)
  return Math.round((Math.round((t * fps) / SEC) * SEC) / fps)
}
const key = (t: Us, value: number, easing: Easing = 'linear'): Keyframe => ({
  t: Math.round(t),
  value,
  easing,
})

/** Holds or moves the clip through `poses` (one pose: held). */
const setPoses = (c: MediaClip, poses: readonly { t: Us; pose: Pose; easing?: Easing }[]): void => {
  const t = c.transform
  const first = poses[0]!.pose
  t.x.value = r1(first.x)
  t.y.value = r1(first.y)
  t.scale.value = r4(first.s)
  const many = poses.length > 1
  t.x.keyframes = many ? poses.map((k) => key(k.t, r1(k.pose.x), k.easing)) : []
  t.y.keyframes = many ? poses.map((k) => key(k.t, r1(k.pose.y), k.easing)) : []
  t.scale.keyframes = many ? poses.map((k) => key(k.t, r4(k.pose.s), k.easing)) : []
}

/** Its framing may change: it is Auto edit's own, and no line was placed around the subject. */
const canFrame = (slot: TechniqueSlot): boolean => {
  const e = shotOf(slot)
  return isOurs(e.clip) && !slot.worded(e.start, e.end)
}
/** The shot's first frame as a technique about its subject wants it. */
const openingOf = (r: TechniqueRead, slot: TechniqueSlot): Pose =>
  canFrame(slot) ? framed(r, 1.02) : poseAt(shotOf(slot).clip, 0)
/** One slow push on the subject from that frame. */
const pushFrom = (e: MainLayoutEntry, r: TechniqueRead, pose: Pose, origin: Origin): void => {
  const end = covering(r, about(pose, 1.05, focusOn(r, pose)))
  setPoses(e.clip, [
    { t: 0, pose },
    { t: e.clip.duration, pose: end },
  ])
  e.clip.motionOrigin = clone(origin)
}

const shotOf = (slot: TechniqueSlot): MainLayoutEntry => slot.shots[slot.index]!
/** The shot with the times in which no transition touches it. */
const clear = (slot: TechniqueSlot): { from: Us; to: Us } => {
  const e = shotOf(slot)
  return { from: e.start + e.overlap, to: e.end - (slot.shots[slot.index + 1]?.overlap ?? 0) }
}
const beatsIn = (slot: TechniqueSlot, from: Us, to: Us): Us[] =>
  slot.beats.filter((t) => t >= from && t < to)

/** A copy of a shot's picture as a layer of its own, with the shot's look. */
const layerOf = (
  from: MediaClip,
  name: string,
  origin: Origin,
  start: Us,
  duration: Us,
): MediaClip => {
  const c = makeMediaClip({
    id: newId('c_'),
    type: from.type,
    assetId: from.assetId,
    start: Math.round(start),
    duration: Math.round(duration),
    in: from.in,
    name: PREFIX + name,
    origin: clone(origin),
    motionOrigin: clone(origin),
    adjustments: clone(from.adjustments),
    ...(from.filter ? { filter: clone(from.filter) } : {}),
  })
  c.audio.muted = true
  return c
}

/** Only the subject of the picture. The slight feather hides the matte's own steps. */
const cutOut = (c: MediaClip): MediaClip => {
  c.background = { mode: 'remove', color: '#000000', blur: 50, feather: 8 }
  return c
}

/** Puts the layers over the picture, the first one lowest, each on a track of its own. */
const lay = (p: Project, layers: readonly MediaClip[]): void => {
  let above = -1
  for (const c of layers) {
    let at = p.tracks.findIndex(
      (t, i) =>
        i > above &&
        t.kind === 'overlay' &&
        !t.locked &&
        !t.hidden &&
        !t.muted &&
        t.clips.every((o) => o.origin?.by === 'autoedit') &&
        isFree(t, c.start, c.start + c.duration),
    )
    if (at < 0) {
      const track = addTrack(p, 'overlay')
      at = p.tracks.indexOf(track)
    }
    const track = p.tracks[at]!
    track.clips.push(c)
    sortTrack(track)
    above = at
  }
}

type Named = { origin?: Origin | undefined; name?: string | undefined; type: string }
const isLaid = (c: Named): boolean =>
  c.origin?.by === 'autoedit' && c.type !== 'text' && !!c.name?.startsWith(PREFIX)
const takeOut = (p: Project, out: (c: Track['clips'][number]) => boolean): void => {
  p.tracks = p.tracks.filter((t) => {
    if (t.kind !== 'overlay' || t.locked || !t.clips.some(out)) return true
    t.clips = t.clips.filter((c) => !out(c)) as typeof t.clips
    return t.clips.length > 0
  })
}

/** Takes out the layers an earlier run added. Locked tracks stay as they are. */
export function clearTechniques(p: Project): void {
  takeOut(p, isLaid)
}

const QUIET = 'Quiet background'
/** Shorter than this a layer cannot be read as what it is. */
const LAYER_LEAST = 200_000

/**
 * Notes which cuts the layers belong to. The function it returns puts them back there after the
 * shots got another length; when one no longer fits its shot, the reel goes without them.
 */
export function holdToCuts(p: Project): () => void {
  const cuts = mainTrackLayout(p)
  const laid = new Set([QUIET, ...Object.values(TECHNIQUES).map((t) => t.name)])
  const held = p.tracks
    .filter((t) => t.kind === 'overlay' && !t.locked)
    .flatMap((t) => t.clips)
    .flatMap((c) => {
      if (!isLaid(c) || !laid.has(c.name!.slice(PREFIX.length))) return []
      const e = cuts.find((x) => x.start <= c.start && x.end === c.start + c.duration)
      return e ? [{ id: c.id, shot: e.clip.id, whole: e.start === c.start }] : []
    })
  const behind = textSpans(p).flatMap(({ clip }) =>
    clip.behindSubject && clip.origin?.by === 'autoedit' ? [clip.id] : [],
  )
  return () => {
    if (!held.length && !behind.length) return
    const now = mainTrackLayout(p)
    let fits = true
    for (const t of p.tracks) {
      if (t.kind !== 'overlay') continue
      for (const c of t.clips) {
        const h = held.find((x) => x.id === c.id)
        if (!h) continue
        const e = now.find((x) => x.clip.id === h.shot)
        const room = e ? e.end - e.start : 0
        if (!e || room < LAYER_LEAST || (!h.whole && c.duration > room - LAYER_LEAST)) {
          fits = false
          continue
        }
        if (h.whole) c.duration = room
        c.start = e.end - c.duration
      }
      sortTrack(t)
    }
    if (!fits) {
      const ids = new Set(held.map((h) => h.id))
      takeOut(p, (c) => ids.has(c.id))
    }
    // The title is behind the subject of the opening shot, not of the next one.
    const opening = now[0]
    for (const { clip } of textSpans(p))
      if (opening && behind.includes(clip.id) && clip.start < opening.end)
        clip.duration = Math.min(clip.duration, opening.end - clip.start)
  }
}

/* ------------------------------------------------------------------ the techniques */

/** How long before the cut the next subject steps in: from a beat, long enough to be seen. */
const leadOf = (slot: TechniqueSlot): Us | undefined => {
  const e = shotOf(slot)
  const at = slot.beats.findLast((t) => t <= e.start - 260_000)
  const lead = at !== undefined && e.start - at <= 900_000 ? e.start - at : slot.beat
  return lead >= 260_000 && lead <= 900_000 ? lead : undefined
}

/** The next shot's subject steps into this one a beat early; the cut brings its world along. */
const stepIn: Technique = {
  id: 'step-in',
  name: 'Next subject',
  role: 'main',
  needs: ['subject', 'cutout'],
  layers: 1,
  max: 2,
  fits(reads, slot) {
    const e = shotOf(slot)
    const prev = slot.shots[slot.index - 1]
    const r = reads[e.clip.assetId]
    const lead = leadOf(slot)
    if (!prev || !r?.image || !r.cutout || !lead || e.overlap || !isPlain(e.clip)) return 0
    if (prev.clip.assetId === e.clip.assetId) return 0
    if (prev.end - prev.start - prev.overlap < lead + 300_000) return 0
    if (!slot.free(e.start - lead, e.start)) return 0
    const b = boxOn(r, openingOf(r, slot))
    if (!b) return 0
    const w = (Math.min(W, b.x1) - Math.max(0, b.x0)) / W
    const h = (Math.min(H, b.y1) - Math.max(0, b.y0)) / H
    // Filling the frame it is just an early cut; tiny it is a speck.
    if (w * h > 0.9 || w < 0.18 || h < 0.28) return 0
    // A piece of a view is not somebody who can step anywhere.
    if (!r.thing) return 0
    const crowded = reads[prev.clip.assetId]?.subject?.face ? 0.25 : 0
    const words = slot.worded(e.start - lead, e.start) ? 0.3 : 0
    return clamp(0.55 + 0.4 * r.confidence - crowded - words, 0, 1)
  },
  apply(p, slot, { reads, origin }) {
    const e = shotOf(slot)
    const lead = leadOf(slot)
    const r = reads[e.clip.assetId]
    const pose = r && openingOf(r, slot)
    const b = r && pose && boxOn(r, pose)
    if (!lead || !b) return false
    if (canFrame(slot)) pushFrom(e, r, pose, origin)
    const start = onFrame(slot, e.start - lead)
    const c = cutOut(layerOf(e.clip, stepIn.name, origin, start, e.start - start))
    // In from the side it stands nearest to, or up from below when it stands on the ground.
    const left = Math.max(0, b.x1)
    const right = Math.max(0, W - b.x0)
    const low = Math.max(0, H - b.y0)
    const way =
      b.y1 >= H * 0.9 || low <= Math.min(left, right)
        ? { x: 0, y: low + 60 }
        : left <= right
          ? { x: -left - 60, y: 0 }
          : { x: right + 60, y: 0 }
    const land = Math.min(280_000, Math.round(lead * 0.55))
    setPoses(c, [
      { t: 0, pose: { ...pose, x: pose.x + way.x, y: pose.y + way.y } },
      { t: land, pose, easing: 'easeOut' },
    ])
    lay(p, [c])
    return true
  },
}

/** The world falls back while the subject comes forward. */
const depth: Technique = {
  id: 'depth',
  name: 'Depth',
  role: 'main',
  needs: ['subject', 'cutout'],
  layers: 1,
  max: 2,
  fits(reads, slot) {
    const e = shotOf(slot)
    const r = reads[e.clip.assetId]
    const { from, to } = clear(slot)
    if (!r?.image || !r.cutout || !isPlain(e.clip) || !canFrame(slot)) return 0
    if (e.overlap || to !== e.end || to - from < 1.1 * SEC || !slot.free(from, to)) return 0
    const b = boxOn(r, framed(r, 1.13))
    if (!b || (!r.thing && r.confidence < 0.5)) return 0
    // An umbrella, a sign, a boat: lines with the world between them, which then shows twice.
    if (!r.alive) return 0
    // The smaller one in the background has to stay behind it: both grow from the same feet.
    const { foot, begin, far } = depthPoses(r, b)
    const still = about(begin, far.s / begin.s, foot)
    if (Math.hypot(far.x - still.x, far.y - still.y) > 12) return 0
    // Needs a background to fall back.
    const seen = (Math.min(W, b.x1) - Math.max(0, b.x0)) * (Math.min(H, b.y1) - Math.max(0, b.y0))
    if (seen > 0.82 * W * H || seen < 0.06 * W * H) return 0
    return clamp(0.4 + 0.35 * r.confidence + (to - from > 1.8 * SEC ? 0.1 : 0), 0, 1)
  },
  apply(p, slot, { reads, origin }) {
    const e = shotOf(slot)
    const r = reads[e.clip.assetId]
    if (!r?.subject) return false
    const { begin, foot, far } = depthPoses(r, boxOn(r, framed(r, 1.13))!)
    const near = about(begin, 1.075, foot)
    const c = cutOut(layerOf(e.clip, depth.name, origin, e.start, e.end - e.start))
    setPoses(c, [
      { t: 0, pose: begin },
      { t: c.duration, pose: near, easing: 'easeInOut' },
    ])
    setPoses(e.clip, [
      { t: 0, pose: begin },
      { t: e.clip.duration, pose: far, easing: 'easeInOut' },
    ])
    e.clip.motionOrigin = clone(origin)
    lay(p, [c])
    return true
  },
}

/**
 * About its feet: it stays on the ground it stands on, and its larger self hides the smaller
 * one in the background.
 */
const depthPoses = (r: TechniqueRead, b: Rect) => {
  const begin = framed(r, 1.13)
  const foot = { x: clamp((b.x0 + b.x1) / 2, 0, W), y: Math.min(b.y1, H) }
  return { begin, foot, far: covering(r, about(begin, 1.03 / begin.s, foot)) }
}

/** On a beat inside the shot the world goes dark and grey; only the subject keeps its colour. */
const standOut: Technique = {
  id: 'stand-out',
  name: 'Stand out',
  role: 'main',
  needs: ['subject', 'cutout'],
  layers: 2,
  max: 1,
  fits(reads, slot) {
    const e = shotOf(slot)
    const r = reads[e.clip.assetId]
    const { from, to } = clear(slot)
    if (!r?.image || !r.cutout || !isPlain(e.clip) || to !== e.end) return 0
    const at = standOutAt(slot)
    if (at === undefined || !slot.free(at, to)) return 0
    const b = boxOn(r, openingOf(r, slot))
    if (!b || from >= to || !r.thing) return 0
    const seen = (Math.min(W, b.x1) - Math.max(0, b.x0)) * (Math.min(H, b.y1) - Math.max(0, b.y0))
    if (seen > 0.9 * W * H || seen < 0.05 * W * H) return 0
    return clamp(0.25 + 0.35 * r.confidence + 0.2 * slot.lively, 0, 1)
  },
  apply(p, slot, { reads, origin }) {
    const e = shotOf(slot)
    const at = standOutAt(slot)
    const r = reads[e.clip.assetId]
    if (at === undefined || !r) return false
    const a = at - e.start
    const long = e.end - at
    if (canFrame(slot)) pushFrom(e, r, openingOf(r, slot), origin)
    const world = layerOf(e.clip, QUIET, origin, at, long)
    world.transform = subClip(e.clip, a, e.clip.duration, {
      keepId: false,
      head: false,
      tail: false,
    }).transform
    world.adjustments = {
      ...world.adjustments,
      saturation: -100,
      exposure: clamp(world.adjustments.exposure - 32, -100, 100),
      contrast: clamp(world.adjustments.contrast - 8, -100, 100),
    }
    const one = cutOut(layerOf(e.clip, standOut.name, origin, at, long))
    const start = poseAt(e.clip, a)
    const b = boxOn(r, start)!
    const foot = { x: clamp((b.x0 + b.x1) / 2, 0, W), y: Math.min(b.y1, H) }
    setPoses(one, [
      { t: 0, pose: start },
      { t: 150_000, pose: about(start, 1.07, foot), easing: 'easeOut' },
      { t: long, pose: about(start, 1.1, foot) },
    ])
    lay(p, [world, one])
    return true
  },
}
/** The beat it happens on: the shot is seen as it is first, and the change long enough. */
const standOutAt = (slot: TechniqueSlot): Us | undefined => {
  const e = shotOf(slot)
  const { from, to } = clear(slot)
  if (to - from < 1.3 * SEC) return undefined
  const on = beatsIn(slot, Math.max(from + 450_000, e.start + 0.35 * (to - from)), to - 600_000)[0]
  return on === undefined ? undefined : onFrame(slot, on)
}

/** The next picture is put together over this one, a strip on each half beat. */
const strips: Technique = {
  id: 'strips',
  name: 'Strip',
  role: 'main',
  needs: [],
  layers: 3,
  max: 1,
  fits(reads, slot) {
    const e = shotOf(slot)
    const prev = slot.shots[slot.index - 1]
    const r = reads[e.clip.assetId]
    if (!prev || !r?.image || e.overlap || !isPlain(e.clip)) return 0
    if (prev.clip.assetId === e.clip.assetId) return 0
    const lead = stripStep(slot) * 3
    if (prev.end - prev.start - prev.overlap < lead + 350_000) return 0
    if (!slot.free(e.start - lead, e.start) || slot.worded(e.start - lead, e.start)) return 0
    // Upright pictures: from a wide one the strips are three pieces of nothing much.
    const upright = r.width / r.height <= 1 ? 0.15 : 0
    return clamp(0.4 + upright + 0.15 * slot.lively, 0, 1)
  },
  apply(p, slot, { reads, origin }, rng) {
    const e = shotOf(slot)
    const r = reads[e.clip.assetId]
    if (!r) return false
    const step = stripStep(slot)
    const pose = poseAt(e.clip, 0)
    const size = coverSize(r.width, r.height)
    const [w, h] = [size.w * pose.s, size.h * pose.s]
    const u = (x: number): number => clamp((x - pose.x) / w + 0.5, 0, 1)
    const v = (y: number): number => clamp((y - pose.y) / h + 0.5, 0, 1)
    // The strip with the subject comes last.
    const f = clamp(Math.floor((focusOn(r, pose).x / W) * 3), 0, 2)
    const order = [0, 1, 2].filter((k) => k !== f)
    if (rng.chance(0.5)) order.reverse()
    order.push(f)
    const out = order.map((k, i) => {
      const start = onFrame(slot, e.start - step * (3 - i))
      const c = layerOf(e.clip, strips.name, origin, start, e.start - start)
      const x0 = (k * W) / 3
      const x1 = ((k + 1) * W) / 3
      c.crop = { left: u(x0), right: 1 - u(x1), top: v(0), bottom: 1 - v(H) }
      c.fit = 'contain'
      c.transform.x.value = (x0 + x1) / 2
      c.transform.y.value = H / 2
      c.transform.y.keyframes = [
        key(0, H / 2 + (i % 2 ? H : -H)),
        key(Math.min(200_000, step * 0.8), H / 2, 'easeOut'),
      ]
      return c
    })
    lay(p, out)
    return true
  },
}
const stripStep = (slot: TechniqueSlot): Us =>
  Math.round(clamp(slot.beat / 2, 200_000, 340_000) / slot.frame) * slot.frame

/** Prints of the shots before land on the picture, one a beat. */
const prints: Technique = {
  id: 'prints',
  name: 'Print',
  role: 'main',
  needs: [],
  layers: 3,
  max: 1,
  fits(reads, slot) {
    const e = shotOf(slot)
    const { from, to } = clear(slot)
    if (slot.shots.length < 6 || to !== e.end || !slot.free(from, to)) return 0
    if (printTimes(slot).length < 3 || printPictures(reads, slot).length < 3) return 0
    if (slot.worded(from, to)) return 0
    // A look back belongs near the end, on a picture that can stand behind it.
    const late = slot.index / (slot.shots.length - 1)
    if (late < 0.5) return 0
    const busy = reads[e.clip.assetId]?.subject?.face ? 0.35 : 0
    return clamp(0.35 + 0.35 * late - busy, 0, 1)
  },
  apply(p, slot, { reads, origin }, rng) {
    const e = shotOf(slot)
    const times = printTimes(slot)
    const from = printPictures(reads, slot)
    if (times.length < 3 || from.length < 3) return false
    const side = rng.chance(0.5) ? 1 : -1
    // A pile as it falls: each covers part of the one before, none hides it.
    const spots = [
      { x: 540 - side * 150, y: 640, turn: -6 * side },
      { x: 540 + side * 140, y: 1050, turn: 4 * side },
      { x: 540 - side * 60, y: 1330, turn: -2.5 * side },
    ]
    const width = 640
    const s = width / W
    const out = from.map((shot, i) => {
      const r = reads[shot.clip.assetId]!
      const c = layerOf(shot.clip, prints.name, origin, times[i]!, e.end - times[i]!)
      const ratio = r.width / r.height / (4 / 5)
      const [cw, ch] = [Math.min(1, 1 / ratio), Math.min(1, ratio)]
      const left = clamp((r.subject?.fx ?? 0.5) - cw / 2, 0, 1 - cw)
      const top = clamp((r.subject?.fy ?? 0.45) - ch / 2, 0, 1 - ch)
      c.crop = { left, top, right: 1 - cw - left, bottom: 1 - ch - top }
      c.fit = 'contain'
      c.border = { width: 40, color: '#F7F5F0' }
      const at = spots[i]!
      setPoses(c, [
        { t: 0, pose: { x: at.x, y: at.y, s: s * 1.22 } },
        { t: 170_000, pose: { x: at.x, y: at.y, s }, easing: 'easeOut' },
      ])
      c.transform.rotation.value = at.turn
      c.transform.rotation.keyframes = [key(0, at.turn * 2.4), key(170_000, at.turn, 'easeOut')]
      return c
    })
    lay(p, out)
    return true
  },
}
const printTimes = (slot: TechniqueSlot): Us[] => {
  const { from, to } = clear(slot)
  const on = beatsIn(slot, from + 200_000, to - 550_000)
  return on.length >= 3 ? on.slice(0, 3).map((t) => onFrame(slot, t)) : []
}
/** The last three different photos before this shot. */
const printPictures = (reads: TechniqueReads, slot: TechniqueSlot): MainLayoutEntry[] => {
  const seen = new Set([shotOf(slot).clip.assetId])
  const out: MainLayoutEntry[] = []
  for (let i = slot.index - 1; i >= 0 && out.length < 3; i--) {
    const e = slot.shots[i]!
    if (seen.has(e.clip.assetId) || !reads[e.clip.assetId]?.image) continue
    seen.add(e.clip.assetId)
    out.unshift(e)
  }
  return out
}

/** Three shots cut on the same spot: the subject stays put, the pictures change around it. */
const matchRun: Technique = {
  id: 'match',
  name: 'Match',
  role: 'main',
  needs: ['subject'],
  layers: 0,
  max: 1,
  fits(reads, slot) {
    const m = matched(reads, slot)
    if (!m) return 0
    const faces = m.every((x) => x.r.subject!.face) ? 0.25 : 0
    return clamp(0.75 + faces - m.reduce((n, x) => n + x.miss, 0) / 200, 0, 1)
  },
  apply(_p, slot, { reads, origin }) {
    const m = matched(reads, slot)
    if (!m) return false
    const from = m[0]!.e.start
    const span = m.at(-1)!.e.end - from
    // One slow push runs through all three, as if the camera never stopped.
    for (const { e, r, pose } of m) {
      const at = (t: Us): Pose =>
        covering(r, about(pose, 1 + (0.09 * (t - from)) / span, focusOn(r, pose)))
      setPoses(e.clip, [
        { t: 0, pose: at(e.start) },
        { t: e.clip.duration, pose: at(e.end) },
      ])
      e.clip.motionOrigin = clone(origin)
    }
    return true
  },
}
const matched = (
  reads: TechniqueReads,
  slot: TechniqueSlot,
): { e: MainLayoutEntry; r: TechniqueRead; pose: Pose; miss: number }[] | undefined => {
  const run = slot.shots.slice(slot.index, slot.index + 3)
  if (slot.index < 1 || run.length < 3) return undefined
  if (slot.worded(run[0]!.start, run[2]!.end)) return undefined
  if (new Set(run.map((e) => e.clip.assetId)).size < 3) return undefined
  const known = run.flatMap((e) => {
    const r = reads[e.clip.assetId]
    const long = e.end - e.start
    return r?.image &&
      r.subject &&
      r.confidence >= 0.4 &&
      !e.overlap &&
      long <= 1.6 * SEC &&
      isPlain(e.clip) &&
      isOurs(e.clip)
      ? [{ e, r }]
      : []
  })
  if (known.length < 3) return undefined
  const rest: Pose = { x: W / 2, y: H / 2, s: 1 }
  const tall = known.map(({ r }) => {
    const b = boxOn(r, rest)!
    return b.y1 - b.y0
  })
  const size = Math.max(...tall)
  // Too far apart in size one would have to be blown up until it falls apart.
  if (size / Math.min(...tall) > 1.7) return undefined
  const spots = known.map(({ r }) => focusOn(r, rest))
  const goal = {
    x: clamp(spots.reduce((n, s) => n + s.x, 0) / 3, W * 0.35, W * 0.65),
    y: spots.reduce((n, s) => n + s.y, 0) / 3,
  }
  const out = known.map(({ e, r }, i) => {
    const s = size / tall[i]!
    const f = focusOn(r, { x: 0, y: 0, s })
    const pose = covering(r, { s, x: goal.x - f.x, y: goal.y - f.y })
    const got = focusOn(r, pose)
    return { e, r, pose, miss: Math.hypot(got.x - goal.x, got.y - goal.y) }
  })
  return out.every((x) => x.miss <= 90) ? out : undefined
}

/** The camera whips over to where the next subject is. */
const whip: Technique = {
  id: 'whip',
  name: 'Whip',
  role: 'accent',
  needs: ['subject'],
  layers: 0,
  max: 1,
  fits(reads, slot) {
    const way = whipWay(reads, slot)
    if (!way) return 0
    return clamp(0.3 + 0.35 * slot.lively + Math.min(0.3, way.far / 1500), 0, 1)
  },
  apply(p, slot, { reads }) {
    const e = shotOf(slot)
    const prev = slot.shots[slot.index - 1]!
    const way = whipWay(reads, slot)
    if (!way) return false
    if (e.clip.transitionIn) {
      e.clip.transitionIn.type = way.type
      return true
    }
    // Half of it before the cut, half after: the cut stays on its beat, the reel as long.
    const half = Math.round(130_000 / slot.frame) * slot.frame
    for (const c of [prev.clip, e.clip])
      scaleClipContent(c, c.duration + half, (c.duration + half) / c.duration)
    e.clip.transitionIn = { type: way.type, duration: 2 * half }
    normalizeMainTrack(p)
    return true
  },
}
const whipWay = (
  reads: TechniqueReads,
  slot: TechniqueSlot,
): { type: TransitionType; far: number } | undefined => {
  const e = shotOf(slot)
  const prev = slot.shots[slot.index - 1]
  const [a, b] = [prev && reads[prev.clip.assetId], reads[e.clip.assetId]]
  if (!prev || !a?.subject || !b?.subject || prev.clip.assetId === e.clip.assetId) return undefined
  if (Math.min(prev.end - prev.start, e.end - e.start) < 700_000) return undefined
  // Footage cannot be held longer for it without showing frames nobody chose.
  if (!e.clip.transitionIn && !(a.image && b.image)) return undefined
  if (!slot.free(e.start - 200_000, e.start + 200_000)) return undefined
  if (slot.worded(e.start - 200_000, e.start + 200_000)) return undefined
  const from = focusOn(a, poseAt(prev.clip, prev.clip.duration))
  const to = focusOn(b, poseAt(e.clip, 0))
  const [dx, dy] = [to.x - from.x, to.y - from.y]
  const far = Math.hypot(dx, dy)
  if (far < 130) return undefined
  // Looking to the right moves the picture to the left.
  const type: TransitionType =
    Math.abs(dx) >= Math.abs(dy) * 0.7
      ? dx > 0
        ? 'whip'
        : 'whipright'
      : dy > 0
        ? 'whipup'
        : 'whipdown'
  return { type, far }
}

/** Two hard steps closer, each on a beat. */
const closer: Technique = {
  id: 'closer',
  name: 'Closer',
  role: 'accent',
  needs: ['subject'],
  layers: 0,
  max: 1,
  fits(reads, slot) {
    const e = shotOf(slot)
    const r = reads[e.clip.assetId]
    const { from, to } = clear(slot)
    if (!r?.image || !r.subject || !isPlain(e.clip) || !isOurs(e.clip)) return 0
    // A line was placed off the subject as it stands now.
    if (!slot.free(from, to) || slot.worded(from, to) || closerTimes(slot).length < 2) return 0
    // It has to have something to go to, and the pixels for it.
    if (deepest(r) < 1.3 || r.subject.w * r.subject.h > 0.45) return 0
    return clamp(0.2 + 0.4 * slot.lively + 0.25 * r.confidence, 0, 1)
  },
  apply(_p, slot, { reads, origin }) {
    const e = shotOf(slot)
    const r = reads[e.clip.assetId]
    const times = closerTimes(slot)
    if (!r || times.length < 2) return false
    const wide = covering(r, { x: W / 2, y: H / 2, s: 1 })
    const f = focusOn(r, wide)
    const to = { x: W / 2, y: H * 0.44 }
    const at = (k: number): Pose =>
      covering(r, { s: k, x: to.x + (wide.x - f.x) * k, y: to.y + (wide.y - f.y) * k })
    const start = { ...at(1.0001), s: 1 }
    setPoses(e.clip, [
      { t: 0, pose: start },
      { t: times[0]! - e.start, pose: at(Math.sqrt(deepest(r))), easing: 'hold' },
      { t: times[1]! - e.start, pose: at(deepest(r)), easing: 'hold' },
    ])
    e.clip.motionOrigin = clone(origin)
    return true
  },
}
/** How close the picture's own pixels allow. */
const deepest = (r: TechniqueRead): number =>
  Math.min(1.62, 1.8 * Math.min(r.width / W, r.height / H))
const closerTimes = (slot: TechniqueSlot): Us[] => {
  const { from, to } = clear(slot)
  if (to - from < 1.1 * SEC) return []
  return beatsIn(slot, from + 350_000, to - 350_000).slice(-2)
}

/** The title stands in the picture, behind the subject. */
const behind: Technique = {
  id: 'word-behind',
  name: 'Title behind',
  role: 'main',
  needs: ['subject', 'cutout'],
  layers: 1,
  max: 1,
  fits(reads, slot) {
    const plan = behindPlan(reads, slot)
    return plan ? clamp(0.75 + 0.25 * reads[shotOf(slot).clip.assetId]!.confidence, 0, 1) : 0
  },
  apply(_p, slot, { reads, origin }) {
    const plan = behindPlan(reads, slot)
    if (!plan || !slot.title) return false
    const t = slot.title
    Object.assign(t.style, plan.style)
    t.transform.x.value = W / 2
    t.transform.y.value = plan.y
    t.duration = plan.duration
    t.behindSubject = true
    const e = shotOf(slot)
    pushFrom(e, reads[e.clip.assetId]!, plan.pose, origin)
    return true
  },
}
const behindPlan = (
  reads: TechniqueReads,
  slot: TechniqueSlot,
): { style: Partial<TextClip['style']>; y: number; duration: Us; pose: Pose } | undefined => {
  const e = shotOf(slot)
  const t = slot.title
  const r = reads[e.clip.assetId]
  if (!t || slot.index !== 0 || !r?.cutout || !r.subject) return undefined
  if (!isPlain(e.clip) || !isOurs(e.clip)) return undefined
  const words = t.text.trim().split(/\s+/)
  if (words.length > 3 || t.text.length > 18) return undefined
  // It cannot go on into a shot without that subject.
  const duration = Math.min(t.duration, clear(slot).to - t.start)
  if (duration < 1_100_000) return undefined
  const plain = {
    ...t.style,
    // Tall and narrow: the only letters that are large enough to be read around somebody.
    fontFamily: 'Anton',
    fontWeight: 400,
    italic: false,
    letterSpacing: 0,
    uppercase: true,
    strokeWidth: 0,
    shadowColor: '#00000000',
    shadowBlur: 0,
    shadowX: 0,
    shadowY: 0,
  }
  delete plain.backgroundColor
  const pose = framed(r, 1.02)
  const b = boxOn(r, pose)!
  const top = Math.max(b.y0, 0)
  // What stands in front of the title is its head: narrower than the whole of it.
  const wide = b.x1 - b.x0
  const head = r.subject.face ? Math.min(wide * 0.6, (b.y1 - b.y0) * 0.36) : wide
  const mid = r.subject.face ? focusOn(r, pose).x : (b.x0 + b.x1) / 2
  // On one line or two, whichever reads larger in the room above the subject.
  const splits = words.map((_, k) => [
    words.slice(0, k + 1).join(' '),
    words.slice(k + 1).join(' '),
  ])
  const found = splits.flatMap((parts) => {
    const lines = parts.filter(Boolean)
    const at100 = { ...plain, fontSize: 100, maxWidth: 3000 }
    const estimate = Math.max(...lines.map((l) => measureText(l.toUpperCase(), fontSpec(at100))))
    const across = Math.max(...lines.map((l) => textBlock(l, at100).width))
    const fontSize = Math.floor(Math.min(400, (W * 0.94 * 100) / across))
    const style = {
      ...plain,
      fontSize,
      maxWidth: Math.min(3000, Math.ceil((estimate * fontSize * 1.03) / 100)),
      lineHeight: 0.68,
      align: 'center' as const,
    }
    const width = (across * fontSize) / 100
    const cap = capHeight(style)
    const covered =
      (Math.min(mid + head / 2, (W + width) / 2) - Math.max(mid - head / 2, (W - width) / 2)) /
      width
    // It stands before the lower part of the last line, never before most of the word.
    if (covered > 0.6 || covered < 0.12 || cap < 120) return []
    const y = Math.round(top - cap * 0.27 - ((lines.length - 1) * fontSize * style.lineHeight) / 2)
    const high = y - ((lines.length - 1) * fontSize * style.lineHeight + cap) / 2
    return high >= 140 ? [{ style, y, duration, pose }] : []
  })
  return found.toSorted((a, b) => b.style.fontSize - a.style.fontSize)[0]
}

/** The title set like a poster: to the left, tight, on the empty part of the picture. */
const poster: Technique = {
  id: 'poster-title',
  name: 'Poster title',
  role: 'title',
  needs: [],
  layers: 0,
  max: 1,
  fits(reads, slot) {
    const t = slot.title
    if (!t || slot.index !== 0 || t.style.backgroundColor || t.behindSubject) return 0
    const words = t.text.trim().split(/\s+/).length
    if (words < 3 || words > 9) return 0
    return reads[shotOf(slot).clip.assetId] ? 0.6 : 0.4
  },
  apply(p, slot, { assets }) {
    const t = slot.title
    if (!t) return false
    const long = t.text.trim().split(/\s+/).length > 5
    const end = t.start + t.duration
    // Other lines are sized after the title, so it only grows when it is the only one.
    const cap = capHeight(t.style)
    const avoid = subjectRects(p, assets, t.start, end)
    const never = areasIn(ownLayers(p, assets), t.start, end)
    const most = (a: Rect): number => Math.max(0, ...avoid.map((r) => overlapShare(a, r)))
    const old = most(textRect(t.text, t.style, t.transform.x.value, t.transform.y.value))
    const big = long ? 88 : 112
    for (const top of slot.alone && big > cap ? [big, (big + cap) / 2, cap] : [cap]) {
      const role = { cap: [cap * 0.9, top] as const, maxLines: 4 }
      const fit = fitText(t.text, { ...t.style, lineHeight: 1 }, role, long ? 800 : 680)
      const style = {
        ...t.style,
        fontSize: fit.fontSize,
        maxWidth: fit.maxWidth,
        lineHeight: Math.min(fit.lineHeight, 1),
        align: 'left' as const,
      }
      const b = textBlock(t.text, style)
      const mid = 76 + b.width / 2
      const x = Math.round(mid - b.shift)
      const y = chooseTextY(b.width, b.height, avoid, t.transform.y.value, [], mid, never)
      const box = textRect(t.text, style, x, y)
      if (never.some((r) => overlapShare(box, r) > 0)) continue
      if (most(box) > Math.min(0.15, old + 0.01)) continue
      Object.assign(t.style, style)
      t.transform.x.value = x
      t.transform.y.value = y
      return true
    }
    return false
  },
}
const overlapShare = (a: Rect, b: Rect): number => {
  const w = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
  const h = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
  return (w * h) / Math.max(1, (a.x1 - a.x0) * (a.y1 - a.y0))
}

/** Every technique, by id. */
export const TECHNIQUES: Readonly<Record<string, Technique>> = Object.fromEntries(
  [behind, stepIn, depth, standOut, strips, prints, matchRun, whip, closer, poster].map((t) => [
    t.id,
    t,
  ]),
)

/* ------------------------------------------------------------------ choosing */

export interface TechniqueRun {
  assets: Readonly<Record<string, Asset>>
  reads?: TechniqueReads
  beats: readonly Us[]
  beat: Us
  lively: number
  origin: Origin
  rng: Rng
  /** Only these, in place of the free choice (a trend or a concept that names them). */
  only?: readonly string[]
  /** Chosen among these, as freely as among all of them: the ones that serve the reel's idea. */
  among?: readonly string[] | undefined
}

/**
 * Kept for whoever names them, never chosen freely: strips of a shot off its subject show nothing,
 * and somebody seated or cut off by the frame floats when they step into another picture.
 */
const ONLY_NAMED: ReadonlySet<string> = new Set(['strips', 'step-in'])

const SUITS_LEAST = 0.4

/** The shots of a project as slots. */
export function techniqueSlots(
  p: Project,
  run: Pick<TechniqueRun, 'beats' | 'beat' | 'lively' | 'origin'>,
): TechniqueSlot[] {
  const shots = mainTrackLayout(p)
  const over = p.tracks.flatMap((t) =>
    t.kind === 'overlay' && !t.hidden ? t.clips.filter((c) => c.type !== 'audio') : [],
  )
  const texts = textSpans(p)
  const title = texts.find(
    (s) =>
      s.start === 0 &&
      s.clip.origin?.by === 'autoedit' &&
      s.clip.origin.run === run.origin.run &&
      s.clip.name === `${PREFIX}hook`,
  )?.clip
  const meets = (a: { start: Us; end: Us }, from: Us, to: Us): boolean =>
    a.start < to && a.end > from
  const slot = {
    shots,
    beats: run.beats,
    beat: run.beat,
    frame: Math.round(SEC / p.settings.fps),
    lively: run.lively,
    free: (from: Us, to: Us) =>
      !over.some((c) => meets({ start: c.start, end: c.start + c.duration }, from, to)) &&
      !texts.some((s) => s.clip.behindSubject && meets(s, from, to)),
    worded: (from: Us, to: Us) => texts.some((s) => meets(s, from, to)),
    alone: texts.length === 1,
    ...(title ? { title } : {}),
  }
  return shots.map((_, index) => ({ ...slot, index }))
}

/**
 * Gives the reel its idea: the technique and shot that suit each other best, one smaller accent
 * when there are shots enough, and the title set to match. Returns the ids used.
 */
export function applyTechniques(p: Project, run: TechniqueRun): string[] {
  const reads = run.reads ?? readsOfAssets(run.assets)
  const used: string[] = []
  const touched = new Set<string>()
  // Drawn per technique and shot: a title that arrives later does not reshuffle the rest.
  const seed = run.rng.int(2 ** 31)
  const luck = (id: string, index: number): Rng => seededRng(hashSeed(`${seed} ${id} ${index}`))
  const ids = run.only ?? (run.among ?? Object.keys(TECHNIQUES)).filter((id) => !ONLY_NAMED.has(id))
  const go = (role: Technique['role'], least: number): void => {
    const slots = techniqueSlots(p, run)
    const ends = new Set([slots[0]?.shots[0]?.clip.assetId])
    const found = ids
      .flatMap((id) => {
        const t = TECHNIQUES[id]
        if (!t || t.role !== role || used.filter((u) => u === id).length >= t.max) return []
        return slots.flatMap((slot) => {
          const e = shotOf(slot)
          if (touched.has(e.clip.id)) return []
          // A reel whose last shot runs on into the first keeps both as they are.
          const loops = slot.shots.length > 2 && ends.has(slot.shots.at(-1)!.clip.assetId)
          if (loops && (slot.index === 0 || slot.index === slot.shots.length - 1) && !slot.title)
            return []
          const fit = t.fits(reads, slot)
          return fit > 0
            ? [{ t, slot, score: fit * (0.8 + 0.4 * luck(id, slot.index).next()), fit }]
            : []
        })
      })
      .filter((x) => x.fit >= least)
      .toSorted((a, b) => b.score - a.score)
    for (const { t, slot } of found) {
      if (!t.apply(p, slot, { reads, assets: run.assets, origin: run.origin }, luck(t.id, -1)))
        continue
      used.push(t.id)
      for (const e of slot.shots.slice(slot.index - 1 < 0 ? 0 : slot.index - 1, slot.index + 3))
        touched.add(e.clip.id)
      return
    }
  }
  const shots = mainTrackLayout(p).filter((e) => isMediaClip(e.clip)).length
  // A fair idea is not used every time: a reel of plain cuts is a good reel too.
  go('main', run.only ? 0.01 : SUITS_LEAST + 0.3 * luck('any', 0).next())
  if (shots >= 7 || run.only) go('accent', run.only ? 0.01 : SUITS_LEAST)
  go('title', run.only ? 0.01 : SUITS_LEAST)
  return used
}
