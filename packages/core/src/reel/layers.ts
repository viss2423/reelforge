/**
 * Pictures laid over the shots by Auto edit: ordinary overlay clips with a name and an origin,
 * so that they can be changed or deleted like any other clip, are replaced by the next run and
 * stay with their shots when the reel gets another length.
 */
import { ease, evaluate } from '../animation.ts'
import { newId } from '../ids.ts'
import { clone } from '../ops/errors.ts'
import { makeMediaClip } from '../ops/insert.ts'
import { coverSize } from '../ops/kenburns.ts'
import { signLook } from '../ops/origin.ts'
import { addTrack, isFree, mainTrackLayout, sortTrack } from '../ops/project.ts'
import { textSpans } from '../ops/textlayout.ts'
import type { Easing, Keyframe, MediaClip, Origin, Project, Track, Us } from '../schema.ts'

export const W = 1080
export const H = 1920
export const PREFIX = 'Auto edit · '

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
export const r1 = (v: number): number => Math.round(v * 10) / 10
export const r4 = (v: number): number => Math.round(v * 10_000) / 10_000

/** Where a clip's whole picture is at clip time `t`: centre and scale. */
export interface Pose {
  x: number
  y: number
  s: number
}
export const poseAt = (c: MediaClip, t: Us): Pose => ({
  x: evaluate(c.transform.x, t),
  y: evaluate(c.transform.y, t),
  s: evaluate(c.transform.scale, t),
})

/** The pose moved as little as needed to leave no edge of the canvas bare. */
export const covering = (r: { width: number; height: number }, pose: Pose): Pose => {
  const size = coverSize(r.width, r.height)
  const s = Math.max(1, pose.s)
  const dx = Math.max(0, (size.w * s - W) / 2)
  const dy = Math.max(0, (size.h * s - H) / 2)
  return { s, x: clamp(pose.x, W / 2 - dx, W / 2 + dx), y: clamp(pose.y, H / 2 - dy, H / 2 + dy) }
}

/** `pose` scaled by `k` about a point of the canvas. */
export const about = (pose: Pose, k: number, at: { x: number; y: number }): Pose => ({
  s: pose.s * k,
  x: at.x + (pose.x - at.x) * k,
  y: at.y + (pose.y - at.y) * k,
})

/** The nearest whole frame, on which the export starts a layer. */
export const wholeFrame = (t: Us, fps: number): Us =>
  Math.round((Math.round((t * fps) / 1_000_000) * 1_000_000) / fps)
export const key = (t: Us, value: number, easing: Easing = 'linear'): Keyframe => ({
  t: Math.round(t),
  value,
  easing,
})

