/**
 * Reels made while the size of a photo was recorded wrong: one that a phone keeps on its side,
 * taken for a landscape. Where the app laid it and which part it shows were reckoned from that
 * size. Here they are reckoned again: every shot and every piece keeps its place and its form on
 * the canvas, with the same part of the photo in it, now in its true shape.
 */
import { evaluate } from '../animation.ts'
import type { Animatable, MediaClip, Project } from '../schema.ts'
import { coverSize } from './kenburns.ts'

const CANVAS_W = 1080
const CANVAS_H = 1920

export interface PictureSize {
  width: number
  height: number
}

interface Part {
  x: number
  y: number
  w: number
  h: number
}

const partOf = ({ crop: c }: MediaClip): Part => ({
  x: c.left,
  y: c.top,
  w: Math.max(0.01, 1 - c.left - c.right),
  h: Math.max(0.01, 1 - c.top - c.bottom),
})
const isCropped = ({ crop: c }: MediaClip): boolean => !!(c.left || c.top || c.right || c.bottom)
const r6 = (v: number): number => Math.round(Math.max(0, v) * 1e6) / 1e6

/** Every value of a track moved around `mid` by `k`. */
const around = (a: Animatable, mid: number, k: number): void => {
  const move = (v: number): number => Math.round((mid + (v - mid) * k) * 10) / 10
  a.value = move(a.value)
  for (const f of a.keyframes) f.value = move(f.value)
}

/** How far (canvas px) an edge may be inside the frame and still count as at it. */
const EDGE = 1.5

/**
 * How much of its way off the middle a shot can keep (1: all of it) before an edge of the photo
 * shows: over all moments at which something is set.
 */
const room = (c: MediaClip, at: Animatable, size: number, canvas: number): number => {
  const { scale } = c.transform
  let k = 1
  for (const t of [0, ...[...scale.keyframes, ...at.keyframes].map((f) => f.t)]) {
    const off = Math.abs(evaluate(at, t) - canvas / 2)
    const slack = (size * evaluate(scale, t) - canvas) / 2
    if (off > slack + EDGE) k = Math.min(k, Math.max(0, slack) / off)
  }
  return k
}

/** A shot that fills the frame still does, and what it was moved to is still in the middle. */
const refill = (c: MediaClip, was: PictureSize, now: PictureSize): void => {
  const a = coverSize(was.width, was.height)
  const b = coverSize(now.width, now.height)
  const t = c.transform
  if (t.rotation.value || t.rotation.keyframes.length) return
  for (const [at, before, after, canvas] of [
    [t.x, a.w, b.w, CANVAS_W],
    [t.y, a.h, b.h, CANVAS_H],
  ] as const) {
    // One that showed an edge was meant to.
    if (room(c, at, before, canvas) < 1) continue
    // The creator placed it by what the player showed, and that was the true shape.
    if (c.motionOrigin) around(at, canvas / 2, after / before)
    const k = room(c, at, after, canvas)
    if (k < 1) around(at, canvas / 2, k)
  }
}

/**
 * Pieces of one photo that are seen together, as one view of it: the view gets the shape it was
 * meant to have, and each piece the same place in it.
 */
const recrop = (clips: readonly MediaClip[], was: PictureSize, now: PictureSize): void => {
  const parts = clips.map(partOf)
  const x0 = Math.min(...parts.map((p) => p.x))
  const y0 = Math.min(...parts.map((p) => p.y))
  const w = Math.max(...parts.map((p) => p.x + p.w)) - x0
  const h = Math.max(...parts.map((p) => p.y + p.h)) - y0
  // By this the view has to be wider, in shares of the photo, to have the same shape.
  const k = was.width / was.height / (now.width / now.height)
  const wide = w * Math.sqrt(k)
  const high = h / Math.sqrt(k)
  // As large as the photo allows where it was; otherwise as much of the photo as before.
  const most = Math.min(1 / wide, 1 / high)
  const z = Math.max(w, h) > 0.99 ? most : Math.min(1, most)
  const [nw, nh] = [wide * z, high * z]
  const nx = Math.min(1 - nw, Math.max(0, x0 + w / 2 - nw / 2))
  const ny = Math.min(1 - nh, Math.max(0, y0 + h / 2 - nh / 2))
  for (const [i, c] of clips.entries()) {
    const p = parts[i]!
    const left = nx + ((p.x - x0) / w) * nw
    const top = ny + ((p.y - y0) / h) * nh
    c.crop = {
      left: r6(left),
      top: r6(top),
      right: r6(1 - left - (p.w / w) * nw),
      bottom: r6(1 - top - (p.h / h) * nh),
    }
    if (c.view) c.view = { ...c.crop }
  }
}

/** Lays the shots of a photo anew whose size was `was` and is `now`. Tells whether it has any. */
export const reshapePhoto = (
  p: Project,
  assetId: string,
  was: PictureSize,
  now: PictureSize,
): boolean => {
  if (Math.abs(was.width / was.height / (now.width / now.height) - 1) < 0.005) return false
  let found = false
  const pieces: MediaClip[] = []
  for (const t of p.tracks)
    for (const c of t.clips) {
      if (c.type !== 'image' || c.assetId !== assetId) continue
      found = true
      if (!isCropped(c)) {
        if (c.fit === 'cover') refill(c, was, now)
      } else if (!c.origin && !c.motionOrigin) continue
      else if (t.kind === 'main') recrop([c], was, now)
      else pieces.push(c)
    }
  let group: MediaClip[] = []
  let end = 0
  for (const c of pieces.toSorted((a, b) => a.start - b.start)) {
    if (group.length && c.start >= end) {
      recrop(group, was, now)
      group = []
      end = 0
    }
    group.push(c)
    end = Math.max(end, c.start + c.duration)
  }
  if (group.length) recrop(group, was, now)
  return found
}
