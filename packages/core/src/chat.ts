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
  normalizeActions,
  parseEditRequest,
  describeAction,
  type EditAction,
  type EditOp,
} from './assist.ts'
import { MusicMood } from './music.ts'
import { LOOK_IDS, type LookId } from './ops/style.ts'

/* ------------------------------------------------------------------ intents */

export type ChatIntent =
  /** A whole look, `amount` steps (+ more, - less). */
  | { kind: 'look'; look: LookId; amount: number }
  | { kind: 'brightness'; amount: number }
  /** Shorter / longer; `seconds` when a length was named. */
  | { kind: 'length'; direction: 'shorter' | 'longer' }
  /** A new royalty-free track (optionally in a mood). */
  | { kind: 'music'; mood?: MusicMood }
  | { kind: 'bestFirst' }
  | { kind: 'captionSize'; amount: number }
  /** 1-based clip number, -1 = the last clip. */
  | { kind: 'removeClip'; index: number }
  | { kind: 'keepOnly'; query?: string; media?: 'image' | 'video' }
  /** One of the Ask-to-edit operations (captions, silences, length in seconds…). */
  | { kind: 'edit'; action: EditAction }
  /** Conversation control. */
  | { kind: 'more' }
  | { kind: 'less' }
  | { kind: 'undo' }
  | { kind: 'revert' }

export type ChatIntentKind = ChatIntent['kind']

/** Flat intent names the model may emit (grammar enum) and the parser produces. */
export const CHAT_INTENT_NAMES = [
  ...LOOK_IDS,
  'brighter',
  'darker',
  'shorter',
  'longer',
  'music',
  'best_first',
  'bigger_captions',
  'smaller_captions',
  'remove_clip',
  'keep_only',
  'more',
  'less',
  'undo',
  'revert',
  ...EDIT_OPS,
] as const
export type ChatIntentName = (typeof CHAT_INTENT_NAMES)[number]

/** Most intents one turn may carry. */
export const MAX_CHAT_INTENTS = 5

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const isLook = (s: string): s is LookId => (LOOK_IDS as readonly string[]).includes(s)
const isEditOp = (s: string): s is EditOp => (EDIT_OPS as readonly string[]).includes(s)
const MOODS = MusicMood.options

/** Step count from a raw number: 0/NaN → 1, sign kept, at most 3 steps. */
const steps = (n: number): number =>
  Number.isFinite(n) && n !== 0 ? clamp(Math.round(n), -3, 3) || Math.sign(n) : 1

/** A stable key: one intent per key per turn (the first wins). */
const keyOf = (i: ChatIntent): string =>
  i.kind === 'look' ? `look:${i.look}` : i.kind === 'edit' ? `edit:${i.action.op}` : i.kind

