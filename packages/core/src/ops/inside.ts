/**
 * What lies over the pictures when the reel gets shorter. Nobody asked for a text, a sticker
 * or a photo to go, so none does: each is trimmed or moved inside the new length, stickers and
 * overlay clips that would meet on one track go to two, and texts share the time that is left.
 * Only when they cannot all be read one after the other are some on screen together, at
 * different heights as long as there is one free. Auto edit's own lines give way first, and no
 * generated line comes to lie on a sticker or photo of the creator.
 */
import type { Clip, Project, TextClip, Track, Us } from '../schema.ts'
import { areasIn, clearSpot, moveTo, ownLayers, type Sizes } from './clear.ts'
import { reelLength } from './music.ts'
import { isGenerated, isUntouchedTemplateText, signTemplateText } from './origin.ts'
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
import { removeTexts, textSpans } from './textlayout.ts'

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

/** Unlocked text tracks, those whose texts never meet together: they are read as one. */
const readAsOne = (p: Project): Track[][] => {
  const groups: Track[][] = []
  for (const t of p.tracks) {
    if (t.kind !== 'text' || t.locked || !t.clips.length) continue
    const group = groups.find(
      ([first, ...more]) =>
        first!.hidden === t.hidden &&
        [first!, ...more].every((o) => t.clips.every((c) => isFree(o, c.start, endOf(c)))),
    )
    if (group) group.push(t)
    else groups.push([t])
  }
  return groups
}

const fitTexts = (p: Project, tracks: readonly Track[], before: Us, length: Us, min: Us): void => {
  const home = new Map(tracks.flatMap((t) => t.clips.map((c) => [c.id, t] as const)))
  const every: Slot[] = tracks
    .flatMap((t) => t.clips)
    .map((clip) => ({ clip, start: clip.start, duration: clip.duration }))
    .toSorted((a, b) => a.start - b.start)
  const fit = (all: readonly Slot[]): Slot[] | undefined =>
    inTurn(all, before, length, min) ?? byShare(all, length / Math.max(before, ...all.map(endOf)))
  const own = every.filter((s) => !isGenerated(s.clip, 'autoedit'))
  const keep = (all: readonly Slot[]): void => {
    for (const t of tracks) t.clips = t.clips.filter((c) => all.some((s) => s.clip.id === c.id))
  }
  const share = length / Math.max(before, ...own.map(endOf))
  const placed = fit(every) ?? fit(own) ?? packed(own, share, length)
  if (placed) {
    keep(placed)
    for (const s of placed) setSlot(s.clip, s.start, s.duration)
    return
  }
  keep(own)
  // Too many to be read one after the other: as many tracks as it takes, taken in turns.
  for (let lanes = 2; ; lanes++) {
    const split = Array.from({ length: lanes }, (_, k) => own.filter((_s, i) => i % lanes === k))
    const sets = split.map((lane) => packed(lane, share, length))
    if (sets.some((x) => !x) && lanes < own.length) continue
    sets.forEach((lane, k) => {
      // Alone and still too long for the reel: it is there for all of it.
      const fitted = lane ?? split[k]!.map((s) => ({ ...s, start: 0, duration: length }))
      for (const s of fitted)
        if (k) move(p, home.get(s.clip.id)!, s)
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

/** Shortest time a generated line is shown for beside the creator's stickers and photos. */
const READABLE: Us = 800_000

/** The `layers` the text is drawn over, each as a pair of ids. */
const coveredBy = (c: TextClip, layers: ReturnType<typeof ownLayers>): string[] => {
  const on = layers.filter((l) => meet(l.clip, c))
  if (!on.length) return []
  const box = areaOf(c)
  return on.flatMap((l) => (overlapArea(box, l.area) > 0 ? [`${c.id} ${l.clip.id}`] : []))
}

/**
 * Runs `edit`, then sees to the lines Auto edit or a template wrote: one that came to lie on a
 * sticker or photo of the creator goes beside it, or goes. Whatever `edit` did to a template's
 * text, it is still the template's.
 */
export function keepLinesClear<T>(p: Project, assets: Sizes, edit: () => T): T {
  const template = textSpans(p).filter((s) => isUntouchedTemplateText(s.clip))
  const lines = new Set(
    [...template, ...textSpans(p).filter((s) => isGenerated(s.clip, 'autoedit'))].map(
      (s) => s.clip.id,
    ),
  )
  const layers = ownLayers(p, assets)
  const before = new Set(textSpans(p).flatMap((s) => coveredBy(s.clip, layers)))
  const result = edit()
  for (const s of lines.size ? textSpans(p) : []) {
    if (s.track.locked || s.track.hidden || !lines.has(s.clip.id)) continue
    const own = ownLayers(p, assets)
    if (coveredBy(s.clip, own).every((pair) => before.has(pair))) continue
    const others = textSpans(p)
      .filter((o) => o.clip !== s.clip)
      .map((o) => ({ start: o.start, end: o.end, area: areaOf(o.clip) }))
    const all = [...own, ...others]
    const spot = clearSpot(all, s.start, s.end, READABLE, (from, to) =>
      freeHeight(s.clip, areasIn(all, from, to)),
    )
    if (spot) moveTo(s.clip, spot)
    else removeTexts(p, (c) => c.id === s.clip.id)
  }
  for (const s of template) signTemplateText(s.clip)
  return result
}

/**
 * After the picture changed length (`before` = the old end): texts, stickers and overlay clips
 * that end past the new end follow it. One that ended at the old end (an end card) stays at the
 * end; the others are trimmed, or moved inside when they would start after the end. Locked
 * tracks are left alone. Returns how many clips changed.
 */
export function bringInside(p: Project, before: Us, assets: Sizes = {}): number {
  const length = reelLength(p)
  if (length <= 0) return 0
  const min = minClipDuration(p.settings.fps)
  const over = (t: Track): boolean => t.clips.some((c) => endOf(c) > length)
  const lanes = p.tracks.filter((t) => t.kind === 'overlay' && !t.locked && over(t))
  const reads = readAsOne(p).filter((g) => g.some(over))
  if (!lanes.length && !reads.length) return 0
  const had = new Set(p.tracks.flatMap((t) => (t.clips.length ? [t.id] : [])))
  const all = (): Clip[] => p.tracks.flatMap((t) => (t.kind === 'main' ? [] : t.clips))
  const old = new Map(all().map((c) => [c.id, { start: c.start, duration: c.duration }]))
  const was = new Map([...old].map(([id, s]) => [id, `${s.start}+${s.duration}`]))
  keepLinesClear(p, assets, () => {
    for (const g of reads) fitTexts(p, g, before, length, min)
    for (const t of lanes) fitOverlays(p, t, before, length, min)
    for (const t of p.tracks) sortTrack(t)
    spreadTexts(p, was, (a, b) => !meet(old.get(a.id)!, old.get(b.id)!))
  })
  const now = all()
  if (p.tracks.some((t) => !t.clips.length && had.has(t.id))) pruneEmptyTracks(p)
  return (
    old.size - now.length + now.filter((c) => was.get(c.id) !== `${c.start}+${c.duration}`).length
  )
}
