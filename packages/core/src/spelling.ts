/**
 * How creators type on a phone, made readable for the keyword parsers: lower case, curly
 * quotes straightened, texting shorthand spelled out ("pls", "u", "vid"), a few
 * unambiguous emoji read as words (🎬 → cinematic), and typos of the parser's own words
 * fixed ("captiosn", "brigther", "remvoe"). Only for the keyword parsers: the local model
 * always sees what the creator typed.
 *
 * Typo fixing is deliberately narrow, a wrong fix being a wrong edit: a word is only
 * corrected to a parser word one edit away (two for long words), with the same first
 * letter, when the word is not itself a common English word (PROTECTED, checked against
 * a 10 000-word frequency list) and the closest parser word is unique.
 */

/** Words the keyword parsers act on that are long enough to correct safely. */
export const TYPO_VOCAB = [
  // Looks, light and pace.
  'brighter',
  'brighten',
  'bright',
  'lighter',
  'darker',
  'darken',
  'moodier',
  'cinematic',
  'filmic',
  'energetic',
  'energy',
  'punchy',
  'punchier',
  'dynamic',
  'exciting',
  'upbeat',
  'lively',
  'calmer',
  'relaxed',
  'relaxing',
  'peaceful',
  'mellow',
  'dreamy',
  'vintage',
  'retro',
  'nostalgic',
  'dramatic',
  'emotional',
  'romantic',
  'inspiring',
  // Music and captions.
  'music',
  'soundtrack',
  'captions',
  'caption',
  'subtitles',
  'subtitle',
  'bigger',
  'smaller',
  'larger',
  'readable',
  // Edit operations.
  'silences',
  'silence',
  'pauses',
  'fillers',
  'filler',
  'remove',
  'delete',
  'translate',
  'translation',
  'highlights',
  'beats',
  'rhythm',
  'speed',
  'faster',
  'slower',
  'shorter',
  'shorten',
  'longer',
  'lengthen',
  'tighter',
  'motion',
  'change',
  'switch',
  'replace',
  'different',
  'revert',
  'transcript',
  'background',
  // Clips.
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'first',
  'clips',
  'video',
  'videos',
  'photos',
  'pictures',
  'beginning',
  'opening',
] as const

/**
 * Real words within reach of a parser word: never "corrected" ("chance" is not a typo of
 * "change", "transition" not of "translation", "reverb" not of "revert"). Every hit among
 * the 10 000 most common English words, plus the everyday words among the hits of a
 * 370 000-word list (obscure ones such as "filer" stay correctable).
 */
export const TYPO_PROTECTED: ReadonlySet<string> = new Set(
  `
  bagger beads beaks beams beans bears beast beasts beets begger belts bents bests betas
  bigged biggen bight bleats blight boats brats brighton bugger caller calmed captious
  cation cations caution cautions chance changed changes charge chips claps clops crips
  danker darer darter deferent delate deleted deplete differed difference differently
  differer differers differing diffident dramatis dream dreams dreamt dreary dynamics
  eight eighths eights eighty emotions exiting falter fasten fatter feller fester fifths
  fifty filled fillet fillets filter filters filth firth forth foster fuller fullers
  highlight highlighted inquiring inspirit insuring lager larder large lighted lighten
  likely linger livery lodger logger loner longed lounger lovely mallow mellon moldier
  morion motions mutic openings parses passes photo photon photons picture pluses punch
  puncher readably related relating remote removed remover removes replaced repro retrod
  retry revent rever reverb revere revers reverts revest revet rewove romanic secondo
  seconds seventy shooter shouter shower silenced silencer silencers sitch sixths sixty
  slowed smeller snitch snorter sorter sower speeds speedy spend spewed spied staller
  steed stitch stower swatch switchy teeth tench tents thirds thirl tighten transaction
  transcribe transcripts transition translated translator transmute transudate transvase
  vantage vireo vireos
  `
    .trim()
    .split(/\s+/),
)

/** Damerau (optimal string alignment) distance, stopping early above `max`. */
export const editDistance = (a: string, b: string, max = 2): number => {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev2: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, prev2[j - 2]! + 1)
      cur.push(v)
      rowMin = Math.min(rowMin, v)
    }
    if (rowMin > max) return max + 1
    prev2 = prev
    prev = cur
  }
  return prev[b.length]!
}

const VOCAB_SET: ReadonlySet<string> = new Set(TYPO_VOCAB)

/** The parser word `word` is a typo of, or undefined (also for words that need no fix). */
export const typoFix = (word: string): string | undefined => {
  if (word.length < 5 || !/^[a-z]+$/.test(word) || VOCAB_SET.has(word) || TYPO_PROTECTED.has(word))
    return undefined
  let best: string | undefined
  let bestD = 3
  let tie = false
  for (const v of TYPO_VOCAB) {
    if (v[0] !== word[0]) continue
    // One edit for short words, two only when both are long.
    const max = v.length >= 9 && word.length >= 8 ? 2 : 1
    const d = editDistance(word, v, max)
    if (d > max) continue
    if (d < bestD) {
      best = v
      bestD = d
      tie = false
    } else if (d === bestD && best && v.slice(0, 5) !== best.slice(0, 5)) tie = true
  }
  return tie ? undefined : best
}

/** Texting shorthand, whole words only. */
const SHORTHAND: Readonly<Record<string, string>> = {
  u: 'you',
  ur: 'your',
  r: 'are',
  pls: 'please',
  plz: 'please',
  plss: 'please',
  plox: 'please',
  vid: 'video',
  vids: 'videos',
  gimme: 'give me',
  lemme: 'let me',
  cuz: 'because',
  coz: 'because',
  bc: 'because',
  abt: 'about',
  lil: 'little',
  abit: 'a bit',
  alot: 'a lot',
  ts: 'this',
  thx: 'thanks',
}

/** Emoji with one clear editing meaning; every other emoji is dropped. */
const EMOJI: ReadonlyArray<[RegExp, string]> = [
  [/[🎬🎥🎞📽]/gu, ' cinematic '],
  [/[📼📻📟]/gu, ' retro '],
  [/[🎵🎶]/gu, ' music '],
  [/[🔇]/gu, ' mute '],
  [/[⏪↩]/gu, ' undo '],
]

/** Every emoji (pictographs, flags, keycaps, joiners, skin tones, variation selectors). */
const ANY_EMOJI =
  /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}]|\u200d|\ufe0e|\ufe0f|\u20e3/gu

/** Whether `text` holds an emoji (they say nothing about the language of the request). */
export const stripEmoji = (text: string): string => text.replace(ANY_EMOJI, ' ')

/**
 * A request made readable for the keyword parsers (see the module comment). Spaces are
 * collapsed and the result trimmed; non-ASCII letters (other languages) are kept as typed.
 */
export const normalizeRequest = (text: string): string => {
  let q = text.toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”]/g, '"')
  for (const [re, word] of EMOJI) q = q.replace(re, word)
  q = stripEmoji(q)
  // Stretched words ("pleaseee", "sooo") down to two letters before the lookups.
  q = q.replace(/([a-z])\1{2,}/g, '$1$1')
  return q
    .split(/(\s+)/)
    .map((tok) => {
      const m = /^([^a-z0-9']*)([a-z']+)([^a-z0-9']*)$/.exec(tok)
      if (!m) return tok
      const word = m[2]!
      const fixed = SHORTHAND[word] ?? typoFix(word)
      return fixed ? `${m[1]}${fixed}${m[3]}` : tok
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}
