/**
 * Text on the reel by request ("add a hook", "put “Thanks for watching” at the end", "move
 * the title to the top", "bigger text"). The rule: a new text goes to a free time slot or
 * replaces the text it would cover, so two texts never land on screen at once by asking;
 * a request that changes a text's size or place sets it, it does not add another.
 *
 * Also the clean-up after a turn changes the picture length: texts and stickers that end
 * past the new end follow it (an end card stays at the end, the rest is trimmed), so the
 * export never runs on past the last shot.
 */
import type { Asset, Clip, Project, TextClip, TextStyle, Us } from '../schema.ts'
import { fitMusicToPicture } from './autoedit.ts'
import { OpError, clamp } from './errors.ts'
import { reelLength } from './music.ts'
import { AUTO_TEXT_PREFIX, isGenerated, origin } from './origin.ts'
import { mainTrackLayout, minClipDuration, pruneEmptyTracks } from './project.ts'
import { sliceInPlace } from './slice.ts'

import {
  HOOK_WINDOW,
  addTextBeside,
  placeHookText,
  placeText,
  removeTexts,
  textSpans,
  textsIn,
} from './textlayout.ts'

const SEC = 1_000_000
/** Length of a text added by request. */
export const REQUEST_TEXT_DURATION: Us = 3 * SEC
/** Shortest an end card is squeezed to so it fits after the other texts. */
const MIN_CARD: Us = SEC
/** Vertical positions on the 1920 px canvas. */
export const TEXT_Y = { top: 480, middle: 960, bottom: 1440 } as const
export type TextSpot = keyof typeof TEXT_Y

/** Text clips, in timeline order. */
export const textClips = (p: Project): TextClip[] => textSpans(p).map((s) => s.clip)

/**
 * Drops text tracks a removal left empty. Leaves the track list untouched when there is none, so
 * the turn's undo patch stays on the text clips (a per-turn Undo after later turns).
 */
const dropEmptyTracks = (p: Project): void => {
  const probe = { tracks: [...p.tracks] } as Project
  pruneEmptyTracks(probe)
  if (probe.tracks.length !== p.tracks.length) p.tracks = probe.tracks
}

const overlaps = (c: { start: Us; duration: Us }, start: Us, end: Us) =>
  c.start < end && start < c.start + c.duration

/** A text asked for at the start or the end of the reel, and its look when nothing is there. */
export interface TextRequest {
  text: string
  at: 'start' | 'end'
  duration?: Us
  style?: Partial<TextStyle>
  presetRef?: string
  /** Vertical position (canvas px). */
  y?: number
  /** Added to the texts that are there: none of them is replaced or cut short. */
  beside?: boolean
}

export interface TextPlaced {
  clip: TextClip
  /** Texts it replaced; the new text takes the look and place of the first. */
  replaced: string[]
}

/**
 * Puts `text` at the start or the end of the reel without stacking (textlayout.ts): at the
 * start it replaces the opening text (the hook), at the end whatever text is on screen
 * there. The new text keeps the look of the text it replaces, else `style` / `presetRef`.
 */
