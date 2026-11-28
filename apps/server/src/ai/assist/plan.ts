/**
 * "Ask to edit": the local LLM maps a typed request onto a few editor operations. Output is
 * grammar-constrained to a list of `{ op, number, text }` with `op` an enum of the real
 * operations, then validated by core's `normalizeActions`; the editor shows the plan and
 * applies it as one undo step. Without a model, core's keyword parser answers instead.
 */
import {
  EDIT_OPS,
  LANGUAGES,
  MAX_EDIT_ACTIONS,
  normalizeActions,
  parseEditRequest,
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
  '- speed: playback speed; number = factor such as 1.25 or 0.75.',
  `Return 1 to ${MAX_EDIT_ACTIONS} operations in the order they should run. If nothing fits, return none.`,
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
          op: { type: 'string', enum: [...EDIT_OPS] },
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
 * Plans the edit with the model when available. If the model returns nothing usable, the
 * keyword parser gets a chance too, so a plain "add captions" never comes back empty.
 */
export const planEdit = async (i: PlanInput): Promise<EditPlanResult> => {
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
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
    const actions = normalizeActions(raw)
    const info = await i.llm.info?.()
    if (actions.length)
      return {
        actions,
        ranker: 'llm',
        tokensPerSecond: r.tokensPerSecond,
        ...(info ? { model: info.model } : {}),
        ms: ms(),
      }
  }
  return { actions: parseEditRequest(i.request), ranker: 'keywords', ms: ms() }
}
