/** Beat sync: cut on the beat. */
import type { Project, Track, Us } from '../schema.ts'
import {
  assertUnlocked,
  effectiveOverlap,
  getTrack,
  mainTrack,
  mainTrackLayout,
  minClipDuration,
} from './project.ts'
import { extendClip } from './edit.ts'
import { editMain } from './main.ts'
import { keepEffectsInside, sliceInPlace } from './slice.ts'

/** Latest beat in [lo, hi] (beats sorted ascending), or undefined. */
function latestBeat(beats: readonly Us[], lo: number, hi: number): Us | undefined {
  let a = 0
  let b = beats.length - 1
  let found: Us | undefined
  while (a <= b) {
    const mid = (a + b) >>> 1
    const v = beats[mid]!
    if (v <= hi) {
      if (v >= lo) found = v
      a = mid + 1
    } else b = mid - 1
  }
  return found
}

/** Nearest beat to t (beats sorted ascending), or undefined when there are none. */
function nearestBeat(beats: readonly Us[], t: number): Us | undefined {
  let best: Us | undefined
  for (const b of beats) {
    if (best === undefined || Math.abs(b - t) < Math.abs(best - t)) best = b
    else if (b > t) break
  }
  return best
}

/** Options for {@link syncToBeats}. */
export interface BeatSyncOptions {
  /** Use every n-th grid point: beats (1, 2, 4) or bars (1, 2, 4) depending on `unit`. */
  every?: 1 | 2 | 4
  /** Cut on beats (default) or on bar starts (downbeats). */
  unit?: 'beat' | 'bar'
  /**
   * Bar starts (playback µs, ideally a subset of `beats`). Required for `unit: 'bar'` (without
   * them every 4th beat is used); with `unit: 'beat'` they phase-align `every` 2/4 so the
   * kept beats include the downbeats.
   */
  downbeats?: readonly Us[]
  trackId?: string
}

const cleanGrid = (times: readonly Us[]): Us[] =>
  [...new Set(times)].filter((b) => Number.isFinite(b) && b > 0).toSorted((a, b) => a - b)

/** The beat/bar grid the cuts snap to (exported for tests and previews). */
export function beatGrid(beats: readonly Us[], opts?: Omit<BeatSyncOptions, 'trackId'>): Us[] {
  const every = opts?.every ?? 1
  const unit = opts?.unit ?? 'beat'
  const sorted = cleanGrid(beats)
  const downs = cleanGrid(opts?.downbeats ?? [])
  if (unit === 'bar') {
    if (downs.length > 0) return downs.filter((_, i) => i % every === 0)
    return sorted.filter((_, i) => i % (4 * every) === 0)
  }
  if (every === 1) return sorted
  // Phase: the index of the first beat within 40 ms of a downbeat (bars start the groups).
  let phase = 0
  const first = downs[0]
  if (first !== undefined) {
    const k = sorted.findIndex((b) => Math.abs(b - first) <= 40_000)
    if (k >= 0) phase = k % every
  }
  return sorted.filter((_, i) => i % every === phase)
}

/**
 * Re-time clip boundaries to beat markers (playback µs). Only `every`-th beat is used
 * (1, 2 or 4 → every beat, half-bar, bar), or — with `unit: 'bar'` — every (n-th) bar start.
 * Clips are only ever SHORTENED so no source beyond what the user picked is needed: each cut
 * moves back to the latest usable grid point.
 *
 * Main track: each clip's end — or, with a transition into the next clip, the transition
 * midpoint — lands on a beat; the track ripples. Other tracks: each clip start snaps to the
 * nearest beat (when it is within half the clip's length and does not collide) and its end
 * moves back to the latest beat.
 */
export function syncToBeats(p: Project, beats: readonly Us[], opts?: BeatSyncOptions): void {
  const grid = beatGrid(beats, opts)
  if (grid.length === 0) return
  const track = opts?.trackId !== undefined ? getTrack(p, opts.trackId) : mainTrack(p)
  assertUnlocked(track)
  const min = minClipDuration(p.settings.fps)
  if (track.kind === 'main') syncMain(p, track, grid, min)
  else syncFree(track, grid, min)
}