export function putText(p: Project, a: TextRequest): TextPlaced {
  const text = a.text.trim()
  if (!text) throw new OpError('no_text', 'What should the text say?')
  const length = reelLength(p)
  if (length <= 0) throw new OpError('no_clips', 'Add some clips first')
  const duration = clamp(
    Math.round(a.duration ?? REQUEST_TEXT_DURATION),
    minClipDuration(p.settings.fps),
    length,
  )
  const start = a.at === 'start' ? 0 : length - duration
  if (a.beside) {
    const { clip, y } = addTextBeside(
      p,
      {
        at: start,
        duration,
        text,
        ...(a.style ? { style: a.style } : {}),
        ...(a.presetRef !== undefined ? { presetRef: a.presetRef } : {}),
      },
      a.y ?? (a.at === 'start' ? TEXT_Y.top : TEXT_Y.middle),
    )
    clip.transform.y.value = y
    dropEmptyTracks(p)
    return { clip, replaced: [] }
  }
  const old = (
    a.at === 'start'
      ? textSpans(p).filter((s) => s.start < HOOK_WINDOW)
      : textsIn(p, start, start + duration)
  ).map((s) => s.clip)
  const like = old[0]
  const style = like?.style ?? a.style
  const presetRef = like ? like.presetRef : a.presetRef
  const args = {
    at: start,
    duration,
    text,
    ...(style ? { style } : {}),
    ...(presetRef !== undefined ? { presetRef } : {}),
  }
  const clip = a.at === 'start' ? placeHookText(p, args) : placeText(p, args, { mode: 'replace' })!
  const y = like?.transform.y.value ?? a.y
  if (y !== undefined) clip.transform.y.value = y
  if (like?.animationIn) clip.animationIn = { ...like.animationIn }
  if (like?.animationOut) clip.animationOut = { ...like.animationOut }
  if (like?.animationLoop) clip.animationLoop = { ...like.animationLoop }
  dropEmptyTracks(p)
  return { clip, replaced: old.map((c) => c.text) }
}

/** One line for the change list. */
export const describePlaced = (r: TextPlaced, at: 'start' | 'end'): string =>
  r.replaced.length
    ? `Text “${r.clip.text}” replaces “${r.replaced.join('”, “')}” at the ${at}`
    : `Text “${r.clip.text}” at the ${at}`

/**
 * The texts a request about "the text" / "the title" means: those whose words contain
 * `query` (any text when empty), or that `query` lists ("title one, title two"). Throws when
 * the reel has none.
 */
export function textsMatching(p: Project, query?: string): TextClip[] {
  const all = textClips(p)
  if (!all.length) throw new OpError('no_text', 'There is no text on the reel yet')
  const q = query?.trim().toLowerCase()
  if (!q) return all
  const says = all.filter((c) => c.text.toLowerCase().includes(q))
  const hits = says.length
    ? says
    : all.filter((c) => c.text.trim().length > 2 && q.includes(c.text.trim().toLowerCase()))
  if (!hits.length) throw new OpError('no_text', `No text says “${query}”`)
  return hits
}

/**
 * New words for a text already on the reel, in place: its time, place and look stay. The
 * text meant is the one whose words contain `query`, else the opening text (the hook or
 * title), else the first one. A reel without text gets a new one at the start. The text
 * becomes the creator's: a later Auto edit no longer counts it as its own.
 */
export function editText(p: Project, text: string, query?: string): string {
  const words = text.trim()
  if (!words) throw new OpError('no_text', 'What should the text say?')
  const all = textClips(p)
  if (!all.length) return describePlaced(putText(p, { text: words, at: 'start' }), 'start')
  // "The text" is the title at the opening: with two there, theirs before Auto edit's.
  const opening = all.filter((c) => c.start < HOOK_WINDOW)
  const target = query
    ? textsMatching(p, query)[0]!
    : (opening.findLast((c) => !isGenerated(c, 'autoedit')) ?? opening[0] ?? all[0]!)
  const before = target.text
  if (before === words) return `The text already says “${words}”`
  target.text = words
  if (target.name?.startsWith(AUTO_TEXT_PREFIX)) delete target.name
  target.origin = origin('chat')
  return `Text “${before}” now says “${words}”`
}

/** Text size ×1.2 per step (bigger) or ÷1.2 (smaller), on `clips`. */
export function scaleTexts(clips: readonly TextClip[], amount: number): string[] {
  const out: string[] = []
  for (const c of clips) {
    const before = c.style.fontSize
    const size = clamp(Math.round(before * 1.2 ** amount), 16, 400)
    if (size === before) continue
    c.style.fontSize = size
    out.push(`Text “${c.text}” ${size > before ? 'bigger' : 'smaller'} (${before} → ${size} px)`)
  }
  return out
}

