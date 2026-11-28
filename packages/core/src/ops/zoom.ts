/**
 * Auto zoom: smooth punch-ins on emphasised words (or on bars when there is no speech), as
 * `transform.scale` keyframes on main-track clips. Preview and export already evaluate the
 * same keyframes, so what plays is what renders. Clips flagged `autoZoom` own their scale
 * keyframes (re-running replaces them); clips with the user's own scale keyframes are skipped.
 */
import type { Keyframe, MediaClip, Project, Us, Word } from '../schema.ts'
import { isKeyword } from './captions.ts'
import { clamp } from './errors.ts'
import { mainTrackLayout } from './project.ts'

export interface ZoomMoment {
  /** Timeline time the emphasis starts / ends. */
  start: Us
  end: Us
}

export interface AutoZoomOptions {
  /** 0..1 strength: 0 → +4 % punch, 1 → +20 %. */
  intensity: number
  /** Shortest time between two punch-ins (default 1.6 s). */
  minGap?: Us
}

/** Time the zoom takes to arrive (it lands just after the word starts). */
export const ZOOM_ATTACK: Us = 180_000
/** How long the zoom holds after the word ends. */
export const ZOOM_HOLD: Us = 250_000
/** Time back to the base scale. */
export const ZOOM_RELEASE: Us = 380_000
const DEFAULT_GAP: Us = 1_600_000

/** Scale multiplier for an intensity (0..1). */
export const zoomFactor = (intensity: number): number => 1.04 + 0.16 * clamp(intensity, 0, 1)

/**
 * Moments worth a punch-in: emphasised caption words (the emphasis job's picks), else the
 * heuristic keywords (numbers, shouted words, power words), thinned to one per `minGap`.
 * Without words, every second bar marker (`beat` markers, every 8th) is used instead.
 */
export function zoomMoments(
  p: Pick<Project, 'captions' | 'markers'>,
  minGap: Us = DEFAULT_GAP,
): ZoomMoment[] {
  const words: readonly Word[] = p.captions?.words ?? []
  let picked: ZoomMoment[] = words.filter((w) => w.emphasis)
  if (!picked.length) picked = words.filter((w) => !w.filler && isKeyword(w.text))
  if (!picked.length && !words.length) {
    const beats = p.markers
      .filter((m) => m.kind === 'beat')
      .map((m) => m.t)
      .toSorted((a, b) => a - b)
    picked = beats.filter((_, i) => i % 8 === 0).map((t) => ({ start: t, end: t + 400_000 }))
  }
  const out: ZoomMoment[] = []
  for (const m of picked.toSorted((a, b) => a.start - b.start)) {
    const last = out.at(-1)
    if (last && m.start - last.start < minGap) continue
    out.push({ start: m.start, end: Math.max(m.end, m.start + 1) })
  }
  return out
}

const hasUserZoom = (c: MediaClip): boolean => !c.autoZoom && c.transform.scale.keyframes.length > 0

/** Removes Auto zoom keyframes from every clip. Returns how many clips changed. */
export function removeAutoZoom(p: Project): number {
  let n = 0
  for (const t of p.tracks)
    for (const c of t.clips) {
      if ((c.type !== 'video' && c.type !== 'image') || !c.autoZoom) continue
      c.transform.scale.keyframes = []
      delete c.autoZoom
      n++
    }
  return n
}

/**
 * Builds punch-in keyframes (clip-relative) for the moments that start inside [0, duration):
 * ease in from `base` to `base × factor`, hold through the word, ease back out. Overlapping
 * punches merge into one longer hold.
 */
export function punchKeyframes(
  moments: readonly ZoomMoment[],
  duration: Us,
  base: number,
  factor: number,
): Keyframe[] {
  const peak = Math.round(base * factor * 1000) / 1000
  const spans: Array<[Us, Us, Us]> = [] // ramp start, peak reached, release start
  for (const m of moments) {
    if (m.start < 0 || m.start >= duration) continue
    const arrive = clamp(m.start + 60_000, 0, duration)
    const from = Math.max(0, arrive - ZOOM_ATTACK)
    const release = clamp(m.end + ZOOM_HOLD, arrive, duration)
    const last = spans.at(-1)
    if (last && from <= last[2] + ZOOM_RELEASE) {
      last[2] = Math.max(last[2], release)
      continue
    }
    spans.push([from, arrive, release])
  }
  const out: Keyframe[] = []
  const push = (t: number, value: number, easing: Keyframe['easing']) => {
    const at = Math.round(clamp(t, 0, duration))
    const prev = out.at(-1)
    if (prev && at <= prev.t) {
      // Same instant (clip edge): the later value wins.
      prev.value = value
      return
    }
    out.push({ t: at, value, easing })
  }
  for (const [from, arrive, release] of spans) {
    push(from, base, 'easeInOut')
    push(arrive, peak, 'easeOut')
    push(release, peak, 'linear')
    push(release + ZOOM_RELEASE, base, 'easeInOut')
  }
  return out
}

/**
 * Applies Auto zoom to the main track for `moments` (timeline time). Replaces earlier Auto
 * zoom keyframes; clips carrying the user's own scale animation are left alone. Returns the
 * number of punch-ins placed.
 */
export function applyAutoZoom(
  p: Project,
  moments: readonly ZoomMoment[],
  o: AutoZoomOptions,
): number {
  const factor = zoomFactor(o.intensity)
  let count = 0
  for (const e of mainTrackLayout(p)) {
    const clip = e.clip
    if (hasUserZoom(clip)) continue
    const local = moments
      .filter((m) => m.start >= e.start && m.start < e.end)
      .map((m) => ({ start: m.start - e.start, end: m.end - e.start }))
    const keys = punchKeyframes(local, clip.duration, clip.transform.scale.value, factor)
    clip.transform.scale.keyframes = keys
    if (keys.length) {
      clip.autoZoom = { intensity: clamp(o.intensity, 0, 1) }
      count += keys.filter((k) => k.easing === 'easeOut').length
    } else delete clip.autoZoom
  }
  return count
}
