/**
 * From the director's plan (director.ts) to the chat's intents, and which requests are so
 * short and plain that no model is needed to read them.
 */
import type { ChatIntent } from './chat.ts'
import { normalizeIntents } from './chat.ts'
import { keepsEveryShot, normalizeActions, withoutKeepAll } from './assist.ts'
import { MusicMood } from './music.ts'
import { LOOK_IDS } from './ops/style.ts'
import { EDIT_STYLE_IDS, type EditStyleId } from './ops/editstyle.ts'
import { colorOf, MAX_STEPS, type EditStep } from './director.ts'
import { forbidden, namesOne } from './forbids.ts'
import { clipsMentioned, type PlainReel } from './plain.ts'
import { normalizeRequest } from './spelling.ts'

const wordIn = <T extends string>(text: string, options: readonly T[]): T | undefined => {
  const t = text.trim().toLowerCase()
  return options.find((o) => o === t) ?? options.find((o) => new RegExp(`\\b${o}\\b`).test(t))
}

const SETTING_WORDS: ReadonlyArray<readonly [RegExp, string, number]> = [
  [/\b(warm|warmer|golden|cosy|cozy|sunny)\b/i, 'warmth', 25],
  [/\b(cool|cooler|cold|colder|blue)\b/i, 'warmth', -25],
  [/\b(bright|brighter|light|lighter)\b/i, 'brightness', 25],
  [/\b(dark|darker|moody)\b/i, 'brightness', -20],
  [/\b(vivid|vibrant|colou?rful)\b/i, 'saturation', 25],
  [/\b(soft|faded|muted|pastel)\b/i, 'saturation', -20],
]

/** One step as the intents that run it: the host-prepared ones by name, the rest as `do`. */
const toIntents = (s: EditStep): ChatIntent[] => {
  const raw = (r: Record<string, unknown>) => normalizeIntents([r])
  const text = s.text ?? ''
  switch (s.do) {
    case 'length':
      return s.value && s.value > 0
        ? [
            {
              kind: 'fit',
              seconds: Math.min(600, Math.max(1, Math.round(s.value * 100) / 100)),
              ...(/under|most|max|less|below|within/i.test(text) ? { atMost: true } : {}),
            },
          ]
        : []
    case 'cut_start':
    case 'cut_end':
      return raw({ intent: s.do, number: s.value })
    case 'keep_matching':
      return raw({ intent: 'keep_only', text: text || s.match })
    case 'best_first':
      return [{ kind: 'bestFirst' }]
    case 'look': {
      const look = wordIn(text, LOOK_IDS)
      if (look) return raw({ intent: look, number: s.value ?? 1 })
      // "look: warm" is a picture setting, and any other name is a filter.
      const set = SETTING_WORDS.find(([re]) => re.test(text))
      const clips = s.clips ? { clips: s.clips } : {}
      if (set)
        return [{ kind: 'do', step: { do: 'adjust', text: set[1], value: set[2], ...clips } }]
      return text ? [{ kind: 'do', step: { do: 'filter', text, ...clips } }] : []
    }
    case 'captions': {
      const color = s.color ?? (colorOf(text) ? text : undefined)
      const style = {
        ...(color ? { color } : {}),
        ...(s.value ? { value: s.value } : {}),
        ...(s.place ? { place: s.place } : {}),
        ...(text && !color ? { text } : {}),
      }
      return [
        { kind: 'edit', action: { op: 'captions' } },
        // "Yellow captions at the bottom": made first, then styled.
        ...(Object.keys(style).length
          ? [{ kind: 'do', step: { do: 'style_captions', ...style } } as ChatIntent]
          : []),
      ]
    }
    case 'fillers':
    case 'beats':
      return [{ kind: 'edit', action: { op: s.do } }]
    case 'clean_voice':
      return [{ kind: 'edit', action: { op: 'voice' } }]
    case 'silences':
    case 'translate':
      return normalizeActions([{ op: s.do, text }]).map((action) => ({ kind: 'edit', action }))
    case 'music': {
      const mood = wordIn(text, MusicMood.options)
      const query = text.trim().toLowerCase() === mood ? '' : text.trim()
      return [{ kind: 'music', ...(mood ? { mood } : {}), ...(query ? { query } : {}) }]
    }
    case 'music_duck':
      return [{ kind: 'musicSet', setting: /off|no/i.test(text) ? 'noDuck' : 'duck' }]
    case 'auto_edit': {
      const style = wordIn<EditStyleId>(text, EDIT_STYLE_IDS)
      return [
        {
          kind: 'autoEdit',
          ...(style ? { style } : {}),
          ...(s.value && s.value >= 1 ? { seconds: Math.min(180, s.value) } : {}),
        },
      ]
    }
    case 'undo':
      return [
        {
          kind: 'undo',
          ...(s.match ? { match: s.match } : {}),
          ...(s.value && s.value > 1 ? { count: Math.min(10, Math.round(s.value)) } : {}),
        },
      ]
    case 'redo':
    case 'revert':
      return [{ kind: s.do }]
    default:
      return [{ kind: 'do', step: s }]
  }
}