/** Moves `clips` to a vertical spot (top / middle / bottom), keyframes dropped. */
export function placeTexts(clips: readonly TextClip[], spot: TextSpot): string[] {
  const out: string[] = []
  for (const c of clips) {
    if (c.transform.y.value === TEXT_Y[spot] && !c.transform.y.keyframes.length) continue
    c.transform.y.value = TEXT_Y[spot]
    c.transform.y.keyframes = []
    out.push(`Text “${c.text}” moved to the ${spot}`)
  }
  return out
}

/** Moves one text clip in time to the start or the end of the reel (replacing what is there). */
export function moveTextInTime(p: Project, clip: TextClip, to: 'start' | 'end'): string {
  const { text, duration, style, presetRef } = clip
  const y = clip.transform.y.value
  removeTexts(p, (c) => c.id === clip.id)
  const placed = putText(p, {
    text,
    at: to,
    duration,
    style,
    ...(presetRef !== undefined ? { presetRef } : {}),
    y,
  })
  return placed.replaced.length
    ? `Text “${text}” moved to the ${to}, replacing “${placed.replaced.join('”, “')}”`
    : `Text “${text}” moved to the ${to}`
}

/** Removes `clips`; one change line each. */
export function deleteTexts(p: Project, clips: readonly TextClip[]): string[] {
  const ids = new Set(clips.map((c) => c.id))
  removeTexts(p, (c) => ids.has(c.id))
  dropEmptyTracks(p)
  return clips.map((c) => `Removed the text “${c.text}”`)
}

/** A text on screen for less cannot be read: it is not kept by shrinking it. */
const MIN_SHARE: Us = 500_000

/**
 * After the picture changed length (`before` = the old end): texts and stickers that end
 * past the new end follow it. One that ended at the old end (an end card) moves to stay at
 * the end; the others are trimmed, or moved inside when they would start after the end.
 * When that would lose one, they all keep their share of the shorter reel instead: nobody asked
 * for a text to go. Returns how many clips changed.
 */
export function fitOverlaysToReel(p: Project, before: Us): number {
  const length = reelLength(p)
  if (length <= 0) return 0
  const min = minClipDuration(p.settings.fps)
  let n = 0
  for (const t of p.tracks) {
    if ((t.kind !== 'text' && t.kind !== 'overlay') || t.locked) continue
    const all = t.clips.map((c) => ({ clip: c, start: c.start, duration: c.duration }))
    const moved = new Set<string>()
    const cards: typeof t.clips = []
    for (const c of t.clips) {
      if (c.type !== 'text' && c.type !== 'sticker') continue
      const end = c.start + c.duration
      if (end <= length) continue
      const anchored = Math.abs(end - before) < min * 2 || c.start >= length - min
      if (anchored) cards.push(c)
      else c.duration = length - c.start
      n++
    }
    // Several end cards on one track (two stickers that ended at the old end) are stacked
    // back from the end, the latest first, so they never land on each other.
    let cursor = length
    const gone = new Set<string>()
    for (const c of cards.toSorted((a, b) => b.start - a.start)) {
      // The end card fits in the room after the other clips when it can (shortened to at
      // least MIN_CARD), else it takes its full length at the end.
      const free = Math.max(
        0,
        ...t.clips
          .filter((o) => !cards.includes(o) && o.start < length)
          .map((o) => o.start + o.duration),
      )
      const room = cursor - free
      c.duration = Math.min(c.duration, room >= MIN_CARD ? room : cursor)
      if (c.duration < min) {
        gone.add(c.id)
        continue
      }
      c.start = cursor - c.duration
      cursor = c.start
      moved.add(c.id)
    }
    if (gone.size) t.clips = t.clips.filter((c) => !gone.has(c.id))
    if (!moved.size && !gone.size) continue
    // A moved end card may still land on a clip already there: the end card wins, the
    // other clip keeps the part before it (or goes when nothing is left).
    for (const card of t.clips.filter((c) => moved.has(c.id))) {
      const from = card.start
      t.clips = t.clips.filter((c) => {
        if (c === card || moved.has(c.id) || !overlaps(c, from, from + card.duration)) return true
        if (from - c.start < min) return false
        c.duration = from - c.start
        return true
      })
    }
    t.clips.sort((a, b) => a.start - b.start)
    const share = length / before
    const readable = all.every(
      (c) =>
        (c.clip.type === 'text' || c.clip.type === 'sticker') && c.duration * share >= MIN_SHARE,
    )
    if (t.clips.length < all.length && share < 1 && readable) {
      for (const c of all) {
        c.clip.start = Math.round(c.start * share)
        c.clip.duration = Math.round((c.start + c.duration) * share) - c.clip.start
      }
      t.clips = all.map((c) => c.clip)
    }
  }
  return n
}