function syncMain(p: Project, track: Track, grid: readonly Us[], min: Us): void {
  editMain(p, () => {
    for (let k = 0; k < track.clips.length; k++) {
      const layout = mainTrackLayout(p)
      const e = layout[k]
      if (!e) break
      const next = layout[k + 1]
      const half = next ? next.overlap / 2 : 0
      const cut = e.end - half
      const beat = latestBeat(grid, e.start + Math.max(min, e.overlap) + half, cut)
      if (beat === undefined || cut - beat < 1) continue
      let duration = e.clip.duration - Math.round(cut - beat)
      // Shortening can shrink the next transition (clamped to half this clip); compensate
      // so the transition midpoint still lands on the beat.
      if (next?.clip.transitionIn) {
        const ov = effectiveOverlap(next.clip.transitionIn, duration, next.clip.duration)
        duration = Math.round(beat - e.start + ov / 2)
      }
      if (duration < min || duration >= e.clip.duration) continue
      sliceInPlace(e.clip, 0, duration)
    }
  })
}

function syncFree(track: Track, grid: readonly Us[], min: Us): void {
  let prevEnd = 0
  track.clips.forEach((c, i) => {
    const limit = track.clips[i + 1]?.start ?? Infinity
    let start = c.start
    let duration = c.duration
    const snapped = nearestBeat(grid, c.start)
    // Only snap to a beat inside half the clip's length: a far beat would drag the clip away.
    if (
      snapped !== undefined &&
      Math.abs(snapped - c.start) <= c.duration / 2 &&
      snapped >= prevEnd &&
      snapped + min <= limit
    ) {
      start = snapped
      duration = Math.min(duration, limit - snapped)
    }
    const beat = latestBeat(grid, start + min, start + duration)
    if (beat !== undefined) duration = beat - start
    // Slicing keeps reversed/ramped source mappings exact when the tail is shortened.
    if (duration < c.duration) sliceInPlace(c, 0, duration)
    c.start = start
    // A ramp re-solve may move the end by a few µs; never collide with the next clip.
    c.duration = Math.min(c.duration, limit - start)
    keepEffectsInside(c)
    prevEnd = start + c.duration
  })
}

/** Options for {@link retimeToBeats}. */
export interface RetimeOptions extends Omit<BeatSyncOptions, 'trackId'> {
  /** Asset durations bound how far a video clip may be extended. */
  assets: Readonly<Record<string, { duration?: Us | undefined } | undefined>>
  /** Largest move of one cut (default 60 % of the grid step). */
  maxShift?: Us
}

/**
 * Re-time the main track's cuts to a NEW beat grid (swap the song, keep the edit): every cut
 * — or transition midpoint — moves to the nearest grid point within `maxShift`, later or
 * earlier. A later point extends the outgoing clip when its source has room (stills always
 * can), else the cut falls back to the latest earlier point. Unlike {@link syncToBeats}
 * (which only shortens) the reel keeps about its length, so swapping songs repeatedly does
 * not shrink it. The reel's end snaps too. Returns how many cuts landed on the grid.
 */
export function retimeToBeats(p: Project, beats: readonly Us[], opts: RetimeOptions): number {
  const grid = beatGrid(beats, opts)
  if (grid.length === 0) return 0
  const track = mainTrack(p)
  assertUnlocked(track)
  const min = minClipDuration(p.settings.fps)
  const steps = grid.slice(1).map((t, i) => t - grid[i]!)
  const step = steps.length ? steps.toSorted((a, b) => a - b)[steps.length >> 1]! : 500_000
  const maxShift = opts.maxShift ?? Math.round(step * 0.6)
  let landed = 0
  editMain(p, () => {
    for (let k = 0; k < track.clips.length; k++) {
      const layout = mainTrackLayout(p)
      const e = layout[k]
      if (!e) break
      const next = layout[k + 1]
      const half = next ? next.overlap / 2 : 0
      const cut = e.end - half
      const lo = e.start + Math.max(min, e.overlap) + half
      const near = nearestBeat(
        grid.filter((g) => g >= lo),
        cut,
      )
      const candidates: Us[] = []
      if (near !== undefined && Math.abs(near - cut) <= maxShift) candidates.push(near)
      const earlier = latestBeat(grid, lo, cut)
      if (earlier !== undefined && !candidates.includes(earlier)) candidates.push(earlier)
      const c = e.clip
      const before = c.duration
      for (const beat of candidates) {
        // Duration that puts the cut (or the next transition's midpoint) on the beat.
        let want = Math.round(beat - e.start + half)
        if (next?.clip.transitionIn) {
          const ov = effectiveOverlap(next.clip.transitionIn, want, next.clip.duration)
          want = Math.round(beat - e.start + ov / 2)
        }
        if (want < min) continue
        if (want > before) {
          extendClip(c, 0, want - before, opts.assets[c.assetId]?.duration)
          if (c.duration !== want) {
            // Not enough source: undo the partial extension, try the earlier beat.
            if (c.duration > before) sliceInPlace(c, 0, before)
            continue
          }
        } else if (want < before) sliceInPlace(c, 0, want)
        landed++
        break
      }
    }
  })
  return landed
}
