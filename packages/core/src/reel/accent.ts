/**
 * The one moment of a fast reel that makes somebody ask how it was done: whoever a picture is of
 * stays standing there while the pictures behind them change on the beat, and drops out as the
 * next part begins.
 */
import { clone } from '../ops/errors.ts'
import { LOSS } from '../ops/framing.ts'
import type { Asset, MediaClip, Us } from '../schema.ts'
import { clamp, H, layOnTop, poseAt, RUNS, setPoses, W, wholeFrame, type Pose } from './layers.ts'
import { filling, placed, windowOn, type Rect, type Shot, type Stage } from './stage.ts'
import { ALIVE } from './techniques.ts'

const SEC = 1_000_000

/** A photo of one of these has people in it, and is not of them. */
const VIEW = /waterfall|river|lake|sea|sunset|mountain|street|skyline|building|lights|neon/

/** Somebody or an animal in good light, whose shape is known and not cut off at a side. */
export const standsAlone = (a: Asset | undefined): boolean => {
  const s = a?.kind === 'image' ? a.subject : undefined
  if (!s || a?.matte?.status !== 'ready' || s.confidence < 0.4) return false
  if (s.source !== 'face' && !s.labels?.some((l) => ALIVE.test(l))) return false
  const r = a.read
  // Far off they would be a speck, and in the dark a shadow.
  if (r && (r.shot === 'wide' || r.light === 'night' || r.brightness < 0.22)) return false
  if (r?.subjects[0] && VIEW.test(r.subjects[0])) return false
  return s.y > 0.02 && s.x > 0.005 && s.x + s.w < 0.995 && s.w * s.h > 0.06
}

interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Where they are on the canvas with the photo in this pose; `x` and `y` are the middle. */
const boxAt = (s: Shot, pose: Pose): Box | undefined => {
  const b = s.subject
  if (!b) return undefined
  const [w, h] = [s.w * pose.s, s.h * pose.s]
  return {
    x: pose.x + (b.x + b.w / 2 - 0.5) * w,
    y: pose.y + (b.y + b.h / 2 - 0.5) * h,
    w: b.w * w,
    h: b.h * h,
  }
}

/** The topmost clip that shows the shot at a time, and where all of the photo is then. */
const shownAt = (st: Stage, s: Shot, t: Us): Pose => {
  const over = st.p.tracks.flatMap((x) =>
    x.kind === 'overlay' && !x.hidden
      ? x.clips.filter(
          (c): c is MediaClip =>
            c.type === 'image' &&
            c.assetId === s.clip.assetId &&
            c.start <= t &&
            c.start + c.duration > t,
        )
      : [],
  )
  const c = over.at(-1) ?? s.clip
  const at = poseAt(c, t - (over.length ? c.start : s.e.start))
  const [u, v] = [1 - c.crop.left - c.crop.right, 1 - c.crop.top - c.crop.bottom]
  const [w, h] = [s.w * u, s.h * v]
  const k = (c.fit === 'contain' ? Math.min(W / w, H / h) : Math.max(W / w, H / h)) * at.s
  return {
    s: k,
    x: at.x + (0.5 - c.crop.left - u / 2) * s.w * k,
    y: at.y + (0.5 - c.crop.top - v / 2) * s.h * k,
  }
}

/** Where the pictures behind end. */
const BEHIND = 0.5 * H

/** Where somebody stands well: in the lower part, neither a speck nor all of the canvas. Who is cut
 * off by the lower edge of the photo is cut off by that of the canvas. */
const standing = (b: Box, cut: boolean): Box => {
  const k = Math.min((0.57 * H) / b.h, (0.94 * W) / b.w)
  const [w, h] = [b.w * k, b.h * k]
  const foot = cut ? H + 6 : 0.965 * H
  return { x: clamp(b.x, w / 2 + 24, W - w / 2 - 24), y: foot - h / 2, w, h }
}

/** All of a photo above whoever stands there, and a little behind them: their head is at `top`. */
const above = (s: Shot, top: number): Rect => {
  const own = s.w / s.h
  const a = own > 1.53 ? Math.max(1.5, own * (1 - LOSS)) : own
  const w = Math.min(W - 72, (BEHIND - 70) * a)
  const h = w / a
  return { x: (W - w) / 2, y: clamp(top + 0.12 * h - h, 70, (H - h) / 2), w, h }
}

/** Whoever `hero` is of stays, and `shots` go by behind them, whole, on one quiet ground. */
export function inFront(st: Stage, hero: Shot, shots: readonly Shot[], ground: string): void {
  const [at, end] = [shots[0]!.e.start, shots.at(-1)!.e.end]
  const pose = shownAt(st, hero, at - 1000)
  const b = boxAt(hero, pose)
  const there = b
    ? standing(b, !!hero.subject && hero.subject.y + hero.subject.h > 0.96)
    : { x: W / 2, y: 0.75 * H, w: W, h: H / 2 }
  shots.forEach((s, i) => {
    const r = above(s, there.y - there.h / 2)
    windowOn(s.clip, s, filling(s, r), r)
    s.clip.backdrop = ground
    s.clip.border = { width: 14, color: '#FBFAF6' }
    s.clip.motionOrigin = clone(st.run.origin)
    s.clip.transform.rotation.value = [-1.5, 1.5, -1][i % 3]!
    const lies = placed(r)
    setPoses(s.clip, [
      { t: 0, pose: { ...lies, s: lies.s * 1.12 } },
      { t: Math.min(140_000, s.clip.duration * 0.4), pose: lies, easing: 'easeOut' },
    ])
  })
  if (!b) return
  const next = st.shots[shots.at(-1)!.e.index + 1]
  const gone = next ? wholeFrame(Math.min(260_000, next.clip.duration * 0.6), st.fps) : 0
  const c = st.layer(hero, RUNS.stand, at, end + gone)
  c.fit = 'cover'
  c.crop = { left: 0, right: 0, top: 0, bottom: 0 }
  c.background = { mode: 'remove', color: '#000000', blur: 50, feather: 8 }
  c.motionOrigin = clone(st.run.origin)
  const k = there.h / b.h
  const stand: Pose = {
    s: pose.s * k,
    x: there.x - (b.x - pose.x) * k,
    y: there.y - (b.y - pose.y) * k,
  }
  /** Larger for a moment, around where they stand on the ground. */
  const hit = (by: number): Pose => ({
    s: stand.s * by,
    x: there.x + (stand.x - there.x) * by,
    y: H + (stand.y - H) * by,
  })
  const steps = Math.min(200_000, wholeFrame(shots[0]!.clip.duration * 0.5, st.fps))
  setPoses(c, [
    { t: 0, pose },
    { t: steps, pose: stand, easing: 'easeOut' },
    ...shots.slice(1).flatMap((s) => {
      const t = s.e.start - at
      return [
        { t, pose: stand },
        { t: t + 66_667, pose: hit(1.045), easing: 'easeOut' as const },
        { t: t + 200_000, pose: stand, easing: 'easeOut' as const },
      ]
    }),
    { t: end - at, pose: stand },
    ...(gone
      ? [
          {
            t: end - at + gone,
            pose: { ...stand, y: stand.y + there.h + 200 },
            easing: 'easeIn' as const,
          },
        ]
      : []),
  ])
  layOnTop(st.p, c)
}
