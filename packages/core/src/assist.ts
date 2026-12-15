/**
 * "Ask to edit": the small set of editor operations a typed request can map to, the
 * normaliser for model output, and the keyword parser used when no language model is
 * installed (it runs anywhere, offline). The editor executes the actions as ONE undo step.
 */
import { normalizeRequest } from './spelling.ts'

export type EditAction =
  /**
   * Cut the reel down to about `seconds`: its best moments, or with `keepAll` every shot,
   * each one shorter ("under 5 seconds but don't cut any images").
   */
  | {
      op: 'length'
      seconds: number
      keepAll?: boolean
      /** The most it may be. */ atMost?: boolean
    }
  | { op: 'captions' }
  | { op: 'silences'; pace: 'natural' | 'tight' | 'fast' }
  | { op: 'fillers' }
  /** Punch-in zooms on key words, 0..1. */
  | { op: 'zoom'; intensity: number }
  /** Stronger opening: hook title over the first seconds plus a punch-in. */
  | { op: 'hook' }
  | { op: 'beats' }
  | { op: 'translate'; language: string }
  /** What is behind the subject of every main clip: cut out, blurred, or as filmed (`keep`). */
  | { op: 'background'; mode: 'remove' | 'blur' | 'keep' }
  /** AI clean voice on every clip with sound. */
  | { op: 'voice' }
  /**
   * Playback speed of the whole main track. `relative`: `factor` multiplies each clip's
   * speed now ("faster" 1.25, "a bit slower" 0.909), so the change always goes the asked
   * way; without it `factor` is the speed to set ("2x", "half speed", "normal speed").
   */
  | { op: 'speed'; factor: number; relative?: boolean }

export type EditOp = EditAction['op']

export const EDIT_OPS: readonly EditOp[] = [
  'length',
  'captions',
  'silences',
  'fillers',
  'zoom',
  'hook',
  'beats',
  'translate',
  'speed',
  'background',
  'voice',
]

/**
 * The operations the language model may pick. Background and voice are read by keywords only:
 * a small model mixes them up with "background music" and the volume.
 */
export const MODEL_EDIT_OPS: readonly EditOp[] = EDIT_OPS.filter(
  (o) => o !== 'background' && o !== 'voice',
)

/** Most actions one request may produce. */
export const MAX_EDIT_ACTIONS = 4

/** Languages the translator offers (ISO 639-1 → English name). */
export const LANGUAGES: Readonly<Record<string, string>> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  nl: 'Dutch',
  pl: 'Polish',
  tr: 'Turkish',
  ru: 'Russian',
  uk: 'Ukrainian',
  ar: 'Arabic',
  hi: 'Hindi',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Chinese',
  id: 'Indonesian',
  vi: 'Vietnamese',
  ga: 'Irish',
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const PACES = ['natural', 'tight', 'fast'] as const
const BACKGROUNDS = ['remove', 'blur', 'keep'] as const

const languageCode = (s: string): string | undefined => {
  const t = s.trim().toLowerCase()
  if (LANGUAGES[t]) return t
  for (const [code, name] of Object.entries(LANGUAGES))
    if (name.toLowerCase() === t || t.startsWith(name.toLowerCase().slice(0, 4))) return code
  return undefined
}

/**
 * Validates and clamps raw actions (from the model or the parser): unknown ops and
 * nonsense values drop, duplicates keep the first, at most MAX_EDIT_ACTIONS.
 */
