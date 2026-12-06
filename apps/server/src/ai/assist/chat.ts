/**
 * Reel chat: the local LLM turns a free-text request about a finished reel ("give it a
 * moody film vibe", "la musique est nulle") into a few style intents. Output is
 * grammar-constrained to `{ intent, number, text }` with `intent` an enum of the real
 * intents (core CHAT_INTENT_NAMES), then validated by core's `normalizeIntents`; the
 * editor maps intents to deterministic edits. Requests the keyword parser understands
 * never reach the model.
 */
import {
  CHAT_INTENT_NAMES,
  MAX_CHAT_INTENTS,
  chatNeedsModel,
  normalizeIntents,
  parseChatRequest,
  type ChatIntent,
} from '@reelforge/core'
import type { LlmPort } from '../llm/types.ts'

export interface ChatContext {
  /** Reel length (µs). */
  duration: number
  /** Main-track clips. */
  clips: number
  hasCaptions: boolean
  hasMusic: boolean
  /** The previous turn's request, for "make it more like that". */
  previous?: string
}

export interface ChatPlanResult {
  intents: ChatIntent[]
  ranker: 'llm' | 'keywords'
  model?: string
  tokensPerSecond?: number
  ms: number
}

export const CHAT_SYSTEM = [
  'You help a creator edit a short vertical video by chat. Map the request to intents.',
  'Intents (use only these; "number" is 0 and "text" is "" when unused):',
  '- cinematic | energetic | calm | vintage: change the whole look and pacing; number = +1 more, -1 less, +2 a lot.',
  '- brighter | darker: picture brightness.',
  '- shorter | longer: the length of the whole reel (no exact time); never for one clip.',
  '- length: cut to an exact length; number = seconds.',
  '- music: a different royalty-free track; text = mood (upbeat, energetic, chill, emotional, cinematic, dark, romantic, funny, inspiring, lofi) or "".',
  '- best_first: move the best shot to the start.',
  '- bigger_captions | smaller_captions: caption size.',
  '- remove_clip: number = clip position (1 = first, -1 = last).',
  '- keep_only: keep only some clips; text = what to keep, e.g. "beach photos" or "videos".',
  '- captions, silences (text natural|tight|fast), fillers, zoom (number 10..100), hook, beats, speed (number factor), translate (text language code).',
  '- more | less: repeat the previous change stronger / weaker.',
  '- undo: revert the last change. revert: go back to the original.',
  'Rules:',
  '- A complaint names the problem; return the fix ("too big" → smaller, "too dark" → brighter, "drags" / "boring" → tighten or energise).',
  '- Respect negations: never return an intent for something the creator says to leave alone.',
  '- The request may be in any language; answer with the same intents.',
  '- If the request is about something these intents cannot do (one clip only, volume, colours of one shot, stickers…), return none rather than a guess.',
  `Use only what the request asks for. Return 1 to ${MAX_CHAT_INTENTS} intents, or none if nothing fits.`,
  'Examples:',
  '"the captions are way too big" → smaller_captions 2',
  '"I can barely read the text" → bigger_captions 1',
  '"it drags in the middle" → silences "tight"',
  '"this is boring, spice it up" → energetic 1',
  '"not so dramatic, more chill" → cinematic -1, calm 1',
  '"brighter but don\'t touch the music" → brighter 1',
  '"I hate the last clip" → remove_clip -1',
  '"keep the beach shots and remove the rest" → keep_only "beach"',
  '"summer travel vibe with happy music" → energetic 1, music "upbeat"',
  '"ponlo más oscuro" → darker 1',
  '"make the second clip slow motion" → none',
  '"trim the third clip a bit" → none (one clip only)',
].join('\n')

export const chatPrompt = (request: string, c: ChatContext): string =>
  [
    `Reel: ${(c.duration / 1e6).toFixed(1)} s, ${c.clips} clips, ` +
      `${c.hasCaptions ? 'captions' : 'no captions'}, ${c.hasMusic ? 'music' : 'no music'}.`,
    ...(c.previous ? [`Previous request: ${c.previous.slice(0, 200)}`] : []),
    `Request: ${request.slice(0, 300)}`,
  ].join('\n')

export const CHAT_SCHEMA = {
  type: 'object',
  properties: {
    intents: {
      type: 'array',
      maxItems: MAX_CHAT_INTENTS,
      items: {
        type: 'object',
        properties: {
          intent: { type: 'string', enum: [...CHAT_INTENT_NAMES] },
          number: { type: 'number' },
          text: { type: 'string', maxLength: 40 },
        },
        required: ['intent', 'number', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['intents'],
  additionalProperties: false,
} as const

export interface ChatPlanInput {
  request: string
  context: ChatContext
  llm?: LlmPort
  signal?: AbortSignal
}

/**
 * Keyword parser for plain asks; the model for anything the parser does not read with
 * confidence (negations, one clip singled out, complaints, long requests). The keyword
 * reading stays the fallback when the model finds nothing.
 */
export const planChat = async (i: ChatPlanInput): Promise<ChatPlanResult> => {
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  const keywords = parseChatRequest(i.request)
  if (keywords.length && !chatNeedsModel(i.request, keywords))
    return { intents: keywords, ranker: 'keywords', ms: ms() }
  if (i.llm && (await i.llm.available())) {
    const r = await i.llm.complete({
      system: CHAT_SYSTEM,
      prompt: chatPrompt(i.request, i.context),
      schema: CHAT_SCHEMA,
      maxTokens: 40 + MAX_CHAT_INTENTS * 26,
      temperature: 0.1,
      ...(i.signal ? { signal: i.signal } : {}),
    })
    const raw = (r.json as { intents?: unknown } | undefined)?.intents
    const intents = normalizeIntents(raw)
    const info = await i.llm.info?.()
    // An answer of "nothing I can do" is respected: these requests reached the model
    // because the keyword reading is doubtful ("make the first clip shorter" must not
    // shorten the whole reel). The keywords stay the fallback only for a broken answer.
    if (intents.length || Array.isArray(raw))
      return {
        intents,
        ranker: 'llm',
        tokensPerSecond: r.tokensPerSecond,
        ...(info ? { model: info.model } : {}),
        ms: ms(),
      }
  }
  return { intents: keywords, ranker: 'keywords', ms: ms() }
}
