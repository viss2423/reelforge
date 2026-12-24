/**
 * What lies over the pictures when the reel gets shorter. Nobody asked for a text, a sticker
 * or a photo to go, so none does: each is trimmed or moved inside the new length, stickers and
 * overlay clips that would meet on one track go to two, and texts share the time that is left.
 * Only when they cannot all be read one after the other are some on screen together, at
 * different heights as long as there is one free. Auto edit's own lines give way first.
 */
import type { Clip, Project, TextClip, Track, Us } from '../schema.ts'
import { reelLength } from './music.ts'
import { isGenerated } from './origin.ts'
import {
  addTrack,
  isFree,
  isMediaClip,
  mainTrack,
  minClipDuration,
  pruneEmptyTracks,
  sortTrack,
} from './project.ts'
import { sliceInPlace } from './slice.ts'
import { areaOf, freeHeight, overlapArea } from './textfit.ts'
import { textSpans } from './textlayout.ts'

/** A text on screen for less cannot be read. */
const MIN_SHARE: Us = 500_000
/** Shortest an end card is squeezed to so it fits after the other texts. */
const MIN_CARD: Us = 1_000_000

interface Slot {
  clip: Clip
  start: Us
  duration: Us
}

const endOf = (c: { start: Us; duration: Us }): Us => c.start + c.duration
const meet = (a: { start: Us; duration: Us }, b: { start: Us; duration: Us }): boolean =>
  a.start < endOf(b) && b.start < endOf(a)
const enough = (c: { duration: Us }): Us => Math.min(c.duration, MIN_SHARE)

const setSlot = (c: Clip, start: Us, duration: Us): void => {
  // Fades, keyframes and effect windows stay inside a clip that gets shorter.
  if (duration < c.duration) sliceInPlace(c, 0, duration, true, true)
  c.start = start
}

/** One after the other, end cards last: undefined when a text would go or be a mere flash. */
const inTurn = (all: readonly Slot[], before: Us, length: Us, min: Us): Slot[] | undefined => {
  const now = all.map((s) => ({ ...s }))
  const cards = now.filter(
    (s) => endOf(s) > length && (Math.abs(endOf(s) - before) < min * 2 || s.start >= length - min),
  )
  const rest = now.filter((s) => !cards.includes(s))
  for (const s of rest) s.duration = Math.min(s.duration, length - s.start)
  const free = Math.max(0, ...rest.map(endOf))
  let cursor = length
  for (const c of cards.toReversed()) {
    // The card fits in the room after the others when it can, else it takes its full length.
    const room = cursor - free
    c.duration = Math.min(c.duration, room >= MIN_CARD ? room : cursor)
    c.start = cursor - c.duration
    cursor = c.start
    for (const s of rest) if (meet(s, c)) s.duration = c.start - s.start
  }
  return now.every((s, i) => s.duration >= enough(all[i]!)) ? now : undefined
}

/** Every text at its share of the shorter reel: undefined when one could not be read. */
const byShare = (all: readonly Slot[], share: number): Slot[] | undefined => {
  if (share >= 1 || all.some((s) => s.duration * share < MIN_SHARE)) return undefined
  return all.map((s) => {
    const start = Math.round(s.start * share)
    return { ...s, start, duration: Math.round(endOf(s) * share) - start }
  })
}

/** Close together, each as long as it can be: undefined when the reel is too short for that. */
const packed = (all: readonly Slot[], share: number, length: Us): Slot[] | undefined => {
  const least = all.reduce((n, s) => n + enough(s), 0)
  if (least > length) return undefined
  const spare = all.map((s) => Math.max(0, Math.round(s.duration * Math.min(1, share)) - enough(s)))
  const k = Math.min(
    1,
    (length - least) /
      Math.max(
        1,
        spare.reduce((a, b) => a + b, 0),
      ),
  )
  const out = all.map((s, i) => ({
    ...s,
    start: Math.round(s.start * Math.min(1, share)),
    duration: enough(s) + Math.floor(spare[i]! * k),
  }))
  let at = 0
  for (const s of out) {
    s.start = Math.max(s.start, at)
    at = endOf(s)
  }
  at = length
  for (const s of out.toReversed()) {
    s.start = Math.min(s.start, at - s.duration)
    at = s.start
  }
  return out
}

/** A track of the same kind next to `t`, shown or hidden as it is, with room for the slot. */
const otherTrack = (p: Project, t: Track, s: Slot): Track => {
  const main = p.tracks.indexOf(mainTrack(p))
  const at = p.tracks.indexOf(t)
  const free = p.tracks.find(
    (o, i) =>
      o !== t &&
      o.kind === t.kind &&
      !o.locked &&
      o.hidden === t.hidden &&
      i < main === at < main &&
      isFree(o, s.start, endOf(s), s.clip.id),
  )
  if (free) return free
  const added = addTrack(p, t.kind, { index: at + 1 })
  added.hidden = t.hidden
  return added
}

const move = (p: Project, from: Track, s: Slot): void => {
  const to = otherTrack(p, from, s)
  from.clips = from.clips.filter((c) => c.id !== s.clip.id)
  setSlot(s.clip, s.start, s.duration)
  to.clips.push(s.clip)
  sortTrack(to)
}

