/**
 * Reads plain requests without the language model, clause by clause: "12 sec, start with the
 * beach one and text pink" is three things with one meaning each. A clause is only read when
 * ALL of its words are understood; anything else is handed back in `rest`, and the model
 * reads the whole message. What was read for certain still counts then: `reconcile` puts it
 * into the model's plan when a small model dropped it or got a number wrong.
 *
 * It answers in milliseconds, which on a laptop without a big graphics card is the
 * difference between "at once" and half a minute.
 */
import { colorOf, type EditStep } from './director.ts'
import { ASPECTS, type Aspect } from './ops/aspects.ts'
import { LOOK_IDS, type LookId } from './ops/style.ts'
import { editDistance, normalizeRequest, TYPO_PROTECTED } from './spelling.ts'
import { asksForCreative, overhaul, wantsAnother } from './asks.ts'
import { asksForHandmade } from './reel/paper.ts'

export interface PlainClip {
  /** File name, what it shows, what kind of place it is. */
  words: readonly string[]
  seconds: number
  type: 'image' | 'video'
}
/** The reel as the reader needs it. */
export interface PlainReel {
  seconds: number
  clips: readonly PlainClip[]
  texts: readonly string[]
  music: boolean
  /** Of the song, 1 = as recorded. */
  musicVolume?: number
  captions: boolean
  /** The clip the last message was about ("that one"), counted from 1. */
  it?: number
}

export interface PlainRead {
  steps: EditStep[]
  /** What the message says to leave as it is. */
  keeps: ReadonlySet<Aspect>
  /** Clauses that were not understood; none = the whole message was. */
  rest: string[]
  /** Looks the message says the reel has ("it's fun but…"): not asked for. */
  liked?: readonly LookId[]
}

/* ------------------------------------------------------------------ words */

const NUMBERS: Readonly<Record<string, string>> = {
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
  eleven: '11',
  twelve: '12',
  fifteen: '15',
  twenty: '20',
  thirty: '30',
}
const ORDINALS: Readonly<Record<string, number>> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  opening: 1,
  last: -1,
  final: -1,
}

/** Phone typing that the shared shorthand leaves alone, because it only holds here. */
const SHORT: Readonly<Record<string, string>> = {
  n: 'and',
  nd: 'and',
  '&': 'and',
  // Hindi typed in Latin letters, the words that ask for something here.
  aur: 'and',
  thoda: 'a bit',
  thodi: 'a bit',
  bada: 'bigger',
  bade: 'bigger',
  chota: 'smaller',
  chhota: 'smaller',
  tez: 'faster',
  gaana: 'song',
  gana: 'song',
  hatao: 'remove',
  hata: 'remove',
  karo: '',
  kardo: '',
  kar: '',
  yaar: '',
  bhai: '',
  teh: 'the',
  th: 'the',
  da: 'the',
  txt: 'text',
  txts: 'texts',
  cn: 'can',
  shud: 'should',
  shld: 'should',
  wanna: 'want to',
  loose: 'lose',
  lst: 'last',
  frst: 'first',
  dnt: "don't",
  dont: "don't",
  cant: "can't",
  wats: 'what is',
  gonna: 'going to',
  colours: 'colors',
  colour: 'color',
  pix: 'pics',
  subs: 'subtitles',
  bnw: 'blackwhite',
  'b&w': 'blackwhite',
  'b/w': 'blackwhite',
}

/** Words whose misspellings are safe to mend: long enough and unlike each other. */
const VOCAB = (
  'make the should seconds second photo photos picture pictures captions subtitles music song text ' +
  'black white yellow orange purple green transitions transition sticker stickers bigger smaller ' +
  'middle bottom start end first last without another different remove delete exactly everything ' +
  'brighter darker warmer cooler faster slower longer shorter summer dreamy cinematic vintage ' +
  'under below maximum handwritten volume louder quieter loud quiet'
).split(' ')
const KNOWN = new Set(VOCAB)

const mend = (word: string, names: ReadonlySet<string>): string => {
  if (Object.hasOwn(SHORT, word)) return SHORT[word]!
  if (word.length < 4 || KNOWN.has(word) || names.has(word) || !/^[a-z]+$/.test(word)) return word
  // Letters swapped or one missing, first letter right; words that could be two stay.
  const near = [...VOCAB, ...names].filter(
    (v) =>
      v.length > 3 &&
      v[0] === word[0] &&
      // A plural, a tense or another word of the same family is not a typo.
      !v.startsWith(word) &&
      !word.startsWith(v) &&
      editDistance(word, v, 1) <= 1,
  )
  return near.length === 1 && !REAL.has(word) && !TYPO_PROTECTED.has(word) ? near[0]! : word
}
/** Real words one letter from one above. */
const REAL = new Set(
  (
    'sing sang soon some same test next best rest most must sand send bend tend lend fist fast list ' +
    'lost past mast post cost host rust dust while whale where there these those then them than ' +
    'take male mare maker mike shot tart stare stars smart stand sticks tone tune photon summon ' +
    'simmer hummer color colors bright clock slack block back track blast write wrote white while quite ' +
    'other others over even ever ending ended muddle riddle tittle battle bottle button things thing ' +
    'theme them songs signs cute cuts mike bike lake sake wake fake cake bake'
  ).split(' '),
)

/* ------------------------------------------------------------------ clauses */

const QUOTE = /"([^"]{1,120})"|“([^”]{1,120})”|(?<![\p{L}\p{N}])'([^']{1,120})'(?![\p{L}\p{N}])/gu

