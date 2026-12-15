/**
 * Reel chat: talk to the editor about a finished reel ("make it more cinematic", "put the
 * best shot first", "undo that"). A request becomes a few `ChatIntent`s — by the keyword
 * parser here (instant, offline), or by the local model for free phrasing — and the editor
 * turns intents into concrete edits (ops/style.ts plus the Ask-to-edit operations), applied
 * as ONE undo step per turn. The conversation is stored per project on the host.
 */
import { z } from 'zod'
import {
  EDIT_OPS,
  MODEL_EDIT_OPS,
  isLocalizedCaptionCommand,
  keepsEveryShot,
  withoutKeepAll,
  MAX_EDIT_ACTIONS,
  normalizeActions,
  parseEditRequest,
  describeAction,
  type EditAction,
  type EditOp,
} from './assist.ts'
import { MusicMood } from './music.ts'
import { CLIP_SPEED_MAX, CLIP_SPEED_MIN, LOOK_IDS, type LookId } from './ops/style.ts'
import { EDIT_STYLE_IDS, type EditStyleId } from './ops/editstyle.ts'
import { MAX_STEPS, readSteps, type EditStep } from './director.ts'
import { normalizeRequest } from './spelling.ts'

/* ------------------------------------------------------------------ intents */

export type ChatIntent =
  /** A whole look, `amount` steps (+ more, - less). */
  | { kind: 'look'; look: LookId; amount: number }
  | { kind: 'brightness'; amount: number }
  /** Shorter / longer; `seconds` when a length was named. */
  | { kind: 'length'; direction: 'shorter' | 'longer' }
  /** A new royalty-free track (optionally in a mood). */
  | { kind: 'music'; mood?: MusicMood; /** What to search for ("90s hip hop"). */ query?: string }
  /** A music option on the current bed (volume, ducking, where the song starts…). */
  | { kind: 'musicSet'; setting: MusicSetting }
  | { kind: 'bestFirst' }
  /**
   * Text size. `target`: "titles" when the request named a title / heading / hook, "captions"
   * when it named the captions; none ("bigger text") = whichever the reel has.
   */
  | { kind: 'captionSize'; amount: number; target?: 'titles' | 'captions' }
  /** 1-based clip number, -1 = the last clip. */
  | { kind: 'removeClip'; index: number }
  | { kind: 'keepOnly'; query?: string; media?: 'image' | 'video' }
  /** One clip (`index` as in removeClip) cut to `seconds`, or to about 70 % without one. */
  | { kind: 'clipTrim'; index: number; seconds?: number }
  /**
   * One clip played at `factor` (0.5 = slow motion, 2 = double speed). `relative`: `factor`
   * multiplies the clip's current speed instead ("slower" 0.67, "speed up" 1.5), so the
   * change always goes the asked way. Stored intents without it are absolute.
   */
  | { kind: 'clipSpeed'; index: number; factor: number; relative?: boolean }
  | { kind: 'clipMute'; index: number }
  /** One clip moved to the start or the end of the reel. */
  | { kind: 'clipMove'; index: number; to: 'start' | 'end' }
  /** One of the Ask-to-edit operations (captions, silences, length in seconds…). */
  | { kind: 'edit'; action: EditAction }
  /**
   * A text on the reel at the start or the end (it replaces a text already there). Empty
   * `text`: the creator did not say what it should say yet (the editor asks).
   */
  | { kind: 'addText'; text: string; at?: 'start' | 'end' }
  /**
   * Texts (titles, hooks) moved on screen or in time; `query`: the words of one text.
   * `captions`: the captions instead (on screen only).
   */
  | { kind: 'textMove'; to: TextPlace; query?: string; captions?: boolean; all?: boolean }
  /** Texts (titles, hooks) removed; `query`: the words of one text. */
  | { kind: 'removeText'; query?: string; all?: boolean }
  /**
   * The words of a text already on the reel changed in place ("change the text to Goa",
   * "the title should say Day 1"): it keeps its time, place and look. `query`: the words
   * of the text meant; empty `text`: the creator has not said the new words yet.
   */
  | { kind: 'editText'; text: string; query?: string }
  /** The next caption style of the gallery (a different look for the captions). */
  | { kind: 'captionStyle' }
  /** Fewer (-1), no (-2) or more (+1) transitions between the shots. */
  | { kind: 'transitions'; amount: number }
  /** The zoom / motion taken off the reel, or off one clip (`index`, 1-based, -1 the last). */
  | { kind: 'noZoom'; index?: number }
  /** The music bed louder (+) or quieter (-), `amount` steps. */
  | { kind: 'musicVolume'; amount: number }
  /** `seconds` cut off the start or the end of the reel ("cut the first 2 secs"). */
  | { kind: 'cutEdge'; edge: 'start' | 'end'; seconds: number }
  /**
   * "No, I meant…": the previous turn is undone first. `index`: the clip the creator meant,
   * for the previous turn's one-clip asks ("no, the second one"); the other intents of the
   * turn are the corrected ask ("I meant brighter").
   */
  | { kind: 'correct'; index?: number }
  /** One step of the director's plan (director.ts). */
  | { kind: 'do'; step: EditStep }
  /** The length of the whole reel, to the frame (`atMost`: "under 5 s"). */
  | { kind: 'fit'; seconds: number; atMost?: boolean }
  /** The whole edit made again from the clips (Auto edit). */
  | { kind: 'autoEdit'; style?: EditStyleId; seconds?: number }
  /** Conversation control. */
  | { kind: 'more' }
  | { kind: 'less' }
  /**
   * The latest `count` (default 1) turns undone; with `match`, only the earlier turn whose
   * message has those words, and what came after it stays.
   */
  | { kind: 'undo'; count?: number; match?: string }
  /** The latest undone turn done again. */
  | { kind: 'redo' }
  | { kind: 'revert' }

export type ChatIntentKind = ChatIntent['kind']

/**
 * Music options the chat understands, with their intent names: the bed louder / quieter,
 * ducked under speech (or not), started at its chorus / drop or its beginning, removed, and
 * the footage's own sound louder / quieter / off.
 */
export const MUSIC_SETTINGS = {
  louder: 'music_louder',
  quieter: 'music_quieter',
  duck: 'music_duck',
  noDuck: 'music_no_duck',
  drop: 'music_from_drop',
  start: 'music_from_start',
  remove: 'music_remove',
  originalLouder: 'original_louder',
  originalQuieter: 'original_quieter',
  originalOff: 'original_off',
} as const
export type MusicSetting = keyof typeof MUSIC_SETTINGS
const MUSIC_SETTING_OF: Readonly<Record<string, MusicSetting>> = Object.fromEntries(
  Object.entries(MUSIC_SETTINGS).map(([k, v]) => [v, k as MusicSetting]),
)

/** Where a text can be moved: on screen (top / middle / bottom) or in time (start / end). */
export const TEXT_PLACES = ['top', 'middle', 'bottom', 'start', 'end'] as const
export type TextPlace = (typeof TEXT_PLACES)[number]

/** Flat intent names the model may emit (grammar enum) and the parser produces. */
export const CHAT_INTENT_NAMES = [
  ...LOOK_IDS,
  'brighter',
  'darker',
  'shorter',
  'longer',
  'music',
  ...Object.values(MUSIC_SETTINGS),
  'best_first',
  'bigger_captions',
  'smaller_captions',
  'remove_clip',
  'keep_only',
  'clip_trim',
  'clip_speed',
  'clip_faster',
  'clip_slower',
  'clip_mute',
  'clip_to_start',
  'clip_to_end',
  'add_text',
  'move_text',
  'remove_text',
  'edit_text',
  'caption_style',
  'transitions',
  'remove_zoom',
  'cut_start',
  'cut_end',
  'correct',
  'more',
  'less',
  'undo',
  'redo',
  'revert',
  ...MODEL_EDIT_OPS,
] as const
export type ChatIntentName = (typeof CHAT_INTENT_NAMES)[number]

/** Most intents one turn may carry. */
export const MAX_CHAT_INTENTS = MAX_STEPS

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const isLook = (s: string): s is LookId => (LOOK_IDS as readonly string[]).includes(s)
const isEditOp = (s: string): s is EditOp => (EDIT_OPS as readonly string[]).includes(s)
const MOODS = MusicMood.options

/** Step count from a raw number: 0/NaN → 1, sign kept, at most 3 steps. */
const steps = (n: number): number =>
  Number.isFinite(n) && n !== 0 ? clamp(Math.round(n), -3, 3) || Math.sign(n) : 1

/** How much "faster" / "slower" changes a clip's speed when no amount is named. */
const SPEED_STEP = 1.5

/**
 * The multiplier of clip_faster / clip_slower from a raw "times" number (2 = twice as
 * fast / slow; a fraction is read as its inverse; 0, 1 or none = one SPEED_STEP).
 */
const speedChange = (n: number, slower: boolean): number => {
  const times = !Number.isFinite(n) || n <= 0 || n === 1 ? SPEED_STEP : n > 1 ? n : 1 / n
  const m = clamp(times, 1.1, CLIP_SPEED_MAX / CLIP_SPEED_MIN)
  return Math.round((slower ? 1 / m : m) * 1000) / 1000
}

/** Intents that act on one clip of the main track (`index`: 1-based, -1 = the last). */
export type ClipIntent = Extract<ChatIntent, { index: number }>
const CLIP_KINDS: ReadonlySet<ChatIntentKind> = new Set([
  'removeClip',
  'clipTrim',
  'clipSpeed',
  'clipMute',
  'clipMove',
])
export const isClipIntent = (i: ChatIntent): i is ClipIntent => CLIP_KINDS.has(i.kind)

/** A clip position from a raw number: 1-based, any negative = the last clip, else undefined. */
const clipPosition = (n: number): number | undefined =>
  Number.isFinite(n) && Math.round(n) !== 0
    ? Math.round(n) < 0
      ? -1
      : clamp(Math.round(n), 1, 500)
    : undefined

/** A text place from a word ("top", "centre", "beginning"…), or undefined. */
const textPlaceOf = (word: string): TextPlace | undefined => {
  const w = word.toLowerCase().trim()
  if (/^(top|upper|up|higher)$/.test(w)) return 'top'
  if (/^(middle|center|centre)$/.test(w)) return 'middle'
  if (/^(bottom|lower|down)$/.test(w)) return 'bottom'
  if (/^(start|beginning|front|opening|intro)$/.test(w)) return 'start'
  if (/^(end|ending|outro|finish)$/.test(w)) return 'end'
  return undefined
}

/** A stable key: one intent per key per turn (the first wins). */
const keyOf = (i: ChatIntent): string =>
  i.kind === 'look'
    ? `look:${i.look}`
    : i.kind === 'edit'
      ? `edit:${i.action.op}`
      : i.kind === 'musicSet'
        ? `musicSet:${i.setting}`
        : isClipIntent(i)
          ? `${i.kind}:${i.index}`
          : i.kind === 'cutEdge'
            ? `cutEdge:${i.edge}`
            : i.kind === 'do'
              ? `do:${JSON.stringify(i.step)}`
              : i.kind

/**
 * Validates raw intents `{ intent, number, text, clip }` (from the model or the parser):
 * unknown names drop, values are clamped, duplicates keep the first, at most
 * MAX_CHAT_INTENTS. `clip` is the clip position of the clip intents (remove_clip also takes
 * it from `number`). Control intents (more/less/undo/revert) are only kept alone.
 */
