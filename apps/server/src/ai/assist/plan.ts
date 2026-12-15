/**
 * "Ask to edit": the local LLM maps a typed request onto a few editor operations. Output is
 * grammar-constrained to a list of `{ op, number, text }` with `op` an enum of the real
 * operations, then validated by core's `normalizeActions`; the editor shows the plan and
 * applies it as one undo step. Requests core's keyword parser understands skip the model.
 */
import {
  MODEL_EDIT_OPS,
  addMissedActions,
  editNeedsModel,
  fixSpeedReading,
  LANGUAGES,
  MAX_EDIT_ACTIONS,
  normalizeActions,
  parseEditRequest,
  respectEditNegations,
  type EditAction,
} from '@reelforge/core'
import type { LlmPort } from '../llm/types.ts'

export interface EditContext {
  /** Reel length (µs). */
  duration: number
  hasCaptions: boolean
  hasMusic: boolean
  language?: string
}

export interface EditPlanResult {
  actions: EditAction[]
  ranker: 'llm' | 'keywords'
  model?: string
  tokensPerSecond?: number
  ms: number
}

export const PLAN_SYSTEM = [
  "You turn a creator's request about their short vertical video into editor operations.",
  'Operations (use only these; "number" and "text" are 0 / "" when unused):',
  '- length: cut to the best moments; number = target seconds.',
  '- captions: add word-by-word captions.',
  '- silences: remove pauses; text = natural | tight | fast.',
  '- fillers: remove um / uh filler words.',
  '- zoom: punch-in zooms on key words; number = strength 10..100.',
  '- hook: make the opening stronger (hook title + punch-in).',
  '- beats: cut clips on the music beat.',
  `- translate: translate captions; text = language code (${Object.keys(LANGUAGES).join(', ')}).`,
  '- speed: playback speed of the whole video; number = factor such as 2 (2x) or 0.5 (half speed); text = "relative" when the request asks for faster / slower than now (number = how many times: 1.25 faster, 0.8 slower).',
  'Rules: a complaint names the problem, return the fix ("too many pauses" → silences); respect negations; the request may be in any language or a mix, typed fast on a phone: read typos, texting slang and emoji as meant; questions and polite wishes are requests.',
  'Praise or a request to leave something as it is does not ask for an edit. "The music sounds amazing, leave it as is" asks for no operation. Use beats only if the creator asks to cut or sync to the music.',
  'If the request is about something these operations cannot do (caption size, font or colour, one clip only, volume, stickers, transitions, posting, writing a post caption), return none rather than a guess.',
  `Use only the operations the request asks for, never extra ones. Return 1 to ${MAX_EDIT_ACTIONS} operations. If nothing fits, return none.`,
  'Examples:',
  '"it drags, too many awkward gaps" → silences "tight"',
  '"make the start grab attention" → hook',
  '"keep it under half a minute and put subtitles" → length 30, captions',
  '"quita los ehh y los mmm" → fillers',
  '"cn u put subtitels on pls" → captions',
  '"the captions are too big" → none',
  '"sync the cuts to the beat, don\'t change the song" → beats',
  '"a bit faster" → speed 1.1 "relative"',
].join('\n')

export const planPrompt = (request: string, c: EditContext): string =>
  [
    `Video: ${(c.duration / 1e6).toFixed(1)} s, ${c.hasCaptions ? 'has captions' : 'no captions'}, ` +
      `${c.hasMusic ? 'has music' : 'no music'}${c.language && c.language !== 'auto' ? `, language ${c.language}` : ''}.`,
    `Request: ${request.slice(0, 300)}`,
  ].join('\n')

export const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    actions: {
      type: 'array',
      maxItems: MAX_EDIT_ACTIONS,
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: [...MODEL_EDIT_OPS] },
          number: { type: 'number' },
          text: { type: 'string', maxLength: 20 },
        },
        required: ['op', 'number', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['actions'],
  additionalProperties: false,
} as const

export interface PlanInput {
  request: string
  context: EditContext
  llm?: LlmPort
  signal?: AbortSignal
}

/**
 * Plans the edit: keyword parser first, the model for anything it does not understand.
 */
export const planEdit = async (i: PlanInput): Promise<EditPlanResult> => {
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  // Plain requests the keyword parser understands need no model: instant, and exact (the
  // model tends to add steps nobody asked for). The model handles everything else, such as
  // other languages and free phrasing.
  const keywords = parseEditRequest(i.request)
  if (keywords.length && !editNeedsModel(i.request, keywords))
    return { actions: keywords, ranker: 'keywords', ms: ms() }
  if (i.llm && (await i.llm.available())) {
    const r = await i.llm.complete({
      system: PLAN_SYSTEM,
      prompt: planPrompt(i.request, i.context),
      schema: PLAN_SCHEMA,
      maxTokens: 40 + MAX_EDIT_ACTIONS * 24,
      temperature: 0.1,
      ...(i.signal ? { signal: i.signal } : {}),
    })
    const raw = (r.json as { actions?: unknown } | undefined)?.actions
    const read = normalizeActions(raw)
    // As in chat: the plain literal steps the model dropped are kept, what the request
    // rules out is dropped, and "faster" changes the speed now.
    const actions = fixSpeedReading(
      respectEditNegations(addMissedActions(read, i.request), i.request),
      i.request,
    )
    const info = await i.llm.info?.()
    // "Nothing I can do" from the model is respected (the keyword reading was doubtful);
    // the keywords stay the fallback only for a broken answer.
    if (actions.length || Array.isArray(raw))
      return {
        actions,
        ranker: 'llm',
        tokensPerSecond: r.tokensPerSecond,
        ...(info ? { model: info.model } : {}),
        ms: ms(),
      }
  }
  return { actions: respectEditNegations(keywords, i.request), ranker: 'keywords', ms: ms() }
}