/** Holds or moves the clip through `poses` (one pose: held). */
export const setPoses = (
  c: MediaClip,
  poses: readonly { t: Us; pose: Pose; easing?: Easing }[],
): void => {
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

/** How far (px) what was laid down runs on, slower and slower, and for how long. */
const RUN = 27
const RUN_OUT: Us = 1_000_000
/** px a second it never gets slower than: a save places it on every second pixel, so 4 a second. */
const CREEP = 9
/** The furthest that pictures with an edge to hide may come. */
export const DRIFT_MOST = 54
/**
 * How far (px) something has come `after` it was laid down: a page that stands still until the
 * next cut looks like a video that stutters. By its place alone: a save works out every frame
 * anew in which a layer turns or grows.
 */
export const drifted = (after: Us, most = DRIFT_MOST): number =>
  Math.min(most, RUN * ease('easeOut', clamp(after / RUN_OUT, 0, 1)) + (CREEP * after) / RUN_OUT)

/** The points between which it goes evenly, from `from` until `to` after it was laid down. */
export const driftOf = (from: Us, to: Us, most = DRIFT_MOST): { t: Us; far: number }[] => {
  const full = ((most - RUN) / CREEP) * RUN_OUT
  const bends = [...[1, 2, 3, 4].map((n) => (n * RUN_OUT) / 4), full]
  return [from, ...bends.filter((t) => t > from && t < to), to].map((t) => ({
    t: Math.round(t - from),
    far: drifted(t, most),
  }))
}

/** How often the way in is written down where a piece brakes and drifts on along the same line. */
const BRAKE: Us = 1_000_000 / 60
/**
 * One axis of something that comes from `start`, is at its `place` after `land` and drifts on along `way`
 * in the direction `to`. It brakes to the speed it drifts on with, not to nothing: a piece that
 * stands still for a frame and then goes on looks like a video that stutters.
 */
export const landOn = (
  start: number,
  place: number,
  land: Us,
  way: readonly { t: Us; far: number }[],
  to: number,
  /** To what it is rounded: a size needs more places than a way in pixels. */
  round: (v: number) => number = r1,
): Keyframe[] => {
  const [first, there] = [round(start), round(place)]
  const on = to ? way.slice(1).map((w) => key(land + w.t, round(there + to * w.far))) : []
  if (!land) return [key(0, there), ...on]
  const next = way[1]
  const speed = to && next ? (to * next.far) / next.t : 0
  if (!speed) return [key(0, first), key(land, there, 'easeOut'), ...on]
  // What it still has to come, besides what it drifts in that time.
  const rest = first - (there - speed * land)
  if (first === there) return [key(0, round(there - speed * land)), key(land, there), ...on]
  const n = Math.max(2, Math.round(land / BRAKE))
  const braking = Array.from({ length: n }, (_, i) => {
    const t = (i * land) / n
    return key(t, round(there - speed * (land - t) + rest * (1 - i / n) ** 3))
  })
  return [...braking, key(land, there), ...on]
}

/** A copy of a shot's picture as a layer of its own, with the shot's look. */
export const layerOf = (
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

/** Puts the layers over the picture, the first one lowest, each on a track of its own. */
export const lay = (p: Project, layers: readonly MediaClip[]): void => {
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

export type Named = { origin?: Origin | undefined; name?: string | undefined; type: string }
export const isLaid = (c: Named): boolean =>
  c.origin?.by === 'autoedit' && c.type !== 'text' && !!c.name?.startsWith(PREFIX)
export const takeOut = (p: Project, out: (c: Track['clips'][number]) => boolean): void => {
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

/** What the texts of a signature are called, after the prefix. */
export const TYPE = 'Type'
export const FORM_TEXT = `${PREFIX}${TYPE}`
const isType = (c: Named): boolean => c.type === 'text' && !!c.origin && c.name === FORM_TEXT

/** Type that reads on any picture. */
const ON_PICTURE = {
  color: '#FFFFFF',
  strokeColor: '#000000',
  strokeWidth: 3,
  shadowColor: '#000000B3',
  shadowBlur: 14,
} as const

/** Layers of a form that runs through the reel: each shot has its own, and does without alone. */
export const RUNS = {
  band: 'Band',
  wall: 'Wall',
  print: 'Print',
  sheet: 'Sheet',
  paper: 'Paper',
  zoom: 'Zoom',
} as const
const runs = (c: Named): boolean =>
  isLaid(c) && Object.values(RUNS).some((n) => c.name === PREFIX + n)

/** Shorter than this a layer cannot be read as what it is. */
const LAYER_LEAST = 200_000

/**
 * Notes which shot each layer of `was` belongs to. The function it returns puts them back there
 * after `p` was cut anew (a mood, transitions, a photo less); a layer whose shot is gone, or too
 * short for it now, goes. One that was moved in between stays where it was put, and nothing is
 * written when no shot moved.
 */
export function holdLayers(was: Project): (p: Project) => void {
  // How long each shot is seen: where the next picture comes in over it, that one's layers come.
  const shotsOf = (q: Project) =>
    mainTrackLayout(q).map((e, i, all) => {
      const next = all[i + 1]
      return {
        id: e.clip.id,
        from: e.start,
        to: e.end,
        seen: Math.min(e.end, next?.start ?? e.end),
      }
    })
  const near = (a: Us, b: Us): boolean => Math.abs(a - b) < 20_000
  const cuts = shotsOf(was)
  const held = new Map(
    was.tracks
      .filter((t) => t.kind === 'overlay' && !t.locked)
      .flatMap((t) => t.clips.filter(isLaid))
      .flatMap((c) => {
        const end = c.start + c.duration
        const e = cuts.find((x) => c.start >= x.from - 20_000 && end <= x.to + 20_000)
        if (!e || c.name === `${PREFIX}Film strip`) return []
        const over = !near(end, e.seen) && near(end, e.to)
        const by = !over && !near(end, e.seen) ? 'start' : near(c.start, e.from) ? 'whole' : 'end'
        return [[c.id, { shot: e, by, over, start: c.start, duration: c.duration }] as const]
      }),
  )
  return (p) => {
    if (!held.size) return
    const now = new Map(shotsOf(p).map((e) => [e.id, e]))
    const gone = new Set<string>()
    const moves = new Map<string, { start: Us; duration: Us }>()
    for (const t of p.tracks)
      for (const c of t.clips) {
        const h = held.get(c.id)
        if (!h || c.start !== h.start || c.duration !== h.duration) continue
        const [was, e] = [h.shot, now.get(h.shot.id)]
        if (!e) {
          gone.add(c.id)
          continue
        }
        if (e.from === was.from && e.to === was.to && e.seen === was.seen) continue
        const to = h.over ? e.to : e.seen
        // One that came in later and has no room for its time any more comes in sooner.
        const late = (h.start - was.from) * Math.min(1, (to - e.from) / (was.seen - was.from))
        const at =
          h.by === 'end' ? Math.max(to - h.duration, e.from + late) : e.from + h.start - was.from
        // Edges inside a shot are on whole frames, as in holdToCuts; one that begins with its shot
        // begins with it to the microsecond, or it would lie over the end of the page before.
        const first = h.by !== 'end' && near(h.start, was.from)
        const start = first ? e.from : wholeFrame(at, p.settings.fps)
        const duration = h.by === 'whole' ? to - start : Math.min(h.duration, to - start)
        if (duration < 60_000 || start < e.from - 20_000) gone.add(c.id)
        else moves.set(c.id, { start, duration })
      }
    if (!moves.size && !gone.size) return
    for (const t of p.tracks) {
      if (!t.clips.some((c) => moves.has(c.id))) continue
      for (const c of t.clips) Object.assign(c, moves.get(c.id))
      sortTrack(t)
    }
    if (gone.size) takeOut(p, (c) => gone.has(c.id))
  }
}

/**
 * Notes which shot each layer belongs to and whether it goes with its beginning or its end. The
 * function it returns puts them back there after the shots got another length; when one no longer
 * fits its shot, the reel goes without them.
 */
export function holdToCuts(p: Project): () => void {
  const cuts = mainTrackLayout(p)
  const near = (a: Us, b: Us): boolean => Math.abs(a - b) < 20_000
  const own = p.tracks
    .filter((t) => !t.locked)
    .flatMap((t) => (t.kind === 'overlay' ? t.clips.filter(isLaid) : t.clips.filter(isType)))
    // Film strips run across cuts (ops/montage.ts).
    .filter((c) => c.name !== `${PREFIX}Film strip`)
  const held = new Map(
    own.flatMap((c) => {
      const end = c.start + c.duration
      const e = cuts.find((x) => c.start >= x.start - 20_000 && end <= x.end + 20_000)
      if (!e) return []
      const [first, last] = [near(c.start, e.start), near(end, e.end)]
      return [
        [
          c.id,
          {
            shot: e.clip.id,
            by: first && last ? 'whole' : last ? 'end' : 'start',
            after: c.start - e.start,
            // What was left of the shot without it: a piece may come in a moment after the cut.
            spare: Math.min(LAYER_LEAST, e.end - e.start - c.duration),
          },
        ] as const,
      ]
    }),
  )
  const behind = textSpans(p).flatMap(({ clip }) =>
    clip.behindSubject && clip.origin?.by === 'autoedit' ? [clip.id] : [],
  )
  return () => {
    if (!held.size && !behind.length) return
    const now = new Map(mainTrackLayout(p).map((e) => [e.clip.id, e]))
    let fits = true
    const without = new Set<string>()
    for (const t of p.tracks) {
      if (t.locked) continue
      for (const c of t.clips) {
        const h = held.get(c.id)
        if (!h) continue
        const e = now.get(h.shot)
        const room = e ? e.end - e.start : 0
        if (h.by === 'whole' && e && runs(c)) {
          c.start = e.start
          c.duration = room
          continue
        }
        const taken = h.by === 'start' ? h.after + c.duration : c.duration
        if (
          !e ||
          room < LAYER_LEAST ||
          (h.by !== 'whole' && taken > room - Math.max(0, h.spare - 20_000))
        ) {
          if (runs(c)) without.add(c.id)
          else fits = false
          continue
        }
        if (h.by === 'whole') {
          c.start = e.start
          c.duration = room
          continue
        }
        // Edges inside a shot are on whole frames, or the export would show a move half a frame
        // off the preview; an end on the cut stays exactly there.
        const from = h.by === 'start' ? e.start + h.after : e.end - c.duration
        const to = h.by === 'start' ? wholeFrame(from + c.duration, p.settings.fps) : e.end
        c.start = wholeFrame(from, p.settings.fps)
        c.duration = to - c.start
      }
      sortTrack(t)
    }
    if (without.size) takeOut(p, (c) => without.has(c.id))
    if (!fits) {
      takeOut(p, (c) => held.has(c.id))
      for (const t of p.tracks)
        if (t.kind === 'text' && !t.locked)
          t.clips = t.clips.filter((c) => {
            if (!held.has(c.id) || c.type !== 'text' || c.origin?.by === 'autoedit')
              return !held.has(c.id)
            // Words that were asked for stay, set to be read on the picture itself.
            const e = mainTrackLayout(p)[0]
            c.start = 0
            c.duration = e ? e.end : c.duration
            c.style = { ...c.style, ...ON_PICTURE }
            signLook(c)
            return true
          })
      p.tracks = p.tracks.filter((t) => t.kind !== 'text' || t.locked || t.clips.length)
    }
    // The title is behind the subject of the opening shot, not of the next one.
    const opening = mainTrackLayout(p)[0]
    for (const { clip } of textSpans(p))
      if (opening && behind.includes(clip.id) && clip.start < opening.end)
        clip.duration = Math.min(clip.duration, opening.end - clip.start)
  }
}