export function normalizeActions(raw: unknown): EditAction[] {
  if (!Array.isArray(raw)) return []
  const out: EditAction[] = []
  const seen = new Set<string>()
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue
    const o = r as Record<string, unknown>
    const num = typeof o.number === 'number' ? o.number : Number(o.number ?? Number.NaN)
    const text = typeof o.text === 'string' ? o.text : ''
    let a: EditAction | undefined
    switch (o.op) {
      case 'length':
        if (Number.isFinite(num) && num >= 1)
          a = {
            op: 'length',
            seconds: clamp(Math.round(num * 10) / 10, 1, 180),
            ...(o.keepAll === true ? { keepAll: true } : {}),
            ...(o.atMost === true ? { atMost: true } : {}),
          }
        break
      case 'silences':
        a = {
          op: 'silences',
          pace: (PACES as readonly string[]).includes(text)
            ? (text as (typeof PACES)[number])
            : 'tight',
        }
        break
      case 'zoom':
        a = {
          op: 'zoom',
          intensity:
            Number.isFinite(num) && num > 0 ? clamp(num > 1 ? num / 100 : num, 0.1, 1) : 0.5,
        }
        break
      case 'translate': {
        const code = languageCode(text)
        if (code) a = { op: 'translate', language: code }
        break
      }
      case 'speed': {
        // A relative change needs a direction (1 is no change); a speed to set needs a value.
        const relative = o.relative === true || text === 'relative'
        if (Number.isFinite(num) && num > 0 && !(relative && num === 1))
          a = {
            op: 'speed',
            factor: Math.round(clamp(num, 0.25, 4) * 1000) / 1000,
            ...(relative ? { relative } : {}),
          }
        break
      }
      case 'background': {
        const mode = BACKGROUNDS.find((m) => m === text)
        if (mode) a = { op: 'background', mode }
        break
      }
      case 'captions':
      case 'fillers':
      case 'hook':
      case 'beats':
      case 'voice':
        a = { op: o.op }
        break
    }
    if (!a || seen.has(a.op)) continue
    seen.add(a.op)
    out.push(a)
    if (out.length >= MAX_EDIT_ACTIONS) break
  }
  return out
}

const WORD_NUMBERS: Record<string, number> = {
  five: 5,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  'half a minute': 30,
  'a minute': 60,
  'one minute': 60,
  sixty: 60,
  'forty five': 45,
  'forty-five': 45,
}

const SHOTS = String.raw`(?:images?|photos?|pictures?|pics?|clips?|shots?|videos?|stills?)`
/**
 * Asks to keep every shot ("I do not want to cut any images", "all these images should fit",
 * "fit all the photos in", "without losing any pics").
 */
const KEEP_ALL = new RegExp(
  [
    String.raw`\b(?:i )?(?:don'?t|do not|never|without|not)\s+(?:want(?:ing)? (?:to |you to )?|wanna )?(?:cut(?:ting)?|remov(?:e|ing)|delet(?:e|ing)|los(?:e|ing)|drop(?:ping)?|skip(?:ping)?)(?: out)? (?:any|a single|one)(?: of)?(?: the| my| these| those)? ${SHOTS}\b`,
    String.raw`\b(?:fit|fitting|keep|keeping|include|including|use|using|show|showing|squeeze|with)(?: in)? (?:all|every|each)(?: of)?(?: the| my| these| those)? ${SHOTS}\b`,
    String.raw`\b(?:all|every|each)(?: of)?(?: the| my| these| those)? ${SHOTS} (?:should|must|need to|needs to|have to|has to|to|still) (?:still |all )?(?:fit|stay|be (?:in|there|used|kept|shown|included)|show|stay in)\b`,
  ].join('|'),
  'g',
)

/** Whether a request says no shot may be dropped. */
export const keepsEveryShot = (text: string): boolean =>
  normalizeRequest(text).search(KEEP_ALL) >= 0

/** A normalized request without the asks to keep every shot (they narrow a length, no more). */
export const withoutKeepAll = (q: string): string => q.replace(KEEP_ALL, ' ')

/**
 * Whether a length is the most the reel may be ("under 10 s", "fit it in 5 seconds") rather
 * than the length to have ("make it 12 seconds"), which also makes a shorter reel longer.
 */
