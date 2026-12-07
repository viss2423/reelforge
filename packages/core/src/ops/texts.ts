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
import type { Project, TextClip, TextStyle, Us } from '../schema.ts'
import { OpError, clamp } from './errors.ts'
import { insertTextClip } from './insert.ts'
import { reelLength } from './music.ts'
import { minClipDuration, pruneEmptyTracks } from './project.ts'
import { fitMusicToReel, type StyleAssets } from './style.ts'

const SEC = 1_000_000
/** Length of a text added by request. */
export const REQUEST_TEXT_DURATION: Us = 3 * SEC
/** Shortest an end card is squeezed to so it fits after the other texts. */
const MIN_CARD: Us = SEC
/** A text starting this close to 0 is the opening text (the hook). */
const OPENING: Us = 500_000
/** Vertical positions on the 1920 px canvas. */
export const TEXT_Y = { top: 480, middle: 960, bottom: 1440 } as const
export type TextSpot = keyof typeof TEXT_Y

/** Text clips (text tracks), in timeline order. */
export const textClips = (p: Project): TextClip[] =>
  p.tracks
    .filter((t) => t.kind === 'text')
    .flatMap((t) => t.clips.filter((c): c is TextClip => c.type === 'text'))
    .toSorted((a, b) => a.start - b.start)

const overlaps = (c: { start: Us; duration: Us }, start: Us, end: Us) =>
  c.start < end && start < c.start + c.duration

const removeClips = (p: Project, ids: ReadonlySet<string>): void => {
  if (!ids.size) return
  for (const t of p.tracks) if (t.kind !== 'main') t.clips = t.clips.filter((c) => !ids.has(c.id))
  pruneEmptyTracks(p)
}

/** Where a requested text sits, and what it looks like when new. */
export interface TextArgs {
  text: string
  at: 'start' | 'end'
  duration?: Us
  style?: Partial<TextStyle>
  presetRef?: string
  /** Vertical position of a new text (canvas px). */
  y?: number
}

export interface TextPlaced {
  clip: TextClip
  /** Texts of the clips it replaced (the first was rewritten, the rest removed). */
  replaced: string[]
}

/**
 * Puts `text` at the start or the end of the reel. A text already in that slot is
 * rewritten (keeping its style and timing) and any other text in the slot is removed;
 * otherwise a new text clip goes in the free slot.
 */
export function placeText(p: Project, a: TextArgs): TextPlaced {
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
  const end = start + duration
  const all = textClips(p)
  const inSlot =
    a.at === 'start'
      ? all.filter((c) => c.start < OPENING || overlaps(c, start, Math.min(end, OPENING * 2)))
      : all.filter((c) => overlaps(c, start, end))
  const [keep, ...rest] = inSlot
  if (keep) {
    const replaced = inSlot.map((c) => c.text)
    keep.text = text
    removeClips(p, new Set(rest.map((c) => c.id)))
    return { clip: keep, replaced }
  }
  const clip = insertTextClip(p, {
    at: start,
    duration,
    text,
    ...(a.style ? { style: a.style } : {}),
    ...(a.presetRef !== undefined ? { presetRef: a.presetRef } : {}),
  })
  if (a.y !== undefined) clip.transform.y.value = a.y
  return { clip, replaced: [] }
}

/** One line for the change list. */
export const describePlaced = (r: TextPlaced, at: 'start' | 'end'): string =>
  r.replaced.length
    ? `Text “${r.clip.text}” replaces “${r.replaced.join('”, “')}” at the ${at}`
    : `Text “${r.clip.text}” at the ${at}`

/**
 * The texts a request about "the text" / "the title" means: those whose words contain
 * `query` (any text when empty). Throws when the reel has none.
 */
export function textsMatching(p: Project, query?: string): TextClip[] {
  const all = textClips(p)
  if (!all.length) throw new OpError('no_text', 'There is no text on the reel yet')
  const q = query?.trim().toLowerCase()
  if (!q) return all
  const hits = all.filter((c) => c.text.toLowerCase().includes(q))
  if (!hits.length) throw new OpError('no_text', `No text says “${query}”`)
  return hits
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
  const text = clip.text
  const duration = clip.duration
  removeClips(p, new Set([clip.id]))
  const placed = placeText(p, {
    text,
    at: to,
    duration,
    style: clip.style,
    ...(clip.presetRef !== undefined ? { presetRef: clip.presetRef } : {}),
    y: clip.transform.y.value,
  })
  return placed.replaced.length
    ? `Text “${text}” moved to the ${to}, replacing “${placed.replaced.join('”, “')}”`
    : `Text “${text}” moved to the ${to}`
}

/** Removes `clips`. */
export function removeTexts(p: Project, clips: readonly TextClip[]): string[] {
  removeClips(p, new Set(clips.map((c) => c.id)))
  return clips.map((c) => `Removed the text “${c.text}”`)
}

/**
 * After the picture changed length (`before` = the old end): texts and stickers that end
 * past the new end follow it. One that ended at the old end (an end card) moves to stay at
 * the end; the others are trimmed, or moved inside when they would start after the end.
 * Returns how many clips changed.
 */
export function fitOverlaysToReel(p: Project, before: Us): number {
  const length = reelLength(p)
  if (length <= 0) return 0
  const min = minClipDuration(p.settings.fps)
  let n = 0
  for (const t of p.tracks) {
    if ((t.kind !== 'text' && t.kind !== 'overlay') || t.locked) continue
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
    for (const c of cards) {
      // The end card fits in the room after the other clips when it can (shortened to at
      // least MIN_CARD), else it takes its full length at the end.
      const free = Math.max(
        0,
        ...t.clips
          .filter((o) => o !== c && !moved.has(o.id) && o.start < length)
          .map((o) => o.start + o.duration),
      )
      const room = length - free
      c.duration = Math.min(c.duration, room >= MIN_CARD ? room : length)
      c.start = length - c.duration
      moved.add(c.id)
    }
    if (!moved.size) continue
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
  }
  return n
}

/**
 * Runs `edit`, then keeps the music bed and the texts and stickers to the picture when the
 * edit changed its length (a whole-reel speed, cuts on the beat, removed silences…).
 */
export function keepToPicture(p: Project, assets: StyleAssets, edit: () => void): void {
  const before = reelLength(p)
  edit()
  if (reelLength(p) === before) return
  fitMusicToReel(p, assets)
  fitOverlaysToReel(p, before)
}
