/**
 * Language of a transcript from its function words, for the languages Parakeet covers.
 * Parakeet detects the language internally but does not report it; filler marking and the
 * copywriter need it, and an unrecognisable transcript (speech in a language Parakeet does
 * not know comes out as low-confidence pseudo-words) is the cue to fall back to whisper.
 */

/** Very frequent, distinctive function words per language (lower case, no punctuation). */
const STOPWORDS: Record<string, readonly string[]> = {
  en: ['the', 'and', 'is', 'you', 'that', 'it', 'of', 'to', 'this', 'what', 'are', 'with'],
  de: ['der', 'die', 'und', 'ist', 'nicht', 'das', 'ich', 'sie', 'mit', 'auf', 'ein', 'auch'],
  es: ['el', 'la', 'que', 'y', 'los', 'es', 'por', 'una', 'para', 'con', 'pero', 'muy'],
  fr: ['le', 'la', 'et', 'les', 'des', 'est', 'une', 'que', 'pas', 'vous', 'pour', 'dans'],
  it: ['il', 'che', 'di', 'e', 'non', 'per', 'una', 'sono', 'gli', 'della', 'anche', 'questo'],
  pt: ['o', 'que', 'não', 'uma', 'os', 'para', 'com', 'é', 'você', 'mais', 'isso', 'do'],
  nl: ['de', 'het', 'een', 'en', 'niet', 'dat', 'is', 'ik', 'je', 'van', 'op', 'maar'],
  pl: ['nie', 'się', 'to', 'jest', 'że', 'na', 'jak', 'ale', 'co', 'tak', 'czy', 'już'],
  ru: ['и', 'не', 'что', 'в', 'на', 'это', 'я', 'как', 'вы', 'он', 'но', 'так'],
  uk: ['і', 'не', 'що', 'це', 'на', 'як', 'але', 'та', 'ви', 'він', 'вже', 'дуже'],
  sv: ['och', 'att', 'det', 'är', 'som', 'inte', 'en', 'jag', 'på', 'med', 'för', 'har'],
  da: ['og', 'det', 'er', 'at', 'ikke', 'en', 'jeg', 'på', 'med', 'til', 'har', 'som'],
  cs: ['a', 'je', 'to', 'že', 'se', 'na', 'ne', 'jsem', 'ale', 'jak', 'tak', 'už'],
  sk: ['a', 'je', 'to', 'že', 'sa', 'na', 'nie', 'som', 'ale', 'ako', 'tak', 'už'],
  ro: ['și', 'că', 'nu', 'este', 'pe', 'cu', 'să', 'un', 'o', 'mai', 'din', 'pentru'],
  hu: ['a', 'az', 'és', 'hogy', 'nem', 'is', 'egy', 'van', 'meg', 'ez', 'de', 'csak'],
  fi: ['ja', 'on', 'ei', 'se', 'että', 'mutta', 'kun', 'niin', 'minä', 'sinä', 'tämä', 'ole'],
  el: ['και', 'το', 'να', 'η', 'ο', 'δεν', 'τα', 'είναι', 'για', 'με', 'θα', 'που'],
  bg: ['и', 'на', 'да', 'не', 'е', 'за', 'се', 'това', 'че', 'с', 'от', 'как'],
  hr: ['i', 'je', 'da', 'se', 'u', 'na', 'ne', 'to', 'su', 'za', 'ali', 'kako'],
  sl: ['in', 'je', 'da', 'se', 'na', 'ne', 'to', 'za', 'so', 'pa', 'ki', 'kako'],
  lt: ['ir', 'kad', 'ne', 'yra', 'tai', 'į', 'su', 'bet', 'kaip', 'iš', 'jis', 'labai'],
  lv: ['un', 'ir', 'ka', 'ne', 'tas', 'uz', 'ar', 'bet', 'kā', 'no', 'es', 'par'],
  et: ['ja', 'on', 'ei', 'see', 'et', 'kui', 'ma', 'aga', 'oli', 'nii', 'ka', 'mis'],
  mt: ['il', 'u', 'li', 'ta', 'fil', 'ma', 'għal', 'jien', 'hija', 'dan', 'minn', 'kien'],
}

const norm = (w: string): string =>
  w
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']/gu, '')
    .trim()

export interface LanguageGuess {
  /** ISO 639-1, or undefined when no language stands out. */
  language: string | undefined
  /** Share of words that are stopwords of the winning language. */
  share: number
}

/** Guesses the language of `words` among Parakeet's 25. */
export const guessLanguage = (words: readonly string[]): LanguageGuess => {
  const tokens = words.map(norm).filter(Boolean)
  if (tokens.length === 0) return { language: undefined, share: 0 }
  let best: string | undefined
  let bestScore = 0
  let second = 0
  for (const [lang, list] of Object.entries(STOPWORDS)) {
    const set = new Set(list)
    const score = tokens.filter((t) => set.has(t)).length
    if (score > bestScore) {
      second = bestScore
      bestScore = score
      best = lang
    } else if (score > second) second = score
  }
  const share = bestScore / tokens.length
  // Needs a few hits and a margin over the runner-up (closely related languages share words).
  const confident = bestScore >= 2 && bestScore >= second * 1.25
  return { language: confident ? best : undefined, share }
}

export interface ParakeetQuality {
  meanConfidence: number
  language: string | undefined
  /** True when the transcript looks like real speech in a language Parakeet knows. */
  trusted: boolean
}

/** Mean word confidence below this means Parakeet was guessing (unsupported language). */
export const MIN_MEAN_CONFIDENCE = 0.55

/** Fewer words per minute of audio than this means Parakeet heard speech it cannot write. */
export const MIN_WORDS_PER_MINUTE = 20

/**
 * Judges a Parakeet transcript. Untrusted when almost nothing came out of a long clip
 * (Chinese or Hindi speech gives 0–2 words: Parakeet emits nothing it cannot spell), or
 * when a transcript long enough to judge (≥ 8 words) has low confidence or no known
 * language's function words.
 */
export const judgeParakeet = (
  words: ReadonlyArray<{ text: string; confidence: number }>,
  durationUs = 0,
): ParakeetQuality => {
  const meanConfidence = words.length
    ? words.reduce((s, w) => s + w.confidence, 0) / words.length
    : 0
  const g = guessLanguage(words.map((w) => w.text))
  const judgeable = words.length >= 8
  const minutes = durationUs / 60e6
  const tooFew = minutes >= 0.25 && words.length / minutes < MIN_WORDS_PER_MINUTE
  const trusted =
    !tooFew && (!judgeable || (meanConfidence >= MIN_MEAN_CONFIDENCE && g.language !== undefined))
  return { meanConfidence, language: g.language, trusted }
}