/** Several style steps for one text are one; what was said first counts. */
const oneStylePerText = (steps: readonly EditStep[]): EditStep[] => {
  const out: EditStep[] = []
  for (const s of steps) {
    const i = out.findIndex((o) => o.do === 'style_text' && s.do === o.do && o.match === s.match)
    if (i < 0) out.push(s)
    else out[i] = { ...s, ...out[i]! }
  }
  return out
}

/** Steps that only make sense once: a small model sometimes lists every setting of one. */
const ONCE: ReadonlySet<string> = new Set(['silences', 'captions', 'translate', 'auto_edit'])
const once = (steps: readonly EditStep[]): EditStep[] =>
  steps.filter((s, i) => !ONCE.has(s.do) || steps.findIndex((o) => o.do === s.do) === i)

/**
 * "Captions on" planned as what is said typed out as texts: the captions themselves, which
 * follow the voice. A text whose words the creator gave is theirs and stays.
 */
const withoutTypedSpeech = (steps: readonly EditStep[], request: string): EditStep[] => {
  const asks =
    /\b(sub(title)?s?|captions?)\b/i.test(request) &&
    !/\b(no|without|remove|delete|hide|off|drop) (?:\w+ ){0,2}(sub(title)?s?|captions?)\b|\b(sub(title)?s?|captions?) off\b/i.test(
      request,
    )
  const has = steps.some((s) =>
    ['captions', 'style_captions', 'captions_off', 'translate'].includes(s.do),
  )
  const said = request.toLowerCase()
  const typed = (s: EditStep) =>
    s.do === 'add_text' && !!s.text?.trim() && !said.includes(s.text.trim().toLowerCase())
  const at = steps.findIndex(typed)
  if (!asks || has || at < 0) return [...steps]
  return steps.flatMap((s, i): EditStep[] =>
    i === at ? [{ do: 'captions' }] : typed(s) ? [] : [s],
  )
}

/** "Yellow subtitles" planned as a text without words (or saying "captions"): the captions. */
const subtitlesAreCaptions = (all: readonly EditStep[], request: string): EditStep[] => {
  const steps = withoutTypedSpeech(all, request)
  return /\b(sub(title)?s?|captions?)\b/i.test(request)
    ? steps.map((s) =>
        s.do === 'add_text' &&
        /^(?:(?:(?:auto|add) )?(?:captions?|sub(?:title)?s?))?$/i.test(s.text?.trim() ?? '')
          ? {
              do: 'captions',
              ...(s.color ? { color: s.color } : {}),
              ...(s.value ? { value: s.value } : {}),
              ...(s.place ? { place: s.place } : {}),
            }
          : s,
      )
    : [...steps]
}