export const asksLimit = (text: string): boolean =>
  /\b(under|below|less than|within|in|max|maximum|at most|no more than|no longer than|up to|shorter|only|fit|fits|cut|shorten|trim|keep)\b/.test(
    normalizeRequest(text),
  )

/** Seconds named in a request ("15 s", "20 seconds", "1 min", "half a minute"). */
const secondsIn = (q: string): number | undefined => {
  // "Below 15 seconds, under 10 would be ideal": the tighter limit meets both.
  const limits = [
    ...q.matchAll(
      /\b(?:under|below|less than|within|max|at most)(?: like| about| around)? (\d+(?:\.\d+)?)(?: ?(?:s|secs?|seconds?)\b|(?! ?(?:m|mins?|minutes?|x|%|\d)\b))/g,
    ),
  ].map((l) => Number(l[1]))
  if (limits.length > 1) return Math.min(...limits)
  const m = /(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes)?\b/.exec(q)
  if (m) {
    const n = Number(m[1])
    return m[2]?.startsWith('m') ? n * 60 : n
  }
  for (const [w, n] of Object.entries(WORD_NUMBERS)) if (q.includes(w)) return n
  return undefined
}

/** Seconds taken off somewhere ("the first 2 secs", "2 seconds off clip 3", "pehle 2 second"). */
export const EDGE_SECONDS =
  /\b(first|last|final|opening|beginning|end|start|pehle|pehla|aakhri)\b[^,.]*?\b\d+(\.\d+)? ?(s|secs?|seconds?)\b|\b\d+(\.\d+)? ?(s|secs?|seconds?) (off|from)\b/

/** Comparative speed words: the change is relative to the speed now. */
const FASTER =
  /\b(speed (it |this |that |everything |things |the (video|reel|whole thing) )?up|sped up|faster|quicker|fast[- ]forward)\b/
const SLOWER =
  /\b(slow (it |this |that |everything |things |the (video|reel|whole thing) )?down|slowed down|slower)\b/

/**
 * The whole-reel speed a request asks for, or undefined: a speed to set ("2x", "half
 * speed", "normal speed") or a change of the speed now ("faster", "a bit slower", "twice
 * as fast"), sized by the words around it ("a bit" a small step, "way" a big one).
 */
export const speedAsk = (q: string): { number: number; relative?: true } | undefined => {
  const x = /\b(\d+(?:\.\d+)?) ?x\b|\bx ?(\d+(?:\.\d+)?)\b/.exec(q)
  if (x) return { number: Number(x[1] ?? x[2]) }
  if (/\bhalf (the )?speed\b/.test(q)) return { number: 0.5 }
  if (/\b(normal|regular|real[- ]time|original|usual) speed\b/.test(q)) return { number: 1 }
  if (/\b(twice|two times) as slow\b|\bhalf as fast\b/.test(q))
    return { number: 0.5, relative: true }
  if (/\bdouble (the )?speed\b|\b(twice|two times) as fast\b/.test(q))
    return { number: 2, relative: true }
  const faster = FASTER.test(q)
  if (faster === SLOWER.test(q)) return undefined
  const step = /\b(a (bit|little|touch|tad|smidge)|slightly|little bit|tiny bit)\b/.test(q)
    ? 1.1
    : /\b(much|way|a lot|lots|loads|super|really)\b/.test(q)
      ? 1.5
      : 1.25
  return { number: Math.round((faster ? step : 1 / step) * 1000) / 1000, relative: true }
}

/**
 * A model's whole-reel speed made to follow the request: the model has no way to say
 * "relative", so a comparative ask ("a bit faster", "slow it down") becomes a relative
 * change in the asked direction (the model's factor kept when it goes that way, else the
 * keyword step). A speed to set ("2x") stays as the model read it.
 */
