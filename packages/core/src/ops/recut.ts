/**
 * A template applied to a reel that is already being worked on: the pictures are cut anew,
 * what the creator put on top stays. Their texts, stickers and overlay clips are kept (and
 * brought inside the new length); the texts of an earlier template and of Auto edit go. The
 * template's own texts take a free height or time, or are left out: never the creator's.
 */
import type { Project, TextClip, Us } from '../schema.ts'
import { clone } from './errors.ts'
import { bringInside } from './inside.ts'
import { reelLength } from './music.ts'
import { isGenerated, isUntouchedTemplateText, signTemplateText } from './origin.ts'
import { defaultTrack, mainTrack, placeClip, pruneEmptyTracks, sortTrack } from './project.ts'
import { areaOf, freeHeight } from './textfit.ts'
import { freeTextWindows, textSpans, textsIn } from './textlayout.ts'

/** Shortest time a line can be read in. */
const READABLE: Us = 800_000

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
  // A lock guards against slips of the finger; a text after the last shot is no use to anyone.
  const locked = p.tracks.filter((t) => t.kind !== 'main' && t.locked)
  for (const t of locked) t.locked = false
  bringInside(p, before)
  for (const t of locked) t.locked = true
  for (const s of textSpans(next)) addTemplateText(p, s.clip)
  for (const t of p.tracks) sortTrack(t)
  pruneEmptyTracks(p)
}
