/**
 * What a reel of videos is cut with besides plain cuts. A phone plays one more video than the
 * one on the main track, so most of it is done with the shot itself:
 *
 *   widen  all of the picture on a ground of its own colour, and on the beat it fills the canvas
 *   split  the shot before runs on in the upper half while the next one comes in below it
 *   away   the last shot steps back until all of it is there
 */
import { clone } from '../ops/errors.ts'
import type { MediaClip, Origin, Project, Us } from '../schema.ts'
import { H, layOnTop, poseAt, RUNS, setPoses, W, wholeFrame, type Pose } from './layers.ts'
import { darkOf, filling, isPlainVideo, windowOn, type Shot, type Stage } from './stage.ts'
import { arrive, wholePose } from './whole.ts'

const SEC = 1_000_000

export interface FootageRun {
  origin: Origin
  beats: readonly Us[]
  seed: number
  /** Shots a form is on already. */
  except?: ReadonlySet<string> | undefined
}

/** Smaller than the canvas: a wide one across all of it, an upright one as a card. */
const standBack = (s: Shot): Pose => {
  const all = wholePose(s)
  return all.s > 0.8 ? { ...all, s: 0.62 } : { ...all, s: Math.max(all.s, (W * 0.94) / s.w) }
}

const beatIn = (run: FootageRun, s: Shot, share: number): Us => {
  const { start, end } = s.e
  const want = start + (end - start) * share
  const beat = run.beats
    .filter((b) => b > start + 0.22 * SEC && b < end - 0.35 * SEC)
    .reduce<Us | undefined>(
      (a, b) => (a === undefined || Math.abs(b - want) < Math.abs(a - want) ? b : a),
      undefined,
    )
  return (beat ?? want) - start
}

/** From all of it to the framing it had, on the beat. */
const widen = (s: Shot, run: FootageRun, fps: number): void => {
  const c = s.clip
  const long = c.duration
  const at = wholeFrame(beatIn(run, s, 0.36), fps)
  const full = wholeFrame(at + Math.min(300_000, (long - at) * 0.5), fps)
  const small = standBack(s)
  const poses = [
    { t: 0, pose: small },
    { t: at, pose: { ...small, s: small.s * 1.03 } },
    { t: full, pose: poseAt(c, full), easing: 'easeOut' as const },
    { t: long, pose: poseAt(c, long) },
  ]
  setPoses(c, poses)
  c.backdrop = darkOf(s)
  c.motionOrigin = clone(run.origin)
}

const away = (s: Shot, run: FootageRun, fps: number): void => {
  const c = s.clip
  const long = c.duration
  const at = wholeFrame(beatIn(run, s, 0.45), fps)
  setPoses(c, [
    { t: 0, pose: poseAt(c, 0) },
    { t: at, pose: poseAt(c, at) },
    {
      t: wholeFrame(at + Math.min(420_000, (long - at) * 0.6), fps),
      pose: standBack(s),
      easing: 'easeInOut',
    },
    { t: long, pose: standBack(s) },
  ])
  c.backdrop = darkOf(s)
  c.motionOrigin = clone(run.origin)
}

const upper = { x: 0, y: 0, w: W, h: H / 2 - 3 }
const lower = { x: 0, y: H / 2 + 3, w: W, h: H / 2 - 3 }

/** The source has enough left after the shot, without a cut in it. */
const runsOn = (st: Stage, a: Shot, long: Us): boolean => {
  const asset = st.run.assets[a.clip.assetId]
  const from = a.clip.in + a.clip.duration * a.clip.speed
  const to = from + long * a.clip.speed
  return (asset?.duration ?? 0) >= to && !asset?.scenes?.some((x) => x > from - 50_000 && x < to)
}

const split = (st: Stage, p: Project, a: Shot, b: Shot, run: FootageRun, n: number): void => {
  const c: MediaClip = st.layer(a, RUNS.page, b.e.start, b.e.end)
  c.in = a.clip.in + Math.round(a.clip.duration * a.clip.speed)
  windowOn(c, a, filling(a, upper), upper)
  layOnTop(p, c)
  windowOn(b.clip, b, filling(b, lower), lower)
  arrive(b.clip, n % 2 ? 'left' : 'right')
  b.clip.backdrop = darkOf(a)
  b.clip.motionOrigin = clone(run.origin)
}

/** Dresses the plain videos of a finished edit, some of them: what is always there is nothing. */
export function dressFootage(st: Stage, run: FootageRun): void {
  const { shots, p } = st
  if (shots.filter((s) => s.moving).length < 2) return
  const last = shots.at(-1)
  const plain = (s: Shot | undefined): s is Shot =>
    !!s?.moving &&
    !run.except?.has(s.clip.id) &&
    isPlainVideo(s.clip) &&
    !s.clip.transitionIn &&
    !s.e.overlap &&
    !(shots[shots.indexOf(s) + 1]?.e.overlap ?? 0) &&
    st.free(s.e.start, s.e.end) &&
    (!s.clip.motionOrigin || s.clip.motionOrigin.by === 'autoedit')
  const wide = (s: Shot): boolean => s.w / s.h > 1.2
  let since = 2 + (run.seed % 2)
  shots.forEach((s, i) => {
    since++
    if (!plain(s)) return
    const long = s.clip.duration
    if (s === last) {
      if (since > 1 && i && long >= 1.1 * SEC) away(s, run, p.settings.fps)
      return
    }
    if (since < 3) return
    const before = shots[i - 1]
    if (
      (i + run.seed) % 2 &&
      plain(before) &&
      wide(before) &&
      wide(s) &&
      before.clip.assetId !== s.clip.assetId &&
      long >= 0.4 * SEC &&
      long <= 3 * SEC &&
      runsOn(st, before, long)
    ) {
      split(st, p, before, s, run, i)
      since = 0
    } else if (long >= 1 * SEC) {
      widen(s, run, p.settings.fps)
      since = 0
    }
  })
}
