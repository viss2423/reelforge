/**
 * Two wishes people say in a hundred ways, most of them no command at all: a reel without a
 * song that should have one ("where is the music?"), and an edit that is not creative enough.
 */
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
