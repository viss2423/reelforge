/**
 * A template applied to a reel that is already being worked on: the pictures are cut anew,
 * what the creator put on top stays. Their texts, stickers and overlay clips are kept (and
 * brought inside the new length); the texts of an earlier template and of Auto edit go. The
 * template's own texts take a free height or time, or are left out: never the creator's.
 */
import type { Animatable, Clip, Project, TextClip, Track, Us } from '../schema.ts'
import { clone } from './errors.ts'
import { reelLength } from './music.ts'
import { isGenerated, isUntouchedTemplateText, signTemplateText } from './origin.ts'
import {
  defaultTrack,
  mainTrack,
  minClipDuration,
  placeClip,
  pruneEmptyTracks,
  sortTrack,
} from './project.ts'
import { sliceInPlace } from './slice.ts'
import { overlapArea, SAFE_ZONE, textBlock, type Rect } from './textfit.ts'
import { freeTextWindows, textSpans, textsIn } from './textlayout.ts'
import { fitOverlaysToReel, trimToPicture } from './texts.ts'

/** Room between a template's text and the creator's (canvas px). */
const GAP = 24
/** Shortest time a line can be read in. */
const READABLE: Us = 800_000

const values = (a: Animatable): number[] => [a.value, ...a.keyframes.map((k) => k.value)]

/** Everywhere the text is on the canvas while it moves, scales and turns. */
const areaOf = (c: TextClip): Rect => {
  const t = c.transform
  const b = textBlock(c.text, c.style)
  const scale = Math.max(...values(t.scale))
  const turn = values(t.rotation).map((r) => (r * Math.PI) / 180)
  const across = (w: number, h: number): number =>
    (Math.max(...turn.map((r) => Math.abs(w * Math.cos(r)) + Math.abs(h * Math.sin(r)))) * scale) /
    2
  const halfW = across(b.width, b.height)
  const halfH = across(b.height, b.width)
  return {
    x0: Math.min(...values(t.x)) - halfW,
    x1: Math.max(...values(t.x)) + halfW,
    y0: Math.min(...values(t.y)) - halfH,
    y1: Math.max(...values(t.y)) + halfH,
  }
}

/** The height nearest to where the text is that keeps it clear of `taken`. */
const freeHeight = (c: TextClip, taken: readonly Rect[]): number | undefined => {
  const at = areaOf(c)
  const y = c.transform.y.value
  const clear = (to: number): boolean => {
    const box = { ...at, y0: at.y0 + to - y - GAP, y1: at.y1 + to - y + GAP }
    return taken.every((r) => overlapArea(box, r) === 0)
  }
  if (clear(y)) return y
  const half = (at.y1 - at.y0) / 2
  const spots: number[] = []
  for (let to = SAFE_ZONE.top + half; to <= SAFE_ZONE.bottom - half; to += 8)
    spots.push(Math.round(to))
  return spots.toSorted((a, b) => Math.abs(a - y) - Math.abs(b - y)).find(clear)
}

/** Puts one of the template's texts on the reel where it covers no other text. */
const addTemplateText = (p: Project, line: TextClip): void => {
  const c = clone(line)
  const end = c.start + c.duration
  const y = freeHeight(
    c,
    textsIn(p, c.start, end).map((s) => areaOf(s.clip)),
  )
  if (y !== undefined) c.transform.y.value = y
  else {
    const [from, to] =
      freeTextWindows(p, c.start, end, READABLE).toSorted(
        (a, b) => b[1] - b[0] - (a[1] - a[0]),
      )[0] ?? []
    if (from === undefined || to === undefined) return
    c.start = from
    c.duration = to - from
    for (const a of [c.animationIn, c.animationOut])
      if (a) a.duration = Math.min(a.duration, Math.floor(c.duration / 2))
  }
  signTemplateText(c)
  placeClip(p, defaultTrack(p, 'text'), c)
}

/** Keeps every clip of the track, each at its share of the shorter reel. */
const shrinkTrack = (t: Track, clips: readonly Clip[], share: number, min: Us): void => {
  let free = 0
  t.clips = clips.map((c) => {
    const start = Math.max(free, Math.round(c.start * share))
    const duration = Math.max(min, Math.floor(c.duration * share))
    if (duration < c.duration) sliceInPlace(c, 0, duration, true, true)
    c.start = start
    free = start + c.duration
    return c
  })
}

/** Brings what lies over the pictures inside the new length, without losing any of it. */
const bringInside = (p: Project, before: Us): void => {
  const length = reelLength(p)
  if (length <= 0) return
  const order = [...p.tracks]
  const lanes = order.filter((t) => t.kind === 'text' || t.kind === 'overlay')
  const was = lanes.map((t) => ({ clips: clone(t.clips), locked: t.locked }))
  // A lock guards against slips of the finger; a text after the last shot is no use to anyone.
  for (const t of lanes) t.locked = false
  fitOverlaysToReel(p, before)
  trimToPicture(p)
  lanes.forEach((t, i) => {
    const { clips, locked } = was[i]!
    const kept = (c: Clip): boolean => {
      const now = t.clips.find((x) => x.id === c.id)
      return !!now && now.duration >= Math.min(c.duration, READABLE)
    }
    if (!clips.every(kept)) {
      const end = Math.max(before, ...clips.map((c) => c.start + c.duration))
      shrinkTrack(t, clips, Math.min(1, length / end), minClipDuration(p.settings.fps))
    }
    t.locked = locked
  })
  p.tracks = order
}

/** Replaces the cut of `p` with that of `next`, a project fresh from `applyTemplate`. */
export function recutWith(p: Project, next: Project): void {
  const before = reelLength(p)
  for (const t of p.tracks) {
    if (t.kind !== 'text' && t.kind !== 'overlay') continue
    t.clips = t.clips.filter((c) => !isGenerated(c, 'autoedit') && !isUntouchedTemplateText(c))
  }
  const main = p.tracks.indexOf(mainTrack(p))
  p.settings = next.settings
  p.tracks[main] = mainTrack(next)
  for (const t of next.tracks)
    if (!p.tracks.some((x) => x.kind === t.kind)) p.tracks.push({ ...t, clips: [] })
  bringInside(p, before)
  for (const s of textSpans(next)) addTemplateText(p, s.clip)
  for (const t of p.tracks) sortTrack(t)
  pruneEmptyTracks(p)
}
