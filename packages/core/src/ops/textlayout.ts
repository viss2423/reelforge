/**
 * On-screen text placement without overlap: one text on screen at a time (across every text
 * track), a hook at the start that REPLACES an earlier hook instead of stacking a second one,
 * and readable colours. Shared by Auto edit, templates and the AI tools (hook insertion).
 */
import type { Project, TextClip, TextStyle, Track, Us } from '../schema.ts'
import { insertTextClip } from './insert.ts'
import { mainTrackLayout, minClipDuration } from './project.ts'

export interface TextSpan {
  clip: TextClip
  track: Track
  start: Us
  end: Us
}

/** Every text clip with its track, by start time. */
export function textSpans(p: Project): TextSpan[] {
  const out: TextSpan[] = []
  for (const track of p.tracks)
    for (const clip of track.clips)
      if (clip.type === 'text')
        out.push({ clip, track, start: clip.start, end: clip.start + clip.duration })
  return out.sort((a, b) => a.start - b.start)
}

/** Text clips on screen at some point of [start, end). */
export function textsIn(p: Project, start: Us, end: Us): TextSpan[] {
  return textSpans(p).filter((s) => s.start < end && s.end > start)
}

/** Pairs of texts shown at the same time (should be empty). */
export function textOverlaps(p: Project): Array<[TextClip, TextClip]> {
  const spans = textSpans(p)
  const out: Array<[TextClip, TextClip]> = []
  for (let i = 0; i < spans.length; i++)
    for (let j = i + 1; j < spans.length && spans[j]!.start < spans[i]!.end; j++)
      out.push([spans[i]!.clip, spans[j]!.clip])
  return out
}

/** Gaps of at least `min` between texts within [from, to). */
export function freeTextWindows(p: Project, from: Us, to: Us, min = 1): Array<[Us, Us]> {
  const out: Array<[Us, Us]> = []
  let cursor = from
  for (const s of textSpans(p)) {
    if (s.end <= cursor) continue
    if (s.start >= to) break
    if (s.start - cursor >= min) out.push([cursor, Math.min(s.start, to)])
    cursor = Math.max(cursor, s.end)
  }
  if (to - cursor >= min) out.push([cursor, to])
  return out
}

const removeClip = (s: TextSpan): void => {
  s.track.clips = s.track.clips.filter((c) => c !== s.clip)
}

/**
 * Makes [start, end) free of text: texts starting inside it are removed, texts that started
 * before it end at `start`, and texts running past its end start at `end` (each removed when
 * less than `minKeep` would remain). Returns how many clips were removed.
 */
export function clearTextWindow(p: Project, start: Us, end: Us, minKeep: Us = 400_000): number {
  let removed = 0
  for (const s of textsIn(p, start, end)) {
    if (s.track.locked) continue
    if (s.start < start && start - s.start >= minKeep) {
      s.clip.duration = start - s.start
    } else if (s.start >= start && s.end > end && s.end - end >= minKeep) {
      s.clip.duration = s.end - end
      s.clip.start = end
    } else {
      removeClip(s)
      removed++
    }
  }
  return removed
}

/** Removes the text clips `match` accepts (e.g. the ones a previous Auto edit added). */
export function removeTexts(p: Project, match: (c: TextClip) => boolean): number {
  let n = 0
  for (const s of textSpans(p))
    if (!s.track.locked && match(s.clip)) {
      removeClip(s)
      n++
    }
  return n
}

type TextArgs = Omit<Parameters<typeof insertTextClip>[1], 'trackId'>

/** First unlocked text track with room for [start, end) (keeps texts on one track). */
export const roomyTextTrack = (p: Project, start: Us, end: Us): string | undefined =>
  p.tracks.find(
    (t) =>
      t.kind === 'text' &&
      !t.locked &&
      t.clips.every((c) => c.start >= end || c.start + c.duration <= start),
  )?.id

/**
 * Inserts a text that does not overlap any other text. `replace` clears its window first;
 * `avoid` moves it to the earliest free window from `at` that fits at least `minDuration`
 * (shortening it to the window) and returns undefined when there is none before `latest`.
 */
export function placeText(
  p: Project,
  args: TextArgs & { duration: Us },
  opts: { mode: 'replace' | 'avoid'; minDuration?: Us; latest?: Us },
): TextClip | undefined {
  // Callers work out windows from shares of the reel: times are whole microseconds.
  let at = Math.round(Math.max(0, args.at))
  let duration = Math.round(args.duration)
  if (opts.mode === 'replace') clearTextWindow(p, at, at + duration)
  else {
    const min = Math.max(minClipDuration(p.settings.fps), opts.minDuration ?? duration)
    const latest = opts.latest ?? Number.POSITIVE_INFINITY
    const win = freeTextWindows(p, at, latest, min)[0]
    if (!win) return undefined
    at = win[0]
    duration = Math.min(duration, win[1] - win[0])
  }
  const trackId = roomyTextTrack(p, at, at + duration)
  return insertTextClip(p, { ...args, at, duration, ...(trackId ? { trackId } : {}) })
}

/** Heights a title goes at on the 1920 px canvas, and how far apart two of them must be. */
const SPOTS = [480, 960, 1440]
const APART = 300

