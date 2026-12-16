/**
 * Editing-assistant jobs (resource class `ai`, so they queue with the other LLM work):
 *
 * | kind      | payload                                            | result          |
 * | --------- | -------------------------------------------------- | --------------- |
 * | assistant | { request, reel, history?, filters?, effects? … }  | DirectorPlan    |
 * | translate | { phrases[], language, from? }                     | TranslateResult |
 * | shorts    | { assetId, target, count, start?, end?, useLlm? }  | ShortsResult    |
 *
 * `shorts` works without the model (heuristic ranking); the others need it (without one the
 * chat reads plain requests by keywords in the browser).
 */
import { LANGUAGES } from '@reelforge/core'
import { z } from 'zod'
import type { JobDefinition } from '../../contracts.ts'
import type { LlmResolver } from '../llm/jobs.ts'
import { LlmUnavailableError, waitForModel } from '../llm/types.ts'
import { assetVisualStats } from '../llm/visual.ts'
import { parsePayload } from '../payloads.ts'
import { direct } from './director.ts'
import { computeShorts } from './shorts.ts'
import { translatePhrases } from './translate.ts'

const AssetId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid assetId')
const Us = z.number().int().nonnegative()
const Language = z.string().refine((l) => l in LANGUAGES, 'unsupported language')

const Names = z.array(z.string().max(60)).max(60).optional()
/** The chat: the request, the reel in words (core `describeReel`) and the earlier turns. */
export const DirectPayloadSchema = z.object({
  mode: z.literal('direct'),
  request: z.string().trim().min(1).max(2000),
  reel: z.string().max(9000),
  history: z
    .array(z.object({ you: z.string().max(2000), did: z.string().max(2000) }))
    .max(8)
    .optional(),
  filters: Names,
  effects: Names,
  captionStyles: Names,
})

/**
 * Longest wait for the model to load, then to write its plan. Seconds on a free computer; with
 * the graphics card taken by another program a long request takes over a minute, and a late
 * edit beats none (the chat has a Stop button).
 */
const LOAD_MS = 45_000
const PLAN_MS = 150_000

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
      const { mode: _mode, ...d } = parsePayload(DirectPayloadSchema, ctx.payload)
      const llm = llmOf(ctx)
      if (!(await llm.available())) throw new LlmUnavailableError()
      ctx.progress(0.1, 'Looking at your reel')
      await waitForModel(llm, LOAD_MS, ctx.signal)
      ctx.progress(0.3, 'Planning the edit')
      const deadline = AbortSignal.timeout(PLAN_MS)
      const plan = await direct(
        llm,
        d as Parameters<typeof direct>[1],
        AbortSignal.any([ctx.signal, deadline]),
      ).catch((err: unknown) => {
        if (deadline.aborted && !ctx.signal.aborted)
          throw new Error('The computer is busy, so the answer took too long. Nothing was changed.')
        throw err
      })
      ctx.progress(1, `${plan.steps.length} steps`)
      return plan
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