/**
 * Validates raw intents `{ intent, number, text }` (from the model or the parser): unknown
 * names drop, values are clamped, duplicates keep the first, at most MAX_CHAT_INTENTS.
 * Control intents (more/less/undo/revert) are only kept alone.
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
    let i: ChatIntent | undefined
    if (isLook(name)) i = { kind: 'look', look: name, amount: steps(num) }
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
          i = { kind: 'music', ...(mood ? { mood } : {}) }
          break
        }
        case 'best_first':
          i = { kind: 'bestFirst' }
          break
        case 'bigger_captions':
          i = { kind: 'captionSize', amount: Math.abs(steps(num)) }
          break
        case 'smaller_captions':
          i = { kind: 'captionSize', amount: -Math.abs(steps(num)) }
          break
        case 'remove_clip':
          if (Number.isFinite(num) && Math.round(num) !== 0)
            i = {
              kind: 'removeClip',
              index: Math.round(num) < 0 ? -1 : clamp(Math.round(num), 1, 500),
            }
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
        case 'more':
        case 'less':
        case 'undo':
        case 'revert':
          i = { kind: name }
          break
        default:
          if (isEditOp(name)) {
            const [action] = normalizeActions([{ op: name, number: num, text }])
            if (action) i = { kind: 'edit', action }
          }
      }
    if (!i || seen.has(keyOf(i))) continue
    seen.add(keyOf(i))
    out.push(i)
    if (out.length >= MAX_CHAT_INTENTS) break
  }
  const control = out.find(
    (i) => i.kind === 'undo' || i.kind === 'revert' || i.kind === 'more' || i.kind === 'less',
  )
  return control ? [control] : out
}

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

/** A short reply of the control kind, or undefined. */
const controlOf = (q: string): ChatIntent | undefined => {
  const t = q.replace(/[.!?]+$/g, '').trim()
  if (
    /^(start over|reset( (it|everything))?|undo (it )?all|undo everything|(go )?back to (the )?(original|start|beginning)|revert (it )?all|revert everything)$/.test(
      t,
    )
  )
    return { kind: 'revert' }
  if (
    /^((please )?undo( that| it| this| the last (one|change))?|revert( that| it)?|take (that|it) back|(no,? )?go back( to before)?|back to before|i liked it before|that'?s worse|nope,? undo)$/.test(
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
      /\b(sucks|bad|boring|wrong|doesn'?t fit|instead)\b/.test(q)
    const mood = moodWord ?? synonym
    if (plainMusic || mood) {
      raw.push({ intent: 'music', text: mood ?? '' })
      rest = ''
      return { raw, rest }
    }
  }

  for (const [look, re] of LOOK_WORDS)
    if (re.test(q)) {
      raw.push({ intent: look, number: (less ? -1 : 1) * much })
      eat(re)
    }
  if (/\b(bright(er|en)?|lighter|more light|too dark|lift the shadows)\b/.test(q)) {
    raw.push({ intent: /\btoo dark\b/.test(q) || !less ? 'brighter' : 'darker', number: much })
    eat(/\b(bright(er|en)?|lighter|more light|too dark)\b/)
  } else if (/\b(dark(er|en)?|moodier|dimmer|too bright)\b/.test(q)) {
    raw.push({ intent: /\btoo bright\b/.test(q) || !less ? 'darker' : 'brighter', number: much })
    eat(/\b(dark(er|en)?|moodier|dimmer|too bright)\b/)
  }
  const captions = /\b(captions?|subtitles?|subs|text)\b/
  // Complaints name the problem, not the fix: "too big" means smaller, "too small" bigger.
  const tooBig = /\btoo (big|large|huge|massive)\b|\b(cover|block)s? (the|my) (face|video)\b/
  const tooSmall = /\btoo (small|tiny)\b|\b(hard|difficult|impossible) to read\b|\bcan'?t read\b/
  if (
    captions.test(q) &&
    !tooBig.test(q) &&
    (tooSmall.test(q) || /\b(bigger|larger|huge|increase|bolder|readable)\b/.test(q))
  ) {
    raw.push({ intent: 'bigger_captions', number: much })
    eat(
      /\b(bigger|larger|huge|increase|bolder|readable|too (small|tiny)|(hard|difficult|impossible) to read|can'?t read|captions?|subtitles?|subs|text)\b/,
    )
  } else if (
    captions.test(q) &&
    (tooBig.test(q) || /\b(smaller|tiny|decrease|less big|shrink)\b/.test(q))
  ) {
    raw.push({ intent: 'smaller_captions', number: much })
    eat(
      /\b(smaller|tiny|decrease|shrink|too (big|large|huge|massive)|captions?|subtitles?|subs|text)\b/,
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
  const remove =
    /\b(?:remove|delete|drop|cut|lose|get rid of|take out)\b(?: the)? (?:(\d+)(st|nd|rd|th)?|(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|final))\b ?(clip|shot|photo|picture|video|image|one|scene)?/.exec(
      q,
    )
  if (remove && (remove[4] || remove[3] || remove[2])) {
    const n = remove[1] ? Number(remove[1]) : (ORDINALS[remove[3] ?? ''] ?? 0)
    if (n) {
      raw.push({ intent: 'remove_clip', number: n })
      eat(/\b(remove|delete|drop|cut|lose|get rid of|take out)\b[^,.]*/)
    }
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
  if (
    /\b(shorter|shorten|too long|trim it( down)?|tighter|cut it down)\b/.test(q) &&
    !/\d/.test(q)
  ) {
    raw.push({ intent: 'shorter' })
    eat(/\b(shorter|shorten|too long|trim it( down)?|tighter|cut it down)\b/)
  } else if (/\b(longer|too short|extend( it)?|lengthen)\b/.test(q) && !/\d/.test(q)) {
    raw.push({ intent: 'longer' })
    eat(/\b(longer|too short|extend( it)?|lengthen)\b/)
  }
  return { raw, rest }
}

/**
 * Keyword parser for chat: style and mood requests, clip-level asks, conversation control
 * ("more", "undo that") and every Ask-to-edit operation. Returns [] when nothing fits (the
 * model gets the request then).
 */
export function parseChatRequest(text: string): ChatIntent[] {
  const q = text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim()
  if (!q) return []
  const control = controlOf(q)
  if (control) return [control]
  const { raw, rest } = styleIntents(` ${q} `)
  const edits = rest.trim() ? parseEditRequest(rest) : []
  const looks = new Set(raw.map((r) => r.intent))
  for (const a of edits) {
    // "Faster"/"slower" already became a mood; the speed op would double it.
    if (a.op === 'speed' && (looks.has('energetic') || looks.has('calm'))) continue
    raw.push({ intent: a.op, ...actionArgs(a) })
  }
  return normalizeIntents(raw)
}

/**
 * Whether the keyword reading of `text` can be trusted on its own. The keyword parser is
 * exact for plain asks ("brighter", "add captions and remove silences") but it only spots
 * words: a negation, a clip-specific qualifier or a complaint can flip or narrow what the
 * creator meant ("make the first clip shorter", "brighter but don't touch the music"), and a
 * long request often holds asks it has no word for. Those go to the model when one is
 * installed; the keyword intents stay the fallback.
 */
export function chatNeedsModel(text: string, keywordIntents: readonly ChatIntent[]): boolean {
  const q = ` ${text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim()} `
  if (!q.trim()) return false
  if (!keywordIntents.length) return true
  // Conversation control ("undo that", "more") is always exact.
  if (controlOf(q.trim())) return false
  // Not English (accents/other scripts): keyword hits there are accidental.
  if (/[^\p{ASCII}]/u.test(q.replace(/[“”‘’…–—]/g, ''))) return true
  // Negation and exceptions narrow the request in ways the parser cannot express.
  // ("not so dramatic" is the parser's own "less"; "doesn't fit" is a complaint it reads.)
  if (
    /\b(don'?t|do not|never|without|except|but keep|leave|keep the)\b|\bnot (?!so\b|as\b|that\b|too\b)/.test(
      q,
    )
  )
    return true
  // One clip singled out ("the first clip", "clip 2", "the beach shot") for anything other
  // than removing it.
  const clipRef =
    /\b(first|second|third|fourth|fifth|last|final|\d+(st|nd|rd|th)|this|that|middle|opening|ending)\b ?(clip|shot|photo|picture|video|scene|part|bit|one)\b|\b(clip|shot|scene) \d+\b|\bin the (middle|end)\b/
  if (clipRef.test(q) && !keywordIntents.every((i) => i.kind === 'removeClip')) return true
  // Complaints ("too loud", "too slow") describe a problem; the fix is the model's call
  // unless the parser already read it as a complaint it knows.
  if (
    /\btoo (\w+)\b/.test(q) &&
    !/\btoo (dark|bright|long|short|big|large|huge|massive|small|tiny|much)\b/.test(q)
  )
    return true
  // Many words, few intents: likely asks the keywords did not catch.
  const words = q.trim().split(' ').length
  const clauses = q.split(/,|;|\band\b|\balso\b|\bthen\b|\bplus\b/).filter((s) => s.trim()).length
  if (words > 9 && keywordIntents.length < clauses) return true
  return false
}

/** An EditAction back to the flat `{ number, text }` form. */
const actionArgs = (a: EditAction): { number?: number; text?: string } => {
  switch (a.op) {
    case 'length':
      return { number: a.seconds }
    case 'silences':
      return { text: a.pace }
    case 'zoom':
      return { number: a.intensity }
    case 'translate':
      return { text: a.language }
    case 'speed':
      return { number: a.factor }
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
      return { intent: 'music', text: i.mood ?? '' }
    case 'bestFirst':
      return { intent: 'best_first' }
    case 'captionSize':
      return {
        intent: i.amount > 0 ? 'bigger_captions' : 'smaller_captions',
        number: Math.abs(i.amount),
      }
    case 'removeClip':
      return { intent: 'remove_clip', number: i.index }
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

/** The intents with "more" / "less" resolved against the previous turn's intents. */
export function resolveFollowUp(
  intent: 'more' | 'less',
  previous: readonly ChatIntent[],
): ChatIntent[] {
  const sign = intent === 'more' ? 1 : -1
  const out: ChatIntent[] = []
  for (const p of previous) {
    if (p.kind === 'look' || p.kind === 'brightness' || p.kind === 'captionSize')
      out.push({ ...p, amount: Math.sign(p.amount || 1) * sign })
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
    else if (p.kind === 'edit' && p.action.op === 'speed')
      out.push({
        kind: 'edit',
        action: {
          op: 'speed',
          factor: clamp(sign > 0 ? p.action.factor * 1.15 : p.action.factor / 1.15, 0.25, 4),
        },
      })
  }
  return out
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
      return i.mood ? `New ${i.mood} music` : 'Different music'
    case 'bestFirst':
      return 'Best shot first'
    case 'captionSize':
      return i.amount > 0 ? 'Bigger captions' : 'Smaller captions'
    case 'removeClip':
      return i.index < 0 ? 'Remove the last clip' : `Remove clip ${i.index}`
    case 'keepOnly':
      return `Only ${[i.query, i.media === 'image' ? 'photos' : i.media === 'video' ? 'videos' : 'clips'].filter(Boolean).join(' ')}`
    case 'edit':
      return describeAction(i.action)
    case 'more':
      return 'More of that'
    case 'less':
      return 'Less of that'
    case 'undo':
      return 'Undo the last change'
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
