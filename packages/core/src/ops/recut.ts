/**
 * A template applied to a reel that is already being worked on: the pictures are cut anew,
 * what the creator put on top stays. Their texts, stickers and overlay clips are kept (and
 * brought inside the new length); the texts of an earlier template and of Auto edit go. The
 * template's own texts take a free height or time, or are left out: never the creator's.
 */
import type { Project, TextClip, Us } from '../schema.ts'
import { areasIn, clearSpot, moveTo, ownLayers, type Layer, type Sizes } from './clear.ts'
import { clone } from './errors.ts'
import { bringInside } from './inside.ts'
import { reelLength } from './music.ts'
import { isGenerated, isUntouchedTemplateText, signTemplateText } from './origin.ts'
import { defaultTrack, mainTrack, placeClip, pruneEmptyTracks, sortTrack } from './project.ts'
import { areaOf, freeHeight } from './textfit.ts'
import { textSpans } from './textlayout.ts'

/** Shortest time a line can be read in. */
const READABLE: Us = 800_000

/** Puts one of the template's texts on the reel where it covers no text, sticker or photo. */
const addTemplateText = (p: Project, line: TextClip, own: readonly Layer[]): void => {
  const c = clone(line)
  const layers = [
    ...own,
    ...textSpans(p).map((s) => ({ start: s.start, end: s.end, area: areaOf(s.clip) })),
  ]
  const spot = clearSpot(layers, c.start, c.start + c.duration, READABLE, (from, to) =>
    freeHeight(c, areasIn(layers, from, to)),
  )
  if (!spot) return
  moveTo(c, spot)
  signTemplateText(c)
  placeClip(p, defaultTrack(p, 'text'), c)
}

/** Replaces the cut of `p` with that of `next`, a project fresh from `applyTemplate`. */
export function recutWith(p: Project, next: Project, assets: Sizes = {}): void {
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
  // A lock guards against slips of the finger; a text after the last shot is no use to anyone.
  const locked = p.tracks.filter((t) => t.kind !== 'main' && t.locked)
  for (const t of locked) t.locked = false
  bringInside(p, before, assets)
  for (const t of locked) t.locked = true
  const own = ownLayers(p, assets)
  for (const s of textSpans(next)) addTemplateText(p, s.clip, own)
  for (const t of p.tracks) sortTrack(t)
  pruneEmptyTracks(p)
}