/**
 * "Total 9 sec" planned as "cut 3.6 s off the end" drops shots nobody gave up. Unless they
 * asked for something to come off, the cut is the length it leads to.
 */
const totalsAreLengths = (
  steps: readonly EditStep[],
  request: string,
  seconds: number,
): EditStep[] => {
  const cut = steps.find((s) => s.do === 'cut_end' || s.do === 'cut_start')
  const asksCut =
    /\b(cut|cuts|trim|chop|clip off|off|lose|drop|remove|delete|skip|last|first|start|end|ending|intro|outro|beginning)\b/i
  const total =
    /(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)\s*(?:total|in total|long|overall)\b|\b(?:total|overall|length)\D{0,8}(\d+(?:\.\d+)?)/i
  const said = total.exec(request)
  const want = said ? Number(said[1] ?? said[2]) : NaN
  if (!cut?.value || seconds <= 0) return [...steps]
  const leads = Math.round((seconds - cut.value) * 10) / 10
  const same = Number.isFinite(want) && Math.abs(want - leads) < 0.6
  if (leads <= 0 || (!same && (Number.isFinite(want) || asksCut.test(request)))) return [...steps]
  const isCut = (s: EditStep) => s.do === 'cut_end' || s.do === 'cut_start'
  if (steps.some((s) => s.do === 'length')) return steps.filter((s) => !isCut(s))
  return steps.flatMap((s): EditStep[] =>
    s === cut
      ? [{ do: 'length', value: same ? want : leads, text: 'exact' }]
      : same && isCut(s)
        ? []
        : [s],
  )
}

/** "Warmer" planned as brighter and more colourful, without any warmth. */
const warmerIsWarmth = (steps: readonly EditStep[], request: string): EditStep[] => {
  const warm = /\bwarm(er|th)?\b/i.test(request) && !/\b(less|too|not|no)\s+warm/i.test(request)
  const has = steps.some(
    (s) => (s.do === 'adjust' && s.text === 'warmth') || s.do === 'filter' || s.do === 'look',
  )
  if (!warm || has) return [...steps]
  const bright = /\b(bright|light|expos)/i.test(request)
  const vivid = /\b(satur|vivid|vibran|punch|pop)/i.test(request)
  const stray = (s: EditStep) =>
    s.do === 'adjust' &&
    ((/^(brightness|exposure)$/.test(s.text ?? '') && !bright) ||
      (/^(saturation|vibrance)$/.test(s.text ?? '') && !vivid))
  const at = steps.find(stray)
  if (!at) return [...steps]
  return steps.flatMap((s) =>
    s === at ? [{ ...s, text: 'warmth', value: 25 }] : stray(s) ? [] : [s],
  )
}

/** "Twice as long" and "half as long" go by the clip's own length, not the average. */
const timesItsLength = (
  steps: readonly EditStep[],
  request: string,
  clips: readonly number[],
): EditStep[] => {
  if (/\b(others?|rest|average)\b/i.test(request)) return [...steps]
  const times = /\b(twi[cs]e|double)\b/i.test(request)
    ? 2
    : /\bhalf (as|the|its)\b/i.test(request)
      ? 0.5
      : 0
  const own = steps.filter((s) => s.do === 'clip_length')
  if (!times || own.length !== 1 || own[0]!.clips?.length !== 1) return [...steps]
  const n = own[0]!.clips[0]!
  const now = clips[n < 0 ? clips.length + n : n - 1]
  const want = now === undefined ? 0 : now * times
  // Another number altogether is something they said ("3 seconds").
  if (!want || !own[0]!.value || Math.abs(own[0]!.value - want) > want * 0.45) return [...steps]
  return steps.map((s) => (s === own[0] ? { ...s, value: want } : s))
}

/**
 * "Make these three fill 6 seconds equally" planned as 2 s each: the 6 is the total, which
 * overlapping transitions would otherwise eat into.
 */
