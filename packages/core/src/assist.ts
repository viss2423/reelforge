/**
 * "Ask to edit": the small set of editor operations a typed request can map to, the
 * normaliser for model output, and the keyword parser used when no language model is
 * installed (it runs anywhere, offline). The editor executes the actions as ONE undo step.
 */
import { normalizeRequest } from './spelling.ts'

export type EditAction =
  /** Cut the reel down to about `seconds` (best moments). */
  | { op: 'length'; seconds: number }
  | { op: 'captions' }
  | { op: 'silences'; pace: 'natural' | 'tight' | 'fast' }
  | { op: 'fillers' }
  /** Punch-in zooms on key words, 0..1. */
  | { op: 'zoom'; intensity: number }
  /** Stronger opening: hook title over the first seconds plus a punch-in. */
  | { op: 'hook' }
  | { op: 'beats' }
  | { op: 'translate'; language: string }
  /** Playback speed of the whole main track. */
  | { op: 'speed'; factor: number }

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
]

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
        if (Number.isFinite(num) && num >= 3)
          a = { op: 'length', seconds: clamp(Math.round(num), 5, 180) }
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
      case 'speed':
        if (Number.isFinite(num) && num > 0) a = { op: 'speed', factor: clamp(num, 0.25, 4) }
        break
      case 'captions':
      case 'fillers':
      case 'hook':
      case 'beats':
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

/** Seconds named in a request ("15 s", "20 seconds", "1 min", "half a minute"). */
const secondsIn = (q: string): number | undefined => {
  const m = /(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes)?\b/.exec(q)
  if (m) {
    const n = Number(m[1])
    return m[2]?.startsWith('m') ? n * 60 : n
  }
  for (const [w, n] of Object.entries(WORD_NUMBERS)) if (q.includes(w)) return n
  return undefined
}

/**
 * Keyword parser: maps a short request to actions without a model. Handles several asks in
 * one sentence ("add captions and remove silences").
 */
export function parseEditRequest(text: string): EditAction[] {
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
  const speed = /\b(speed (it )?up|faster|slow (it )?down|slower|(\d(?:\.\d+)?)\s*x\b)/.exec(q)
  if (speed) {
    const x = /(\d(?:\.\d+)?)\s*x\b/.exec(q)
    raw.push({ op: 'speed', number: x ? Number(x[1]) : /slow/.test(speed[0]) ? 0.75 : 1.25 })
  }
  const lengthAsk =
    /\b(make it|cut (it )?to|shorten( it)? to|trim( it)? to|under|max|only|keep)\b|\blong\b|\bshort(er)?\b/.test(
      q,
    )
  const secs = speed ? undefined : secondsIn(q)
  // A bare duration ("15s", "30 sec max") is a length too.
  const bare =
    /^ (under |max |only |just )?\d+(\.\d+)? ?(s|secs?|seconds?|mins?|minutes?)( (max|only|long|please))* $/
  if (secs !== undefined && (lengthAsk || / s(ec\w*)?\b| min/.test(q) || bare.test(q)))
    raw.push({ op: 'length', number: secs })
  else if (/\b(shorter|shorten|tighter|best (bits|parts|moments)|highlights?)\b/.test(q))
    raw.push({ op: 'length', number: 30 })
  return normalizeActions(raw)
}

/** One line per action, for the confirmation step. */
export function describeAction(a: EditAction): string {
  switch (a.op) {
    case 'length':
      return `Cut to about ${a.seconds} s (best moments)`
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
    case 'speed':
      return `Set speed to ${a.factor}×`
  }
}
