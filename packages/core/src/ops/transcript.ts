/**
 * Transcript-based cutting: the caption words (timeline time) are the transcript; deleting
 * words, fillers or long pauses ripple-cuts the main track through `removeSourceRanges`, so
 * captions re-anchor and every speed / ramp / reverse mapping stays exact.
 */
import type { Project, Us, Word } from '../schema.ts'
import { removeSourceRanges } from './edit.ts'
import type { Range } from './errors.ts'
import { mainTrackLayout } from './project.ts'
import { isFillerWord, mergeRanges, normalizeWord } from './ranges.ts'
import { clipTimeToSourceExact, speedProfile } from './timemap.ts'

/** Pause between words that counts as "long" (highlighted, removable). */
export const LONG_PAUSE: Us = 700_000
/** Breath kept on each side when a long pause is shortened. */
export const PAUSE_KEEP: Us = 150_000
/** Gap around "like" that marks it as a hesitation rather than a verb/preposition. */
const LIKE_GAP: Us = 250_000

/**
 * Which words are fillers: flagged by the transcriber, hesitation sounds ("um", "uh", …),
 * and "like" when it is set off by a comma or a pause ("it was, like, huge").
 */
export function transcriptFillers(words: readonly Word[]): boolean[] {
  return words.map((w, i) => {
    if (w.filler || isFillerWord(w.text)) return true
    if (normalizeWord(w.text) !== 'like') return false
    const prev = words[i - 1]
    const next = words[i + 1]
    const comma = /,$/.test(w.text.trim()) || (prev !== undefined && /,$/.test(prev.text.trim()))
    const before = prev ? w.start - prev.end : Infinity
    const after = next ? next.start - w.end : Infinity
    return comma || (before >= LIKE_GAP && after >= LIKE_GAP)
  })
}

export interface Pause {
  /** Index of the word before the pause. */
  after: number
  start: Us
  end: Us
}

/** Gaps of at least `min` between consecutive words. */
export function longPauses(words: readonly Word[], min: Us = LONG_PAUSE): Pause[] {
  const out: Pause[] = []
  for (let i = 0; i < words.length - 1; i++) {
    const a = words[i]!
    const b = words[i + 1]!
    if (b.start - a.end >= min) out.push({ after: i, start: a.end, end: b.start })
  }
  return out
}

/**
 * Timeline range removed when words [i, j] are deleted: from the first word's start up to the
 * next word's start (the pause after the selection goes too), or the last word's end.
 */
export function wordsCutRange(words: readonly Word[], i: number, j: number): Range {
  const lo = Math.min(i, j)
  const hi = Math.max(i, j)
  const first = words[lo]
  const last = words[hi]
  if (!first || !last) return { start: 0, end: 0 }
  const next = words[hi + 1]
  return { start: first.start, end: next ? Math.max(last.end, next.start) : last.end }
}

/** Ranges covering every filler word, without eating into neighbouring real words. */
export function fillerCutRanges(words: readonly Word[], pad: Us = 40_000): Range[] {
  const fill = transcriptFillers(words)
  const out: Range[] = []
  words.forEach((w, i) => {
    if (!fill[i]) return
    const prev = words[i - 1]
    const next = words[i + 1]
    const lo = prev && !fill[i - 1] ? prev.end : 0
    const hi = next && !fill[i + 1] ? next.start : Number.MAX_SAFE_INTEGER
    const start = Math.max(lo, Math.min(w.start, w.start - pad), 0)
    const end = Math.min(hi, w.end + pad)
    if (end > start) out.push({ start, end })
  })
  return mergeRanges(out)
}

/** Ranges that shorten every long pause to `keep` of breath on each side. */
export function pauseCutRanges(
  words: readonly Word[],
  min: Us = LONG_PAUSE,
  keep: Us = PAUSE_KEEP,
): Range[] {
  return longPauses(words, min)
    .map((g) => ({ start: g.start + keep, end: g.end - keep }))
    .filter((r) => r.end > r.start)
}

/**
 * Ripple-deletes timeline ranges (playback time) from the main track's video clips: each
 * range is mapped to the source time of the clips it covers and cut there. Images and parts
 * outside the main track are untouched. Returns the timeline time removed (µs).
 */
export function removeTimelineRanges(p: Project, ranges: readonly Range[]): Us {
  const merged = mergeRanges(ranges)
  if (!merged.length) return 0
  const cuts: Array<{ clipId: string; source: Range[] }> = []
  let removed = 0
  for (const e of mainTrackLayout(p)) {
    const clip = e.clip
    if (clip.type !== 'video') continue
    const prof = speedProfile(clip)
    const source: Range[] = []
    for (const r of merged) {
      const a = Math.max(r.start, e.start)
      const b = Math.min(r.end, e.end)
      if (b <= a) continue
      removed += b - a
      const s0 = clipTimeToSourceExact(clip, a - e.start, prof)
      const s1 = clipTimeToSourceExact(clip, b - e.start, prof)
      source.push({ start: Math.round(Math.min(s0, s1)), end: Math.round(Math.max(s0, s1)) })
    }
    if (source.length) cuts.push({ clipId: clip.id, source })
  }
  // Ids are resolved up front; each clip is cut once (its first piece keeps the id).
  for (const c of cuts) removeSourceRanges(p, c.clipId, c.source)
  return removed
}
