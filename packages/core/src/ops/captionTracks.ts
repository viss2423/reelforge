/**
 * Caption tracks and translation timing. The shown track is `captions`; other languages
 * wait in `captionTracks` and are swapped in, so the renderers only ever draw `captions`.
 *
 * Translation keeps the original timing: words are grouped into short phrases, each phrase
 * is translated as a whole, and the translated words share the phrase's time span in
 * proportion to their length.
 */
import { newId } from '../ids.ts'
import type { CaptionTrack, Project, Us, Word } from '../schema.ts'
import { OpError } from './errors.ts'

/** A run of caption words translated together. */
export interface Phrase {
  /** First and last word index (inclusive). */
  from: number
  to: number
  text: string
}

const MAX_PHRASE_WORDS = 10
const PHRASE_GAP: Us = 600_000

/** Groups words into phrases at sentence punctuation, pauses and ~10 words. */
export function captionPhrases(words: readonly Word[]): Phrase[] {
  const out: Phrase[] = []
  let from = 0
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    const next = words[i + 1]
    const end =
      !next ||
      /[.!?;:。！？]["')\]]?$/.test(w.text.trim()) ||
      next.start - w.end >= PHRASE_GAP ||
      i - from + 1 >= MAX_PHRASE_WORDS
    if (!end) continue
    out.push({
      from,
      to: i,
      text: words
        .slice(from, i + 1)
        .map((x) => x.text.trim())
        .join(' '),
    })
    from = i + 1
  }
  return out
}

/** Splits translated text into caption words (text without spaces, e.g. CJK: balanced chunks of ≤ 4 characters). */
export const splitWords = (text: string): string[] => {
  const t = text.trim()
  if (!t) return []
  const words = t.split(/\s+/)
  if (words.length > 1) return words
  const chars = Array.from(t)
  if (chars.length <= 6) return [t]
  // Balanced chunks of at most 4 characters.
  const size = Math.ceil(chars.length / Math.ceil(chars.length / 4))
  const out: string[] = []
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''))
  return out
}

/**
 * Caption words for translated phrases: each phrase's words fill [first.start, last.end) of
 * the original words, split by character count. Untranslated (empty) phrases keep the
 * original words.
 */
export function translatedWords(
  words: readonly Word[],
  phrases: readonly Phrase[],
  translations: readonly string[],
): Word[] {
  const out: Word[] = []
  phrases.forEach((ph, k) => {
    const src = words.slice(ph.from, ph.to + 1)
    const parts = splitWords(translations[k] ?? '')
    if (!src.length) return
    if (!parts.length) {
      out.push(...src.map((w) => ({ ...w })))
      return
    }
    const start = src[0]!.start
    const end = Math.max(start + parts.length, src.at(-1)!.end)
    const weights = parts.map((p) => Math.max(1, Array.from(p).length))
    const total = weights.reduce((a, b) => a + b, 0)
    const emphasis = src.some((w) => w.emphasis)
    let acc = 0
    parts.forEach((text, i) => {
      const a = Math.round(start + ((end - start) * acc) / total)
      acc += weights[i]!
      const b = i === parts.length - 1 ? end : Math.round(start + ((end - start) * acc) / total)
      out.push({
        text,
        start: a,
        end: Math.max(a + 1, b),
        confidence: 1,
        filler: false,
        // Emphasis moves to the longest translated word of an emphasised phrase.
        emphasis: emphasis && weights[i] === Math.max(...weights),
      })
    })
  })
  return out
}

/**
 * Shows `words` (in `language`) as the captions and keeps the current words as a stored
 * track. Replaces a stored track of the same language. Returns the stored track's id.
 */
export function addCaptionTrack(
  p: Project,
  t: { language: string; label?: string; words: readonly Word[] },
): string {
  const c = p.captions
  if (!c) throw new OpError('no_captions', 'Add captions first')
  const tracks = (p.captionTracks ?? []).filter((x) => x.language !== t.language)
  const previous: CaptionTrack = {
    id: newId('ct_'),
    language: c.language,
    words: c.words,
  }
  // The track being replaced on screen is kept unless it is the same language.
  if (c.language !== t.language) {
    const i = tracks.findIndex((x) => x.language === c.language)
    if (i >= 0) tracks.splice(i, 1)
    tracks.push(previous)
  }
  c.words = t.words.map((w) => ({ ...w }))
  c.language = t.language
  p.captionTracks = tracks
  return previous.id
}

/** Swaps the shown captions with a stored track. */
export function showCaptionTrack(p: Project, trackId: string): void {
  const c = p.captions
  if (!c) throw new OpError('no_captions', 'Add captions first')
  const tracks = p.captionTracks ?? []
  const i = tracks.findIndex((x) => x.id === trackId)
  const next = tracks[i]
  if (!next) throw new OpError('not_found', 'That caption language was removed')
  tracks[i] = { id: newId('ct_'), language: c.language, words: c.words }
  c.words = next.words
  c.language = next.language
}

/** Deletes a stored caption track. */
export function removeCaptionTrack(p: Project, trackId: string): void {
  p.captionTracks = (p.captionTracks ?? []).filter((x) => x.id !== trackId)
  if (!p.captionTracks.length) delete p.captionTracks
}
