/**
 * Editing-assistant jobs (resource class `ai`, so they queue with the other LLM work):
 *
 * | kind      | payload                                            | result          |
 * | --------- | -------------------------------------------------- | --------------- |
 * | assistant | { request, context: { duration, hasCaptions, … } } | EditPlanResult  |
 * | assistant | { request, mode: 'chat', context }                 | ChatPlanResult  |
 * | translate | { phrases[], language, from? }                     | TranslateResult |
 * | shorts    | { assetId, target, count, start?, end?, useLlm? }  | ShortsResult    |
 *
 * `assistant` and `shorts` work without the model (keyword parser / heuristic ranking);
 * `translate` needs it.
 */
import { LANGUAGES } from '@reelforge/core'
import { z } from 'zod'
import type { JobDefinition } from '../../contracts.ts'
import type { LlmResolver } from '../llm/jobs.ts'
import { LlmUnavailableError, waitForModel } from '../llm/types.ts'
import { assetVisualStats } from '../llm/visual.ts'
import { parsePayload } from '../payloads.ts'
import { planChat } from './chat.ts'
import { planEdit } from './plan.ts'
import { computeShorts } from './shorts.ts'
import { translatePhrases } from './translate.ts'

const AssetId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid assetId')
const Us = z.number().int().nonnegative()
const Language = z.string().refine((l) => l in LANGUAGES, 'unsupported language')

export const AssistantPayloadSchema = z.object({
  request: z.string().trim().min(1).max(300),
  context: z
    .object({
      duration: Us.default(0),
      hasCaptions: z.boolean().default(false),
      hasMusic: z.boolean().default(false),
      language: z.string().max(10).optional(),
      clips: z.number().int().nonnegative().max(5000).default(0),
      previous: z.string().max(300).optional(),
      /** Chat: the words of the texts on the reel (edit the existing one, not add another). */
      texts: z.array(z.string().max(200)).max(20).optional(),
      /** Chat: main-track position (1 = first) of the clip selected in the timeline. */
      selected: z.number().int().min(1).max(5000).optional(),
    })
    .default({ duration: 0, hasCaptions: false, hasMusic: false, clips: 0 }),
  useLlm: z.boolean().optional(),
  /** `chat`: reel-chat intents (looks, clip asks, follow-ups) instead of edit operations. */
  mode: z.enum(['edit', 'chat']).default('edit'),
})

export const TranslatePayloadSchema = z.object({
  phrases: z.array(z.string().max(400)).min(1).max(2000),
  language: Language,
  from: z.string().max(10).optional(),
})

export const ShortsPayloadSchema = z.object({
  assetId: AssetId,
  /** Target length of each short (µs), 10 s … 3 min. */
  target: Us.min(10_000_000).max(180_000_000),
  count: z.number().int().min(1).max(5).default(4),
  start: Us.optional(),
  end: Us.optional(),
  useLlm: z.boolean().optional(),
})

export const createAssistJobs = (llmOf: LlmResolver): JobDefinition[] => [
  {
    kind: 'assistant',
    resource: 'ai',
    // Interactive: the creator is waiting on the answer.
    defaultPriority: 20,
    handler: async (ctx) => {
      const o = parsePayload(AssistantPayloadSchema, ctx.payload)
      ctx.progress(0.1, 'Reading your request')
      const llm = o.useLlm === false ? undefined : llmOf(ctx)
      if (o.mode === 'chat') {
        if (llm && (await llm.available())) await waitForModel(llm, 8_000, ctx.signal)
        const deadline = AbortSignal.timeout(9_000)
        const chat = await planChat({
          request: o.request,
          context: {
            duration: o.context.duration,
            clips: o.context.clips,
            hasCaptions: o.context.hasCaptions,
            hasMusic: o.context.hasMusic,
            ...(o.context.previous ? { previous: o.context.previous } : {}),
            ...(o.context.texts?.length ? { texts: o.context.texts } : {}),
            ...(o.context.selected ? { selected: o.context.selected } : {}),
          },
          ...(llm ? { llm } : {}),
          signal: AbortSignal.any([ctx.signal, deadline]),
        }).catch((err: unknown) => {
          if (deadline.aborted && !ctx.signal.aborted)
            throw new Error(
              'The editing assistant is taking too long: the computer is busy. Nothing was changed. Try again in a moment.',
            )
          throw err
        })
        ctx.progress(1, `${chat.intents.length} changes`)
        return chat
      }
      const result = await planEdit({
        request: o.request,
        context: {
          duration: o.context.duration,
          hasCaptions: o.context.hasCaptions,
          hasMusic: o.context.hasMusic,
          ...(o.context.language ? { language: o.context.language } : {}),
        },
        ...(llm ? { llm } : {}),
        signal: ctx.signal,
      })
      ctx.progress(1, `${result.actions.length} steps`)
      return result
    },
  },
  {
    kind: 'translate',
    resource: 'ai',
    defaultPriority: 30,
    handler: async (ctx) => {
      const o = parsePayload(TranslatePayloadSchema, ctx.payload)
      const llm = llmOf(ctx)
      if (!(await llm.available())) throw new LlmUnavailableError()
      ctx.progress(0.02, `Translating to ${LANGUAGES[o.language]}`)
      const result = await translatePhrases({
        llm,
        phrases: o.phrases,
        to: o.language,
        ...(o.from && o.from !== 'auto' ? { from: o.from } : {}),
        signal: ctx.signal,
        onProgress: (p) => ctx.progress(0.02 + 0.96 * p, `Translating to ${LANGUAGES[o.language]}`),
      })
      ctx.progress(1, `${result.lines.length} lines`)
      return result
    },
  },
  {
    kind: 'shorts',
    resource: 'ai',
    defaultPriority: 35,
    handler: async (ctx) => {
      const o = parsePayload(ShortsPayloadSchema, ctx.payload)
      const asset = ctx.store.getAsset(o.assetId)
      if (!asset) throw new Error(`asset ${o.assetId} not found`)
      if (asset.kind !== 'video') throw new Error('Pick a video to cut shorts from')
      ctx.progress(0.05, 'Reading the footage')
      const visual = await assetVisualStats(ctx.tools.ffmpeg, ctx.paths, asset, ctx.signal).catch(
        () => undefined,
      )
      const dur = asset.duration ?? 0
      const start = Math.min(o.start ?? 0, dur)
      const end = Math.max(start, Math.min(o.end ?? dur, dur))
      const llm = o.useLlm === false ? undefined : llmOf(ctx)
      ctx.progress(0.2, 'Finding the best clips')
      const result = await computeShorts({
        source: {
          assetId: asset.id,
          kind: 'video',
          start,
          end,
          ...(asset.transcript ? { words: asset.transcript } : {}),
          ...(asset.scenes ? { scenes: asset.scenes } : {}),
          ...(visual ? { visual } : {}),
        },
        target: o.target,
        count: o.count,
        ...(llm ? { llm } : {}),
        signal: ctx.signal,
      })
      ctx.progress(1, `${result.shorts.length} shorts`)
      return result
    },
  },
]
