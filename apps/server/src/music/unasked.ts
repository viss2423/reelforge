/** Which songs the app may take by itself, and which only somebody who asks for them. */
import type { LibraryTrack } from '@reelforge/core'
import { wordsOf } from './types.ts'

/** Scripts of languages the user does not post in; Indian ones and the Latin alphabet pass. */
const SCRIPT =
  /[\u0370-\u03ff\u0400-\u04ff\u0590-\u06ff\u0e00-\u0e7f\u1100-\u11ff\u1200-\u137f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/
const LANGUAGES = [
  'spanish', 'español', 'french', 'français', 'german', 'deutsch', 'russian', 'portuguese', 'italian',
  'japanese', 'korean', 'kpop', 'jpop', 'chinese', 'arabic', 'turkish', 'persian', 'polish', 'greek', 'farsi',
] // prettier-ignore
/** Two of these in a title: it is sung in Spanish, Portuguese, French, Italian or German. */
const FOREIGN = new Set([
  'mi', 'el', 'la', 'los', 'las', 'una', 'por', 'para', 'con', 'que', 'del', 'amor', 'und', 'ich', 'nicht',
  'der', 'das', 'die', 'je', 'les', 'une', 'dans', 'pour', 'não', 'meu', 'você', 'il', 'che', 'della',
]) // prettier-ignore
const RUDE =
  /\b(?:explicit|f+u+c+k\w*|motherf\w*|shit(?:s|ty)?|bitch\w*|puss(?:y|ies)|cunts?|whores?|sluts?|fagg?\w*|cocksu\w*|nigg\w*|rapist|rape[ds]?)\b/i

/** Marked explicit, or named like it: only for somebody who looks for it and picks it. */
export const rude = (t: Pick<LibraryTrack, 'title' | 'artist' | 'tags' | 'genres'>): boolean =>
  wordsOf(t).style.has('explicit') || RUDE.test(t.title)

/**
 * May come in and be chosen without being asked for: instrumental, English or an Indian language, as far as the
 * source says, and nothing explicit. The rest is found by searching.
 */
export const unasked = (
  t: Pick<LibraryTrack, 'title' | 'artist' | 'tags' | 'genres' | 'instrumental'>,
): boolean => {
  const { style } = wordsOf(t)
  if (rude(t)) return false
  if (t.instrumental || style.has('instrumental')) return true
  if (SCRIPT.test(t.title) || LANGUAGES.some((w) => style.has(w))) return false
  const said = t.title.toLowerCase().match(/[\p{L}]+/gu) ?? []
  return new Set(said.filter((w) => FOREIGN.has(w))).size < 2
}