export const fixSpeedReading = (actions: readonly EditAction[], text: string): EditAction[] => {
  const s = speedAsk(` ${normalizeRequest(text)} `)
  if (!s?.relative) return [...actions]
  return actions.map((a) => {
    if (a.op !== 'speed') return a
    const up = s.number > 1
    const factor = a.factor !== 1 && a.factor > 1 === up ? a.factor : s.number
    return { op: 'speed', factor, relative: true }
  })
}

const BACKDROP = String.raw`(?:background|backdrop|bg)`
/** "Background music", "bg noise": sound, not the picture behind the subject. */
const BACKGROUND_SOUND =
  /\b(?:background|bg) (?:noises?|sounds?|hum|hiss|music|audio|chatter|voices?|songs?|track)\b/g

/** What a request wants behind the subject, or undefined. */
export const backgroundAsk = (q: string): 'remove' | 'blur' | 'keep' | undefined => {
  const t = q.replace(BACKGROUND_SOUND, ' ')
  const has = (re: string) => new RegExp(re).test(t)
  if (!has(String.raw`\b${BACKDROP}\b`)) return undefined
  const OFF = String.raw`(?:remove|undo|delete|turn off|switch off|get rid of|take off|stop)`
  if (
    has(
      String.raw`\b(?:put|bring|get|give|want|need|add)\b[^,.]*\b${BACKDROP}\b[^,.]*\bback\b|\b(?:put|bring|get|give me) back\b[^,.]*\b${BACKDROP}\b|\brestore\b[^,.]*\b${BACKDROP}\b|\b(?:original|normal|real) ${BACKDROP}\b|\bunblur|\b${OFF}\b[^,.]*\bblur`,
    )
  )
    return 'keep'
  if (has(String.raw`\bblur\w*\b[^,.]*\b${BACKDROP}\b|\b${BACKDROP}\b[^,.]*\bblur`)) return 'blur'
  if (
    has(
      String.raw`\b(?:remove|delete|erase|cut|cut out|take out|take away|take off|get rid of|drop|lose)\b (?:out )?(?:(?:the|my|this|that|all|whole|entire|video|photo|cat|dog)(?:'s)? )*${BACKDROP}\b|\b(?:no|transparent) ${BACKDROP}\b|\b${BACKDROP} (?:remov|gone|off\b)`,
    )
  )
    return 'remove'
  return undefined
}

const VOICE_ASK =
  /\b(?:clean|clear|enhance|improve)(?: up)? (?:(?:the|my|our|this|up|background) )*(?:voices?|audio|sound|speech|mic|noise)\b|\b(?:remove|reduce|delete|cut|cut out|kill|get rid of|take out|less|lower|no)\b(?: out| down)? (?:(?:the|all|any|this|that|some|annoying|background|bg|wind|room|fan|street|traffic) )*(?:noises?|hum|hiss|hissing|wind)\b|\b(?:denoise|noise (?:reduction|removal|cancel\w*))\b/

/** Standalone localized subtitle commands. Extra instructions still need the full planner. */
export const isLocalizedCaptionCommand = (text: string): boolean =>
  /^(?:f(?:ü|ue|u)ge untertitel hinzu|untertitel hinzuf(?:ü|ue|u)gen|(?:coloca|coloque|adiciona|adicione) (?:as )?legendas|(?:ajoute|ajoutez) (?:des )?sous[- ]titres|(?:pon|ponle|añade|agrega) subt[íi]tulos)(?: por favor| bitte)?[.!?]*$/u.test(
    text.trim().toLowerCase(),
  )

/**
 * Keyword parser: maps a short request to actions without a model. Handles several asks in
 * one sentence ("add captions and remove silences").
 */