export function normalizeIntents(raw: unknown): ChatIntent[] {
  if (!Array.isArray(raw)) return []
  const out: ChatIntent[] = []
  const seen = new Set<string>()
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue
    const o = r as Record<string, unknown>
    const name = typeof o.intent === 'string' ? o.intent : ''
    const num = typeof o.number === 'number' ? o.number : Number(o.number ?? Number.NaN)
    const text = typeof o.text === 'string' ? o.text.trim().slice(0, 60) : ''
    const clip = clipPosition(typeof o.clip === 'number' ? o.clip : Number(o.clip ?? Number.NaN))
    // The words of one text a text intent is about (from the keyword parser).
    const query =
      typeof o.query === 'string' && o.query.trim() ? o.query.trim().slice(0, 60) : undefined
    let i: ChatIntent | undefined
    const setting = Object.hasOwn(MUSIC_SETTING_OF, name) ? MUSIC_SETTING_OF[name] : undefined
    if (setting && setting !== 'louder' && setting !== 'quieter') i = { kind: 'musicSet', setting }
    else if (isLook(name)) i = { kind: 'look', look: name, amount: steps(num) }
    else
      switch (name) {
        case 'brighter':
          i = { kind: 'brightness', amount: Math.abs(steps(num)) }
          break
        case 'darker':
          i = { kind: 'brightness', amount: -Math.abs(steps(num)) }
          break
        case 'shorter':
        case 'longer':
          i = { kind: 'length', direction: name }
          break
        case 'music': {
          const mood = MOODS.find((m) => m === text.toLowerCase())
          i = { kind: 'music', ...(mood ? { mood } : {}), ...(query ? { query } : {}) }
          break
        }
        case 'do': {
          const [step] = readSteps([o.step])
          if (step) i = { kind: 'do', step }
          break
        }
        case 'fit':
          if (Number.isFinite(num) && num >= 1)
            i = {
              kind: 'fit',
              seconds: clamp(Math.round(num * 100) / 100, 1, 600),
              ...(o.atMost === true ? { atMost: true } : {}),
            }
          break
        case 'auto_edit': {
          const style = EDIT_STYLE_IDS.find((x) => x === text)
          i = {
            kind: 'autoEdit',
            ...(style ? { style } : {}),
            ...(Number.isFinite(num) && num >= 1 ? { seconds: clamp(num, 1, 180) } : {}),
          }
          break
        }
        case 'best_first':
          i = { kind: 'bestFirst' }
          break
        case 'bigger_captions':
        case 'smaller_captions': {
          const amount = Math.abs(steps(num)) * (name === 'bigger_captions' ? 1 : -1)
          const target = text === 'titles' || text === 'captions' ? text : undefined
          i = { kind: 'captionSize', amount, ...(target ? { target } : {}) }
          break
        }
        case 'remove_clip': {
          const index = clip ?? clipPosition(num)
          if (index !== undefined) i = { kind: 'removeClip', index }
          break
        }
        case 'clip_trim':
          if (clip !== undefined)
            i =
              Number.isFinite(num) && num > 0
                ? {
                    kind: 'clipTrim',
                    index: clip,
                    seconds: clamp(Math.round(num * 10) / 10, 0.5, 600),
                  }
                : { kind: 'clipTrim', index: clip }
          break
        case 'clip_speed':
          if (clip !== undefined && Number.isFinite(num) && num > 0)
            i = {
              kind: 'clipSpeed',
              index: clip,
              factor: clamp(Math.round(num * 100) / 100, CLIP_SPEED_MIN, CLIP_SPEED_MAX),
            }
          break
        case 'clip_faster':
        case 'clip_slower':
          if (clip !== undefined)
            i = {
              kind: 'clipSpeed',
              index: clip,
              factor: speedChange(num, name === 'clip_slower'),
              relative: true,
            }
          break
        case 'clip_mute':
          if (clip !== undefined) i = { kind: 'clipMute', index: clip }
          break
        case 'clip_to_start':
        case 'clip_to_end':
          if (clip !== undefined)
            i = { kind: 'clipMove', index: clip, to: name === 'clip_to_start' ? 'start' : 'end' }
          break
        case 'keep_only': {
          const t = text.toLowerCase()
          const media = /\b(photo|picture|image|pic|still)s?\b/.test(t)
            ? ('image' as const)
            : /\b(video|clip|footage)s?\b/.test(t)
              ? ('video' as const)
              : undefined
          const query = t
            .replace(
              /\b(the|my|only|photos?|pictures?|images?|pics?|stills?|videos?|clips?|footage|shots?|ones?)\b/g,
              ' ',
            )
            .replace(/[^a-z0-9 ]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
          if (media || query)
            i = { kind: 'keepOnly', ...(query ? { query } : {}), ...(media ? { media } : {}) }
          break
        }
        case 'add_text': {
          // number: 1 = at the end, -1 = at the start, else the first free of the two.
          const at = num === 1 ? 'end' : num === -1 ? 'start' : undefined
          i = { kind: 'addText', text, ...(at ? { at } : {}) }
          break
        }
        case 'move_text': {
          const to = textPlaceOf(text)
          const captions = o.captions === true && to !== 'start' && to !== 'end'
          if (to)
            i = {
              kind: 'textMove',
              to,
              ...(query && !captions ? { query } : {}),
              ...(captions ? { captions } : {}),
              ...(o.all === true && !captions ? { all: true } : {}),
            }
          break
        }
        case 'remove_text':
          i = {
            kind: 'removeText',
            ...((query ?? text) ? { query: query ?? text } : {}),
            ...(o.all === true ? { all: true } : {}),
          }
          break
        case 'edit_text':
          i = { kind: 'editText', text, ...(query ? { query } : {}) }
          break
        case 'caption_style':
          i = { kind: 'captionStyle' }
          break
        case 'transitions':
          i = { kind: 'transitions', amount: num <= -2 ? -2 : num < 0 ? -1 : 1 }
          break
        case 'remove_zoom':
          i = { kind: 'noZoom', ...(clip !== undefined ? { index: clip } : {}) }
          break
        case 'music_louder':
        case 'music_quieter':
          i = {
            kind: 'musicVolume',
            amount: Math.abs(steps(num)) * (name === 'music_louder' ? 1 : -1),
          }
          break
        case 'cut_start':
        case 'cut_end':
          if (Number.isFinite(num) && num > 0)
            i = {
              kind: 'cutEdge',
              edge: name === 'cut_start' ? 'start' : 'end',
              seconds: clamp(Math.round(num * 10) / 10, 0.1, 600),
            }
          break
        case 'correct':
          i = { kind: 'correct', ...(clip !== undefined ? { index: clip } : {}) }
          break
        case 'undo': {
          const count = Number.isFinite(num) && num > 1 ? clamp(Math.round(num), 2, 10) : 0
          i = { kind: 'undo', ...(count ? { count } : {}) }
          break
        }
        case 'more':
        case 'less':
        case 'redo':
        case 'revert':
          i = { kind: name }
          break
        default:
          if (isEditOp(name)) {
            const [action] = normalizeActions([
              {
                op: name,
                number: num,
                text,
                ...(o.relative === true ? { relative: true } : {}),
                ...(o.keepAll === true ? { keepAll: true } : {}),
                ...(o.atMost === true ? { atMost: true } : {}),
              },
            ])
            if (action) i = { kind: 'edit', action }
          }
      }
    if (!i || seen.has(keyOf(i))) continue
    seen.add(keyOf(i))
    out.push(i)
    if (out.length >= MAX_CHAT_INTENTS) break
  }
  const control = out.find(isControl)
  if (control) return [control]
  // A correction undoes the previous turn before anything else of this one.
  const correct = out.find((i) => i.kind === 'correct')
  if (!correct) return out
  // A correction that says neither the clip nor the new ask is nothing to act on.
  if (out.length === 1 && correct.kind === 'correct' && correct.index === undefined) return []
  return [correct, ...out.filter((i) => i !== correct)]
}

/** Conversation control: answered alone, never mixed with edits. */
const isControl = (i: ChatIntent): boolean =>
  i.kind === 'undo' ||
  i.kind === 'redo' ||
  i.kind === 'revert' ||
  i.kind === 'more' ||
  i.kind === 'less'

/* ------------------------------------------------------------------ keyword parser */

const ORDINALS: Record<string, number> = {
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
  last: -1,
  final: -1,
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
}