/**
 * Adds a text and leaves every other one as it is: at the time asked for, at `y` or the nearest
 * height that is free then; when none is, in the first stretch of the reel without a text. The
 * same words again at the same time are the same text.
 */
export function addTextBeside(
  p: Project,
  args: TextArgs & { duration: Us },
  y: number,
): { clip: TextClip; y: number } {
  const start = Math.round(Math.max(0, args.at))
  const end = start + Math.round(args.duration)
  for (const s of textsIn(p, start, end))
    if (s.clip.text.trim() === args.text.trim() && !s.track.locked) removeClip(s)
  const others = textsIn(p, start, end)
  const taken = others.map((s) => s.clip.transform.y.value)
  if (p.captions?.enabled && p.captions.words.some((w) => w.start < end && w.end > start))
    taken.push(p.captions.style.y)
  const room = (v: number) => Math.min(...taken.map((t) => Math.abs(t - v)))
  const spots = [y, ...SPOTS.toSorted((a, b) => Math.abs(a - y) - Math.abs(b - y))]
  let spot = others.length ? spots.find((v) => room(v) >= APART) : y
  if (spot === undefined) {
    const free = placeText(
      p,
      { ...args, at: 0 },
      { mode: 'avoid', minDuration: 1_000_000, latest: mainTrackLayout(p).at(-1)?.end ?? end },
    )
    if (free) return { clip: free, y }
    spot = spots.toSorted((a, b) => room(b) - room(a))[0]!
  }
  const trackId = roomyTextTrack(p, start, end)
  const clip = insertTextClip(p, {
    ...args,
    at: start,
    duration: end - start,
    ...(trackId ? { trackId } : {}),
  })
  return { clip, y: spot }
}

/** A text that starts this close to the reel start is a hook. */
export const HOOK_WINDOW: Us = 500_000
/** Shortest hook worth showing. */
export const HOOK_MIN: Us = 1_200_000

/**
 * Puts the hook at the start: an existing hook (any text starting in the first
 * `HOOK_WINDOW`) is replaced, not stacked. A later text that would overlap it either cuts the
 * hook short (when at least `HOOK_MIN` remains) or is pushed back to start after the hook.
 */
export function placeHookText(p: Project, args: TextArgs & { duration: Us }): TextClip {
  const at = Math.max(0, args.at)
  removeTexts(p, (c) => c.start - at < HOOK_WINDOW && c.start + c.duration > at)
  let duration = args.duration
  // Never past the last shot (a 3 s hook on a 1 s reel).
  const end = mainTrackLayout(p).at(-1)?.end ?? 0
  if (end > at) duration = Math.max(minClipDuration(p.settings.fps), Math.min(duration, end - at))
  const next = textsIn(p, at, at + duration)[0]
  if (next && next.start - at >= HOOK_MIN) duration = next.start - at
  return placeText(p, { ...args, at, duration }, { mode: 'replace' })!
}

/* ------------------------------------------------------------------ colour */

const parseHex = (hex: string): { r: number; g: number; b: number; a: number } => {
  const h = hex.replace('#', '')
  const n = (i: number): number => parseInt(h.slice(i, i + 2), 16)
  return { r: n(0), g: n(2), b: n(4), a: h.length >= 8 ? n(6) / 255 : 1 }
}

/** WCAG relative luminance of a colour (#rrggbb[aa]). */
export function luminance(hex: string): number {
  const { r, g, b } = parseHex(hex)
  const lin = (v: number): number => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio of two colours. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/**
 * Makes a text style readable over any photo: a box that contrasts with the text, or else an
 * outline / shadow in the opposite tone. `backdrop` (the image's mean colour, when known)
 * picks the text colour when the style has neither box nor outline.
 */
export function readableTextStyle(
  style: Partial<TextStyle>,
  backdrop?: string,
): Partial<TextStyle> {
  const out = { ...style }
  const color = out.color ?? '#FFFFFF'
  const box = out.backgroundColor
  if (box && parseHex(box).a >= 0.6) {
    if (contrastRatio(color, box.slice(0, 7)) < 4.5)
      out.color = luminance(box.slice(0, 7)) > 0.4 ? '#111111' : '#FFFFFF'
    return out
  }
  const light = luminance(color) > 0.4
  const outline = (out.strokeWidth ?? 6) > 0
  const stroke = out.strokeColor ?? '#000000'
  if (outline && contrastRatio(color, stroke.slice(0, 7)) >= 3) return out
  const shadow = out.shadowColor ?? '#00000099'
  const shadowed =
    parseHex(shadow).a >= 0.5 &&
    ((out.shadowBlur ?? 0) > 0 || (out.shadowY ?? 4) !== 0) &&
    contrastRatio(color, shadow.slice(0, 7)) >= 3
  if (shadowed && !backdrop) return out
  if (backdrop && contrastRatio(color, backdrop.slice(0, 7)) >= 4.5 && shadowed) return out
  // Light text gets a dark edge, dark text a light box: readable on any photo.
  if (light) {
    out.strokeColor = '#000000'
    out.strokeWidth = Math.max(out.strokeWidth ?? 0, 5)
    out.shadowColor = '#000000A6'
    out.shadowBlur = Math.max(out.shadowBlur ?? 0, 10)
  } else {
    out.backgroundColor = '#FFFFFFE6'
    out.backgroundPadding = out.backgroundPadding ?? 20
  }
  return out
}