/**
 * Runs `edit`, then keeps the music bed and the texts and stickers to the picture when the
 * edit changed its length (a whole-reel speed, cuts on the beat, removed silences…).
 */
export function keepToPicture(
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  edit: () => void,
): void {
  const before = reelLength(p)
  edit()
  if (reelLength(p) !== before) {
    fitMusicToPicture(p, assets)
    fitOverlaysToReel(p, before)
  }
  trimToPicture(p)
}

/**
 * After an edit by hand changed the length of the picture (a trim, a transition taken off,
 * a photo added): a song that ran to the old end runs to the new one, and a generated end
 * card stays at the end. `prev` is the project before the edit. Anything the edit itself
 * changed, and a song or text that did not reach the old end, is the creator's choice and
 * stays.
 */
export function followPicture(
  p: Project,
  prev: Project,
  assets: Readonly<Record<string, Asset>>,
): void {
  const before = reelLength(prev)
  const after = reelLength(p)
  if (before <= 0 || after <= 0 || before === after) return
  const near = minClipDuration(p.settings.fps) * 2
  const old = new Map(prev.tracks.flatMap((t) => t.clips).map((c) => [c.id, c]))
  const untouched = (c: Clip) => {
    const o = old.get(c.id)
    return !!o && o.start === c.start && o.duration === c.duration
  }
  const atEnd = (c: Clip) => Math.abs(c.start + c.duration - before) <= near
  let song = false
  for (const t of p.tracks) {
    if (t.locked) continue
    if (t.kind === 'audio')
      song ||= t.clips.some(
        (c) =>
          c.type === 'audio' && c.role === 'music' && c.start === 0 && untouched(c) && atEnd(c),
      )
    if (t.kind !== 'text') continue
    for (const c of t.clips) {
      if (c.type !== 'text' || !isGenerated(c) || !untouched(c) || !atEnd(c)) continue
      const start = Math.max(0, after - c.duration)
      if (t.clips.some((o) => o !== c && overlaps(o, start, start + c.duration))) continue
      c.start = start
      c.duration = Math.min(c.duration, after)
    }
    t.clips.sort((a, b) => a.start - b.start)
  }
  if (song) fitMusicToPicture(p, assets)
}

/**
 * Nothing plays past the last shot: texts, stickers, overlay clips and the music bed that
 * end after the picture are trimmed to it (dropped when less than a frame would be left).
 * Voice-overs and sound effects are left alone. No-op without a main track. Returns how
 * many clips changed.
 */
export function trimToPicture(p: Project): number {
  const end = mainTrackLayout(p).at(-1)?.end ?? 0
  if (end <= 0) return 0
  const min = minClipDuration(p.settings.fps)
  let n = 0
  for (const t of p.tracks) {
    if (t.kind === 'main' || t.locked) continue
    const past = (c: Clip) =>
      (c.type === 'text' ||
        c.type === 'sticker' ||
        t.kind === 'overlay' ||
        (c.type === 'audio' && c.role === 'music')) &&
      c.start + c.duration > end
    if (!t.clips.some(past)) continue
    t.clips = t.clips.filter((c) => {
      if (!past(c)) return true
      n++
      if (end - c.start < min) return false
      // A tail trim: keyframes, ramps, effect windows and fades stay inside the clip.
      sliceInPlace(c, 0, end - c.start, true, true)
      return true
    })
  }
  if (n) dropEmptyTracks(p)
  return n
}