const sharesFillTheTotal = (steps: readonly EditStep[], request: string): EditStep[] => {
  const own = steps.filter((s) => s.do === 'clip_length')
  const each = own[0]?.value
  const count = own[0]?.clips?.length ?? 0
  if (own.length !== 1 || !each || count < 2 || steps.some((s) => s.do === 'length'))
    return [...steps]
  const said = [...request.matchAll(/(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)\b/gi)].map((m) =>
    Number(m[1]),
  )
  const total = said.find((n) => n !== each && Math.abs(n - each * count) < 0.1)
  const onlyThese = steps.some((s) => s.do === 'keep' && s.clips?.length === count)
  return total && onlyThese ? [...steps, { do: 'length', value: total, text: 'exact' }] : [...steps]
}

/** Words that ask for something written on the reel. */
const ASKS_TEXT =
  /["“”]|\b(texts?|titles?|words?|writ\w*|captions?|say|says|saying|type|hook|heading|headline|quote|message|name|label|intro|outro|add|put|likh\w*|escrib\w*|schreib\w*|[ée]cri\w*)\b/i

/**
 * "It's my best friend's birthday, make it fun" planned with a title nobody asked for, in the
 * place of the one that was there: words are only written or changed when asked.
 */
const nothingWrittenUnasked = (steps: readonly EditStep[], request: string): EditStep[] => {
  const said = request.toLowerCase()
  const made = (s: EditStep) =>
    (s.do === 'add_text' || s.do === 'edit_text') &&
    !said.includes(s.text?.trim().toLowerCase() || '\n')
  if (!request || ASKS_TEXT.test(request) || steps.every(made)) return [...steps]
  return steps.filter((s) => !made(s))
}

const TEXT_BIGGER =
  /\b(?:text|title|words|writing|font)\b.*\b(?:bigger|larger|big|huge|bada|bade|too (?:small|tiny|little))\b|\b(?:bigger|larger)\b.*\b(?:text|title|words|writing|font)\b/i
const TEXT_SMALLER =
  /\b(?:text|title|words|writing|font)\b.*\b(?:smaller|tinier|chhota|chota|too (?:big|large|huge))\b|\bsmaller\b.*\b(?:text|title|words|writing|font)\b/i

/** "The text is too small" planned as a style step at the size it has (100 %). */
const sizeAsSaid = (steps: readonly EditStep[], request: string): EditStep[] => {
  const to = TEXT_SMALLER.test(request) ? 72 : TEXT_BIGGER.test(request) ? 135 : 0
  const right = (v = 100) => (to > 100 ? v > 100 : v < 100)
  return steps.map((s) =>
    to && s.do === 'style_text' && !right(s.value) ? { ...s, value: to } : s,
  )
}

/** "Keep 2 to 4, 6 seconds, equal lengths": two seconds each. */
const equalSharesOfTotal = (steps: readonly EditStep[]): EditStep[] => {
  const total = steps.findLast((s) => s.do === 'length')?.value
  const kept = steps.find((s) => s.do === 'keep')?.clips?.length ?? 0
  if (!total || kept < 2) return [...steps]
  return steps.map((s) =>
    s.do === 'clip_length' && !s.value && (s.clips?.length ?? kept) === kept
      ? { ...s, value: total / kept }
      : s,
  )
}

/** Words about where a shot goes, in the languages asked in. */
const ABOUT_ORDER =
  /\b(mov\w*|order\w*|reorder\w*|swap\w*|switch\w*|flip\w*|revers\w*|shuffl\w*|rearrang\w*|sort\w*|put|place\w*|bring|start\w*|begin\w*|open\w*|end(?:s|ing)?|finish\w*|clos(?:e|ing)|first|last|1st|second|front|back|before|after|between|then|next|position|spot|lead\w*|intro|outro|hook|pehle|baad|aage|piche|primer\w*|[uú]ltim\w*|antes|despu[eé]s|orden\w*|zuerst|zuletzt|vor|nach|reihenfolge|premi\w*|derni\w*|avant|apr[eè]s|ordre)\b|पहले|बाद|क्रम/iu
/** Those that only name a shot ("the last photo", "the 1st and 2nd photo") or a time. */
const NAMES_A_SHOT =
  /\b(?:first|second|last|1st)\s+(?:(?:and|\d+(?:st|nd|rd|th)?|one|two|three|few)\s+)*(?:photos?|pics?|pictures?|images?|clips?|videos?|shots?|ones?)\b|\b\d+(?:\.\d+)?\s*second\b/gi

/** "The first two half a second, the others can stay" planned with a length for the others too. */
const othersStay = (steps: readonly EditStep[], request: string): EditStep[] => {
  const own = steps.filter((s) => s.do === 'clip_length')
  const stay =
    /\b(?:others?|rest)\b(?: \w+){0,3} (?:stay|remain|keep|as (?:they|it))\b|\b(?:keep|leave) the (?:others?|rest)\b(?! \w* ?\d)/i
  if (own.length < 2 || !stay.test(request)) return [...steps]
  return steps.filter((s) => s.do !== 'clip_length' || s === own[0])
}

/**
 * "Drop one of the first two and give the last photo 3 seconds" planned with the last photo
 * moved to the front as well: shots stay where they are unless the request is about order.
 */
const orderKeptUnasked = (steps: readonly EditStep[], request: string): EditStep[] => {
  // Only beside other work: a plan that is nothing but a move is what was understood.
  const isMove = (s: EditStep) => s.do === 'move'
  if (!request || steps.every(isMove) || ABOUT_ORDER.test(request.replaceAll(NAMES_A_SHOT, ' ')))
    return [...steps]
  return steps.filter((s) => !isMove(s))
}

/**
 * "Hmm no, actually 6" after a message about the length: the seconds meant. Undefined when the
 * message is anything else, or the last one was not about the length.
 */
export const correctedLength = (text: string, last: readonly ChatIntent[]): number | undefined => {
  if (!last.some((i) => i.kind === 'fit' || (i.kind === 'edit' && i.action.op === 'length')))
    return undefined
  const m =
    /^(?:(?:h+m+|u+h*m+|no+|nah|nope|wait|oh|ok|okay|sorry|oops|actually|rather|better|maybe|just|i mean(?:t)?|i said|make it|make that|let'?s (?:do|say)|try|how about|what about|to|it|then)[\s,.!]*)*(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)?(?:\s*(?:instead|then|please|pls|rather|actually))*[\s.!?]*$/i.exec(
      text.trim(),
    )
  const n = m ? Number(m[1]) : 0
  return n >= 1 && n <= 180 ? n : undefined
}

/**
 * The plan as chat intents, in order. The last length asked for is the one that counts.
 * `request`: what the creator typed, and `now`: the reel's length and its clips' lengths in
 * seconds, for steps that miss what was said.
 */
export function planIntents(
  steps: readonly EditStep[],
  request = '',
  now: { seconds: number; clips?: readonly number[]; goesOn?: boolean; reel?: PlainReel } = {
    seconds: 0,
  },
): ChatIntent[] {
  let fixed = subtitlesAreCaptions(steps.slice(0, MAX_STEPS), request)
  fixed = sizeAsSaid(nothingWrittenUnasked(fixed, request), request)
  fixed = equalSharesOfTotal(othersStay(orderKeptUnasked(fixed, request), request))
  // (After a cut that is really a length has become one.)
  fixed = nothingLostUnasked(totalsAreLengths(fixed, request, now.seconds), request, now)
  fixed = sharesFillTheTotal(fixed, request)
  fixed = timesItsLength(warmerIsWarmth(fixed, request), request, now.clips ?? [])
  // Where the song starts sets its fades anew, so a fade asked for comes after it.
  const late = (s: EditStep) => s.do === 'music_fade'
  fixed = [...fixed.filter((s) => !late(s)), ...fixed.filter(late)]
  const all = oneStylePerText(once(fixed)).flatMap(toIntents)
  const fit = all.findLast((i) => i.kind === 'fit')
  return all.filter((i) => i.kind !== 'fit' || i === fit)
}

/** Words that give something up ("remove", "only these", "without"), in the languages asked in. */
const GIVES_UP =
  /\b(remov\w*|delet\w*|rid|drop\w*|without|only(?! (?:\d+(?:\.\d+)? ?(?:s|secs?|seconds?|m|mins?|minutes?)\b|about|for|(?:want|need) (?:it|this|to|an?)\b|black|brighter|darker|warmer|faster|slower))|los(?:e|ing)|skip\w*|cut out|cut(?= (?:the|my|that|this|those|these|both|first|last|photos?|pics?|clips?|shots?|videos?|\d))|tak(?:e|ing) (?:\w+ ){0,5}(?:out|off|away)|leav(?:e|ing) (?:\w+ ){0,4}out|throw (?:\w+ ){0,4}(?:out|away)|kick (?:\w+ ){0,4}(?:out|off)|exclud\w*|ditch\w*|scrap|hide|toss|yeet|don'?t (?:want|like|need|show|use)|shouldn'?t be|(?:has|have|needs?) to go(?! (?:faster|slower|quicker|first|last|before|after|at|to|in|on|with|up|down)\b)|no more(?! than)|no (?:photo|pic|clip|video|shot)\w*|keep|just (?:use|show|the|these|those)|pick|choose|select|(?:best|top|nicest|strongest) (?:\w+ ){0,2}(?:photo|pic|clip|video|shot|one)\w*|favou?rites?|minus|bad|worst|ugly|blurry|hata\w*|nikal\w*|sirf|quita\w*|elimina\w*|borra\w*|sin|solo|entfern\w*|ohne|nur|supprim\w*|retir\w*|sans|seulement)\b|\b(?:use|show|include|want|put)\b.*\b(?:except|but not)\b|lösch|enl[eè]v|हटा|निकाल|सिर्फ/iu
const TEXTS = String.raw`(?:texts?|titles?|words?|writing|captions?|subtitles?|headings?|headlines?|hooks?|quotes?|labels?|texto|t[ií]tulo|titel|titre|texte)`
/** What else is given up or kept in a message without a shot leaving the reel. */
const NOT_SHOTS = new RegExp(
  [
    // "Remove the text", "without music", "keep my song", "no transitions".
    String.raw`\b(?:just (?:use|show|pick)|remov\w*|delet\w*|get(?:ting)? rid of|rid of|drop\w*|without|only|los(?:e|ing)|skip\w*|cut out|cut|take (?:off|out|away)|take|leave out|ditch|scrap|hide|don'?t (?:want|like|need|show|use)|no more|no|keep|just|pick|choose|select|minus|bad|worst|ugly)(?: (?:the|a|an|my|all|any|that|this|those|these|of|some|new|old|other|another|same|whole|current)){0,4}(?: [\p{L}']+)?? (?:${TEXTS}|fonts?|songs?|music|tracks?|soundtrack|audio|sounds?|light(?:ing)?|exposure|contrast|brightness|voice|volume|beat|filters?|effects?|colou?rs?|looks?|vibe|style|mood|transitions?|fades?|zooms?|motion|movement|stickers?|emojis?|background|borders?|bars|crop|silences?|pauses|fillers?|length|pace|order|speed|reel|edit|duration)\b(?!,? (?:and|&|plus) (?:\S+ ){0,3}(?:photo|pic|picture|clip|shot|one)s?\b)`,
    // "Keep the rest", "keep it under 10 s", "keep them in that order".
    String.raw`\bkeep (?:it|them|all|everything|every|the (?:rest|others?|same)|others?)\b(?! (?:only|out))`,
    // "Keep the dog longer", "put the best photo first", "end with the nicest shot".
    String.raw`\bkeep (?:\S+ ){1,3}(?:longer|shorter|brighter|darker|as (?:is|it is|they are)|where)\b`,
    String.raw`\b(?:put|move|start|open|begin|lead|end|finish|close) (?:\S+ ){0,3}(?:best|top|nicest|strongest|favou?rite)(?: (?:\w+ )?(?:photo|pic|picture|clip|video|shot|one)s?)?\b`,
    String.raw`\btake (?:it|this) out of the park\b`,
    // "The text off", "at the drop".
    String.raw`\btake (?:the |that |this |my )?${TEXTS} (?:off|out|away)\b`,
    String.raw`\b(?:the|beat|bass|at|before|after) drop\b`,
    // "Cut my video to 5 seconds", "cut the first one shorter".
    String.raw`\bcut (?:\S+ ){1,4}(?:to|down|under|by|short|shorter|in half)\b`,
  ].join('|'),
  'giu',
)
const DROPS = new Set<EditStep['do']>(['remove', 'keep', 'keep_matching'])
const CUTS_AN_END =
  /\b(cut\w*|trim\w*|chop\w*|clip|shav\w*|snip\w*|off|los(?:e|ing)|drop\w*|remov\w*|delet\w*|skip\w*|tak(?:e|ing)|short\w*|less|without|hata\w*|kaat\w*|kat\w*)\b/i
const TEXT_SAID = new RegExp(
  String.raw`\b(?:${TEXTS}|say|says|saying|write|written|rename|spell\w*|typo|likh\w*)\b|["“”]`,
  'iu',
)
const TEXT_GOES =
  /\b(remov\w*|delet\w*|rid|drop\w*|without|no|los(?:e|ing)|off|out|away|clear\w*|clean\w*|hid(?:e|ing)|eras\w*|wip(?:e|ing)|ditch|scrap|replac\w*|chang\w*|swap\w*|switch\w*|instead|don'?t (?:want|like|need)|only|just|undo|hata\w*|nikal\w*|quita\w*|elimina\w*|borra\w*|sin|entfern\w*|ohne|supprim\w*|retir\w*|sans)\b|lösch|enl[eè]v|हटा|निकाल/iu
/** "Remove it", "take that off": the text just talked about (not "remove that photo"). */
const POINTED =
  /\b(?:it|that|this|them|those|these)\b(?! (?:one|photos?|pics?|pictures?|clips?|videos?|shots?|songs?|music)\b)/i

const asksShots = (asks: string): boolean =>
  GIVES_UP.test((keepsEveryShot(asks) ? withoutKeepAll(asks) : asks).replace(NOT_SHOTS, ' '))

/** Whether a message asks for shots to leave the reel (and not only for a text, a song…). */
export const givesUpShots = (request: string): boolean =>
  asksShots(forbidden(normalizeRequest(request)).asks)

/** A removal without the clips the message says must stay; undefined when that is unclear. */
const sparing = (
  s: EditStep,
  asks: string,
  stays: readonly string[],
  reel: PlainReel | undefined,
): EditStep | undefined => {
  const named = stays.map((x) => x.replace(NOT_SHOTS, ' ')).filter(namesOne)
  if (!named.length) return s
  if (!reel) return undefined
  const found = named.map((x) => clipsMentioned(x, reel))
  const stay = new Set(found.flat())
  // Something must stay that cannot be told on the reel: only what is asked for by name goes.
  const sure = found.every((x) => x.length) ? undefined : new Set(clipsMentioned(asks, reel))
  const all = reel.clips.map((_, i) => i + 1)
  const said = (s.clips ?? []).map((n) => (n < 0 ? all.length + n + 1 : n))
  const kept = s.do === 'keep_matching' ? clipsMentioned(s.text || s.match || '', reel) : said
  if (!kept.length) return undefined
  const gone = (s.do === 'remove' ? said : all.filter((n) => !kept.includes(n))).filter(
    (n) => !stay.has(n) && (!sure || sure.has(n)),
  )
  return gone.length ? { do: 'remove', clips: gone } : undefined
}

/**
 * Nothing leaves the reel unasked, whatever is planned: a shot only when the message gives one
 * up, a text only when it is about a text that goes, and never what it says must stay.
 * `goesOn`: the message before removed something, so "and the one after it" does too.
 */
const nothingLostUnasked = (
  steps: readonly EditStep[],
  request: string,
  now: { goesOn?: boolean; reel?: PlainReel },
): EditStep[] => {
  if (!request) return [...steps]
  const q = normalizeRequest(request)
  const { asks, stays } = forbidden(q)
  const goesOn = !!now.goesOn && !stays.length
  const shots = goesOn || asksShots(asks)
  const kept = stays.join(' . ')
  const says = (where: string, words: string | undefined) =>
    !!words?.trim() && where.includes(words.trim().toLowerCase())
  const textStays = (s: EditStep) =>
    says(kept, s.match) ||
    (!s.match && (TEXT_SAID.test(kept) || (TEXT_SAID.test(asks) && POINTED.test(kept))))
  const texts = (s: EditStep) =>
    goesOn ||
    (!textStays(s) &&
      TEXT_GOES.test(asks) &&
      (TEXT_SAID.test(asks) || says(asks, s.match) || POINTED.test(asks)))
  const cut = (side: RegExp) => goesOn || (CUTS_AN_END.test(asks) && !side.test(kept))
  return steps.flatMap((s) => {
    if (DROPS.has(s.do)) return shots ? (sparing(s, asks, stays, now.reel) ?? []) : []
    if (s.do === 'cut_start') return cut(/\b(?:start|beginning|intro|opening|front)\b/) ? s : []
    if (s.do === 'cut_end') return cut(/\b(?:end|ending|outro|finish|back)\b/) ? s : []
    if (s.do === 'remove_text') return texts(s) ? s : []
    if (s.do === 'edit_text')
      return TEXT_SAID.test(request) || says(q, s.match) || says(q, s.text) ? s : []
    return s
  })
}

const SECONDS = String.raw`\d+(?:\.\d+)? ?(?:s|secs?|seconds?)`
/** Whole requests with one possible meaning, whatever is on the reel. */
const PLAIN: readonly RegExp[] = [
  /^(undo|undo (that|it|this|the last (change|one|edit))|go back|redo|redo (that|it)|start over|revert( everything)?)$/,
  new RegExp(
    `^(?:make (?:it|this)|cut (?:it|this)(?: down)? to|edit (?:it|this) (?:to|under)|get (?:it|this) (?:to|under)|keep it under|under|below|max)? ?(?:under |below |exactly |about )?${SECONDS}(?: long)?$`,
  ),
  /^(add |turn on |put )?(captions|subtitles)$/,
  /^(remove|delete|cut|cut out) (the |all )?(silences?|pauses|filler words|fillers|ums)$/,
  /^(make (it|this) )?(a bit |a lot |much )?(brighter|darker)$/,
  /^(make (it|this) )?(more |less )?(cinematic|energetic|calm|vintage)$/,
  /^(remove|delete|no) (the )?music$/,
  /^(make the |turn the )?music (louder|quieter|up|down)$/,
  /^(bigger|smaller) (captions|subtitles)$/,
  /^(sync|cut)( the cuts| it)? (to|on) the (beat|beats|music)$/,
  /^(more|less)$/,
]

/** True for a short request the keywords read with certainty ("10 s", "undo", "brighter"). */
export function isPlainAsk(text: string, keywords: readonly ChatIntent[]): boolean {
  if (keywords.length !== 1) return false
  const q = normalizeRequest(text)
    .replace(/\b(please|pls|plz|thanks|thank you|hey|ok|okay|just|now)\b/g, ' ')
    .replace(/^ *(can|could|would) (you|u) /, '')
    .replace(/[^a-z0-9. ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.$/, '')
  return PLAIN.some((r) => r.test(q))
}