/** Any mention of one clip or part of the reel, numbered or not ("this shot", "the middle"). */
const CLIP_MENTION =
  /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|final|\d+(st|nd|rd|th)|this|that|middle|opening|ending)\b ?(clip|shot|photo|picture|pic|video|scene|part|bit|one)\b|\b(clip|shot|scene|video|photo|pic) (#|number )?\d+\b|\bthe \d+(st|nd|rd|th)\b|\bin the (middle|end)\b/

/** Where one ask ends and the next begins. */
const CLAUSES = /,|;|\.\s|\bthen\b|\band\b|\balso\b|\bplus\b/

/** A numbered clip: "the second clip", "the 3rd shot", "the last one", "clip 2", "shot #3". */
const CLIP_REF = new RegExp(
  `\\b(?:the )?(?:(${Object.keys(ORDINALS).join('|')})|(\\d{1,3})(?:st|nd|rd|th)) (?:wal[ai] )?(?:clip|shot|video|photo|picture|pic|image|scene|one)\\b` +
    `|\\b(?:clip|shot|scene|video|photo|picture|pic|image) (?:number |#)?(\\d{1,3}|${Object.keys(NUMBER_WORDS).join('|')})\\b` +
    // A bare ordinal closing a clause ("remove the 2nd clip and slow down the 3rd").
    `|\\bthe (?:(${Object.keys(ORDINALS).join('|')})|(\\d{1,3})(?:st|nd|rd|th)) *$`,
)

/** The clip a clause names (1-based, -1 = the last) and the clause without the reference. */
const clipRefOf = (t: string): { index: number; rest: string } | undefined => {
  const m = CLIP_REF.exec(t)
  if (!m) return undefined
  const word = m[1] ?? m[4]
  const digits = m[2] ?? m[5]
  const index = word
    ? ORDINALS[word]
    : digits
      ? Number(digits)
      : (NUMBER_WORDS[m[3] ?? ''] ?? Number(m[3]))
  if (!index || !Number.isFinite(index)) return undefined
  return {
    index,
    rest: `${t.slice(0, m.index)} ${t.slice(m.index + m[0].length)}`.replace(/\s+/g, ' '),
  }
}

/** The clip a "remove the 3rd clip" / "delete clip 2" / "drop the last one" asks to remove. */
const removedClip = (q: string): number | undefined => {
  const m =
    /\b(?:remove|delete|drop|cut|lose|get rid of|take out)\b(?: the)? (?:(\d+)(st|nd|rd|th)?|(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|final))\b ?(clip|shot|photo|picture|pic|video|image|one|scene)?/.exec(
      q,
    )
  // "remove 2 clips", "remove the last 2 clips": a count of clips, not clip 2 / the last one.
  const several =
    m &&
    /^(s\b|\s?(\d+|two|three|four|five|six|seven|eight|nine|ten|few|couple)\b)/.test(
      q.slice(m.index + m[0].length),
    )
  if (m && !several && (m[4] || m[3] || m[2])) {
    const n = m[1] ? Number(m[1]) : (ORDINALS[m[3] ?? ''] ?? 0)
    if (n) return n
  }
  const ref =
    /\b(?:remove|delete|drop|cut|lose|get rid of|take out) (?:clip|shot|scene|video|photo|picture|pic) (?:number |#)?(\d{1,3})\b/.exec(
      q,
    )
  return ref ? Number(ref[1]) || undefined : undefined
}

const SLOW_MO = /\bslo(w)?[- ]?mo(tion)?\b|\bslow(ed)?[- ]motion\b/

/**
 * The speed change a clause asks of one clip: a speed to set (`clip_speed`: "2x", "half
 * speed", "normal speed", "slow mo" 0.5) or a change of its current speed ("slower", "speed
 * it up", "a bit faster", "even more slow mo", "twice as fast"), or undefined.
 */
const speedOf = (t: string): Record<string, unknown> | undefined => {
  const x = /\b(\d+(?:\.\d+)?) ?x\b|\bx ?(\d+(?:\.\d+)?)\b/.exec(t)
  if (x) return { intent: 'clip_speed', number: Number(x[1] ?? x[2]) }
  if (/\bhalf (the )?speed\b/.test(t)) return { intent: 'clip_speed', number: 0.5 }
  if (/\b(normal|regular|real[- ]time|original|usual) speed\b/.test(t))
    return { intent: 'clip_speed', number: 1 }
  if (/\b(twice|two times) as slow\b|\bhalf as fast\b/.test(t))
    return { intent: 'clip_slower', number: 2 }
  if (/\bdouble (the )?speed\b|\b(twice|two times) as fast\b/.test(t))
    return { intent: 'clip_faster', number: 2 }
  // A named amount: "a bit slower" is a small step, "way faster" a big one.
  const times = /\b(a (bit|little|touch|tad)|slightly)\b/.test(t)
    ? 1.25
    : /\b(much|way|a lot)\b/.test(t)
      ? 2
      : 0
  if (
    /\bslow (it |this |that |them )?down\b|\bslower\b/.test(t) ||
    (SLOW_MO.test(t) && /\b(more|even|extra)\b/.test(t))
  )
    return { intent: 'clip_slower', number: times }
  if (/\b(speed (it |this |that )?up|sped up|faster|fast[- ]forward)\b/.test(t))
    return { intent: 'clip_faster', number: times }
  if (SLOW_MO.test(t)) return { intent: 'clip_speed', number: 0.5 }
  return undefined
}

/** What a clause asks of one clip (`t` is the clause without the clip reference). */
const clipActions = (t: string): Array<Record<string, unknown>> => {
  // A part of the clip ("the first 2 seconds of clip 3") is an edit inside it, and "2 seconds
  // off" / "by 2 seconds" is a change by an amount, not a new length: the model's call.
  if (/\b(first|last|final|opening|middle|end|start|beginning)\b[^,]*\bof\b/.test(t)) return []
  const byAmount = /\b(off|from|by)\b/.test(t)
  const out: Array<Record<string, unknown>> = []
  if (
    /\bmute\b|\b(turn|switch) (off|down) the (sound|audio|volume)\b|\b(remove|kill|cut|take out|get rid of|lose|drop) (the |its )?(sound|audio)\b|\bno (sound|audio)\b|\bsilent\b/.test(
      t,
    )
  )
    out.push({ intent: 'clip_mute' })
  const speed = speedOf(t)
  if (speed) out.push(speed)
  const secs = /\b(\d+(?:\.\d+)?) ?(?:s|secs?|seconds?)\b/.exec(t)
  if (byAmount && secs) return []
  if (
    secs &&
    !/\d ?x\b/.test(t) &&
    /\b(trim|shorten|shorter|cut|make|set|keep|only|just|long|length|longer|extend|lengthen|last|lasts|be|to)\b/.test(
      t,
    )
  )
    out.push({ intent: 'clip_trim', number: Number(secs[1]) })
  else if (
    /\b(trim|shorten|shorter|tighten|tighter|too long|cut (it |this |that )?(down|short))\b/.test(t)
  )
    out.push({ intent: 'clip_trim', number: 0 })
  const placed = /\b(move|put|place|bring|shift|make|have|set|show|play|use|come|go)\b/.test(t)
  if (
    /\b(to|at|in) the (start|beginning|front|top)\b|\b(open|start|begin)s? (the (reel|video) )?with\b/.test(
      t,
    ) ||
    (placed && /\bfirst\b/.test(t))
  )
    out.push({ intent: 'clip_to_start' })
  else if (
    /\b(to|at) the (very )?(end|back|bottom)\b|\b(end|finish|close)s? (the (reel|video) )?with\b/.test(
      t,
    ) ||
    (placed && /\blast\b/.test(t))
  )
    out.push({ intent: 'clip_to_end' })
  return out
}

/**
 * Asks about one numbered clip ("slow mo the 2nd clip", "trim the third clip to 2 seconds",
 * "mute clip 2", "move the last clip to the start"), clause by clause. A clause with a clip
 * action but no clip of its own ("take the second clip and slow it down") uses the clip
 * named alone just before it. Returns the raw intents and the text left for the whole-reel
 * parser (unchanged when no clip ask was found).
 */
const clipAsks = (
  q: string,
): { raw: Array<Record<string, unknown>>; rest: string; unread: boolean } => {
  const raw: Array<Record<string, unknown>> = []
  const left: string[] = []
  // A clip named alone ("take the second clip"), for a following "…and slow it down".
  let named: number | undefined
  for (const clause of q.split(CLAUSES)) {
    const ref = clipRefOf(clause)
    const inherit = !ref && named !== undefined && /\b(it|this one|that one)\b/.test(clause)
    const index = ref?.index ?? (inherit ? named : undefined)
    const actions = index !== undefined ? clipActions(ref?.rest ?? clause) : []
    if (actions.length) {
      for (const a of actions) raw.push({ ...a, clip: index })
      if (inherit) left.pop()
    } else left.push(clause)
    named = ref && !actions.length && !removedClip(clause) ? ref.index : undefined
  }
  // Clauses that still single out a clip were not understood ("make the first clip longer").
  const unread = left.some((c) => CLIP_MENTION.test(c) && !removedClip(c))
  return { raw, rest: raw.length ? left.join(', ') : q, unread }
}

/** Words that turn "cinematic" into "less cinematic". */
const LESS = /\b(less|not (so|as|that)|too [a-z]|tone (it )?down|dial (it )?back|reduce)/
const MUCH = /\b(much|way|a lot|really|super|very)\b/

const LOOK_WORDS: ReadonlyArray<[LookId, RegExp]> = [
  ['cinematic', /\b(cinematic\w*|filmic|movie[- ]?like|like a (film|movie)|epic)\b/],
  [
    'energetic',
    /\b(energetic|energy|hype\w*|faster|punch(y|ier)|dynamic|exciting|upbeat|lively)\b/,
  ],
  ['calm', /\b(calm\w*|chill(er)?|relax\w*|slower|peaceful|soft(er)?|gentler|mellow\w*|dreamy)\b/],
  ['vintage', /\b(vintage|retro|old[- ]school|nostalgic|analog(ue)?|90s|80s|70s|film grain)\b/],
]

/** A nod or praise opening a reply ("ok", "that's deadly,", "love it!"). */
const ACK =
  /^((ok|okay|yes|yeah|yep|wow|hmm+|bruh|bro|no cap|ngl|fr|lol|love (it|that|this))[,!.]? )*(((that|this|it)'?s |(that|this|it) is |so |very |really )*(deadly|great|sick|fire|perfect|nice|class|brilliant|amazing|awesome|lit|dope|good|cool|lovely|gorgeous|beautiful|better)[,!.] ?)?/

/** A short reply of the control kind, or undefined. */
const controlOf = (q: string): ChatIntent | undefined => {
  // Praise or a nod before the ask ("that's deadly, do it again", "ok undo") and a please
  // after it change nothing.
  const t = q
    .replace(/[.!?]+$/g, '')
    .trim()
    .replace(ACK, '')
    .replace(/( (please|thanks|thank you|lol|haha|x+))+$/, '')
    .replace(/^(undo|redo|revert) (?:taht|thta)$/, '$1 that')
    .replace(/^(undo|redo|revert) (?:kar\s*do|karo)(?: yaar)?$/, '$1')
    .replace(/[.!?,]+$/g, '')
    .trim()
  // A verdict before an undo ("that looks worse, go back") or a redo ("actually I liked
  // it, redo") is the reason, not another ask.
  const verdict =
    /^((that|this|it) ?('?s|is|looks|was|looked) (worse|bad|awful|terrible|weird|off|wrong|ugly)|(actually |wait |oh )?i (liked|loved|preferred) (it|that)( better)?)[,.!]? (?=\S)/.exec(
      t,
    )
  if (verdict) {
    const after = controlOf(t.slice(verdict[0].length))
    const liked = /\bi (liked|loved|preferred)\b/.test(verdict[0])
    if (after && (liked ? after.kind === 'redo' : after.kind === 'undo')) return after
  }
  if (
    /^(start (over|again|from scratch)|reset( (it|everything|all))?|undo (it )?all( (the|my) (changes|edits))?|undo all of (it|that|them)|undo everything|(go )?back to (the )?(original|start|beginning)( (version|one|video))?|restore (the )?original( version)?|revert (it )?all|revert everything)$/.test(
      t,
    )
  )
    return { kind: 'revert' }
  // "Undo the last 2 changes", "undo twice".
  const several =
    /^(?:(?:no+|nope|nah+),? )?undo (?:the )?(?:last )?(\d|two|three|four|five) (?:changes|edits|things|steps|turns)$|^undo (twice|two times|thrice|three times)$/.exec(
      t,
    )
  if (several) {
    const w = several[1] ?? several[2] ?? ''
    const count = Number(w) || NUMBER_WORDS[w] || (/^(twice|two)/.test(w) ? 2 : 3)
    return count > 1 ? { kind: 'undo', count: Math.min(count, 10) } : { kind: 'undo' }
  }
  if (
    /^(redo( (that|it|this|the (last )?(one|change|edit)))?|re-do( that| it)?|undo (the|that|my) undo|undo undo|bring (it|that) back|put (it|that) back( in| on)?|i want (it|that) back|(actually|wait|no wait),? (bring it back|i liked (it|that)|keep (it|that)|redo( it| that)?)|ctrl ?\+? ?y|ctrl ?\+? ?shift ?\+? ?z)$/.test(
      t,
    )
  )
    return { kind: 'redo' }
  if (
    /^((please )?undo( that| it| this| the last (one|change|edit|thing|step))?|revert( that| it| the last (one|change|edit))?|take (that|it) back|(no+,? |nope,? |nah+,? )?go back( to before| one( step)?| a step)?|back to before|back to how it was|(put|change|set) it back( (how|the way|like) it was)?|make it like before|i (liked|preferred) it (better )?before|(it )?was better before|that was better|(that'?s|that is|it'?s|this is|it looks) worse|(no+|nope|nah+),? (undo|revert)( (it|that))?|scrap that|forget (it|that)|never ?mind|nvm|ctrl ?\+? ?z|cmd ?\+? ?z)$/.test(
      t,
    )
  )
    return { kind: 'undo' }
  if (
    /^((even|much|a (bit|little)|way|some) )?more( please| of that)?$|^(again|do it again|stronger|keep going|go further)$/.test(
      t,
    )
  )
    return { kind: 'more' }
  if (
    /^((a (bit|little)|much|way|slightly) )?less( please| of that)?$|^(too much|tone it down|subtler|dial it back|weaker)$/.test(
      t,
    )
  )
    return { kind: 'less' }
  return undefined
}

/** Words that open a correction ("no", "oops", "my bad", "actually"). */
const LEAD_WORD = String.raw`(?:no+|nope|nah+|oops|sorry|wait|hmm+|ugh|my bad|actually|ah|oh)\b[\s,.!-]*`
const CORRECTION_LEAD = `(?:${LEAD_WORD})*`
// "I mean" / "I wanted" alone are often fillers ("I mean, it's fine"): only after "no",
// "oops"… And "I meant to ask" is no correction.
const CORRECTION_MEANT = new RegExp(
  String.raw`^\s*(?:${CORRECTION_LEAD}(?:i meant|meant|i said|i was talking about)|(?:${LEAD_WORD})+(?:i mean|i wanted))\b(?! to\b)[\s,:-]*`,
  'i',
)
const CORRECTION_WRONG = new RegExp(
  String.raw`^\s*${CORRECTION_LEAD}(?:not (?:that|this)(?: one| clip| shot)?|wrong (?:one|clip|shot|video|pic|photo))\b[\s,.!-]*`,
  'i',
)
const CORRECTION_NO = /^\s*(?:no+|nope|nah+)\b[\s,.!-]+/i

/** A reference to one clip and nothing else ("the second one", "clip 3", "the last"). */
const loneClip = (text: string): number | undefined => {
  const t = normalizeRequest(text)
    .replace(/[.!?]+$/, '')
    .replace(/\b(please|thanks|lol)\b/g, '')
    // "the second one, not the first", "the 2nd one not this one"
    .replace(/[,;]?\s*\bnot (the|that|this) ?[a-z0-9]*( one| clip| shot)?\s*$/, '')
    .replace(/^(it'?s |its |on |in |for |do it (on|to) |do (the|that) )/, '')
    .trim()
  const m = new RegExp(
    String.raw`^(?:the )?(?:(${Object.keys(ORDINALS).join('|')})|(\d{1,3})(?:st|nd|rd|th))(?: (?:one|clip|shot|video|photo|picture|pic|image|scene))?$|^(?:clip|shot|video|photo|pic|picture|scene) (?:number |#)?(\d{1,3}|${Object.keys(NUMBER_WORDS).join('|')})$`,
  ).exec(t)
  if (!m) return undefined
  const n = m[1] ? ORDINALS[m[1]] : Number(m[2] ?? m[3]) || NUMBER_WORDS[m[3] ?? '']
  return n || undefined
}

/**
 * A correction of the previous turn ("no I meant the second one", "not that one, the last
 * one", "oops I meant brighter"): the clip the creator meant when that is all they said,
 * and the request after the correction words (as typed). Undefined when it is no correction.
 */
export const correctionOf = (text: string): { index?: number; rest: string } | undefined => {
  const m = CORRECTION_MEANT.exec(text) ?? CORRECTION_WRONG.exec(text)
  if (m) {
    const rest = text.slice(m[0].length).trim()
    const index = loneClip(rest)
    return index !== undefined ? { index, rest: '' } : rest ? { rest } : undefined
  }
  // "No, the 2nd one": a bare "no" corrects only with a clip and nothing else.
  const no = CORRECTION_NO.exec(text)
  const index = no ? loneClip(text.slice(no[0].length)) : undefined
  return index !== undefined ? { index, rest: '' } : undefined
}

/** A complaint about `words` ("too dark", "it's so dark", "why is it so dim"), not an ask. */
const complaint = (words: string): RegExp =>
  new RegExp(
    String.raw`\btoo (${words})\b|(?<!\bmake )(?<!\bmake it )\b(is|it|it'?s|its|looks?|seems?|feels?|was|getting) (still |so |really |very |super |way |a bit |a little |kinda |pretty |quite )+(${words})\b`,
  )

/** A word for the music track. */
const MUSIC_WORD = /\b(music|song|track|soundtrack|tune|bgm|audio track)\b/
/** Music asked for with none named ("add music", "I need a good song", "put some music"). */
const ADD_MUSIC =
  /\b(add|get|give me|need|want|include|find|pick|choose|put)( (me|us|some|a|any|good|nice|cool|background|trending|trendy|popular|more))* (music|song|track|soundtrack|bgm|tune)\b/
const NO_MUSIC = /\b(don'?t|do not|no|without|never)\b/
/** A clause that names a length ("under 5 seconds"): an ask of its own. */
const NAMES_SECONDS = /\b\d+(\.\d+)? ?(s|secs?|seconds?|mins?|minutes?)\b/
/** A clause that is an ask of its own (an editing verb), not a description of something. */
const OWN_ASK =
  /\b(make|add|put|cut|remove|trim|sync|turn|speed|slow|mute|move|translate|zoom|get rid|take|use|give|brighten|darken|delete|drop|shorten|caption|subtitle)\b/

/** Raw intents the keyword parser finds, and the text left for the edit-op parser. */
const styleIntents = (q: string): { raw: Array<Record<string, unknown>>; rest: string } => {
  const raw: Array<Record<string, unknown>> = []
  let rest = q
  const eat = (re: RegExp) => {
    rest = rest.replace(new RegExp(re.source, 'g'), ' ')
  }
  const much = MUCH.test(q) ? 2 : 1
  const less = LESS.test(q)

  // Music first: "change the music to something calmer" must not also make the reel calm.
  const music =
    /\b(change|switch|swap|replace|different|another|new|better|other)\b[^.]*\b(music|song|track|soundtrack|audio track)\b|\b(music|song|track)\b[^.]*\b(sucks|is bad|is boring|is wrong|doesn'?t fit|instead|change)\b|\b(\w+)\s+(music|song|track)\b/.exec(
      q,
    )
  if (music) {
    const moodWord = MOODS.find((m) => new RegExp(`\\b${m}`).test(q))
    const synonym = /\b(sad\w*|emotional|moving|melanchol\w*)\b/.test(q)
      ? 'emotional'
      : /\b(happ\w*|fun|cheerful|joyful)\b/.test(q)
        ? 'upbeat'
        : /\b(calm|calmer|relax|soft|chill)\b/.test(q)
          ? 'chill'
          : /\b(epic|cinematic|dramatic)\b/.test(q)
            ? 'cinematic'
            : /\b(hype|energetic|faster|intense)\b/.test(q)
              ? 'energetic'
              : undefined
    const plainMusic =
      /\b(change|switch|swap|replace|different|another|new|better|other)\b/.test(q) ||
      /\b(sucks|bad|boring|wrong|doesn'?t fit|instead)\b/.test(q) ||
      q.split(CLAUSES).some((c) => ADD_MUSIC.test(c) && !NO_MUSIC.test(c))
    const mood = moodWord ?? synonym
    if (plainMusic || mood) {
      raw.push({ intent: 'music', text: mood ?? '' })
      // Other asks of their own ("make it 30 seconds, add subs and swap the song") are read
      // as usual; a clause that only describes the track ("…something more chill") is not.
      const others = q
        .split(CLAUSES)
        .filter((c) => !MUSIC_WORD.test(c) && (OWN_ASK.test(c) || NAMES_SECONDS.test(c)))
        .join(', ')
      if (!others.trim()) return { raw, rest: '' }
      const more = styleIntents(` ${others.trim()} `)
      return { raw: [...raw, ...more.raw.filter((r) => r.intent !== 'music')], rest: more.rest }
    }
  }

  for (const [look, re] of LOOK_WORDS)
    if (re.test(q)) {
      raw.push({ intent: look, number: (less ? -1 : 1) * much })
      eat(re)
    }
  // A complaint names the problem: "why is it so dark" wants it brighter.
  const tooDark = complaint('dark|dim|gloomy')
  const tooBright = complaint('bright|washed out|overexposed')
  const brightWords = /\b(bright(er|en)?|lighter|more light|lift the shadows)\b/
  const darkWords = /\b(dark(er|en)?|moodier|dimmer)\b/
  if (tooDark.test(q) || tooBright.test(q)) {
    raw.push({ intent: tooDark.test(q) ? 'brighter' : 'darker', number: much })
    eat(tooDark.test(q) ? tooDark : tooBright)
    eat(brightWords)
    eat(darkWords)
  } else if (brightWords.test(q)) {
    raw.push({ intent: less ? 'darker' : 'brighter', number: much })
    eat(brightWords)
  } else if (darkWords.test(q)) {
    raw.push({ intent: less ? 'brighter' : 'darker', number: much })
    eat(darkWords)
  }
  const captions = /\b(captions?|subtitles?|subs|text|titles?|headings?|headlines?)\b/
  // A title / heading named alone means the titles; captions named alone the captions.
  const titleWord = /\b(titles?|headings?|headlines?|hook text)\b/.test(q)
  const captionWord = /\b(captions?|subtitles?|subs)\b/.test(q)
  const sizeTarget =
    titleWord && !captionWord ? 'titles' : captionWord && !titleWord ? 'captions' : ''
  // Complaints name the problem, not the fix: "too big" means smaller, "too small" bigger.
  const tooBig = /\btoo (big|large|huge|massive)\b|\b(cover|block)s? (the|my) (face|video)\b/
  const tooSmall = /\btoo (small|tiny)\b|\b(hard|difficult|impossible) to read\b|\bcan'?t read\b/
  if (
    captions.test(q) &&
    !tooBig.test(q) &&
    (tooSmall.test(q) || /\b(bigger|larger|huge|increase|bolder|readable)\b/.test(q))
  ) {
    raw.push({ intent: 'bigger_captions', number: much, text: sizeTarget })
    eat(
      /\b(bigger|larger|huge|increase|bolder|readable|too (small|tiny)|(hard|difficult|impossible) to read|can'?t read|captions?|subtitles?|subs|text|titles?|headings?|headlines?)\b/,
    )
  } else if (
    captions.test(q) &&
    (tooBig.test(q) || /\b(smaller|tiny|decrease|less big|shrink)\b/.test(q))
  ) {
    raw.push({ intent: 'smaller_captions', number: much, text: sizeTarget })
    eat(
      /\b(smaller|tiny|decrease|shrink|too (big|large|huge|massive)|captions?|subtitles?|subs|text|titles?|headings?|headlines?)\b/,
    )
  }
  if (
    /\b(best|strongest|nicest|coolest|favou?rite|top)\b[^.]*\b(shot|clip|moment|part|bit|photo|one)\b[^.]*\b(first|start|beginning|front|open)\w*|\b(start|open|begin)\w* with the best\b/.test(
      q,
    )
  ) {
    raw.push({ intent: 'best_first' })
    rest = ''
  }
  const removed = removedClip(q)
  if (removed) {
    raw.push({ intent: 'remove_clip', number: removed })
    eat(/\b(remove|delete|drop|cut|lose|get rid of|take out)\b[^,.]*/)
  }
  const only =
    /\b(?:use|keep|show|want)\b(?: just)?(?: the)? only(?: the)? ([a-z0-9 ]{0,40}?)\b(photos?|pictures?|pics|images?|videos?|clips?|shots?|footage)\b|\bonly (?:use |keep )?(?:the )?([a-z0-9 ]{0,40}?)\b(photos?|pictures?|pics|images?|videos?|clips?|shots?|footage)\b/.exec(
      q,
    )
  if (only) {
    raw.push({
      intent: 'keep_only',
      text: `${only[1] ?? only[3] ?? ''} ${only[2] ?? only[4] ?? ''}`,
    })
    rest = ''
  }
  // A length ask about one clip ("make the first clip longer") is never about the reel.
  const reelWide = (re: RegExp) => q.split(CLAUSES).some((c) => re.test(c) && !CLIP_MENTION.test(c))
  if (
    reelWide(/\b(shorter|shorten|too long|trim it( down)?|tighter|cut it down)\b/) &&
    !/\d/.test(q)
  ) {
    raw.push({ intent: 'shorter' })
    eat(/\b(shorter|shorten|too long|trim it( down)?|tighter|cut it down)\b/)
  } else if (reelWide(/\b(longer|too short|extend( it)?|lengthen)\b/) && !/\d/.test(q)) {
    raw.push({ intent: 'longer' })
    eat(/\b(longer|too short|extend( it)?|lengthen)\b/)
  }
  return { raw, rest }
}

/** Words that name a text on the reel (not the captions). */
const TEXT_NOUN = String.raw`(?:text|title|heading|headline|hook text|line|words|end card|outro text|intro text|caption|writing|wording|lettering)`
/** The words to show, in quotes. */
const QUOTED = /["“”«»]([^"“”«»]{1,80})["“”«»]|(?<=^|\s)[‘']([^‘’']{1,80})[’'](?=$|\s|[.,!?])/
/** A place for a text: at the start / end of the reel, at the top / bottom of the screen. */
const PLACE =
  /\s*\b(?:at|to|in|on|for|near)\s+the\s+(?:very\s+)?(start|beginning|front|opening|intro|end|ending|outro|finish|top|bottom|middle|center|centre)(?:\s+of\s+the\s+(?:reel|video|screen))?\b/i
const ADD_VERB = String.raw`(?:add|write|insert|type|put|place|stick|show|display|include|have|want|need)`
const MOVE_VERB = /\b(move|put|place|shift|bring|drag|position|push|raise|lower)\b/
const REMOVE_TEXT_VERB =
  /\b(remove|delete|drop|get rid of|take out|take off|take (\w+ ){0,3}away|take away|lose|hide|clear|^(please )?(no|without)|(do ?n'?t|do not) (want|need|like))\b/

/**
 * Where the unquoted words of a text end and the next ask begins: "and" / "then" / a comma
 * followed by an editing verb ("…saying Summer vibes and make the music quieter").
 */
const NEXT_ASK =
  /\s*(?:,\s*(?:(?:and then|and also|then|and|also|plus)\s+)?|\s(?:and then|and also|then|and|also|plus)\s+)(?=(?:make|add|change|remove|cut|put|move|mute|unmute|speed|slow|turn|use|delete|trim|sync|switch|swap|give|play|lower|raise|drop|get rid|take|bring|zoom|translate|fix|brighten|darken|lose|shorten|chop|skip)\b)/i

/**
 * Asks about text on the reel, read on the request as typed: add a text ("add text
 * “Thanks for watching” at the end", "add a title saying Summer in Lisbon", "end with
 * “follow for more”", "add a title" → asks what), move a text ("move the title to the top",
 * "put the captions lower"), remove one ("remove the title", "delete the text “sale”"), and
 * a new caption style ("change the caption style"). Returns the raw intents and the request
 * left for the other parsers.
 */
const textAsks = (text: string): { raw: Array<Record<string, unknown>>; rest: string } => {
  const t = text.trim().replace(/\s+/g, ' ')
  const lower = t.toLowerCase().replace(/[’]/g, "'")
  const quoted = QUOTED.exec(t)
  const words = quoted ? (quoted[1] ?? quoted[2] ?? '').trim() : undefined
  const place = PLACE.exec(t)
  const where = place ? textPlaceOf(place[1]!) : undefined
  const addAt = where === 'end' ? 1 : where === 'start' ? -1 : 0
  const outside = quoted
    ? `${t.slice(0, quoted.index)} ${t.slice(quoted.index + quoted[0].length)}`
    : t
  const outsideLower = outside.toLowerCase()
  // "all the text", "both titles": every text, no question which one.
  const all = /\b(all|every|both|each)\b/.test(outsideLower)

  // New caption style: "change the caption style", "different subtitle font", "next caption
  // look". A named one ("…font to comic sans", "…something bold") is not the next style.
  if (
    !/\b(captions?|subtitles?|subs) ?(style|look|font|design|theme|preset)s? (to|into|that|which|like|with)\b|\bsomething\b/.test(
      lower,
    ) &&
    /\b(change|switch|swap|different|another|new|other|next|try|cycle)\b[^.]*\b(captions?|subtitles?|subs) ?(style|look|font|design|theme|preset)s?\b|\b(captions?|subtitles?) (style|look|font|design)\b[^.]*\b(change|switch|different|another|new|other|next)\b|\b(restyle|re-style) (the )?(captions?|subtitles?)\b/.test(
      lower,
    )
  )
    return { raw: [{ intent: 'caption_style' }], rest: '' }

  // Remove a text.
  if (
    REMOVE_TEXT_VERB.test(outsideLower) &&
    (new RegExp(
      String.raw`\b(the |that |this |all (the )?|my )?(${TEXT_NOUN}s?|the hook|hook)\b`,
    ).test(outsideLower.replace(/\bcaptions?\b/g, ' ')) ||
      words !== undefined) &&
    !/\b(captions?|subtitles?|subs)\b/.test(outsideLower.replace(/\bcaption\b(?!s)/, ' ')) &&
    !/\b(silen\w*|pauses?|ums?|fillers?|clip|shot|photo|video|music|song)\b/.test(outsideLower)
  )
    return {
      raw: [{ intent: 'remove_text', ...(words ? { query: words } : {}), ...(all ? { all } : {}) }],
      rest: '',
    }

  // Move a text: on screen or in time.
  const noun = new RegExp(String.raw`\b(${TEXT_NOUN}s?|hook|captions|subtitles|subs)\b`).exec(
    outsideLower,
  )
  const updown = /\b(higher|lower|up|down)\b/.exec(outsideLower)
  // "Put"/"place" with quoted words is a new text; "move"/"shift"… always a move.
  const moving =
    /\b(move|shift|bring|drag|position|push|raise|lower)\b/.test(outsideLower) ||
    (MOVE_VERB.test(outsideLower) && words === undefined) ||
    /^(the )?(title|text|heading|captions|subtitles) (at|to|on) the\b/.test(outsideLower)
  if (
    noun &&
    (where || updown) &&
    moving &&
    !/\b(add|write|insert|type|new|another)\b/.test(outsideLower)
  ) {
    const to = where ?? (/^(higher|up)$/.test(updown![1]!) ? 'top' : 'bottom')
    const captions = /^(captions|subtitles|subs|caption)$/.test(noun[1]!) && words === undefined
    if (!captions || (to !== 'start' && to !== 'end'))
      return {
        raw: [
          {
            intent: 'move_text',
            text: to,
            ...(words ? { query: words } : {}),
            ...(captions ? { captions: true } : {}),
            ...(all && !captions ? { all } : {}),
          },
        ],
        rest: '',
      }
  }

  // Change the words of a text already there ("change the text it added to Goa").
  const edit = editTextAsk(t, words)
  if (edit) return edit

  // Add a text.
  const ends = /\b(end|finish|close) (it |the reel |the video )?with\b/.test(outsideLower)
  const starts = /\b(start|open|begin) (it |the reel |the video )?with\b/.test(outsideLower)
  const addRe = new RegExp(
    String.raw`\b${ADD_VERB}\b(?:\s+(?:a|an|the|some|my|this|one|new))?(?:\s+(?:big|small|short|bold|little))?\s+(${TEXT_NOUN})\b(?!s)`,
    'i',
  )
  const add = addRe.exec(t)
  const addQuoted =
    words !== undefined && new RegExp(String.raw`\b${ADD_VERB}\b`, 'i').test(outside)
  if (!add && !addQuoted && !((ends || starts) && words !== undefined))
    return { raw: [], rest: text }
  // "Add a hook" (no words) is the hook tool's: the model or the hook op writes one.
  let say = words
  // Unquoted words end where the next ask starts ("…saying Summer vibes and make the music
  // quieter"); that ask and whatever came before the add clause are read as usual.
  let before = ''
  let after = ''
  let placeAt = addAt
  if (say === undefined && add) {
    let tail = t.slice(add.index + add[0].length)
    const next = NEXT_ASK.exec(tail)
    if (next) {
      after = tail.slice(next.index + next[0].length)
      tail = tail.slice(0, next.index)
    }
    before = t.slice(0, add.index)
    const own = PLACE.exec(tail)
    const ownPlace = own ? textPlaceOf(own[1]!) : undefined
    placeAt = ownPlace === 'end' ? 1 : ownPlace === 'start' ? -1 : next || before.trim() ? 0 : addAt
    say = tail
      .replace(PLACE, ' ')
      .replace(
        /^\s*(?:saying|that says|which says|reading|that reads|with the words|with|of|:|-|=)\s*/i,
        '',
      )
      .replace(/\s*(?:please|pls|plz|thanks|thank you)?[.!?\s]*$/i, '')
      .trim()
    // "add a title to the second clip": a place we cannot put a text yet; keep the words out.
    if (/^(to|on|in|for|over) /i.test(say)) say = ''
  }
  // A title / heading with no place named opens the reel (it replaces the opening text).
  const title = !!add && /^(title|heading|headline)$/i.test(add[1]!)
  const at = ends ? 1 : starts ? -1 : placeAt === 1 || placeAt === -1 ? placeAt : title ? -1 : 0
  const raw = [{ intent: 'add_text', text: (say ?? '').slice(0, 60), number: at }]
  // Quoted words: the rest of the request (outside the add clause) is read as usual.
  const rest =
    words !== undefined
      ? outside
          .replace(addRe, ' ')
          .replace(new RegExp(String.raw`\b${ADD_VERB}\b`, 'i'), ' ')
          .replace(PLACE, ' ')
          .replace(/\b(end|finish|close|start|open|begin) (it |the reel |the video )?with\b/i, ' ')
          .replace(/^[\s,;.]*(and|then|also|plus)?\b/i, ' ')
          .trim()
      : `${before.replace(/[\s,;.]*\b(and then|and|then|also|plus)?[\s,;.]*$/i, ' ')} ${after}`.trim()
  return { raw, rest }
}

/** A whole clause that asks for no texts ("no texts on the reel please", "remove the title"). */
const NO_TEXT_CLAUSE =
  /^\s*(?:(?:please|pls|just|with|but|i want|i need|there should be) )*(?:no|without|remove|delete|get rid of|take out|lose|drop)(?: more| any| all)?(?: of)?(?: the| my| those| these)? (?:texts?|titles?|headings?|words|writing)(?: (?:at all|on|in|from)(?: (?:the|my|this) (?:reel|video|clip|pics|photos|images))?)?(?: (?:please|pls|plz|thanks))*[\s.!]*$/i
/** Clause ends on the request as typed. */
const TYPED_CLAUSES = /[,;]|\.\s|\b(?:and|then|also|plus)\b/i

/**
 * "Sync to the beats and no texts please": the clause about texts read by itself, so the
 * other asks of the request are still read. A lone "no texts" is `textAsks`'s.
 */
const noTextClause = (text: string): { raw: Array<Record<string, unknown>>; rest: string } => {
  if (QUOTED.test(text)) return { raw: [], rest: text }
  const clauses = text.split(TYPED_CLAUSES).filter((c) => c.trim())
  const left = clauses.filter((c) => !NO_TEXT_CLAUSE.test(c))
  if (!left.length || left.length === clauses.length) return { raw: [], rest: text }
  return { raw: [{ intent: 'remove_text', all: true }], rest: left.join(', ') }
}

const EDIT_TEXT_VERB = String.raw`(?:change|edit|update|rewrite|re-?word|replace|fix|swap|switch|redo)`
/** "the text", "the title it added", "the hook at the start", "ur text". */
const TEXT_REF = String.raw`(?:the |that |this |its |your |ur |my )?(?:${TEXT_NOUN}|hook)\b(?: (?:it|you|u|ai|the ai) (?:just )?(?:added|put|wrote|made|picked|chose|used|gave))?(?: (?:at|on|in) the (?:start|beginning|end|top|bottom|opening|intro|middle))?`
const EDIT_TEXT = new RegExp(
  String.raw`\b${EDIT_TEXT_VERB} ${TEXT_REF}(?:\s+(?:to say|to read|so it says|so it reads|to|into|with|for|saying|that says|says|say)\s+(?<say>.+?))?[\s.!?]*$`,
  'i',
)
const SAY_TEXT = new RegExp(
  String.raw`\b(?:make |have |let )?${TEXT_REF}\s+(?:should |must |needs to |has to |to |)(?:say|read|says|reads)\s+(?<say>.+?)[\s.!?]*$`,
  'i',
)
/** New words that are a look, not words ("change the text to bold", "…to a bigger font"). */
const NOT_WORDS =
  /^(?:a |an |the |something )?(?:bold|bolder|bigger|smaller|big|small|larger|red|blue|white|black|yellow|green|pink|purple|orange|gold|neon|italic|caps|uppercase|lowercase|colou?rs?|fonts?|size|style|different (?:font|colou?r|style|size)|another (?:font|colou?r|style)|[a-z]+ font)\b/i

/**
 * "Change the text to Goa 2026", "the title should say Day 1", "change the text it added"
 * (no words yet: the editor asks for them): the words of a text already on the reel.
 * Unquoted words end where the next ask begins. Undefined for anything else, a font or a
 * colour ("change the text to bold") included.
 */
const editTextAsk = (
  t: string,
  quoted: string | undefined,
): { raw: Array<Record<string, unknown>>; rest: string } | undefined => {
  // Words the creator quoted that name the old text ("change “sale” to “SALE 50%”").
  const swap =
    /\b(?:change|replace|swap|switch|edit|fix)\s+(?:the (?:text |title |words )?)?["“”«»]([^"“”«»]{1,80})["“”«»]\s+(?:to|into|with|for)\s+["“”«»]([^"“”«»]{1,80})["“”«»]/i.exec(
      t,
    )
  if (swap)
    return {
      raw: [{ intent: 'edit_text', text: swap[2]!.trim(), query: swap[1]!.trim() }],
      rest: `${t.slice(0, swap.index)} ${t.slice(swap.index + swap[0].length)}`.trim(),
    }
  const m = EDIT_TEXT.exec(t) ?? SAY_TEXT.exec(t)
  if (!m) return undefined
  if (
    /\b(style|font|colou?r|size|look|position|place|animation)s?\b/i.test(
      m[0].replace(m.groups?.say ?? '', ''),
    )
  )
    return undefined
  let say = (m.groups?.say ?? '').trim()
  let after = ''
  if (quoted === undefined && say) {
    const next = NEXT_ASK.exec(say)
    if (next) {
      after = say.slice(next.index + next[0].length)
      say = say.slice(0, next.index)
    }
    say = say.replace(/\s*(?:please|pls|plz|thanks|thank you)?[.!?\s]*$/i, '').trim()
  }
  const words = quoted ?? say
  if (quoted === undefined && (NOT_WORDS.test(words) || textPlaceOf(words.replace(/^the /i, ''))))
    return undefined
  return {
    raw: [{ intent: 'edit_text', text: words.slice(0, 60) }],
    rest: `${t.slice(0, m.index)} ${after}`.trim(),
  }
}

/** Transitions: none (-2), fewer (-1) or more (+1); and zoom taken off (the reel or a clip). */
const TRANS_FEWER =
  /\b(?:less|fewer|lesser|reduce(?: the)?|tone down(?: the)?|cut down(?: on)?(?: the)?|not so many|not as many|too many|too much|some of the)(?: \w+)? transitions?\b|\btransitions? (?:are |is )?(?:too much|too many|annoying|distracting|overkill|a lot|too often|everywhere)\b|\b(?:remove|drop|lose|delete) some(?: of the)? transitions?\b/
const TRANS_NONE =
  /\b(?:no|remove|delete|drop|lose|kill|get rid of|take out|take off|ditch|without|stop|cut|undo|nuke)(?: all| the| any| those| these| of the| that| this)*(?: \w+)? transitions?\b|\b(?:just|only) (?:hard )?cuts\b|\bhard cuts?\b/
const TRANS_MORE =
  /\b(?:more|add|put|use|some|smooth|smoother|need|want)(?: some| the| a few| more| nice| cool)*(?: \w+)? transitions?\b/
const ZOOM_OFF =
  /\b(?:no|remove|undo|delete|drop|lose|kill|get rid of|take out|take off|turn off|ditch|without|stop|cancel|reverse|don'?t want)(?: all| the| any| that| this| those| these)*(?: \w+)? (?:zooms?|zooming|zoom ?ins?|punch ?ins?|ken burns|camera (?:movement|motion)|motion|movement)\b|\bstop (?:the )?(?:zooming|moving)\b|\b(?:zoom|zooming|zooms)\b[^,.]*\b(?:too much|annoying|dizzy|is bad|sucks|is weird)\b|\btoo much (?:zoom|zooming|movement|motion)\b/

const motionAsks = (q: string): { raw: Array<Record<string, unknown>>; rest: string } => {
  const raw: Array<Record<string, unknown>> = []
  const left: string[] = []
  for (const clause of q.split(CLAUSES)) {
    const c = ` ${clause.trim()} `
    if (/\btransitions?\b|\bhard cuts?\b|\b(?:just|only) cuts\b/.test(c)) {
      const amount = TRANS_FEWER.test(c) ? -1 : TRANS_NONE.test(c) ? -2 : TRANS_MORE.test(c) ? 1 : 0
      if (amount) {
        raw.push({ intent: 'transitions', number: amount })
        continue
      }
    }
    if (ZOOM_OFF.test(c)) {
      const ref = clipRefOf(c)
      raw.push({ intent: 'remove_zoom', ...(ref ? { clip: ref.index } : {}) })
      continue
    }
    left.push(clause)
  }
  return raw.length ? { raw, rest: left.join(', ') } : { raw, rest: q }
}

const SONG = String.raw`(?:music|song|track|soundtrack|bgm|tune)`
const SONG_RE = new RegExp(String.raw`\b${SONG}\b`)
const OWN_SOUND = String.raw`(?:(?:original|own|clips?'?|videos?'?|natural|real|camera|my|our)\s+(?:sound|audio|voices?)|(?:sound|audio) (?:of|from|in) (?:the |my )?(?:clips?|videos?|footage))`
const MUSIC_ASKS: ReadonlyArray<[MusicSetting, RegExp]> = [
  [
    'noDuck',
    /\b(no|stop|without|don'?t|do not|turn off|disable|never)\b[^.]*\bduck|\b(keep|leave) (the )?(music|song|track) (level|steady|the same)\b/,
  ],
  [
    'duck',
    new RegExp(
      String.raw`\bduck(ing|ed|s)?\b|\b(lower|quieter|softer|turn down|reduce|dip|fade|drop|quiet)\b[^.]*\b${SONG}\b[^.]*\b(when|while|whenever|under|during|so|behind|over)\b[^.]*\b(i|me|someone|they|he|she|people|we|talk\w*|speak\w*|voice|speech|dialogue|words|hear)\b|\b${SONG}\b[^.]*\b(drowns|covers|over|louder than|on top of)\b[^.]*\b(voice|talking|speech|me|words)\b`,
    ),
  ],
  [
    'drop',
    /\b(from|at|on|to|with|into) (the |its |a )?(chorus|drop|beat drop|hook|best part|good part|catchy part|climax|refrain|hype part|loud part)\b|\bskip\b[^.]*\bintro\b/,
  ],
  [
    'start',
    /\b(from|at) (the )?(very )?(beginning|start|top|first second)\b|\bfrom (0|zero)\b|\b(full|whole) (song|track)\b/,
  ],
  [
    'remove',
    new RegExp(
      String.raw`\b(remove|delete|kill|drop|lose|get rid of|take out|take off|turn off|switch off|mute|cut|no|without)\b( the| that| this| all| any)? ${SONG}\b|\b${SONG}\b[^.]*\b(off|gone)\b`,
    ),
  ],
]
const VOLUME_UP =
  /\b(louder|raise|boost|increase|higher|too (quiet|soft|low)|can'?t hear)\b|\b(turn|crank|pump)\b[^.]*\bup\b/
const VOLUME_DOWN =
  /\b(quieter|softer|lower|reduce|decrease|too loud|less loud)\b|\b(turn|tone|bring)\b[^.]*\bdown\b/

/**
 * Music options in a request ("lower the music when I talk", "start from the chorus", "turn
 * the music down", "original sound off"). Clauses that hold one are consumed so the style
 * parser does not read "lower" or "drop" as something else.
 */
const musicAsks = (q: string): { raw: Array<Record<string, unknown>>; rest: string } => {
  const raw: Array<Record<string, unknown>> = []
  const kept: string[] = []
  for (const clause of q.split(CLAUSES)) {
    // "start the song at the drop and lower it when I talk": "it" is the music.
    const c = ` ${raw.length ? clause.trim().replace(/\bit\b/, 'music') : clause.trim()} `
    let setting: MusicSetting | undefined
    const song = SONG_RE.test(c)
    const own = new RegExp(OWN_SOUND).test(c)
    for (const [s, re] of MUSIC_ASKS) {
      if (!re.test(c)) continue
      // Where the song starts / whether it plays only matters with the music named (or a
      // drop / chorus, which only songs have).
      if ((s === 'start' || s === 'remove') && !song) continue
      if (s === 'drop' && !song && !/\b(start|begin|open|jump|skip|kick)\w*\b/.test(c)) continue
      setting = s
      break
    }
    if (!setting && own)
      setting = /\b(mute|remove|kill|turn off|switch off|no|lose|without|cut)\b|\boff\b/.test(c)
        ? 'originalOff'
        : VOLUME_UP.test(c)
          ? 'originalLouder'
          : VOLUME_DOWN.test(c)
            ? 'originalQuieter'
            : undefined
    if (setting) raw.push({ intent: MUSIC_SETTINGS[setting] })
    else kept.push(clause)
  }
  return { raw, rest: raw.length ? kept.join(' , ') : q }
}

/**
 * Keyword parser for chat: style and mood requests, clip-level asks, conversation control
 * ("more", "undo that") and every Ask-to-edit operation. Returns [] when nothing fits (the
 * model gets the request then).
 */
export function parseChatRequest(text: string): ChatIntent[] {
  if (isLocalizedCaptionCommand(text)) return [{ kind: 'edit', action: { op: 'captions' } }]
  // "No, I meant the 2nd one" / "oops I meant brighter": the previous turn is undone first.
  const correction = correctionOf(text)
  if (correction) {
    if (correction.index !== undefined) return [{ kind: 'correct', index: correction.index }]
    const rest = parseChatRequest(correction.rest).filter((i) => i.kind !== 'correct')
    if (!rest.length || rest.some(isControl)) return rest
    return [{ kind: 'correct' } as ChatIntent, ...rest].slice(0, MAX_CHAT_INTENTS)
  }
  // What the creator said to leave alone ("don't change the song") is no ask.
  const asked = withoutKept(text)
  // Text asks first, on the request as typed: the words to show keep their case and may
  // hold words the other parsers act on ("add text “more cinematic soon” at the end").
  const bare = noTextClause(asked)
  const own = textAsks(bare.rest)
  const texts = { raw: [...bare.raw, ...own.raw], rest: own.rest }
  const q = normalizeRequest(texts.rest).replace(/\b(song|track|tune)s\b/g, '$1')
  if (!q) return respectNegations(normalizeIntents(texts.raw), text)
  const control = texts.raw.length ? undefined : controlOf(q)
  if (control) return [control]
  const edges = edgeAsks(` ${q} `)
  const motion = motionAsks(` ${edges.rest.trim()} `)
  const clips = clipAsks(` ${motion.rest.trim()} `)
  const music = musicAsks(clips.rest.trim())
  const volume = musicVolumeAsks(music.rest)
  const style = volume.rest.trim() ? styleIntents(` ${volume.rest.trim()} `) : { raw: [], rest: '' }
  const raw = [
    ...texts.raw,
    ...edges.raw,
    ...motion.raw,
    ...clips.raw,
    ...music.raw,
    ...volume.raw,
    ...style.raw,
  ]
  const rest = style.rest
  const edits = (rest.trim() ? parseEditRequest(rest) : []).map((a) =>
    a.op === 'length' && keepsEveryShot(text) ? { ...a, keepAll: true } : a,
  )
  const looks = new Set(raw.map((r) => r.intent))
  for (const a of edits) {
    // "Faster"/"slower" already became a mood; the speed op would double it.
    if (a.op === 'speed' && (looks.has('energetic') || looks.has('calm'))) continue
    raw.push({ intent: a.op, ...actionArgs(a) })
  }
  return respectNegations(normalizeIntents(raw), text)
}

/**
 * Whether a look request names the look to have ("make it cinematic", "cinematic vibes
 * pls") rather than a step of it ("more cinematic", "a bit more vintage", "less calm"):
 * asking for the look the reel already has then changes nothing.
 */
export const lookIsSet = (text: string): boolean =>
  !/\b(more|less|extra|even|further|bit|little|lot|way|super|much|very|really|too|again|stronger|harder|max|maximum|crank|push|dial|tone|not so|not as)\b/.test(
    ` ${normalizeRequest(text)} `,
  )

/* ------------------------------------------------------------------ what to leave alone */

const MUSIC_NOUN = String.raw`(?:music|song|track|soundtrack|bgm|background music|tune)`
const DONT = String.raw`(?:don[’']?t|dont|do not|never|pls don[’']?t|please don[’']?t|no need to)`

/** Asks to leave the music as it is ("don't change the song", "keep the music"). */
const KEEP_MUSIC = new RegExp(
  String.raw`(?:\b(?:but|and|also|just|please|pls|plz)\s+)*(?:\b${DONT}\s+(?:touch|change|changing|swap|swapping|replace|replacing|mess with|switch|switching|alter|edit|ruin|lose|remove|delete|drop|cut|mute|kill|turn off|switch off|take out|take off|get rid of)\s+(?:up\s+)?(?:the\s+|my\s+|this\s+|that\s+|our\s+)?${MUSIC_NOUN}\b|\b(?:keep|leave)\s+(?:the\s+|my\s+|this\s+|that\s+|our\s+)?(?:same\s+)?${MUSIC_NOUN}\b|\b(?:same|my own)\s+${MUSIC_NOUN}\b|\b${MUSIC_NOUN}\b[^,;.!?]*?\b(?:${DONT}\s+(?:touch|change|swap|replace|remove|delete|drop|cut|mute|kill|turn off|switch off|take out|take off|get rid of)\s+(?:it|that)|keep\s+(?:it|that))\b)[^,;.!?]*?(?=$|[,;.!?]|\s(?:but|and|then|also)\s)`,
  'gi',
)

/** `text` without the asks to leave the music alone. */
const withoutKept = (text: string): string => text.replace(KEEP_MUSIC, ' ').replace(/\s+/g, ' ')

/** Whether the request asks to leave the music as it is ("…but don't change the song"). */
export const keepsMusic = (text: string): boolean => {
  KEEP_MUSIC.lastIndex = 0
  const hit = KEEP_MUSIC.test(text)
  KEEP_MUSIC.lastIndex = 0
  return hit
}

/** Things a request says not to do, and the intent names they rule out. */
const NEGATED: ReadonlyArray<[RegExp, readonly string[]]> = [
  [
    new RegExp(
      String.raw`\b${DONT}\s+(?:remove|cut|cut out|delete|touch|blur|lose|change)\s+(?:the\s+|my\s+)?(?:background|bg|backdrop)\b|\b(?:keep|leave)\s+(?:the\s+|my\s+)?(?:background|bg|backdrop)\b`,
    ),
    ['background'],
  ],
  [
    new RegExp(
      String.raw`\b${DONT}\s+(?:add|put|want|need|generate|include|burn)\s+(?:any\s+|the\s+)?(?:captions?|subtitles?|subs)\b|\bno (?:captions?|subtitles?|subs)\b|\bwithout (?:captions?|subtitles?|subs)\b`,
    ),
    ['captions', 'translate'],
  ],
  [
    new RegExp(
      String.raw`\b${DONT}\s+(?:remove|cut|delete|touch|lose|take out|trim)\s+(?:the\s+|my\s+|any\s+|out\s+the\s+)?(?:pauses?|silences?|gaps?|breaths?|breaks)\b|\b(?:keep|leave)\s+(?:the\s+|my\s+|all\s+the\s+)?(?:pauses?|silences?|breaths?)\b`,
    ),
    ['silences'],
  ],
  [
    new RegExp(
      String.raw`\b${DONT}\s+(?:remove|cut|delete|touch|lose|take out)\s+(?:the\s+|my\s+|any\s+)?(?:ums?|uhs?|fillers?|filler words)\b|\b(?:keep|leave)\s+(?:the\s+|my\s+)?(?:ums?|fillers?)\b`,
    ),
    ['fillers'],
  ],
  [
    new RegExp(
      String.raw`\b${DONT}\s+(?:make it|cut it|trim it)\s+(?:any\s+)?shorter\b|\b${DONT}\s+(?:shorten|cut down|trim down)\b|\bkeep (?:the|its) length\b|\bkeep it (?:the same|as) long\b`,
    ),
    ['shorter', 'length', 'cut_start', 'cut_end'],
  ],
  [
    new RegExp(
      String.raw`\b${DONT}\s+(?:remove|delete|drop|cut|lose)\s+(?:any\s+)?(?:of\s+)?(?:the\s+)?(?:clips|shots|photos|videos|pics)\b|\bkeep (?:all|every)(?: of)?(?: the)? (?:clips|shots|photos|videos|pics)\b`,
    ),
    ['remove_clip', 'keep_only'],
  ],
  [
    new RegExp(
      String.raw`\b${DONT}\s+(?:add|put|want|need)\s+(?:any\s+|a\s+)?(?:text|title|hook|words)\b|\bno (?:text|title)\b`,
    ),
    ['add_text', 'hook'],
  ],
  [
    new RegExp(
      String.raw`\b${DONT}\s+(?:remove|undo|delete|drop|take (?:out|off)|turn off|disable)\s+(?:(?:any|all|the|my|this|that)\s+)*(?:zooms?|zooming|zoom ins?|punch ins?|ken burns|(?:photo|camera) (?:motion|movement))\b`,
    ),
    ['remove_zoom', 'zoom'],
  ],
  [new RegExp(String.raw`\b${DONT}\s+make it\s+(?:any\s+)?(?:darker|too dark)\b`), ['darker']],
  [
    new RegExp(String.raw`\b${DONT}\s+make it\s+(?:any\s+)?(?:brighter|too bright)\b`),
    ['brighter'],
  ],
]

/**
 * The intents without the ones the request rules out ("brighter but don't change the
 * song" never swaps the music, "add captions but keep the pauses" never cuts them),
 * whoever read it: the keyword parser or the model.
 */
export function respectNegations(intents: readonly ChatIntent[], text: string): ChatIntent[] {
  const q = ` ${normalizeRequest(text)} `
  const out = new Set<string>()
  if (keepsMusic(text) || keepsMusic(q)) {
    out.add('music')
    out.add(MUSIC_SETTINGS.remove)
    // A retained soundtrack keeps its timing and mix unless the creator asks to change them.
    const playback = musicAsks(withoutKept(q))
    const asked = [...playback.raw, ...musicVolumeAsks(playback.rest).raw]
    for (const setting of ['louder', 'quieter', 'duck', 'noDuck', 'drop', 'start'] as const) {
      const name = MUSIC_SETTINGS[setting]
      if (!asked.some((ask) => ask.intent === name)) out.add(name)
    }
  }
  for (const [re, names] of NEGATED) if (re.test(q)) for (const n of names) out.add(n)
  // Extending and changing the volume of one clip are unsupported by Chat. Protect that
  // clip from an opposite trim or a mute guessed by the model.
  const unsupported = new Set<string>()
  for (const clause of q.split(CLAUSES)) {
    const ref = clipRefOf(clause)
    if (!ref) continue
    if (/\b(?:extend|lengthen|make .*longer)\b/.test(ref.rest))
      unsupported.add(`clipTrim:${ref.index}`)
    if (
      /\b(?:turn|dial|bring) (?:the |its )?(?:audio|volume|sound) (?:up|down)\b|\b(?:raise|lower|reduce|increase) (?:the |its )?(?:audio|volume|sound)\b/.test(
        ref.rest,
      )
    )
      unsupported.add(`clipMute:${ref.index}`)
  }
  if (!out.size && !unsupported.size) return [...intents]
  return intents.filter(
    (i) =>
      !out.has(String(intentToRaw(i).intent)) &&
      (!(i.kind === 'clipTrim' || i.kind === 'clipMute') ||
        !unsupported.has(`${i.kind}:${i.index}`)),
  )
}

/** `respectNegations` for Ask-to-edit actions. */
export const respectEditNegations = (actions: readonly EditAction[], text: string): EditAction[] =>
  respectNegations(
    actions.map((action) => ({ kind: 'edit', action })),
    text,
  ).flatMap((i) => (i.kind === 'edit' ? [i.action] : []))

/* ------------------------------------------------------------------ ends of the reel, music volume */

const SECONDS_WORD: Readonly<Record<string, number>> = {
  a: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  'half a': 0.5,
  'a half': 0.5,
}
const AMOUNT = String.raw`(?<n>\d+(?:\.\d+)?|half a|a half|a|one|two|three|four|five|six|seven|eight|nine|ten)`
const UNIT = String.raw`(?:s|secs?|seconds?)`
const CUT_VERB = String.raw`(?:cut|trim|remove|delete|drop|chop|lose|get rid of|skip|take|shave|snip|clip|yeet|nuke|ditch|axe)(?: off| out| away)?`
/** "cut the first 2 secs", "trim the last second", "remove the opening 3 seconds". */
const EDGE_THE = new RegExp(
  String.raw`\b${CUT_VERB} (?:the )?(?:very )?(?<where>first|opening|beginning|starting|last|final|end|ending|closing)(?: ${AMOUNT} ?| )${UNIT}\b(?! of (?:the )?(?:\w+ )?(?:clip|shot|photo|pic|picture|scene)\b| of (?:clip|shot) )(?: of (?:it|the (?:video|reel|vid|whole thing)))?`,
)
/** "cut 2 seconds off the start", "take a second off the end". */
const EDGE_OFF = new RegExp(
  String.raw`\b${CUT_VERB} ${AMOUNT} ?${UNIT} (?:off|from|at) (?:the )?(?:very )?(?<where>start|beginning|front|top|end|back)(?: of (?:it|the (?:video|reel|vid)))?\b`,
)

/** Asks to cut seconds off one end of the reel, and the text left for the other parsers. */
const edgeAsks = (q: string): { raw: Array<Record<string, unknown>>; rest: string } => {
  const raw: Array<Record<string, unknown>> = []
  let rest = q
  for (const re of [EDGE_THE, EDGE_OFF]) {
    for (;;) {
      const m = re.exec(rest)
      if (!m) break
      const where = m.groups!.where!
      const amount = m.groups!.n
      const seconds = amount === undefined ? 1 : Number(amount) || SECONDS_WORD[amount] || 0
      const start = /^(first|opening|beginning|starting|start|front|top)$/.test(where)
      if (seconds > 0) raw.push({ intent: start ? 'cut_start' : 'cut_end', number: seconds })
      rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`
    }
  }
  return { raw, rest }
}

/** Asks to make the music quieter or louder, clause by clause. */
const musicVolumeAsks = (q: string): { raw: Array<Record<string, unknown>>; rest: string } => {
  const quieter = new RegExp(
    String.raw`\b(?:turn|bring|put|dial|take)(?: the)? ${MUSIC_NOUN} down\b|\b(?:turn|bring|dial) down (?:the )?${MUSIC_NOUN}\b|\b(?:lower|reduce|soften|duck|quieten)(?: the)?(?: volume of the| level of the)? ${MUSIC_NOUN}(?: volume| level)?\b|\b${MUSIC_NOUN}(?: volume| level)?\b.*?\b(?:quieter|softer|lower|less loud|too loud|so loud|really loud|way loud|is loud|drowns?|drowning|overpowering|overpowers|louder than)\b|\b(?:quieter|softer|lower) ${MUSIC_NOUN}\b`,
  )
  const louder = new RegExp(
    String.raw`\b(?:turn|bring|put|crank|pump)(?: the)? ${MUSIC_NOUN} up\b|\b(?:turn|crank|pump) up (?:the )?${MUSIC_NOUN}\b|\b(?:raise|boost|increase)(?: the)?(?: volume of the| level of the)? ${MUSIC_NOUN}(?: volume| level)?\b|\b${MUSIC_NOUN}(?: volume| level)?\b.*?\b(?:louder|(?:is|so|too|mad|super|kinda|way|really|bit) (?:quiet|soft|low)|crank it|pump it up)\b|\b(?:louder) ${MUSIC_NOUN}\b|\bcan'?t (?:really )?hear (?:the )?${MUSIC_NOUN}\b`,
  )
  const hindiLevel = String.raw`\b(?:music|song|track|gaane|gane|gaana|gana) (?:ka|ki) (?:volume|awaaz|awaz) (?:thod[ai] |bahut )?`
  const hindiQuieter = new RegExp(String.raw`${hindiLevel}(?:kam|kum) (?:kar\s*do|karo)\b`)
  const hindiLouder = new RegExp(
    String.raw`${hindiLevel}(?:tez|zyada|jyaada|badha) (?:kar\s*do|karo)\b`,
  )
  const raw: Array<Record<string, unknown>> = []
  const left: string[] = []
  for (const clause of q.split(CLAUSES)) {
    const down = quieter.test(clause) || hindiQuieter.test(clause)
    const up = louder.test(clause) || hindiLouder.test(clause)
    if (down !== up) {
      const amount = /\b(a (bit|little|touch|tad)|slightly)\b/.test(clause)
        ? 1
        : /\b(much|way|a lot|really|super|loads)\b/.test(clause)
          ? 2
          : 1
      raw.push({ intent: down ? 'music_quieter' : 'music_louder', number: amount })
    } else left.push(clause)
  }
  return { raw, rest: raw.length ? left.join(', ') : q }
}

/**
 * Everyday words of other languages typed in Latin letters (Hinglish, Spanglish, French,
 * German, Portuguese) that are not English words: the request mixes languages.
 */
const FOREIGN =
  /\b(karo|kardo|kar do|karna|hai|hain|hata|hatao|isko|isme|thoda|thodi|bahut|bohot|nahi|nahin|yaar|accha|acha|kya|mein|wala|wali|zyada|jyada|ekdum|bilkul|chhota|chota|bada|bade|badi|lamba|el|los|las|del|muy|porfa|ponle|ponlo|quita|quitale|hazlo|algo|pero|que|por favor|mas|avec|sans|rends|mets|enleve|mach|und|nicht|bitte|mehr|ohne|deixa|mais|coloca|tira|nao|uma)\b/

/** Negations and exceptions ("not so dramatic" is the parser's own "less"). */
const NEGATION =
  /\b(don'?t|do not|never|without|except|but keep|leave|keep the)\b|\bnot (?!so\b|as\b|that\b|too\b)/

/** How "add captions" is asked (or captions named alone: "subs", "captions please"). */
const CAPTION_ASK =
  /\b(add|adding|put|turn on|switch on|enable|generate|need|want|give|with|include|burn|create|auto|get|do|show|transcribe)\b|^ ?(the |some )?(captions?|subtitles?|subs)( (please|on|now|too|thanks))*[.!?]* ?$/

/**
 * Whether the keyword reading of `text` can be trusted on its own. The keyword parser is
 * exact for plain asks ("brighter", "add captions and remove silences") but it only spots
 * words: a negation, a clip-specific qualifier or a complaint can flip or narrow what the
 * creator meant ("make the first clip longer", "brighter but don't touch the music"), and a
 * long request often holds asks it has no word for. Those go to the model when one is
 * installed; the keyword intents stay the fallback.
 */
export function chatNeedsModel(text: string, keywordIntents: readonly ChatIntent[]): boolean {
  return chatModelReason(text, keywordIntents) !== undefined
}

/**
 * Why the keyword reading of `text` is not trusted alone (see `chatNeedsModel`), or
 * undefined when it is. `mention`: pauses, ums or the intro named but not asked about;
 * `long`: nothing doubtful but many words for few intents (asks the keywords missed).
 */
export type ChatModelReason =
  'unread' | 'language' | 'captions' | 'negation' | 'clip' | 'complaint' | 'mention' | 'long'

export function chatModelReason(
  text: string,
  keywordIntents: readonly ChatIntent[],
): ChatModelReason | undefined {
  // A correction ("no I meant the 2nd one") is as exact as what it says after "I meant".
  const correction = correctionOf(text)
  if (correction && keywordIntents[0]?.kind === 'correct')
    return correction.index !== undefined
      ? undefined
      : chatModelReason(correction.rest, keywordIntents.slice(1))
  // Read as the parser read it: shorthand spelled out, typos fixed, emoji dropped, and
  // without what the creator said to leave alone ("…but don't change the song").
  const length = keywordIntents.some((i) => i.kind === 'edit' && i.action.op === 'length')
  const read = normalizeRequest(withoutKept(text))
  // "…but don't cut any images" is the length's own `keepAll`.
  const q = ` ${length ? withoutKeepAll(read) : read} `
  if (!q.trim()) return text.trim() ? 'unread' : undefined
  if (!keywordIntents.length) return 'unread'
  // Conversation control ("undo that", "more") is always exact.
  if (controlOf(q.trim()) || isLocalizedCaptionCommand(text)) return undefined
  // Not English (accents/other scripts, or common words of other languages typed in Latin
  // letters: Hinglish, Spanglish…): keyword hits there are accidental or partial.
  if (/[^\p{ASCII}]/u.test(q.replace(/[…–—]/g, '')) || FOREIGN.test(q)) return 'language'
  // "Captions" named for something other than adding them ("make the captions yellow",
  // "write me a caption for insta"): the parser only knows "add captions".
  if (
    keywordIntents.some((i) => i.kind === 'edit' && i.action.op === 'captions') &&
    (!CAPTION_ASK.test(q) || /\b(write|caption (for|about|idea))\b/.test(q))
  )
    return 'captions'
  // Negation and exceptions narrow the request in ways the parser cannot express.
  // ("not so dramatic" is the parser's own "less"; "doesn't fit" is a complaint it reads.)
  if (NEGATION.test(q)) return 'negation'
  // Pauses or ums named but nobody asked to cut them ("the pauses are fine, just brighter").
  if (
    keywordIntents.some(
      (i) => i.kind === 'edit' && (i.action.op === 'silences' || i.action.op === 'fillers'),
    ) &&
    q.trim().split(' ').length > 3 &&
    !REMOVE_VERB.test(q) &&
    !/\b(less|fewer|tight\w*|shorter|faster|speed up)\b/.test(q)
  )
    return 'mention'
  // The opening named, but not as a hook ("add a sticker on the intro").
  if (
    keywordIntents.some((i) => i.kind === 'edit' && i.action.op === 'hook') &&
    !/\b(hook|grab|attention|strong\w*|better|punch\w*|boring|catchy|weak|scroll\w*)\b/.test(q)
  )
    return 'mention'
  // One clip singled out ("the first clip", "clip 2", "this shot") for anything other than
  // the clip intents the parser read for it (remove, trim, speed, mute, move).
  // (Every clause that names a clip was read as a clip ask, or it is unread.)
  if (CLIP_MENTION.test(q) && clipAsks(` ${motionAsks(q).rest.trim()} `).unread) return 'clip'
  // Complaints ("too loud", "too slow") describe a problem; the fix is the model's call
  // unless the parser already read it as a complaint it knows.
  const volume = keywordIntents.some((i) => i.kind === 'musicVolume')
  if (
    /\btoo (\w+)\b/.test(q) &&
    !/\btoo (dark|bright|long|short|big|large|huge|massive|small|tiny|much)\b/.test(q) &&
    !(volume && /\btoo (loud|quiet|soft|low)\b/.test(q)) &&
    !(keywordIntents.some((i) => i.kind === 'transitions') && /\btoo many transitions\b/.test(q))
  )
    return 'complaint'
  // Many words, few intents: likely asks the keywords did not catch.
  const words = q.trim().split(' ').length
  // A length said twice ("below 15 seconds, under 10 would be ideal") is one ask.
  const parts = q.split(/,|;|\band\b|\balso\b|\bthen\b|\bplus\b/).filter((s) => s.trim())
  const lengths = length ? parts.filter((s) => NAMES_SECONDS.test(s)).length : 0
  const clauses = parts.length - Math.max(0, lengths - 1)
  if (words > 9 && keywordIntents.length < clauses) return 'long'
  return undefined
}

/**
 * Ask-to-edit operations the keyword parser reads literally in a plain clause ("cut out the
 * pauses", "the ums", "add captions", "translate it to French").
 */
const LITERAL_OPS: ReadonlySet<EditOp> = new Set([
  'captions',
  'silences',
  'fillers',
  'translate',
  'background',
  'voice',
])

/**
 * The literal asks of `text`, clause by clause, from the clauses with nothing in them that
 * could narrow or flip the ask: no negation, complaint, clip or part of the reel, and in
 * English. "…boring in the middle, cut out the pauses and the ums, and add captions
 * without sound…" → silences, fillers (the captions clause holds a "without").
 */
const literalAsks = (text: string): ChatIntent[] => {
  const q = normalizeRequest(text)
  if (/[^\p{ASCII}]/u.test(q.replace(/[…–—]/g, '')) || FOREIGN.test(` ${q} `)) return []
  const out: ChatIntent[] = []
  // A removal verb carries over to a clause that is only a noun: "cut the pauses and the ums".
  let removing = false
  for (const clause of q.split(CLAUSES)) {
    const c = ` ${clause.trim()} `
    if (NEGATION.test(c) || /\bno\b/.test(c) || CLIP_MENTION.test(c) || /\btoo \w+\b/.test(c)) {
      removing = false
      continue
    }
    removing =
      REMOVE_VERB.test(c) || (removing && /^ (the |all the |those |any )?([a-z]+ ){1,3}$/.test(c))
    for (const action of parseEditRequest(c)) {
      const asked =
        action.op === 'captions'
          ? CAPTION_ASK.test(c) && !/\b(write|caption (for|about|idea))\b/.test(c)
          : ['translate', 'background', 'voice'].includes(action.op)
            ? true
            : removing
      if (LITERAL_OPS.has(action.op) && asked) out.push({ kind: 'edit', action })
    }
  }
  return out
}

/** Asking to take something out ("cut out the pauses", "get rid of the ums"). */
const REMOVE_VERB =
  /\b(cut|remove|delete|drop|lose|kill|get rid of|take out|trim|strip|clean( up)?|skip|ditch|nuke)\b/

/**
 * The model's reading of a request plus the literal asks it dropped (`literalAsks`). A small
 * model tends to drop some of the many asks of a long ramble ("…cut out the pauses and the
 * ums, add captions…"). A model answer of nothing is respected (the request may be one the
 * app cannot do), and so is an undo.
 */
export function addMissedAsks(model: readonly ChatIntent[], text: string): ChatIntent[] {
  if (!model.length || model.some(isControl)) return [...model]
  const out = [...model]
  const has = new Set(model.map(keyOf))
  for (const k of literalAsks(text))
    if (!has.has(keyOf(k)) && out.length < MAX_CHAT_INTENTS) {
      out.push(k)
      has.add(keyOf(k))
    }
  return out
}

/** An EditAction back to the flat `{ number, text }` form. */
const actionArgs = (
  a: EditAction,
): { number?: number; text?: string; relative?: true; keepAll?: true; atMost?: true } => {
  switch (a.op) {
    case 'length':
      return {
        number: a.seconds,
        ...(a.keepAll ? { keepAll: true } : {}),
        ...(a.atMost ? { atMost: true } : {}),
      }
    case 'silences':
      return { text: a.pace }
    case 'zoom':
      return { number: a.intensity }
    case 'translate':
      return { text: a.language }
    case 'background':
      return { text: a.mode }
    case 'speed':
      return { number: a.factor, ...(a.relative ? { relative: true } : {}) }
    default:
      return {}
  }
}

/** A ChatIntent back to the flat `{ intent, number, text }` form (re-validation on the wire). */
export function intentToRaw(i: ChatIntent): Record<string, unknown> {
  if (typeof i !== 'object' || i === null) return {}
  switch (i.kind) {
    case 'look':
      return { intent: i.look, number: i.amount }
    case 'brightness':
      return { intent: i.amount > 0 ? 'brighter' : 'darker', number: Math.abs(i.amount) }
    case 'length':
      return { intent: i.direction }
    case 'music':
      return { intent: 'music', text: i.mood ?? '', ...(i.query ? { query: i.query } : {}) }
    case 'do':
      return { intent: 'do', step: i.step }
    case 'fit':
      return { intent: 'fit', number: i.seconds, ...(i.atMost ? { atMost: true } : {}) }
    case 'autoEdit':
      return {
        intent: 'auto_edit',
        ...(i.style ? { text: i.style } : {}),
        ...(i.seconds ? { number: i.seconds } : {}),
      }
    case 'musicSet':
      return { intent: MUSIC_SETTINGS[i.setting] }
    case 'bestFirst':
      return { intent: 'best_first' }
    case 'captionSize':
      return {
        intent: i.amount > 0 ? 'bigger_captions' : 'smaller_captions',
        number: Math.abs(i.amount),
        ...(i.target ? { text: i.target } : {}),
      }
    case 'addText':
      return {
        intent: 'add_text',
        text: i.text,
        number: i.at === 'end' ? 1 : i.at === 'start' ? -1 : 0,
      }
    case 'textMove':
      return {
        intent: 'move_text',
        text: i.to,
        ...(i.query ? { query: i.query } : {}),
        ...(i.captions ? { captions: true } : {}),
        ...(i.all ? { all: true } : {}),
      }
    case 'removeText':
      return {
        intent: 'remove_text',
        ...(i.query ? { query: i.query } : {}),
        ...(i.all ? { all: true } : {}),
      }
    case 'editText':
      return { intent: 'edit_text', text: i.text, ...(i.query ? { query: i.query } : {}) }
    case 'captionStyle':
      return { intent: 'caption_style' }
    case 'transitions':
      return { intent: 'transitions', number: i.amount }
    case 'noZoom':
      return { intent: 'remove_zoom', ...(i.index !== undefined ? { clip: i.index } : {}) }
    case 'musicVolume':
      return {
        intent: i.amount > 0 ? 'music_louder' : 'music_quieter',
        number: Math.abs(i.amount),
      }
    case 'cutEdge':
      return { intent: i.edge === 'start' ? 'cut_start' : 'cut_end', number: i.seconds }
    case 'correct':
      return { intent: 'correct', ...(i.index !== undefined ? { clip: i.index } : {}) }
    case 'undo':
      return { intent: 'undo', ...(i.count ? { number: i.count } : {}) }
    case 'removeClip':
      return { intent: 'remove_clip', number: i.index, clip: i.index }
    case 'clipTrim':
      return { intent: 'clip_trim', number: i.seconds ?? 0, clip: i.index }
    case 'clipSpeed':
      return i.relative
        ? {
            intent: i.factor < 1 ? 'clip_slower' : 'clip_faster',
            number: Math.round((i.factor < 1 ? 1 / i.factor : i.factor) * 1000) / 1000,
            clip: i.index,
          }
        : { intent: 'clip_speed', number: i.factor, clip: i.index }
    case 'clipMute':
      return { intent: 'clip_mute', clip: i.index }
    case 'clipMove':
      return { intent: i.to === 'start' ? 'clip_to_start' : 'clip_to_end', clip: i.index }
    case 'keepOnly':
      return {
        intent: 'keep_only',
        text: [i.query ?? '', i.media === 'image' ? 'photos' : i.media === 'video' ? 'videos' : '']
          .join(' ')
          .trim(),
      }
    case 'edit':
      return i.action && typeof i.action === 'object'
        ? { intent: i.action.op, ...actionArgs(i.action) }
        : {}
    default:
      return { intent: (i as { kind?: unknown }).kind }
  }
}

/** "That one", "this clip", "the same shot": a clip named by the conversation, not the request. */
const THAT_CLIP =
  /\b(?:that|this|the same|same) (?:one|clip|shot|video|photo|pic|picture|scene)\b|\bthe (?:one|clip|shot) (?:you|we) (?:just )?(?:changed|did|edited|sped up|slowed( down)?|trimmed|muted|moved)\b/i

/**
 * `text` with "that one" / "this clip" / "the same shot" replaced by the clip the previous
 * turn acted on, when it acted on exactly one clip (still in the reel): "mute that one too"
 * after "slow down the 2nd clip" is "mute clip 2 too". Unchanged otherwise.
 */
export function resolveReferences(text: string, previous: readonly ChatIntent[]): string {
  const clips = new Set(
    previous
      .filter((i) => isClipIntent(i) && i.kind !== 'removeClip')
      .map((i) => (i as ClipIntent).index),
  )
  if (clips.size !== 1 || !THAT_CLIP.test(text)) return text
  // A request that names its own clip keeps it ("not that one, the 3rd").
  if (CLIP_REF.test(normalizeRequest(text)) || correctionOf(text)) return text
  const [index] = clips
  return text.replace(THAT_CLIP, index! < 0 ? 'the last clip' : `clip ${index}`)
}

/**
 * A model's one-clip speed on a request that names no clip ("slo mo", "speed it up") is
 * the whole reel's speed: with no clip named, a clip intent would pick one at random.
 */
export function speedOfNoClip(intents: readonly ChatIntent[], text: string): ChatIntent[] {
  const q = ` ${normalizeRequest(text)} `
  if (CLIP_MENTION.test(q) || CLIP_REF.test(q) || THAT_CLIP.test(text)) return [...intents]
  return intents.map((i) =>
    i.kind === 'clipSpeed'
      ? {
          kind: 'edit',
          action: { op: 'speed', factor: i.factor, ...(i.relative ? { relative: true } : {}) },
        }
      : i,
  )
}

/** The intents with "more" / "less" resolved against the previous turn's intents. */
export function resolveFollowUp(
  intent: 'more' | 'less',
  previous: readonly ChatIntent[],
): ChatIntent[] {
  const sign = intent === 'more' ? 1 : -1
  const out: ChatIntent[] = []
  for (const p of previous) {
    if (
      p.kind === 'look' ||
      p.kind === 'brightness' ||
      p.kind === 'captionSize' ||
      p.kind === 'musicVolume'
    )
      out.push({ ...p, amount: Math.sign(p.amount || 1) * sign })
    else if (p.kind === 'cutEdge' && sign > 0) out.push(p)
    else if (p.kind === 'do' && p.step.do === 'adjust')
      out.push({
        kind: 'do',
        step: { ...p.step, value: Math.round((p.step.value || 25) * (sign > 0 ? 0.6 : -0.5)) },
      })
    else if (p.kind === 'length')
      out.push({
        kind: 'length',
        direction: sign > 0 ? p.direction : p.direction === 'shorter' ? 'longer' : 'shorter',
      })
    else if (p.kind === 'edit' && p.action.op === 'zoom')
      out.push({
        kind: 'edit',
        action: { op: 'zoom', intensity: clamp(p.action.intensity + 0.25 * sign, 0.1, 1) },
      })
    else if (p.kind === 'edit' && p.action.op === 'speed' && p.action.relative)
      // "Faster" again, or back half of the way ("less" after "speed it up").
      out.push({
        kind: 'edit',
        action: {
          op: 'speed',
          relative: true,
          factor:
            sign > 0 ? p.action.factor : Math.round(Math.sqrt(1 / p.action.factor) * 1000) / 1000,
        },
      })
    else if (p.kind === 'edit' && p.action.op === 'speed')
      out.push({
        kind: 'edit',
        action: {
          op: 'speed',
          factor: clamp(sign > 0 ? p.action.factor * 1.15 : p.action.factor / 1.15, 0.25, 4),
        },
      })
    else if (p.kind === 'clipSpeed' && p.relative && p.factor !== 1)
      // "Slower" again, or back half of the way ("less" after "slow it down").
      out.push({
        ...p,
        factor: sign > 0 ? p.factor : Math.round(Math.sqrt(1 / p.factor) * 1000) / 1000,
      })
    else if (p.kind === 'clipSpeed' && p.factor !== 1) {
      // The speed the previous turn set: "more" moves further from normal speed (slower slow
      // motion), "less" back towards it, never past it.
      const next = clamp(
        p.factor * (p.factor > 1 === sign > 0 ? 1.5 : 1 / 1.5),
        CLIP_SPEED_MIN,
        CLIP_SPEED_MAX,
      )
      const crossed = next > 1 !== p.factor > 1 && next !== 1
      out.push({ ...p, factor: crossed ? 1 : Math.round(next * 100) / 100 })
    } else if (p.kind === 'clipTrim' && sign > 0) out.push({ kind: 'clipTrim', index: p.index })
  }
  return out
}

const clipName = (index: number): string => (index < 0 ? 'the last clip' : `clip ${index}`)

const MUSIC_SETTING_LABELS: Readonly<Record<MusicSetting, string>> = {
  louder: 'Music louder',
  quieter: 'Music quieter',
  duck: 'Lower the music when someone talks',
  noDuck: 'Keep the music level',
  drop: 'Start the music at the drop',
  start: 'Play the song from the start',
  remove: 'Remove the music',
  originalLouder: 'Original sound louder',
  originalQuieter: 'Original sound quieter',
  originalOff: 'Original sound off',
}

/** One line per intent, for the "Working on it" state and the history. */
export function describeIntent(i: ChatIntent): string {
  switch (i.kind) {
    case 'look':
      return `${i.amount > 0 ? 'More' : 'Less'} ${i.look}${Math.abs(i.amount) > 1 ? ' (a lot)' : ''}`
    case 'brightness':
      return i.amount > 0 ? 'Brighter' : 'Darker'
    case 'length':
      return i.direction === 'shorter' ? 'Shorter' : 'Longer'
    case 'music':
      return i.query ? `Music: ${i.query}` : i.mood ? `New ${i.mood} music` : 'Different music'
    case 'do':
      return i.step.do.replaceAll('_', ' ')
    case 'fit':
      return i.atMost ? `At most ${i.seconds} s` : `${i.seconds} s long`
    case 'autoEdit':
      return 'Edit the whole reel'
    case 'musicSet':
      return MUSIC_SETTING_LABELS[i.setting]
    case 'bestFirst':
      return 'Best shot first'
    case 'captionSize': {
      const what = i.target === 'captions' ? 'captions' : i.target === 'titles' ? 'title' : 'text'
      return `${i.amount > 0 ? 'Bigger' : 'Smaller'} ${what}`
    }
    case 'addText':
      return i.text ? `Text “${i.text}”${i.at ? ` at the ${i.at}` : ''}` : 'Add a text'
    case 'textMove':
      return `Move the ${i.captions ? 'captions' : i.query ? `text “${i.query}”` : 'text'} to the ${i.to}`
    case 'removeText':
      return i.query ? `Remove the text “${i.query}”` : 'Remove the text'
    case 'editText':
      return i.text ? `Change the text to “${i.text}”` : 'Change the text'
    case 'captionStyle':
      return 'New caption style'
    case 'transitions':
      return i.amount > 0
        ? 'More transitions'
        : i.amount < -1
          ? 'No transitions'
          : 'Fewer transitions'
    case 'noZoom':
      return i.index !== undefined ? `No zoom on ${clipName(i.index)}` : 'No zoom'
    case 'musicVolume':
      return i.amount > 0 ? 'Music louder' : 'Music quieter'
    case 'cutEdge':
      return `Cut ${i.seconds} s off the ${i.edge}`
    case 'correct':
      return i.index !== undefined
        ? `Redo the last change on ${clipName(i.index)}`
        : 'Undo the last change first'
    case 'removeClip':
      return i.index < 0 ? 'Remove the last clip' : `Remove clip ${i.index}`
    case 'clipTrim':
      return i.seconds
        ? `Trim ${clipName(i.index)} to ${i.seconds} s`
        : `Shorten ${clipName(i.index)}`
    case 'clipSpeed':
      if (i.relative) return `${i.factor < 1 ? 'Slow down' : 'Speed up'} ${clipName(i.index)}`
      return i.factor === 1
        ? `Normal speed for ${clipName(i.index)}`
        : i.factor < 1
          ? `Slow motion on ${clipName(i.index)} (${i.factor}×)`
          : `Speed up ${clipName(i.index)} (${i.factor}×)`
    case 'clipMute':
      return `Mute ${clipName(i.index)}`
    case 'clipMove':
      return `Move ${clipName(i.index)} to the ${i.to}`
    case 'keepOnly':
      return `Only ${[i.query, i.media === 'image' ? 'photos' : i.media === 'video' ? 'videos' : 'clips'].filter(Boolean).join(' ')}`
    case 'edit':
      return describeAction(i.action)
    case 'more':
      return 'More of that'
    case 'less':
      return 'Less of that'
    case 'undo':
      return i.count ? `Undo the last ${i.count} changes` : 'Undo the last change'
    case 'redo':
      return 'Redo the change'
    case 'revert':
      return 'Back to the original'
  }
}

/** Examples offered as chips under the chat. */
export const CHAT_SUGGESTIONS = [
  'Make it more cinematic',
  'More energetic',
  'Brighter',
  'Put the best shot first',
  'Change the music',
  'Make captions bigger',
] as const

/* ------------------------------------------------------------------ messages (host-stored) */

export const ChatIntentWire = z.record(z.string(), z.unknown())

/** A suggestion chip: tap to send `send` (or the label), or to put `fill` in the input. */
export const ChatChip = z.object({
  label: z.string().min(1).max(80),
  send: z.string().max(300).optional(),
  fill: z.string().max(300).optional(),
})
export type ChatChip = z.infer<typeof ChatChip>

export const ChatMessage = z.object({
  id: z.string().min(1).max(64),
  role: z.enum(['user', 'assistant']),
  text: z.string().max(2000),
  createdAt: z.string(),
  /** Assistant turns: what changed, one short line each. */
  changes: z.array(z.string().max(300)).max(40).optional(),
  /** Assistant turns: the intents that were applied (for "more" / "less"). */
  intents: z.array(ChatIntentWire).max(MAX_CHAT_INTENTS).optional(),
  /** Assistant turns that edited: JSON patches that revert the turn (Immer inverse patches). */
  undo: z.array(z.unknown()).max(20_000).optional(),
  /** Values and clip identities that must still match before applying inverse patches. */
  undoExpected: z
    .array(
      z.object({ path: z.array(z.union([z.string(), z.number()])), value: z.string().optional() }),
    )
    .max(20_000)
    .optional(),
  /** Label of the undo step the turn created. */
  label: z.string().max(120).optional(),
  /** The turn was undone (from the chat). */
  undone: z.boolean().optional(),
  /** The request failed or was not understood. */
  error: z.boolean().optional(),
  /** `undo` entries for turns that a revert/undo turn reverted. */
  reverts: z.array(z.string().max(64)).max(200).optional(),
  /**
   * One-tap answers offered under the reply (a clarification, or asks that would work when
   * nothing was done): `send` is sent as the next message, `fill` goes into the input to
   * finish typing; neither = the label is sent.
   */
  chips: z.array(ChatChip).max(6).optional(),
})
export type ChatMessage = z.infer<typeof ChatMessage>

/** A message as a client sends it (the host assigns nothing but validates). */
export const ChatMessageInput = ChatMessage.partial({ id: true, createdAt: true })
export type ChatMessageInput = z.infer<typeof ChatMessageInput>

/* ------------------------------------------------------------------ upload fingerprint */

/** Size of a chunk hashed independently so the client never buffers an entire video. */
const FINGERPRINT_CHUNK = 4 * 1024 * 1024

/**
 * The fingerprint is SHA-256 over this prefix and every chunk's SHA-256 digest in file order.
 * The prefix includes the file size and identifies the fingerprint format.
 */
export function fingerprintPlan(size: number): { prefix: string; ranges: Array<[number, number]> } {
  const ranges: Array<[number, number]> = []
  for (let start = 0; start < size; start += FINGERPRINT_CHUNK)
    ranges.push([start, Math.min(start + FINGERPRINT_CHUNK, size)])
  return { prefix: `rf2:${size}:`, ranges }
}

/** `chatNeedsModel` for Ask-to-edit: whether the keyword actions alone can be trusted. */
export const editNeedsModel = (text: string, keywordActions: readonly EditAction[]): boolean =>
  chatNeedsModel(
    text,
    keywordActions.map((action) => ({ kind: 'edit', action })),
  )

/** `addMissedAsks` for Ask-to-edit: at most MAX_EDIT_ACTIONS. */
export const addMissedActions = (model: readonly EditAction[], text: string): EditAction[] =>
  addMissedAsks(
    model.map((action) => ({ kind: 'edit', action })),
    text,
  )
    .slice(0, MAX_EDIT_ACTIONS)
    .flatMap((i) => (i.kind === 'edit' ? [i.action] : []))
