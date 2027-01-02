/**
 * Two wishes people say in a hundred ways, most of them no command at all: a reel without a
 * song that should have one ("where is the music?"), and an edit that is not creative enough.
 */
import type { MusicMood } from './music.ts'
import { normalizeRequest } from './spelling.ts'

const SONG = '(?:music|songs?|sound|soundtrack|audio|tune|track|bgm)'
const has = new RegExp(`\\b${SONG}\\b`)

const plain = (text: string): string =>
  normalizeRequest(text)
    .replace(/[?!.,;:"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:(?:hey|hi|bro|ok|okay|and|so|but|please|pls|plz|can you|could you|would you|will you|just|also) )+/g,
      '',
    )
    .replace(/(?: (?:please|pls|plz|bro|man|thanks|thank you|asap|now))+ *$/g, '')
    .trim()

/** Said about a reel that is silent: it should not be. */
const MISSING = [
  new RegExp(`^(?:where|why|how come|what happened)\\b.*\\b${SONG}\\b`),
  new RegExp(
    `^(?:there(?: is|'s| are)|it(?: is|'s)?|this|the reel|my reel|reel|the video|still|got|has|i(?: still)?)\\b.*\\b(?:no|not|without|missing|isn't|can't|cannot|don't|doesn't|didn't|hasn't)\\b.*\\b${SONG}\\b`,
  ),
  new RegExp(`^no ${SONG}(?: in it| on it| here| again| at all)?$`),
  new RegExp(`^${SONG} (?:is |are )?(?:missing|gone|not there|not playing|not added|not working)$`),
  new RegExp(
    `^(?:it|this|the reel|my reel|reel|i|we) .*\\b(?:needs?|wants?|like)\\b.*\\b${SONG}\\b`,
  ),
  /^(?:it is|it's|the reel is|this is) (?:silent|mute|muted|too quiet)$/,
]
/** Silence is what they want. */
const SILENT =
  /\b(?:want|need|like|prefer|keep|leave)\b.* (?:no|without)\b|\b(?:don'?t|do not) (?:want|need|like|add)\b|\bremove\b|\bdelete\b/

const FILLER =
  'a an the some any this that it to of on in at for me my your reel video own good nice great cool ' +
  'fitting suitable matching trending background yourself by with here there too also again really'
const WORDS = new Set(`${FILLER} music song songs sound soundtrack audio tune track bgm`.split(' '))
const ADDS = /^(?:add|put|give|get|find|pick|choose|play|use|include|insert|set|select)\b/

const DO_IT = [
  /^(?:yes|yeah|yep|yup|sure|do|ok|okay|go ahead|go for it|do it|do that|yes do it|do so)$/,
  /^(?:yes |yeah |sure |then |you |u )*(?:add|do|put|pick|choose|find|get|select)(?: (?:it|one|some|that|them|something))?(?: (?:yourself|urself|by yourself|on your own|for me|then|in|there|on it|to it|to the reel|to my reel))*$/,
]

/**
 * Whether the message asks for a song on this reel. `silent`: it has none. `offered`: the last
 * answer was about a song and did nothing ("You can add a song", "add it yourself").
 */
export const wantsSong = (
  text: string,
  o: { silent: boolean; offered?: boolean | undefined },
): boolean => {
  const q = plain(text)
  if (!q || q.split(' ').length > 14 || SILENT.test(q)) return false
  // "No music?" misses it, "no music please" means it.
  if (/^\s*no\b.*\b(?:please|pls|plz)\b/i.test(text)) return false
  // More than one wish is read whole elsewhere.
  if (/ (?:and|then|but) /.test(q)) return false
  if (o.offered && DO_IT.some((re) => re.test(q))) return true
  if (has.test(q)) {
    if (o.silent && MISSING.some((re) => re.test(q))) return true
    const rest = ADDS.test(q) ? q.replace(ADDS, '').trim() : q
    // "The sound" alone may be the clips' own.
    if (rest === q && !/^(?:(?:some|a|the|background) )?(?:music|song)$/.test(q)) return false
    if (/\bsound\b|\baudio\b/.test(q) && !o.silent) return false
    return rest.split(' ').every((w) => WORDS.has(w))
  }
  return o.silent && MISSING.some((re) => re.test(q))
}

/* ------------------------------------------------------------------ which song */

export interface AskedSong {
  mood?: MusicMood
  /** What it should be ("hindi", "acoustic guitar"). */
  query?: string
  /** It should sound like this one. */
  like?: string
  /** This very song was asked for. */
  named?: string
  /** One from the charts was asked for. */
  chart?: true
}

const MOOD_OF: ReadonlyArray<[MusicMood, RegExp]> = [
  ['romantic', /^(?:romantic|love|lovely|tender|wedding)$/],
  ['emotional', /^(?:sad|sadder|emotional|melancholic|moving|heartfelt|touching)$/],
  ['chill', /^(?:calm|calmer|chill|chilled|relaxed|relaxing|soft|softer|quieter|slow|slower|peaceful|mellow|gentle)$/],
  ['upbeat', /^(?:happy|happier|cheerful|joyful|fun|upbeat|positive|summer|summery|feelgood|birthday|travel|vlog|festive)$/],
  ['energetic', /^(?:energetic|hype|hyped|fast|faster|intense|powerful|party|energy|workout|gym)$/],
  ['cinematic', /^(?:cinematic|epic|dramatic)$/],
  ['inspiring', /^(?:inspiring|inspirational|motivational|motivating|uplifting)$/],
  ['dark', /^(?:dark|darker|moody|mysterious|creepy)$/],
  ['funny', /^(?:funny|silly|goofy|playful)$/],
  ['lofi', /^lofi$/],
] // prettier-ignore
/** Kinds of music, instruments and languages, as people say them. */
const KIND = new Set(
  (
    'hindi bollywood punjabi bhangra tamil telugu malayalam kannada bengali bangla marathi gujarati ' +
    'urdu desi indian sufi qawwali carnatic hindustani classical raga garba dhol sitar tabla flute ' +
    'guitar piano violin cello drum drums ukulele saxophone sax trumpet harp strings acoustic ' +
    'electric electronic instrumental vocal vocals lyrics hiphop rap trap drill phonk house techno trance edm dance club ' +
    'disco funk soul rnb jazz blues swing rock indie metal punk pop kpop jpop folk country reggae ' +
    'reggaeton latin spanish salsa samba bossanova arabic turkish african afro afrobeat afrobeats ' +
    'amapiano synthwave retrowave vaporwave ambient dubstep dnb garage orchestral soundtrack ' +
    'christmas diwali holi navratri lofi retro 80s 90s'
  ).split(' '),
)
const LOOKS_TOO = /^(?:dark|darker|moody|mysterious|creepy|cinematic|epic|dramatic|retro|electric)$/
const CHART =
  /^(?:trending|viral|popular|famous|chart|charts|top|hit|hits|instagram|insta|tiktok|reel|reels|latest)$/
const ANY =
  /^(?:a|an|the|some|any|this|that|my|new|newer|fresh|other|another|different|better|good|nice|great|cool|best|more|much|very|really|kind|type|style|of|bit|little|lot|with|in|for|and|something|one|background|beat|beats|vibe|vibes|sounding)$/
const SONG_WORD = /^(?:music|songs?|soundtrack|tune|track|bgm)$/
/** "Change the song to", "I want", "can you put on". */
const WISHES =
  /^(?:(?:add|put|give|get|find|pick|choose|play|use|include|insert|set|select|want|need|try|make|change|switch|swap|replace)\b|i(?:'d| would)? (?:want|need|like)\b|(?:it|this|the reel|my reel) (?:needs|wants)\b|let'?s (?:have|use|try)\b)(?: (?:me|us|on|in|it|to|have))*/
/** The song that is there now, on the way to the one that should be: "the song to something …". */
const PRESENT =
  /^ ?(?:the|this|that|my)? ?(?:music|song|track|soundtrack|tune) (?:to|for|with|into)\b/

/** Not this one: the next, faster or slower when that is what is wrong with it. */
const NOT_THIS =
  /^(?:not (?:this|that)|i (?:don'?t|do not|didn'?t) (?:like|love|want)(?: this| that| the)?|i hate(?: this| that| the)?|(?:this|that|the)) (?:music|song|track|tune)(?: (?:is|sounds|feels)(?: (?:so|too|really|very|a bit|just))* (\w+)| sucks| (?:doesn'?t|does not) (?:fit|match|go)\b.*)?$/
const WRONG = /^(?:bad|boring|wrong|old|awful|terrible|ugly|annoying|weird|lame|meh|horrible)$/

const titled = (s: string | undefined): string | undefined => {
  const t = s
    ?.replace(/^["“'’]+|["”'’]+$/g, '')
    .replace(/^the song /, '')
    .trim()
  return t && t.length > 1 && t.length <= 60 ? t : undefined
}

/**
 * The song a message asks for, when it asks for that and nothing else: "a hindi song", "calmer
 * music", "a song like Blinding Lights". `about`: the last change was the song, so "something
 * calmer" means the next one.
 */
export const songAsked = (text: string, o: { about?: boolean } = {}): AskedSong | undefined => {
  const q = plain(text)
    .replace(/\bhip[ -]?hop\b/g, 'hiphop')
    .replace(/\blo[ -]?fi\b/g, 'lofi')
    .replace(/\br ?(?:&|n|and) ?b\b/g, 'rnb')
    .replace(/\bbossa nova\b/g, 'bossanova')
    .replace(/\bfeel[ -]good\b/g, 'feelgood')
  const no = NOT_THIS.exec(q)
  if (no && (no[1] || !/^(?:this|that|the) \w+$/.test(q))) {
    if (!no[1] || WRONG.test(no[1])) return {}
    if (/^(?:slow|sad|calm|sleepy|soft)$/.test(no[1])) return { mood: 'energetic' }
    return /^(?:fast|hectic|intense|aggressive)$/.test(no[1]) ? { mood: 'chill' } : undefined
  }
  if (!q || q.split(' ').length > 14 || /\b(?:no|not|don'?t|without|remove|delete|keep)\b/.test(q))
    return undefined
  const like =
    /\b(?:music|song|track|tune)s? (?:that (?:is|sounds) )?(?:just )?(?:like|similar to) (.+)$/.exec(
      q,
    )
  if (like) {
    const t = titled(like[1])
    return t && !/^(?:this|that|it|the (?:last|old|first) one)\b/.test(t) ? { like: t } : undefined
  }
  const rest = q.replace(WISHES, '').replace(PRESENT, '').trim()
  const wished = rest !== q
  const by = /^the (?:song|track) (.+)$/.exec(rest)
  const words = rest.split(' ').filter(Boolean)
  const known = (w: string) =>
    ANY.test(w) ||
    SONG_WORD.test(w) ||
    CHART.test(w) ||
    KIND.has(w) ||
    MOOD_OF.some(([, re]) => re.test(w))
  if (!words.every(known)) {
    const t = wished && /^(?:add|put|play|use|try)\b/.test(q) ? titled(by?.[1]) : undefined
    return t ? { named: t } : undefined
  }
  const said = words.filter((w) => !ANY.test(w) && !SONG_WORD.test(w))
  const names =
    words.some((w) => SONG_WORD.test(w)) ||
    PRESENT.test(q.replace(WISHES, '')) ||
    /^(?:some )?lofi beats?$/.test(rest)
  if (!said.length)
    return names && words.some((w) => /^(?:new|newer|fresh|better)$/.test(w)) ? {} : undefined
  // "Something calmer" is the whole reel, unless the talk is of its song. Even then "darker" and
  // "more cinematic" are said of the picture.
  if (!names && (!o.about || said.some((w) => LOOKS_TOO.test(w)))) return undefined
  const mood = MOOD_OF.find(([, re]) => said.some((w) => re.test(w)))?.[0]
  const kinds = said.filter((w) => KIND.has(w))
  const chart = said.some((w) => CHART.test(w))
  return {
    ...(mood ? { mood } : {}),
    ...(kinds.length ? { query: kinds.join(' ') } : {}),
    ...(chart ? { chart } : {}),
  }
}

/** Whether an answer of the chat was about a missing song. */
export const offersSong = (answer: string): boolean =>
  /\b(?:music|song|soundtrack)\b/i.test(answer) &&
  /\b(?:add|no|not|want|choose|pick|could|can)\b/i.test(answer)

const CREATIVE = [
  /^(?:make|edit|do|have|get|give)?(?: it| this| that| the reel| the edit| the editing| me)?(?: be| look| feel)?(?: something| a| an| some)?(?: way| much| even| lot| a lot| far| bit| a bit| little| a little)* ?(?:more|super|very|really|extra)? ?(?:creative|creativity|unique)(?: way| edits?| editing| reel| style| version)?$/,
  /^(?:be|get|go) (?:even |way |much |a lot |a bit )?(?:more )?creative(?: with (?:it|this|the edit|the reel))?$/,
  /^(?:there is |there's |it has |this has |has |with )?(?:0|zero|no|not enough|little|not any) creativity(?: here| in (?:it|this|the reel|the edit))?$/,
  /^(?:it|this|that|the reel|the edit|the editing)(?: is|'?s| isn'?t| is not| looks| needs?) ?(?:not |so |too |very |really |just |to be )*(?:un)?(?:more |very |that )*(?:creative|creativity|uncreative|basic|a slideshow|like a slideshow)(?: enough| at all)?$/,
  /^(?:surprise me|try something (?:else|new|different|creative)|(?:another|a new|a different) (?:edit|idea|version|style)|(?:edit|make) it (?:differently|again))$/,
  /^(?:(?:i want|give me|show me|make|make it|do|try) )?something (?:completely|totally|entirely|very|really) (?:else|new|different)$/,
  /^(?:(?:i want|give me|show me|make me|do) )something (?:else|new|different)$/,
]
const KINDS_OF_EDIT =
  '(?:templates?|styles?|ideas?|layouts?|formats?|concepts?|looks?|techniques?|edits?)'
/** "Think about which templates you can combine", "mix different styles": no style is named. */
const COMBINES = [
  new RegExp(
    `^(?:and |also |then )*(?:think|see|look|find out|figure out|consider|check|decide)\\b.*\\b(?:what|which|how|different|other|new|more|several|multiple)\\b.*\\b${KINDS_OF_EDIT}\\b(?: (?:you|we|to|that|which|can|could|and|together|combine|mix|use|try|with|it|this|here|fits?|work|works|best))*$`,
  ),
  new RegExp(
    `^(?:and |also |then )*(?:combine|mix|blend|use|try|include|merge)(?: (?:and match|a|the|some|few|many|of|up|together|two|three|different|differnt|other|new|more|several|multiple|various|creative|trending|kinds?|mix))* (?:different|differnt|other|new|more|several|multiple|various|two|three|creative|trending) ${KINDS_OF_EDIT}(?: (?:together|for it|for this|in it|in this|in one reel|here))*$`,
  ),
]
/** One wish, in lower case: another, better idea for the whole reel. */
export const asksForCreative = (wish: string): boolean => {
  const q = plain(wish)
  return q.length > 0 && (CREATIVE.some((re) => re.test(q)) || COMBINES.some((re) => re.test(q)))
}

const DISLIKES =
  /^(?:sorry |no |nope |hmm |i )*(?:do not|don'?t|didn'?t|did not) (?:really )?like (?:it|this|that|(?:the|this) (?:reel|edit|video|result|one))(?: at all| anymore| much)?(?: |$)/
/** Nothing but "I don't like it": about the last change, if there was one just now. */
export const dislikesIt = (message: string): boolean => {
  const q = plain(message)
  return DISLIKES.test(q) && !q.replace(DISLIKES, '').trim()
}
const IT = '(?:it|this|that|the (?:reel|edit|editing|video))'
const HOW =
  '(?:is|was|looks?|feels?|seems?|still|just|only|really|very|so|too|more|like|a|an|bit|kind|sort|of)'
/** What is wrong with the whole edit: no filter and no slower fades make that better. */
const SLIDES = new RegExp(
  `(?:because |since |as )?(?:${IT}(?: ${HOW}|'s)* |like (?:a |an )?)(?:slide ?shows?|power ?points?)(?: presentation)?`,
  'g',
)
const AESTHETIC = new RegExp(
  `(?:(?:make|edit|do|get|have) )?(?:${IT}(?:'s|n't)? )?(?:(?:is|isn't|not|look|looks|be|feel|a|bit|lot|way|much|even|more|very|really|super|so|at all|enough) )*aesthetic(?:al|ally pleasing)?(?: (?:enough|at all))?`,
  'g',
)
const TEXT =
  '(?:words?|wordings?|texts?|titles?|captions?|writings?|writing|letters?|sentences?|quotes?)'
const NO_WORDS = new RegExp(
  `(?:remove|delete|erase|take (?:out|off|away)|get rid of|no|without|i (?:do not|don't) want)(?: (?:all|any|the|those|these|that|of|more|your))* ${TEXT}\\b(?: (?:in|on|from|of|over|across|at|every|each|all|any|the|frames?|shots?|photos?|pictures?|images?|clips?|slides?|reel|video|edit|it)\\b)*`,
  'g',
)
const FILLERS =
  /\b(?:please|pls|plz|also|too|as well|and|but|then|now|bro|ok|okay|hey|can you|could you)\b/g

/**
 * "Remove all the words and make it more aesthetic, it looks like a slide show": the whole message
 * is about the edit as such, so it gets another one. Undefined where anything else is asked too.
 */
export const overhaul = (message: string): { noWords: boolean } | undefined => {
  const q = plain(message)
  if (!/slide ?show|power ?point|aesthetic/.test(q)) return undefined
  const about = q.replace(NO_WORDS, ' ').replace(FILLERS, ' ').replace(/\s+/g, ' ').trim()
  const rest = about.replace(SLIDES, ' ').replace(AESTHETIC, ' ').trim()
  if (rest || !about) return undefined
  NO_WORDS.lastIndex = 0
  return { noWords: NO_WORDS.test(q) }
}

/** The wish names words to be seen: a reel has none of its own otherwise. */
export const asksForWords = (wish: string | undefined): boolean => {
  const q = plain(wish ?? '').replace(NO_WORDS, ' ')
  return /\b(?:title|titles|text|texts|headline|heading|caption|captions|hook|typography|lettering|quote|quotes|words|saying|says)\b/.test(
    q,
  )
}

/**
 * "I don't like it", on its own or with a wish for another one: the whole message, because
 * "I don't like it, make it brighter" keeps the edit.
 */
export const wantsAnother = (message: string): boolean => {
  const q = plain(message)
  if (overhaul(message)) return true
  if (!DISLIKES.test(q)) return false
  const rest = q.replace(DISLIKES, '').trim()
  return !rest || asksForCreative(rest)
}