/** Said around what is asked, meaning nothing for the edit. */
const FILL =
  /^(?:first(?= (?:make|delete|remove|cut|put|add|take|start)\b)|\d+ things:?|(?:can|could|would|will) (?:you|we|i)|please|hey|hi|yo|bro|bhai|so|ok|okay|now|just|also|and|then|but|maybe|actually|basically|really|kinda|kind of|like|i want(?: you)?(?: it)? to|i want(?: it)?|i'd like(?: you)?(?: to)?|i would like(?: to)?|i need(?: it)?|let's|let us|try to|try|go ahead and|if you can|for me|btw|oh|umm?|uhh?|hmm+|idk|i think|i feel like|it's a bit|lol|pls|thanks|thank you|first of all|\d\)) (?=\S)/
const FILL_END =
  / (?:please|pls|thanks|thank you|now|though|tho|for me|lol|ok|okay|if you can|if possible|too|as well|instead|bro|man|right|yeah|at all|on it|there)$/

const strip = (clause: string): string => {
  let c = clause.trim()
  for (;;) {
    const next = c.replace(FILL, '').replace(FILL_END, '').trim()
    if (next === c) return c
    c = next
  }
}

const EMPTY =
  /^(?:please|pls|thanks|thank you|ok|okay|hey|hi|hello|yo|bro|so|now|and|also|then|but|hmm+|umm?|lol|idk|instead|i|perfect|great|nice|cool|good|looks good|love it|can you|could you|that's it|thats it|nothing else|)$/

/* ------------------------------------------------------------------ which clips */

const CLIP_NOUN = /\b(?:photos?|pics?|pictures?|images?|clips?|videos?|shots?|ones?)\b/g
const SEC = String.raw`(\d+(?:\.\d+)?) ?(?:s|secs?|seconds?)`

const stemmed = (w: string) => w.replace(/(?:ies|es|s)$/, '')

/** The clips a phrase names ("the beach one", "photo 3", "the first two"), or undefined. */
export function clipsNamed(phrase: string, reel: PlainReel): number[] | undefined {
  const count = reel.clips.length
  if (
    /^(?:on |for )?(?:that|this) (?:one|photo|pic|picture|image|clip|video|shot)$/.test(
      phrase.trim(),
    )
  )
    return reel.it ? [reel.it] : undefined
  const p = phrase
    .replace(/^(?:of |on |for |to )/, '')
    .replace(/\b(?:the|that|this|my|a)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!p || !count) return undefined
  const ok = (n: number): number | undefined =>
    n < 0 ? (-n <= count ? count + n + 1 : undefined) : n >= 1 && n <= count ? n : undefined
  const range = (a: number, b: number) =>
    a >= 1 && b <= count && a <= b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : undefined
  let m = /^(first|last) (\d+)(?: (?:photos|pics|pictures|images|clips|videos|shots|ones))?$/.exec(
    p,
  )
  if (m) {
    const n = Number(m[2])
    return m[1] === 'first' ? range(1, n) : range(count - n + 1, count)
  }
  m =
    /^(?:photos?|pics?|pictures?|images?|clips?|videos?|shots?)? ?#?(\d+) ?(?:to|-) ?#?(\d+)$/.exec(
      p,
    )
  if (m) return range(Number(m[1]), Number(m[2]))
  m = /^(?:photo|pic|picture|image|clip|video|shot|number|#) ?#?(\d+)$/.exec(p)
  m ??= /^(\d+)(?:st|nd|rd|th)(?: (?:photo|pic|picture|image|clip|video|shot|one)s?)?$/.exec(p)
  if (m) {
    const n = ok(Number(m[1]))
    return n ? [n] : undefined
  }
  m =
    /^(?:(second|third) (?:to|from) last|(\w+))(?: (?:photo|pic|picture|image|clip|video|shot|one))?$/.exec(
      p,
    )
  if (m) {
    const n = m[1] ? ok(m[1] === 'second' ? -2 : -3) : ok(ORDINALS[m[2]!] ?? 0)
    if (n) return [n]
  }
  // By name or by what is on it: every word has to be about the same clip, and only one.
  const words = p
    .replace(CLIP_NOUN, ' ')
    .replace(/\b(?:with|of|where|from|in|at)\b/g, ' ')
    .split(' ')
    .filter(Boolean)
  if (!words.length || words.some((w) => w.length < 3)) return undefined
  const hits = reel.clips.flatMap((c, i) =>
    words.every((w) => c.words.some((x) => x === w || stemmed(x) === stemmed(w))) ? [i + 1] : [],
  )
  return hits.length === 1 ? hits : undefined
}

/**
 * Every clip a sentence could be naming, by place or by what is on it, however it is put:
 * for what must stay, one too many is the safe side.
 */
export function clipsMentioned(text: string, reel: PlainReel): number[] {
  const w = text
    .split(/[^\p{L}\p{N}']+/u)
    .filter(Boolean)
    .map((x) => (x === 'one' ? x : (NUMBERS[x] ?? x)))
  const hits = new Set<number>()
  for (let i = 0; i < w.length; i++) {
    for (let n = 1; n <= 5 && i + n <= w.length; n++)
      for (const c of clipsNamed(w.slice(i, i + n).join(' '), reel) ?? []) hits.add(c)
    if (w[i]!.length > 2)
      for (const [k, c] of reel.clips.entries())
        if (c.words.some((x) => stemmed(x) === stemmed(w[i]!))) hits.add(k + 1)
  }
  return [...hits].toSorted((a, b) => a - b)
}

const EVERY =
  /^(?:(?:each|every|all|all of|every single)(?: the| of the| my)?(?: photos?| pics?| pictures?| images?| clips?| shots?| ones?)?|everything|the photos|the pics|the pictures|the clips|them all|them|it|this|the whole thing|the reel|the video)$/

/* ------------------------------------------------------------------ words that name a thing */

/** Moods as people say them, and the look each is. Longest first where one holds another. */
const LOOK_WORDS: ReadonlyArray<readonly [RegExp, LookId]> = [
  [
    /\b(?:old )?home (?:video|movie)s?\b|\b(?:vintage|retro|nostalgic|nostalgia|vhs|camcorder|old school|analog|film camera|throwback)\b/g,
    'vintage',
  ],
  [
    /\b(?:summer|summery|summertime|summer time|beachy|sunny|tropical|vacation|holiday)\b/g,
    'summer',
  ],
  [/\b(?:dreamy|dreamlike|ethereal|soft|magical|fairytale|aesthetic)\b/g, 'dreamy'],
  [/\b(?:party|fun|crazy|playful|festive|birthday|bday)\b/g, 'party'],
  [/\b(?:sad|melancholic|melancholy|heartbreaking|emotional|heartbreak|gloomy)\b/g, 'sad'],
  [/\b(?:moody|mysterious|dark and moody|gritty|edgy)\b/g, 'moody'],
  [/\b(?:luxury|luxurious|expensive|classy|elegant|premium|high end|rich)\b/g, 'luxury'],
  [/\b(?:cozy|cosy|homey|wintery|winter|autumn|christmas|christmassy)\b/g, 'cozy'],
  [/\b(?:romantic|romance|lovey|wedding|valentines?)\b/g, 'romantic'],
  [/\b(?:cinematic|filmic|epic|like a (?:movie|film)|movie|film)\b/g, 'cinematic'],
  [/\b(?:calm|calmer|peaceful|relaxing|relaxed|chill|chilled|mellow|gentle)\b/g, 'calm'],
  [
    /\b(?:energetic|energy|hype|hyped|exciting|intense|dynamic|punchy|lively|upbeat)\b/g,
    'energetic',
  ],
]
const LOOK_GLUE = new Set(
  (
    'make made it this that the whole thing reel video look looks looking feel feels feeling like more super ' +
    'very really so extra a an bit little lot much some kind kinda sort of vibe vibes vibey mood style ' +
    'theme give go for with full on proper and all is its need needs too looked edit touch add way in'
  ).split(' '),
)
const LOOK_NOT =
  /\b(?:not|no|less|without|don't|never|isn't|stop|song|music|text|font|captions?|track)\b/

/** What a reel is not meant to be: said of it, a complaint that asks for more life. */
const DULL = /\b(?:boring|bland|dull|plain|flat)\b/
/** Words that ask, and words that only say how it is ("it's fun", "this feels romantic"). */
const ASKS = /\b(?:make|give|go|turn|want|add|more|edit|get|need|needs|do|should|with)\b/
const STATES = /\b(?:is|its|it's|looks|looked|feels|was|seems)\b|^(?:it|this|that) (?:look|feel)\b/

/**
 * The look a clause is about, when it says nothing else. "Too moody" is less of it; `said`
 * marks a clause that only tells how the reel is, which asks for nothing.
 */
const lookOf = (c: string): { look: LookId; amount: number; said?: true } | undefined => {
  if (LOOK_NOT.test(c)) return undefined
  const too = /\btoo\b/.test(c)
  if (DULL.test(c)) {
    // "Make it plain" is a wish for the opposite, and "plain" alone could be either.
    const complaint =
      !ASKS.test(c) && (too || STATES.test(c) || /\b(?:boring|bland|dull)\b/.test(c))
    const rest = c.replace(DULL, ' ')
    if (!complaint || rest.split(/[^a-z']+/).some((w) => w && !LOOK_GLUE.has(w))) return undefined
    return { look: 'energetic', amount: 1 }
  }
  let look: LookId | undefined
  let left = c
  for (const [re, id] of LOOK_WORDS) {
    const next = left.replace(re, ' ')
    if (next !== left) {
      if (look && look !== id) return undefined
      look = id
      left = next
    }
  }
  if (!look || left.split(/[^a-z']+/).some((w) => w && !LOOK_GLUE.has(w))) return undefined
  if (too) return { look, amount: /\bway too\b/.test(left) ? -2 : -1 }
  if (STATES.test(c) && !ASKS.test(c)) return { look, amount: 1, said: true }
  return {
    look,
    amount: /\b(?:super|very|really|lot|much|extra|full|way|proper)\b/.test(left) ? 2 : 1,
  }
}

const FONT_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:hand ?written|handwriting|hand ?writing|script|cursive|signature)\b/, 'handwritten'],
  [/\b(?:marker|brush|graffiti)\b/, 'marker'],
  [/\b(?:serif|elegant|classy|fancy|magazine|editorial|luxury)\b/, 'serif'],
  [/\b(?:comic|cartoon|bubbly|fun|playful|cute)\b/, 'comic'],
  [/\b(?:condensed|tall|narrow|poster)\b/, 'condensed'],
  [/\b(?:bold|bolder|thick|thicker|heavy|chunky|strong)\b/, 'bold'],
  [/\b(?:thin|clean|simple|modern|minimal|plain)\b/, 'clean'],
]
const fontOf = (c: string): string | undefined => FONT_WORDS.find(([re]) => re.test(c))?.[1]

const COLOR_WORD =
  /\b(?:white|black|red|orange|yellow|gold|golden|green|lime|teal|cyan|blue|navy|purple|violet|pink|magenta|brown|beige|cream|grey|gray|silver)\b/

const words = (list: string) => new Set(list.split(' '))
/** Every word of `c` is in one of `sets`. */
const only = (c: string, ...sets: ReadonlySet<string>[]): boolean =>
  c.split(/[^a-z0-9'%.§#]+/).every((w) => !w || sets.some((s) => s.has(w)))

const GLUE = words(
  "a an the this that it its it's is are be to of my me i on in at for some make put add use set give get want turn change have with bit little lot much more very too so please can you should all them",
)
const MUSIC_WORD = words('song songs music track soundtrack tune audio bgm')
const OTHER = words(
  'another other new different else swap switch change replace find pick try something next better one',
)
const MOODS: Readonly<Record<string, string>> = {
  happy: 'upbeat',
  upbeat: 'upbeat',
  fun: 'upbeat',
  energetic: 'energetic',
  hype: 'energetic',
  fast: 'energetic',
  chill: 'chill',
  calm: 'chill',
  relaxing: 'chill',
  emotional: 'emotional',
  sad: 'emotional',
  cinematic: 'cinematic',
  epic: 'cinematic',
  dark: 'dark',
  romantic: 'romantic',
  love: 'romantic',
  funny: 'funny',
  inspiring: 'inspiring',
  motivational: 'inspiring',
  lofi: 'lofi',
}
const MOOD_WORDS = new Set(Object.keys(MOODS))
/** What a song that is too much of one mood should be instead. */
const CALMER: Readonly<Record<string, string>> = {
  upbeat: 'chill',
  energetic: 'chill',
  chill: 'upbeat',
  emotional: 'upbeat',
  dark: 'upbeat',
}

const TEXT_NOUN = /\b(?:text|texts|title|titles|words|writing|heading|font)\b/

const ASPECT_WORDS: ReadonlyArray<readonly [RegExp, Aspect]> = [
  [/^(?:text|texts|title|titles|words|writing|font)$/, 'text'],
  [/^(?:colou?rs?|filters?|look|picture|grading|brightness)$/, 'colour'],
  [/^(?:song|music|track|audio|soundtrack)$/, 'song'],
  [/^(?:length|duration|timing|time|pace|speed)$/, 'length'],
  [/^(?:order|sequence)$/, 'order'],
  [/^(?:photos?|pics?|pictures?|clips?|images?|shots?)$/, 'clips'],
  [/^(?:transitions?|fades?|cuts?)$/, 'transitions'],
  [/^(?:zooms?|zooming|movement|motion|moves|animations?)$/, 'movement'],
  [/^(?:captions?|subtitles?)$/, 'captions'],
]
const aspectOf = (w: string): Aspect | undefined =>
  ASPECT_WORDS.find(([re]) => re.test(w.trim()))?.[1]
const ASPECT = String.raw`([a-z]+)(?: (?:change|changes|part|thing|bit|edit))?`

/* ------------------------------------------------------------------ one clause */

interface State {
  reel: PlainReel
  quotes: string[]
  /** The message as typed. */
  typed: string
  /** The clause right before was not understood, so a bare "4 seconds" may be about it. */
  broken?: boolean
  /** A clause before was not understood: one that only goes on may be about that. */
  unread?: boolean
  steps: EditStep[]
  keeps: Set<Aspect>
  liked: LookId[]
  /** Clips put at the front and at the back so far, in the order they were said. */
  front: number[]
  back: number[]
  /** What the clause before was about, for one that only goes on ("…and the city one"). */
  last?: 'front' | 'back' | 'remove' | 'text' | 'each' | 'write' | 'cut' | 'song'
}

const round = (n: number) => Math.round(n * 100) / 100

const PLACE_END = /^(?:the )?(?:very )?(start|beginning|front|end|back)$/

/** Reads one clause into `s`; false when a word of it is not understood. */
const readClause = (c: string, s: State): boolean => {
  const { reel } = s
  const named = (t: string) => clipsNamed(t, reel)
  const add = (step: EditStep): true => {
    if (!s.steps.some((x) => JSON.stringify(x) === JSON.stringify(step))) s.steps.push(step)
    return true
  }
  const said = s.last
  delete s.last

  /* What stays */
  let m =
    /^(?:it's|its|it is|this is|that's) (?:for|from) (?:my|our|a|an|the|his|her) .{2,60}$/.exec(c)
  if (m) {
    // The story behind it: what they want done about it is said in other words.
    return true
  }
  const pair =
    /^(?:keep|leave|don't (?:touch|change)|without changing) (?:the |my )?([a-z]+) (?:or|nor|\/) (?:the |my )?([a-z]+)$/.exec(
      c,
    )
  const two = pair && [aspectOf(pair[1]!), aspectOf(pair[2]!)]
  if (two?.[0] && two[1]) {
    s.keeps.add(two[0]).add(two[1])
    return true
  }
  // What is said of the others only tells what was meant for the ones before.
  if (
    /^(?:the )?(?:others?|other ones|rest)(?: (?:can|should|must))? (?:stays?|remains?|keeps?)(?: (?:in|the|as|how|like|same|is|it|they|are|was|were|color|there|exactly|way|normal|alone))*$|^(?:keep|leave) the (?:others|other ones|rest)(?: (?:alone|exactly|as|how|like|it|they|is|are|the|same|way))*$/.test(
      c,
    )
  )
    return true
  m =
    /^(?:keep|leave|don't (?:touch|change|lose|remove|delete|cut|mess with|edit|swap)|do not (?:touch|change|lose|remove|delete|cut)|without (?:changing|losing|touching|cutting)) (?:the |my |any |all |every |same |any of the |all the |the same |this )*([a-z]+)(?: (?:the same|same|as it is|as is|like that|alone|like this|how it is|unchanged|in|in there))?$/.exec(
      c,
    )
  if (m) {
    const a = aspectOf(m[1]!)
    if (a) {
      s.keeps.add(a)
      return true
    }
    if (/^(?:rest|else|anything|anything else|everything)$/.test(m[1]!)) return true
  }
  if (
    /^(?:all|every)(?: the)? (?:photos?|pics?|pictures?|images?|clips?) (?:have to |has to |must |should )?(?:stay|fit|stay in|in|be in)(?: there)?$|^use (?:all|every)(?: the| of the)? (?:photos?|pics?|pictures?|clips?|images?)$/.test(
      c,
    )
  ) {
    s.keeps.add('clips')
    return true
  }

  /* One side taken back */
  m = new RegExp(
    `^(?:undo|take back|revert|reverse|cancel) (?:just |only )?(?:the |my |that )?${ASPECT}(?: only| back)?$`,
  ).exec(c)
  m ??= new RegExp(
    `^(?:(?:bring|put|give|get|want|have|use)(?: me)? )?(?:back )?(?:the |my )(?:old |original |first |previous |earlier |last )?${ASPECT} (?:back|again)(?: again)?$`,
  ).exec(c)
  m ??= new RegExp(
    `^(?:(?:bring|put|give|get|want|have|use|go)(?: me)? )?back(?: to)? (?:the |my )(?:old |original |first |previous |earlier )?${ASPECT}$`,
  ).exec(c)
  m ??= new RegExp(
    `^(?:(?:bring|put|give|get|want|have|use)(?: me)? )(?:the |my )(?:old|original|first|previous|earlier) ${ASPECT}$`,
  ).exec(c)
  const back = m && aspectOf(m[1]!)
  if (back)
    return add({
      do: 'restore',
      text: back,
      ...(/\b(?:first|original)\b/.test(c) ? { value: 1 } : {}),
    })

  /* How long */
  const reelIt = String.raw`(?:(?:make|cut|get|keep|edit|trim|stretch|fit|bring|shorten|extend|have)? ?(?:it|this|that|the reel|the video|the whole thing|everything|the clip|what is left|whats left|what's left|be)? ?(?:down |up |all )?(?:should be |to be |be )?(?:to|at|in|within|into)? ?)`
  m = new RegExp(
    `^${reelIt}(?:exactly |about |around |like |only |just |a total of |total )*${SEC}(?: (?:long|total|in total|overall|exactly|reel|flat|sharp|video|total length))*$`,
  ).exec(c)
  if (
    m &&
    s.broken &&
    !/^(?:make|cut|get|keep|edit|trim|stretch|fit|total)\b|total|overall/.test(c)
  )
    return false
  if (m && Number(m[1]) >= 1 && said !== 'each')
    return add({ do: 'length', value: Number(m[1]), text: 'exact' })
  m = new RegExp(
    `^${reelIt}(?:under|below|less than|max|maximum|max of|at most|no longer than|no more than|not more than|not be more than|not longer than|shorter than|can't be more than|can't be longer than|shouldn't be longer than) (?:like |about )?${SEC}(?: (?:long|total|in total|max))?$`,
  ).exec(c)
  m ??= new RegExp(`^${reelIt}${SEC} (?:max|maximum|tops|or less|at most)$`).exec(c)
  if (m && Number(m[1]) >= 1) return add({ do: 'length', value: Number(m[1]), text: 'under' })
  m = /^(?:keep|leave|make) it (?:at|to) (\d+(?:\.\d+)?)$/.exec(c)
  if (m && Number(m[1]) >= 3 && Number(m[1]) <= 180)
    return add({ do: 'length', value: Number(m[1]), text: 'exact' })
  m = new RegExp(
    `^(?:make it |add )?${SEC} (longer|more|shorter|less)$|^add ${SEC}(?: more)?$`,
  ).exec(c)
  if (m) {
    const n = Number(m[1] ?? m[3])
    const to = reel.seconds + (/shorter|less/.test(m[2] ?? '') ? -n : n)
    return to >= 1 && add({ do: 'length', value: round(to), text: 'exact' })
  }

  /* How long a clip stays */
  const everyone = String.raw`(?:each|every|all)(?: of)?(?: the)?(?: photos?| pics?| pictures?| images?| clips?| shots?| ones?)?`
  m = new RegExp(
    `^(?:make |show |keep |give |have )?${everyone}(?: (?:for|to|be|is|gets?|stays?|on screen))* (?:exactly )?${SEC}(?: long)?$`,
  ).exec(c)
  m ??= new RegExp(
    `^(?:make |show |keep |give |have )?(?:it |them )?(?:exactly )?${SEC} (?:for )?(?:each|per)(?: photos?| pics?| pictures?| images?| clips?| shots?)?$`,
  ).exec(c)
  m ??= new RegExp(
    `^(?:make )?(?:what is left|whats left|what's left|the rest|the others)(?: (?:should|can|to|run|last|be|get|for))* ${SEC} each$`,
  ).exec(c)
  if (m) {
    s.last = 'each'
    return add({ do: 'clip_length', value: Number(m[1]) })
  }
  m = new RegExp(
    `^(?:except|only|besides|apart from)(?: for)? (.+?)(?: (?:give (?:it|that(?: one)?)|gets?|for|to|should be|is|make (?:it|that(?: one)?)))* ${SEC}?$`,
  ).exec(c)
  if (!m && said === 'each')
    m =
      /^(?:except(?: for)?|only|besides|apart from)?(?: for)? ?(.+?)(?: (?:give (?:it|that(?: one)?)|gets?|for|to|should be|is|make (?:it|that(?: one)?)|only))* (\d+(?:\.\d+)?)$/.exec(
        c,
      )
  if (m && said === 'each') {
    const who = named(m[1]!)
    if (who && m[2]) {
      s.last = 'each'
      return add({ do: 'clip_length', clips: who, value: Number(m[2]) })
    }
  }
  m = new RegExp(
    `^(?:make|keep|show|hold|give|let|have) (.+?)(?: (?:to )?(?:stay|last|be|for|to|at|on screen|on|longer|like|about|exactly))* ${SEC}(?: long)?$`,
  ).exec(c)
  if (m) {
    const who = named(m[1]!)
    if (who) return add({ do: 'clip_length', clips: who, value: Number(m[2]) })
  }

  m = new RegExp(
    `^(?:make )?(.+?)(?: (?:quick|quickly|short|fast|long|only|just|like|for|at|about|should|be))+ ${SEC}$`,
  ).exec(c)
  if (m) {
    const who = named(m[1]!)
    if (who) return add({ do: 'clip_length', clips: who, value: Number(m[2]) })
  }
  m = /^(?:make |keep |show )?(.+?) (?:(?:a )?(?:bit|little|lot|much) )?(longer|shorter)$/.exec(c)
  if (m) {
    const who = named(m[1]!)
    const now = who?.length === 1 ? reel.clips[who[0]! - 1] : undefined
    if (now)
      return add({
        do: 'clip_length',
        clips: who!,
        value: round(now.seconds * (m[2] === 'longer' ? 1.5 : 0.65)),
      })
  }

  /* Which clips, and where */
  const out = String.raw`(?:remove|delete|take out|take off|drop|lose|get rid of|cut out|kick out|skip|ditch|throw out)`
  m = new RegExp(`^${out} (.+)$`).exec(c)
  m ??= /^(?:take|cut|leave|kick|throw) (.+) out$/.exec(c)
  if (m || said === 'remove') {
    const who = named(m ? m[1]! : c)
    if (who) {
      const before = said === 'remove' ? s.steps.findLast((x) => x.do === 'remove') : undefined
      s.last = 'remove'
      if (before) {
        before.clips = [...(before.clips ?? []), ...who]
        return true
      }
      return add({ do: 'remove', clips: who })
    }
  }
  m =
    /^(?:start|begin|open|starts|starting|opening)(?: it| this| the reel)? (?:with|on|from) (.+)$/.exec(
      c,
    )
  m ??=
    /^(?:put |have |show |make |want )?(.+?) (?:first|at the (?:very )?(?:start|beginning|front)|(?:to|in) the (?:start|beginning|front)|as the first(?: one)?|comes first|goes first|should be first)$/.exec(
      c,
    )
  m ??=
    /^(?:the )?first (?:photo|pic|picture|image|clip|one|shot) (?:should be|is|has to be|must be) (.+)$/.exec(
      c,
    )
  if (m) {
    const who = named(m[1]!)
    if (who && who.length === 1) {
      s.front.push(...who)
      s.last = 'front'
      return true
    }
  }
  m = /^(?:end|finish|close|ends|ending|finishing)(?: it| this| the reel)? (?:with|on) (.+)$/.exec(
    c,
  )
  m ??=
    /^(?:put |have |show |make |want |move )?(.+?) (?:last|at the (?:very )?end|to the (?:very )?end|as the last(?: one)?|comes last|goes last|should be last)$/.exec(
      c,
    )
  m ??=
    /^(?:the )?last (?:photo|pic|picture|image|clip|one|shot) (?:should be|is|has to be|must be) (.+)$/.exec(
      c,
    )
  if (m) {
    const who = named(m[1]!)
    if (who && who.length === 1) {
      s.back.push(...who)
      s.last = 'back'
      return true
    }
  }
  if (said === 'front') {
    const who = named(c)
    if (who && who.length === 1) {
      s.front.push(...who)
      s.last = 'front'
      return true
    }
  }
  m = /^(?:swap|switch) (.+?) (?:and|with|for) (.+)$/.exec(c)
  if (m) {
    const [a, b] = [named(m[1]!), named(m[2]!)]
    if (a?.length === 1 && b?.length === 1) return add({ do: 'swap', clips: [a[0]!, b[0]!] })
  }
  m = /^(?:put|move) (.+?) (?:to|at|in|into) (?:position |spot |place |number )(\d+)$/.exec(c)
  if (m) {
    const who = named(m[1]!)
    if (who) return add({ do: 'move', clips: who, value: Number(m[2]) })
  }

  /* Words on the picture */
  const put = String.raw`(?:put|write|add|say|type|show|have|make)`
  const target = (t: string): Partial<EditStep> | undefined => {
    const w = t.trim()
    if (!w) return {}
    const end = PLACE_END.exec(w)
    if (end) return { clips: [/start|begin|front/.test(end[1]!) ? 1 : -1] }
    const spot = /^(?:the )?(top|middle|bottom|center|centre)(?: of (.+))?$/.exec(w)
    if (spot) {
      const who = spot[2] ? named(spot[2]) : undefined
      if (spot[2] === 'it' && (s.broken || s.steps.some((x) => x.clips?.length))) return undefined
      if (spot[2] && !who && !/^(?:it|the screen|the reel|the video)$/.test(spot[2]))
        return undefined
      return {
        place: /cent/.test(spot[1]!) ? 'middle' : (spot[1] as 'top'),
        ...(who ? { clips: who } : {}),
      }
    }
    const who = named(w)
    return who ? { clips: who } : undefined
  }
  // "The title" is the opening text; "the text" is whatever is written.
  const title = (t: string): { match?: string } =>
    reel.texts.length > 1 && /\b(?:title|heading|hook)\b/.test(t) ? { match: reel.texts[0]! } : {}
  const quoteText = (i: string | undefined) => s.quotes[Number(i)] ?? ''
  m = new RegExp(
    `^${put}?(?: ?(?:the |a |some )?(?:text|title|words?|caption|line)(?: saying| that says| which says)?)? ?§(\\d+)(?: (?:on|at|over|in|to|for) (.+))?$`,
  ).exec(c)
  if (
    m &&
    (/^(?:put|write|add|say|type|show|have)|text|title|caption/.test(c) || said === 'write')
  ) {
    const to = target(m[2] ?? '')
    if (to) {
      s.last = 'write'
      return add({ do: 'add_text', text: quoteText(m[1]), clips: [1], ...to })
    }
  }
  m = new RegExp(
    `^(?:on|at|over|for) (.+?)(?: ${put})?(?: (?:the |a )?(?:text|title|words?))? §(\\d+)$`,
  ).exec(c)
  if (m && (new RegExp(put).test(c) || said === 'write')) {
    const to = target(m[1]!)
    if (to) {
      s.last = 'write'
      return add({ do: 'add_text', text: quoteText(m[2]), clips: [1], ...to })
    }
  }
  // Words typed without quotes, when it is clear where they end.
  m =
    /^(?:write|add (?:the |a )?(?:text|title)(?: saying)?) (.{2,60}?)(?: instead)?(?: (?:on|at|over) (?:the )?(.+))?$/.exec(
      c,
    )
  if (
    m &&
    !/^(?:it|this|that|them|me|an?|the|about|what|how|over)\b|§|\b(?:something|anything|text|title|caption|captions|words|my|some)\b/.test(
      m[1]!,
    )
  ) {
    const from = s.typed.toLowerCase().indexOf(m[1]!)
    const to = target(m[2] ?? '')
    if (from >= 0 && to) {
      s.last = 'write'
      const text = s.typed.slice(from, from + m[1]!.length)
      return add({ do: 'add_text', text, clips: [1], ...to })
    }
  }
  m =
    /^(?:change|edit|replace|make)(?: the)? (?:text|title|words|writing)(?: on (?:it|the reel|there))?(?: to(?: say)?| with| say) §(\d+)$/.exec(
      c,
    )
  if (m && reel.texts.length === 1)
    return add({ do: 'edit_text', match: reel.texts[0]!, text: quoteText(m[1]) })
  if (
    /^(?:remove|delete|no|lose|get rid of|take off|take out|without|drop|take)(?: all| any)?(?: the| of the)? (?:text|texts|words|writing|titles?)(?: off| out| away| on it)?$/.test(
      c,
    )
  )
    return add({ do: 'remove_text', ...title(c) })
  // "Text pink and lower down", "a handwritten font", and what follows ("…and bigger").
  const TOO_SIZE = /\btoo (?:small|tiny|little|big|large|huge)\b/
  if (
    (TEXT_NOUN.test(c) || said === 'text') &&
    // "The text is too bold" says what is wrong with it, not what to do.
    (!/\btoo\b/.test(c) || TOO_SIZE.test(c)) &&
    !/§|\b(?:no|remove|delete|captions?|subtitles?)\b/.test(c)
  ) {
    const style: EditStep = { do: 'style_text', ...title(c) }
    const bare = Object.keys(style).length
    const color = colorOf(COLOR_WORD.exec(c)?.[0])
    if (color) style.color = color
    if (/\bbigger\b|\blarger\b|\bbig\b|\bhuge\b|\btoo (?:small|tiny|little)\b/.test(c))
      style.value = 135
    if (/\bsmaller\b|\btiny\b(?<!too tiny)|\btoo (?:big|large|huge)\b/.test(c)) style.value = 72
    const spot = /\b(top|middle|center|centre|bottom)\b/.exec(c)?.[1]
    if (spot) style.place = /cent/.test(spot) ? 'middle' : (spot as 'top')
    else if (/\blower\b|\bdown\b/.test(c)) style.place = 'bottom'
    else if (/\bhigher\b|\bup\b/.test(c)) style.place = 'top'
    const font = fontOf(c)
    if (font) style.font = font
    const seen = c
      .replace(new RegExp(COLOR_WORD, 'g'), ' ')
      .replace(
        /\b(?:bigger|larger|big|huge|smaller|tiny|small|large|top|middle|cent(?:er|re)|bottom|lower|down|higher|up|part|side|screen|something|like|looking|kind|style|type|text|texts|title|titles|words|writing|heading|font|fonts|and|move|color|bright|light|dark)\b/g,
        ' ',
      )
      .replace(font ? FONT_WORDS.find(([, f]) => f === font)![0] : /$^/, ' ')
    if (Object.keys(style).length > bare && only(seen, GLUE)) {
      s.last = 'text'
      const same = said === 'text' ? s.steps.findLast((x) => x.do === 'style_text') : undefined
      if (same) Object.assign(same, style)
      else return add(style)
      return true
    }
  }

  /* Sound */
  // "I don't like this song, give me another one"; "the music is too loud, half the volume".
  if (said === 'song') {
    if (/^(?:(?:give|get|find) me |try |use )?(?:another|a different|a new)(?: one)?$/.test(c))
      return true
    const level = s.steps.findLast((x) => x.do === 'music_volume')
    if (level && /^(?:make it |to )?half (?:the volume|as loud)$/.test(c)) {
      level.value = Math.round((reel.musicVolume ?? 1) * 50)
      return true
    }
  }
  // Photos make no sound: "louder", "no sound" can only be the song.
  if (reel.music && !reel.clips.some((x) => x.type === 'video')) {
    if (
      /^(?:no|remove(?: the| all)?|without|mute(?: the)?|turn off(?: the)?) (?:sound|audio)$|^mute(?: it| this| the reel| everything)?$/.test(
        c,
      )
    )
      return add({ do: 'music_remove' })
    if (/^(?:(?:make it|it's|a bit|a little|much|way|too) )*(?:louder|quieter|loud|quiet)$/.test(c))
      c = `music ${c}`
  }
  if (
    /\b(?:song|songs|music|track|soundtrack|tune|bgm)\b/.test(c) ||
    (said === undefined &&
      /^(?:another|a different|try another|give me another)(?: one)?$/.test(c) &&
      reel.music &&
      s.steps.length === 0)
  ) {
    if (
      /^(?:no|remove|delete|without|mute|turn off|take off|lose|drop|get rid of)(?: the| any)? (?:song|music|track|soundtrack|audio|bgm)$|^(?:turn|switch|take) the (?:song|music|track|soundtrack|audio) off$/.test(
        c,
      )
    )
      return add({ do: 'music_remove' })
    if (/^don't like (?:the|this|that) (?:song|music|track)$/.test(c)) {
      s.last = 'song'
      return add({ do: 'music' })
    }
    const vol = Math.round((reel.musicVolume ?? 1) * 100)
    const pct = /\b(\d+) ?(?:%|percent)/.exec(c)
    const LEVEL = words(
      'louder quieter softer loud quiet lower down up volume half halve reduce raise increase turn percent % background',
    )
    if (pct && only(c.replace(pct[0], ' '), GLUE, MUSIC_WORD, LEVEL))
      return add({ do: 'music_volume', value: Number(pct[1]) })
    if (
      /\b(?:louder|quieter|softer|loud|quiet|down|up|half|halve|lower|reduce|raise|increase)\b/.test(
        c,
      ) &&
      only(c, GLUE, MUSIC_WORD, LEVEL)
    ) {
      s.last = 'song'
      const down = /\b(?:quieter|softer|down|lower|reduce|too loud|half|halve)\b/.test(c)
      const little = /\b(?:bit|little|slightly)\b/.test(c)
      const f = /\bhalf\b|\bhalve\b/.test(c)
        ? 0.5
        : down
          ? little
            ? 0.75
            : 0.55
          : little
            ? 1.25
            : 1.5
      return add({ do: 'music_volume', value: Math.min(200, Math.round(vol * f)) })
    }
    const mood = c.split(' ').find((w) => MOOD_WORDS.has(w))
    const instead = mood && /\btoo\b/.test(c) ? CALMER[MOODS[mood]!] : undefined
    if (
      instead &&
      !/\b(?:don't|not|keep)\b/.test(c) &&
      only(c, GLUE, MUSIC_WORD, MOOD_WORDS, words('way feels sounds'))
    )
      return add({ do: 'music', text: instead })
    if (
      !/\b(?:don't|not|same|same one|keep|too)\b/.test(c) &&
      // "The song is happy" tells; "a happy song" asks.
      !(mood && STATES.test(c) && !ASKS.test(c)) &&
      only(c, GLUE, MUSIC_WORD, OTHER, MOOD_WORDS) &&
      (mood ||
        c.split(' ').some((w) => OTHER.has(w) && w !== 'one') ||
        /^(?:add|put)(?: some| a)? (?:music|song)$/.test(c))
    )
      return add({ do: 'music', ...(mood ? { text: MOODS[mood]! } : {}) })
    if (
      /^(?:the )?(?:song|music)(?: should| to)? fades? out(?: (?:at|towards) the end)?$|^fade(?: out)? the (?:song|music)(?: out)?(?: at the end)?$/.test(
        c,
      )
    )
      return add({ do: 'music_fade', value: 1.5 })
    m =
      /^(?:the )?(?:song|music)(?: should| to)? (?:start|begin|starts)(?: at| from| with)? (?:the )?(.+)$|^start the (?:song|music) (?:at|from|with) (?:the )?(.+)$/.exec(
        c,
      )
    const where = m && (m[1] ?? m[2])
    if (where && /^(?:beginning|start|very beginning|intro)$/.test(where))
      return add({ do: 'music_start', text: 'beginning' })
    if (where && /^(?:chorus|drop|good part|best part|hook)$/.test(where))
      return add({ do: 'music_start', text: 'chorus' })
  }
  if (
    /^(?:start|begin)s? (?:from|at) the (?:chorus|drop|good part|best part|hook)$/.test(c) &&
    reel.music
  )
    return add({ do: 'music_start', text: 'chorus' })
  if (/\b(?:my |the )?voice\b/.test(c) && reel.clips.some((x) => x.type === 'video')) {
    if (/\b(?:louder|up)\b/.test(c) && only(c, GLUE, words('voice louder up volume')))
      return add({ do: 'clip_volume', value: /\bbit|little\b/.test(c) ? 140 : 180 })
  }

  /* Speech */
  const CAPS = words('captions caption subtitles subtitle auto on')
  if (/\b(?:captions?|subtitles?)\b/.test(c) && !/\b(?:no|remove|off|without|don't)\b/.test(c)) {
    const color = COLOR_WORD.exec(c)?.[0]
    const place = /\b(top|middle|bottom)\b/.exec(c)?.[1]
    const tooBig = /\btoo (?:big|large|huge)\b/.test(c)
    const tooSmall = /\btoo (?:small|tiny|little)\b/.test(c)
    const big = tooSmall || (!tooBig && /\b(?:big|bigger|large|larger|huge)\b/.test(c))
    const small = tooBig || (!tooSmall && /\b(?:small|smaller)\b/.test(c))
    if (
      (!/\btoo\b/.test(c) || tooBig || tooSmall) &&
      only(
        c.replace(new RegExp(COLOR_WORD, 'g'), ' '),
        GLUE,
        CAPS,
        words('top middle bottom big bigger large larger huge small smaller tiny'),
      )
    )
      return add({
        do: reel.captions ? 'style_captions' : 'captions',
        ...(color ? { color } : {}),
        ...(big ? { value: 130 } : small ? { value: 75 } : {}),
        ...(place ? { place: place as 'top' } : {}),
      })
  }
  const CUT = words('cut remove delete take out get rid of off lose trim')
  if (
    /\b(?:pauses?|silences?|gaps?|silent|dead air)\b/.test(c) &&
    [...CUT].some((w) => c.split(' ').includes(w)) &&
    only(
      c,
      GLUE,
      CUT,
      words(
        'pauses pause silences silence gaps gap silent dead air bits bit parts part boring awkward long quiet moments between',
      ),
    )
  ) {
    s.last = 'cut'
    return add({ do: 'silences', text: 'natural' })
  }
  if (
    /\b(?:ums?|uhs?|umms?|filler)\b/.test(c) &&
    (said === 'cut' || [...CUT].some((w) => c.split(' ').includes(w))) &&
    only(c, GLUE, CUT, words('um ums uh uhs umm umms filler fillers words'))
  )
    return add({ do: 'fillers' })

  /* Picture */
  const on = (t: string | undefined): { clips?: number[] } | undefined => {
    const w = (t ?? '').replace(/^(?:on|to|in|of) /, '').trim()
    if (!w || EVERY.test(w)) return {}
    const who = named(w)
    return who && { clips: who }
  }
  m =
    /^(?:make|turn)? ?(.*?) ?(?:only )?(?:in )?(?:to )?(?:into )?blackwhite(?: only)?(?: (?:on |for )?(.+?))?$/.exec(
      c,
    )
  if (m && !/\b(?:not|no|less|text|title|captions?)\b/.test(c)) {
    const who = on((m[1] || m[2] || '').replace(/^only /, ''))
    if (who) return add({ do: 'black_white', ...who })
  }
  m =
    /^(?:make |turn )?(.*?) ?(?:(?:a |much |way )?(bit|little|lot|slightly|much|way|more)? ?)(brighter|darker|warmer|cooler|colder|sharper)(?: colors?| look| picture| tones?)?$/.exec(
      c,
    )
  if (m) {
    const who = on(m[1]!.replace(/ ?\ba$/, ''))
    const v = /bit|little|slightly/.test(m[2] ?? '')
      ? 15
      : /lot|much|way/.test(m[2] ?? '')
        ? 40
        : 25
    const [text, sign] = {
      brighter: ['brightness', 1],
      darker: ['brightness', -1],
      warmer: ['warmth', 1],
      cooler: ['warmth', -1],
      colder: ['warmth', -1],
      sharper: ['sharpness', 1],
    }[m[3]!] as [string, number]
    if (who) return add({ do: 'adjust', text, value: v * sign, ...who })
  }
  m = /^(?:zoom|crop)(?: in)?(?: closer| tighter| more)? ?(?:on|to|into|in on)? (.+)$/.exec(c)
  if (m && !/\bout\b|\bno\b/.test(c)) {
    const who = named(m[1]!)
    if (who) return add({ do: 'crop', clips: who, value: 135 })
  }
  m = /^(?:flip|mirror) (.+)$/.exec(c)
  if (m) {
    const who = named(m[1]!)
    if (who) return add({ do: 'flip', clips: who })
  }
  if (
    /^(?:no|remove|without|take off|lose|don't like|i don't like|get rid of)(?: any| all)?(?: the)? transitions$|^(?:just |only |use )?(?:hard|clean|straight|simple) cuts(?: only| everywhere)?$/.test(
      c,
    )
  )
    return add({ do: 'transition', text: 'none' })
  if (
    /^(?:stop|no|remove|without)(?: the| any| all)?(?: photos?| pics?| pictures?)?(?: from)? ?(?:zoom|zooms|zooming|movement|moving|motion)(?: and (?:zooming|moving))?$/.test(
      c,
    )
  )
    return add({ do: 'zoom', text: 'none' })
  if (
    /^(?:make|have) (?:the |all the )?(?:photos|pics|pictures|images|clips) (?:move|moving)(?: more| around)*$|^(?:add )?more (?:movement|motion)(?: (?:on|to|in) the (?:photos|pics|pictures))?$/.test(
      c,
    )
  )
    return add({ do: 'zoom', text: 'mix' })
  m =
    /^(?:add|put|stick|slap) (?:a |an |some |the )?([a-z0-9 ]+?) ?(?:stickers?|emojis?)(?: (?:on|to|over|in|at) (.+))?$/.exec(
      c,
    )
  if (m) {
    const to = target(m[2] ?? '')
    if (to) return add({ do: 'sticker', text: m[1]!, ...to })
  }

  /* The whole edit */
  if (asksForHandmade(c) || asksForCreative(c)) return add({ do: 'auto_edit' })
  m =
    /^(?:make|create|build|do|turn|edit|cut|get)(?: me| us)?(?: (?:these|this|them|all of (?:these|it|them)))?(?: into)?(?: an?| the)? ?(.*?) ?(?:reel|edit|montage|tiktok|short)(?: (?:from|out of|of|with|using) (?:all )?(?:of )?(?:these|this|them|it|those|(?:the|my|these) (?:photos|pics|pictures|clips|videos)))?$/.exec(
      c,
    )
  if (m && (/\b(?:from|out of|of|with|using|into)\b/.test(c) || !m[1])) {
    const kind = m[1]!.trim()
    const mood = kind ? lookOf(kind) : undefined
    if (!kind || mood || /^(?:nice|cool|good|great|quick|short|new)$/.test(kind)) {
      add({ do: 'auto_edit' })
      return !mood || add({ do: 'look', text: mood.look, value: mood.amount })
    }
  }

  /* Mood */
  // A song by name: another one, and `outOfReach` says why.
  if (NAMED_SONG.test(c)) return add({ do: 'music' })
  const look = lookOf(c)
  if (look?.said) {
    s.liked.push(look.look)
    return true
  }
  const has = s.steps.find((x) => x.do === 'look')
  if (look && has) return has.text === look.look
  if (look) return add({ do: 'look', text: look.look, value: look.amount })

  /* Pace, last: "faster" alone is the whole reel, unless a clip was just talked about */
  if (s.unread || s.steps.some((x) => x.clips?.length && x.do !== 'add_text')) return false
  if (s.steps.some((x) => x.do === 'length') || s.keeps.has('length')) return false
  m =
    /^(?:make |do )?(?:it |this |the reel |the video |everything )?(?:go |be )?(?:(a (?:little )?bit|a little|slightly|much|way|a lot|little bit|bit) )?(faster|slower|quicker|snappier|shorter|longer|fast|slow|speed it up|slow it down)(?: (?:a bit|please|down|up))?$/.exec(
      c,
    )
  if (m) {
    const f = m[1]
      ? /bit|little|slight/.test(m[1])
        ? 0.88
        : 0.65
      : /\ba bit\b/.test(c)
        ? 0.88
        : 0.76
    const slow = /slow|longer/.test(m[2]!)
    // "Sad and slow": the look is slower already.
    const calm = s.steps.find((x) => x.do === 'look')
    if (
      calm &&
      slow &&
      /^(?:sad|calm|dreamy|cinematic|romantic|luxury|cozy|moody)$/.test(calm.text ?? '')
    )
      return true
    return add({
      do: 'length',
      value: round(slow ? reel.seconds / f : reel.seconds * f),
      text: 'exact',
    })
  }
  return false
}

/* ------------------------------------------------------------------ the message */

const SPLIT =
  /[,;!?\n]+|\.(?!\d)|\s\d\)\s|^\d\)\s|\s(?:and then|and also|and|then|but|also|plus|while|with(?= (?:a|some|no)\b))\s|\s(?=(?:except|besides|apart from|don't|do not)\b)|\sjust\s(?=(?:make|give|add|put|remove|cut|change)\b)/

/** A question or a story is for the model, however many words of it are known. */
const ASKING = /^(?:what|why|how|when|where|who|which|is|are|does|do|did|should|will|was)\b|\?\s*$/

/** "… except the first clip", "… but not the last one": the wish before it is not for all. */
const EXCEPTION =
  /^(?:except|besides|apart from|other than|(?:not|only) (?:for |on |in )?(?:the|clip|photo|pic|video)\b)/

export function readPlain(message: string, reel: PlainReel): PlainRead {
  const quotes: string[] = []
  const marked = message.replace(QUOTE, (_all, a?: string, b?: string, c?: string) => {
    quotes.push((a ?? b ?? c ?? '').trim())
    return ` §${quotes.length - 1} `
  })
  const names = new Set(reel.clips.flatMap((c) => c.words).filter((w) => w.length > 3))
  const q = normalizeRequest(marked)
    .replace(/\bblack (?:and|n|&|nd) white\b|\bb ?(?:&|n) ?w\b/g, 'blackwhite')
    .replace(/\b(swap|switch) (.+?) and /g, '$1 $2 with ')
    .replace(/\bhalf a sec(?:ond)?\b/g, '0.5 seconds')
    .split(/(\s+|[,.;!?]+(?=\s|$))/)
    .map((w) => mend(w, names))
    .join('')
    .replace(
      /\b([a-z]+)(?= (?:s|secs?|seconds?|photos|pics|pictures|images|clips|ones)\b)/g,
      (w) => NUMBERS[w] ?? w,
    )
    .replace(/\s+/g, ' ')
    .trim()
  const s: State = {
    reel,
    quotes,
    typed: message,
    steps: [],
    keeps: new Set(),
    liked: [],
    front: [],
    back: [],
  }
  if (ASKING.test(q) && !/^(?:can|could|would) (?:you|we)\b/.test(q))
    return { steps: [], keeps: s.keeps, rest: [q] }
  if (wantsAnother(q))
    return {
      steps: [
        { do: 'auto_edit' },
        // (Without any there is nothing to take off.)
        ...(overhaul(q)?.noWords && reel.texts.length ? [{ do: 'remove_text' } as const] : []),
      ],
      keeps: s.keeps,
      rest: [],
    }
  const rest: string[] = []
  let before: { clause: string; steps: number } | undefined
  for (const raw of q.split(SPLIT)) {
    const c = strip(raw ?? '')
    if (EMPTY.test(c)) continue
    const steps = s.steps.length
    if (!readClause(c, s)) {
      if (before && EXCEPTION.test(c)) {
        s.steps.length = Math.min(steps, before.steps)
        rest.push(before.clause)
      }
      before = undefined
      rest.push(c)
      s.unread = true
      s.broken = true
      delete s.last
    } else {
      s.broken = false
      before = { clause: c, steps }
    }
  }
  // Two lengths in one message ("faster but 16 seconds") want weighing up.
  if (s.steps.filter((x) => x.do === 'length').length > 1) {
    rest.push(q)
    s.steps = s.steps.filter((x) => x.do !== 'length')
  }
  const front = [...new Set(s.front)]
  const back = [...new Set(s.back)].filter((n) => !front.includes(n))
  if (front.length || back.length) {
    const gone = new Set(s.steps.flatMap((x) => (x.do === 'remove' ? (x.clips ?? []) : [])))
    const middle = reel.clips
      .map((_, i) => i + 1)
      .filter((n) => !front.includes(n) && !back.includes(n))
    s.steps.unshift({
      do: 'order',
      clips: [...front, ...middle, ...back].filter((n) => !gone.has(n)),
    })
  }
  return {
    steps: s.steps,
    keeps: s.keeps,
    rest,
    ...(s.liked.length ? { liked: s.liked } : {}),
  }
}

const SPOKEN =
  /\b(?:voice ?-?overs?|narrat(?:e|ion|or|ing)|(?:ai|robot|famous|celebrity) voice|(?:in|with) (?:the )?voice of|read (?:it|this|that) (?:out|aloud)|make (?!(?:[\w']+ ){0,4}(?:texts?|titles?|captions?|words)\b)(?:[\w']+ ){1,4}(?:talk|speak|sing))\b/i
const NAMED_SONG =
  /\b(?:use|add|put|play|want|with|to|try|on|song|track|music)\s+(?:on\s+)?(?:the\s+)?(?:new\s+)?(?:song\s+)?["“]?([^"”,.!?]{2,50}?)["”]?\s+by\s+(?!(?:the (?:way|end|beach|sea|pool)|end|\d))([\p{L}\d][\p{L}\d .&'-]{1,30})/iu
/** Said of time, order and place, not of an artist ("2 by 2", "cut by the beat"). */
const NOT_A_SONG =
  /\b(?:one|two|text|photos?|pics?|clips?|videos?|it|this|that|them|cuts?|beats?)$/i

/** What is asked that nothing here can do, whatever a plan says. */
export function outOfReach(message: string): { voice?: true; song?: string } {
  const m = NAMED_SONG.exec(message)
  const title = m?.[1]?.trim()
  // A voice they recorded themselves can be made louder or removed.
  const own = /\b(?:my|the) voice ?-?over\b|\b(?:remove|mute|delete|louder|quieter)\b/i.test(
    message,
  )
  return {
    ...(SPOKEN.test(message) && !own ? { voice: true as const } : {}),
    ...(title && !NOT_A_SONG.test(title) ? { song: title } : {}),
  }
}

/** "Put it back" right after an undo: what was undone, again. */
export const bringsBack = (message: string): boolean =>
  /^(?:(?:actually|no+|wait|hmm+|oh|ok|nah|sorry|oops|pls|please|nvm|never ?mind)[ ,.!]*)*(?:(?:put|bring|give|get|have|want|i want) (?:it|that|this)(?: change)? back|i (?:liked|preferred|want) (?:it|that)(?: better)?(?: (?:before|back|with it))?|(?:un)?do (?:it|that) again|redo(?: (?:it|that))?)(?: (?:again|please|pls|then))*[ .!]*$/.test(
    normalizeRequest(message),
  )

/** The clip a correction means: "no the other one, the dinner", "no not that, the 2nd". */
export function correctedClip(message: string, reel: PlainReel): number | undefined {
  const names = new Set(reel.clips.flatMap((c) => c.words).filter((w) => w.length > 3))
  const q = normalizeRequest(message)
    .split(' ')
    .map((w) => mend(w, names))
    .join(' ')
  const m =
    /^(?:no+|nah|nope|wait|oops|sorry)\b[ ,.!]*(?:(?:i (?:meant|mean|said)|not (?:that|this)(?: (?:one|pic|photo|clip))?|wrong (?:one|pic|photo|clip)|the other(?: (?:one|pic|photo|clip))?)[ ,.!]*)*(.*)$/.exec(
      q,
    )
  const who = m?.[1] ? clipsNamed(strip(m[1].replace(/[.!]+$/, '')), reel) : undefined
  return who?.length === 1 ? who[0] : undefined
}

/* ------------------------------------------------------------------ with the model's plan */

/** Steps of which a reel takes one: a second one would only overwrite the first. */
const SINGLE: ReadonlySet<EditStep['do']> = new Set([
  'length',
  'order',
  'look',
  'music',
  'music_volume',
  'music_start',
  'music_fade',
  'music_remove',
  'silences',
  'fillers',
  'captions',
])
/** Steps that dress a reel, and the words that ask for them. */
const DRESSING: Partial<Record<EditStep['do'], RegExp>> = {
  look: /\b(looks?|moods?|vibes?|feel\w*|style|aesthetic|happy|sad|romantic|epic|cinema\w*|vintage|retro|dream\w*|dark\w*|cosy|cozy|party|energ\w*|calm\w*|chill|fun|summer\w*|moody|like)\b/i,
  transition:
    /\b(transitions?|fad\w*|dissolv\w*|slid\w*|wip\w*|whip\w*|cuts?|flash\w*|glitch\w*|spin\w*)\b/i,
  bars: /\b(bars?|letterbox|cinema\w*|widescreen|film|movie)\b/i,
  filter: /\b(filters?|colou?rs?|tones?|grad\w*|lut)\b/i,
  effect: /\b(effects?|fx|glow|glitch|grain|retro|vhs)\b/i,
  adjust:
    /\b(bright\w*|dark\w*|light\w*|warm\w*|cool\w*|contrast|colou?rs?|satur\w*|sharp\w*|vivid|fad\w*|grain|vignette|pale|dull)\b/i,
  zoom: /\b(zoom\w*|mov\w*|motion|pan\w*)\b/i,
  crop: /\b(crop\w*|clos\w*|wid\w*|frame|framing)\b/i,
  clip_length: /\b(\d+|long\w*|short\w*|fast\w*|slow\w*|quick\w*|seconds?|secs?|equal\w*)\b/i,
  music: /\b(music|songs?|tracks?|audio|sounds?|tune|beats?|bgm)\b/i,
}
const MOVES_CLIPS: ReadonlySet<EditStep['do']> = new Set(['order', 'move', 'swap', 'reverse_order'])

/**
 * The model's plan with what was read for certain: a step it got wrong is replaced, one it
 * left out is added, and what the message says to keep is not touched.
 */
export function reconcile(plan: readonly EditStep[], read: PlainRead): EditStep[] {
  if (!plan.length) return [...plan]
  let out = [...plan]
  // A new idea brings its own colours, cuts and song: what the model lays over it unasked
  // spoils it. What the rest of the message does speak of stays.
  if (read.steps.some((s) => s.do === 'auto_edit')) {
    const unread = read.rest.join(' ')
    out = out.filter((x) => !DRESSING[x.do] || DRESSING[x.do]!.test(unread))
  }
  for (const s of read.steps) {
    const same = (x: EditStep): boolean =>
      s.do === 'order'
        ? MOVES_CLIPS.has(x.do)
        : x.do === s.do &&
          (SINGLE.has(s.do) ||
            (s.do === 'add_text'
              ? x.text?.trim().toLowerCase() === s.text?.trim().toLowerCase()
              : s.do === 'adjust'
                ? x.text === s.text
                : s.do === 'clip_length'
                  ? (x.clips?.join() ?? '') === (s.clips?.join() ?? '')
                  : true))
    // A mood the model gave a song of its own, or words to look for, says more.
    if (s.do === 'music' && out.some((x) => x.do === 'music' && x.text)) continue
    const at = out.findIndex(same)
    if (at < 0) out.push(s)
    else {
      // What else the model read about the same text (its colour, its place) stays.
      const own = s.do === 'add_text' || s.do === 'style_text' ? { ...out[at]!, ...s } : s
      if (s.do === 'add_text' && s.clips) {
        delete own.from
        delete own.to
      }
      out = out.flatMap((x, i) => (i === at ? [own] : same(x) ? [] : [x]))
    }
  }
  // What they said they like about it is there already.
  out = out.filter(
    (x) => !(x.do === 'look' && (x.value ?? 1) > 0 && read.liked?.some((l) => l === x.text)),
  )
  if (read.keeps.has('song')) out = out.filter((x) => x.do !== 'music' && x.do !== 'music_remove')
  if (read.keeps.has('text'))
    out = out.filter((x) => !['remove_text', 'edit_text', 'style_text'].includes(x.do))
  if (read.keeps.has('order')) out = out.filter((x) => !MOVES_CLIPS.has(x.do) && x.do !== 'shuffle')
  if (read.keeps.has('clips'))
    out = out.filter((x) => !['remove', 'keep', 'keep_matching'].includes(x.do))
  return out
}

export const isAspect = (w: string | undefined): w is Aspect =>
  (ASPECTS as readonly string[]).includes(w ?? '')
export const isLookId = (w: string | undefined): w is LookId =>
  (LOOK_IDS as readonly string[]).includes(w ?? '')