const fitTexts = (p: Project, t: Track, before: Us, length: Us, min: Us): void => {
  const slots = (clips: readonly Clip[]): Slot[] =>
    clips.map((clip) => ({ clip, start: clip.start, duration: clip.duration }))
  const fit = (all: readonly Slot[]): Slot[] | undefined => {
    const share = length / Math.max(before, ...all.map(endOf))
    return inTurn(all, before, length, min) ?? byShare(all, share)
  }
  const every = slots(t.clips)
  const own = every.filter((s) => !isGenerated(s.clip, 'autoedit'))
  const share = length / Math.max(before, ...own.map(endOf))
  const placed = fit(every) ?? fit(own) ?? packed(own, share, length)
  if (placed) {
    for (const s of placed) setSlot(s.clip, s.start, s.duration)
    t.clips = placed.map((s) => s.clip)
    return
  }
  // Too many to be read one after the other: as many tracks as it takes, taken in turns.
  for (let lanes = 2; ; lanes++) {
    const split = Array.from({ length: lanes }, (_, k) => own.filter((_s, i) => i % lanes === k))
    const sets = split.map((lane) => packed(lane, share, length))
    if (sets.some((x) => !x) && lanes < own.length) continue
    t.clips = own.map((s) => s.clip)
    sets.forEach((lane, k) => {
      // Alone and still too long for the reel: it is there for all of it.
      const fitted = lane ?? split[k]!.map((s) => ({ ...s, start: 0, duration: length }))
      for (const s of fitted)
        if (k) move(p, t, s)
        else setSlot(s.clip, s.start, s.duration)
    })
    return
  }
}

const fitOverlays = (p: Project, t: Track, before: Us, length: Us, min: Us): void => {
  const over: Slot[] = []
  for (const c of t.clips) {
    if (endOf(c) <= length) continue
    // Auto edit's film strips belong to the shots they lie on: they end where those end.
    const strip = isMediaClip(c) && isGenerated(c, 'autoedit')
    if (strip && c.start >= length - min) continue
    const atEnd = !strip && (Math.abs(endOf(c) - before) < min * 2 || c.start >= length - min)
    const left = length - c.start
    // Trimmed when most of it is left, else moved: a photo that flashes by is as good as lost.
    const trim = strip || (!atEnd && left * 2 >= c.duration && left >= enough(c))
    const duration = trim ? left : Math.min(c.duration, length)
    over.push({ clip: c, start: length - duration, duration })
  }
  t.clips = t.clips.filter((c) => endOf(c) <= length || over.some((s) => s.clip === c))
  const staying = t.clips.filter((c) => !over.some((s) => s.clip === c))
  const taken: Slot[] = staying.map((clip) => ({
    clip,
    start: clip.start,
    duration: clip.duration,
  }))
  for (const s of over) {
    if (taken.some((x) => meet(x, s))) move(p, t, s)
    else {
      setSlot(s.clip, s.start, s.duration)
      taken.push(s)
    }
  }
}

/** Texts that came to lie on another one by being moved go to a free height. */
const spreadTexts = (
  p: Project,
  was: ReadonlyMap<string, string>,
  apart: (a: TextClip, b: TextClip) => boolean,
): void => {
  for (const s of textSpans(p)) {
    if (was.get(s.clip.id) === `${s.clip.start}+${s.clip.duration}`) continue
    const others = textSpans(p).filter((o) => o.clip !== s.clip && meet(o.clip, s.clip))
    const box = areaOf(s.clip)
    if (!others.some((o) => apart(s.clip, o.clip) && overlapArea(box, areaOf(o.clip)) > 0)) continue
    const y = freeHeight(
      s.clip,
      others.map((o) => areaOf(o.clip)),
    )
    if (y === undefined) continue
    s.clip.transform.y.value = y
  }
}

/**
 * After the picture changed length (`before` = the old end): texts, stickers and overlay clips
 * that end past the new end follow it. One that ended at the old end (an end card) stays at the
 * end; the others are trimmed, or moved inside when they would start after the end. Locked
 * tracks are left alone. Returns how many clips changed.
 */
export function bringInside(p: Project, before: Us): number {
  const length = reelLength(p)
  if (length <= 0) return 0
  const min = minClipDuration(p.settings.fps)
  const lanes = p.tracks.filter(
    (t) =>
      (t.kind === 'text' || t.kind === 'overlay') &&
      !t.locked &&
      t.clips.some((c) => endOf(c) > length),
  )
  if (!lanes.length) return 0
  const all = (): Clip[] => p.tracks.flatMap((t) => (t.kind === 'main' ? [] : t.clips))
  const old = new Map(all().map((c) => [c.id, { start: c.start, duration: c.duration }]))
  const was = new Map([...old].map(([id, s]) => [id, `${s.start}+${s.duration}`]))
  for (const t of lanes) {
    if (t.kind === 'text') fitTexts(p, t, before, length, min)
    else fitOverlays(p, t, before, length, min)
    sortTrack(t)
  }
  spreadTexts(p, was, (a, b) => !meet(old.get(a.id)!, old.get(b.id)!))
  const now = all()
  if (lanes.some((t) => !t.clips.length)) pruneEmptyTracks(p)
  return (
    old.size - now.length + now.filter((c) => was.get(c.id) !== `${c.start}+${c.duration}`).length
  )
}
