/**
 * Acoustic refinement of word boundaries with 10 ms RMS levels of the same audio.
 *
 * Whisper's DTW alignment places word ENDS well (±40 ms on TTS ground truth) but cannot tell
 * where a word starts after a pause: the provisional start is the previous word's end. The
 * level envelope can — speech onsets are sharp. Measured on SAPI speech with known word
 * times: start MAE drops from 220 ms (raw DTW) to ≈45 ms.
 *
 * Parakeet's starts are acoustic already (token emission frame, ±80 ms), so for it only
 * leading silence is skipped (`onset: 'leading-silence'`): searching for the last pause
 * inside the word moved fricative/stop words 200–600 ms late (onset MAE 88 → 67 ms).
 */
import { FRAME_US, noisyThreshold, speechLevel } from '../silence.ts'
import type { RawWord } from './whisper-json.ts'

/** A pause shorter than this inside a word interval is a stop consonant, not silence. */
const MIN_GAP_US = 40_000
/** Words never shrink below this. */
const MIN_WORD_US = 30_000
/** A word the engine placed inside a pause belongs to speech at most this far before it. */
const MAX_PULL_US = 1_500_000
/** The same for a word that closes a sentence: the pause after it can be long. */
const MAX_PULL_FINAL_US = 4_000_000
const SENTENCE_END = /[.!?…]$/
/** Upper bound on a word's duration when no pause can be found (noisy/music beds). */
const maxWordUs = (text: string): number => 400_000 + 90_000 * Math.min(20, text.length)

/** Silence threshold for word boundaries: well below speech so soft consonants survive. */
export const boundaryThreshold = (levels: Float32Array): number => {
  const speech = speechLevel(levels)
  return speech === undefined ? -50 : Math.max(-55, speech - 30)
}

export interface RefineOptions {
  /** dBFS; default derived from the levels. */
  thresholdDb?: number
  /** Drop words whose interval is completely silent and whose confidence is below this. */
  hallucinationConfidence?: number
  /**
   * What a word's start means, i.e. how far its onset may be searched:
   * - `last-pause` (default, whisper DTW): the start is only the previous word's end, so it
   *   moves to the first loud frame after the LAST pause inside the word interval.
   * - `leading-silence` (Parakeet): the start is the engine's own acoustic estimate (token
   *   emission frame), so it only skips silence at the very start. A quiet stretch inside
   *   the word (the frication of "f"/"s", a stop closure) is not a pause before it — with
   *   `last-pause` such words started 200–600 ms late ("fox", "sold", "optimized").
   */
  onset?: 'last-pause' | 'leading-silence'
}

/**
 * Refine word starts/ends in place and drop likely hallucinations (words placed entirely in
 * silence with low confidence — whisper's classic "Thank you." on a quiet tail).
 * Words must be time-ordered. Returns the kept words.
 */
export const refineWithLevels = <W extends RawWord>(
  words: W[],
  levels: Float32Array,
  opts: RefineOptions = {},
): W[] => {
  if (levels.length === 0) return words
  const thr = opts.thresholdDb ?? boundaryThreshold(levels)
  const loud = (us: number): boolean => (levels[Math.floor(us / FRAME_US)] ?? -120) >= thr
  /** Speech as opposed to background noise: the same as `loud` in a quiet recording. */
  const speechThr = noisyThreshold(levels, thr) ?? thr
  const spoke = (us: number): boolean => (levels[Math.floor(us / FRAME_US)] ?? -120) >= speechThr
  const minGapFrames = MIN_GAP_US / FRAME_US
  const dropBelow = opts.hallucinationConfidence ?? 0.5
  const leadingOnly = opts.onset === 'leading-silence'
  const kept: W[] = []
  /** End of the last loud frame in [from, to), or undefined. */
  const lastLoudEnd = (from: number, to: number): number | undefined => {
    for (let t = Math.floor(to / FRAME_US) * FRAME_US; t >= from; t -= FRAME_US)
      if (spoke(t)) return t + FRAME_US
    return undefined
  }
  for (const [i, w] of words.entries()) {
    let start = w.start
    let end = Math.max(w.end, start + MIN_WORD_US)
    const latestStart = end - MIN_WORD_US

    // Onset: the first loud frame after the last pause inside [start, end - MIN] (or only
    // after leading silence).
    let run = 0
    let anyLoud = false
    for (let t = start; t < latestStart; t += FRAME_US) {
      if (loud(t)) {
        if (run >= minGapFrames || !anyLoud) start = t
        anyLoud = true
        run = 0
        if (leadingOnly) break
      } else {
        run++
      }
    }
    if (!anyLoud && run >= minGapFrames) start = latestStart

    // Offset: trim a trailing pause (DTW ends occasionally run into the following silence).
    let lastLoud = -1
    for (let t = start; t < end; t += FRAME_US) if (loud(t)) lastLoud = t
    if (lastLoud >= 0 && end - (lastLoud + FRAME_US) >= 2 * MIN_GAP_US) {
      end = Math.max(start + MIN_WORD_US, lastLoud + FRAME_US + MIN_GAP_US / 2)
    }
    if (end - start > maxWordUs(w.text)) start = end - maxWordUs(w.text)

    const silent = lastLoud < 0 && !anyLoud
    if (silent && w.confidence < dropBelow) continue
    w.start = Math.round(start)
    w.end = Math.round(end)
    // The last word before a pause is sometimes emitted late, inside the pause after it. Left
    // there it shows over silence, and "Remove silences" deletes it. Speech that starts right
    // after the word explains it better, so only a word with no sound ahead is pulled back.
    const final = SENTENCE_END.test(w.text.trim())
    let inPause = silent
    if (leadingOnly && !silent && speechThr > thr) {
      inPause = true
      for (let t = w.start; t < w.end - 2 * FRAME_US; t += FRAME_US) if (spoke(t)) inPause = false
    }
    if (leadingOnly && inPause) {
      const next = words[i + 1]?.start ?? Infinity
      let ahead = false
      if (!final)
        for (let t = w.end; t < Math.min(w.end + 160_000, levels.length * FRAME_US); t += FRAME_US)
          if (spoke(t)) ahead = true
      const prev = kept.at(-1)
      const spoken =
        ahead || (!final && next <= w.end + 160_000)
          ? undefined
          : lastLoudEnd(
              Math.max(prev?.start ?? 0, w.start - (final ? MAX_PULL_FINAL_US : MAX_PULL_US)),
              w.start,
            )
      if (spoken !== undefined) {
        // Both words share the sound left after the previous one when that is too short.
        let from = Math.max(prev?.end ?? 0, spoken - maxWordUs(w.text))
        if (prev && spoken - from < 80_000) {
          const span = spoken - prev.start
          from = prev.start + (span * prev.text.length) / (prev.text.length + w.text.length)
          prev.end = Math.round(from)
        }
        w.start = Math.round(from)
        w.end = Math.round(Math.max(from + MIN_WORD_US, spoken))
      }
    }
    kept.push(w)
  }
  return kept
}