export function parseEditRequest(text: string): EditAction[] {
  if (isLocalizedCaptionCommand(text)) return [{ op: 'captions' }]
  const q = ` ${normalizeRequest(text)} `
  const raw: Array<Record<string, unknown>> = []
  const translate =
    /\b(translate|translation|in (\w+) captions|captions in (\w+)|subtitles in (\w+))\b/.exec(q)
  if (translate) {
    const lang = /\b(?:to|into|in)\s+([a-z]+)/.exec(q.slice(translate.index))?.[1] ?? ''
    raw.push({ op: 'translate', text: lang })
  }
  if (/\b(um+s?|uh+s?|fillers?|filler words?|erm+s?)\b/.test(q)) raw.push({ op: 'fillers' })
  if (/\b(silen\w*|pauses?|dead air|gaps?)\b/.test(q))
    raw.push({ op: 'silences', text: /\b(fast|aggressive|all)\b/.test(q) ? 'fast' : 'tight' })
  if (/\b(hook|opening|intro|first (few )?seconds|grab attention|punch(y|ier) start)\b/.test(q))
    raw.push({ op: 'hook' })
  if (/\b(zoom|punch[- ]?ins?|key ?words?|emphasi[sz]e)\b/.test(q))
    raw.push({
      op: 'zoom',
      number: /\b(subtle|light|gentle|little)\b/.test(q)
        ? 0.25
        : /\b(strong|big|hard|more)\b/.test(q)
          ? 0.85
          : 0.5,
    })
  if (!translate && /\b(captions?|subtitles?|subs|transcri\w*)\b/.test(q))
    raw.push({ op: 'captions' })
  if (/\b(beats?|rhythm|on the beat|music sync)\b/.test(q)) raw.push({ op: 'beats' })
  const background = backgroundAsk(q)
  if (background) raw.push({ op: 'background', text: background })
  if (VOICE_ASK.test(q)) raw.push({ op: 'voice' })
  const speed = speedAsk(q)
  if (speed) raw.push({ op: 'speed', ...speed })
  const lengthAsk =
    /\b(make it|cut (it )?to|shorten( it)? to|trim( it)? to|under|max|only|keep)\b|\blong\b|\bshort(er)?\b/.test(
      q,
    )
  // "Cut the first 3 seconds" is a cut at one end of the reel, not a 3 s reel.
  const edge = EDGE_SECONDS.test(q)
  const secs = speed || edge ? undefined : secondsIn(q)
  // A bare duration ("15s", "30 sec max") is a length too.
  const bare =
    /^ (under |max |only |just )?\d+(\.\d+)? ?(s|secs?|seconds?|mins?|minutes?)( (max|only|long|please))* $/
  if (secs !== undefined && (lengthAsk || / s(ec\w*)?\b| min/.test(q) || bare.test(q)))
    raw.push({ op: 'length', number: secs, keepAll: keepsEveryShot(text) })
  else if (/\b(shorter|shorten|tighter|best (bits|parts|moments)|highlights?)\b/.test(q))
    raw.push({ op: 'length', number: 30 })
  return normalizeActions(raw)
}

/** One line per action, for the confirmation step. */
export function describeAction(a: EditAction): string {
  switch (a.op) {
    case 'length':
      return a.keepAll
        ? `Fit every shot in ${a.seconds} s`
        : `Cut to about ${a.seconds} s (best moments)`
    case 'captions':
      return 'Add captions'
    case 'silences':
      return `Remove silences (${a.pace})`
    case 'fillers':
      return 'Remove filler words'
    case 'zoom':
      return `Zoom in on key words (${Math.round(a.intensity * 100)} %)`
    case 'hook':
      return 'Stronger hook: title on the opening and a punch-in'
    case 'beats':
      return 'Cut on the beat of the music'
    case 'translate':
      return `Translate captions to ${LANGUAGES[a.language] ?? a.language}`
    case 'background':
      return a.mode === 'remove'
        ? 'Remove the background'
        : a.mode === 'blur'
          ? 'Blur the background'
          : 'Bring the background back'
    case 'voice':
      return 'Clean voice'
    case 'speed':
      return a.relative
        ? `${a.factor < 1 ? 'Slower' : 'Faster'} playback (×${a.factor})`
        : `Set speed to ${a.factor}×`
  }
}
