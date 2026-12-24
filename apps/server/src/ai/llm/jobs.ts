/**
 * LLM-backed jobs (resource class `ai`, so they never run alongside whisper or the face
 * tracker, and the LLM is unloaded before those start — see `exclusiveAi` in index.ts).
 *
 * | kind       | payload                                        | result            |
 * | ---------- | ---------------------------------------------- | ----------------- |
 * | highlights | { sources[], target, vibe?, topic? }           | HighlightsResult  |
 * | copywriter | { assetIds[], language?, vibe?, topic? }       | CopyResult        |
 * | copywriter | { assetIds[], pictures, language? }            | PictureWords      |
 * | emphasis   | { words[], language?, chapters? }              | EmphasisResult    |
 *
 * `highlights` works without the LLM (heuristic ranker); the other two need it.
 */
import { setTimeout as delay } from 'node:timers/promises'
import { PICTURE_OCCASIONS, type Asset } from '@reelforge/core'
import { z } from 'zod'
import type { JobContext, JobDefinition } from '../../contracts.ts'
import { parsePayload } from '../payloads.ts'
import { writeCopy } from './copywriter.ts'
import { writePictureWords } from './pictureCopy.ts'
import { computeEmphasis } from './emphasis.ts'
import { computeHighlights } from './highlights.ts'
import { isSpeechSource, type SourceInput } from './segments.ts'
import { LlmUnavailableError, type LlmPort } from './types.ts'
import { subjectLocator } from './momentFocus.ts'
import { sceneSamples } from './sceneSamples.ts'
import { assetVisualStats } from './visual.ts'

const AssetId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid assetId')
const Us = z.number().int().nonnegative()
const Language = z
  .string()
  .regex(/^(auto|[a-z]{2,3})$/)
  .optional()
const ShortText = z.string().trim().max(80).optional()

export const HighlightsPayloadSchema = z.object({
  sources: z
    .array(z.object({ assetId: AssetId, start: Us.optional(), end: Us.optional() }))
    .min(1)
    .max(60),
  /** Target reel length (µs), 5 s … 3 min. */
  target: Us.min(1_000_000).max(180_000_000),
  vibe: ShortText,
  topic: ShortText,
  /** false → heuristic ranking even when the LLM is installed. */
  useLlm: z.boolean().optional(),
})

export const CopywriterPayloadSchema = z.object({
  assetIds: z.array(AssetId).max(60).default([]),
  language: Language,
  vibe: ShortText,
  topic: ShortText,
  /** A few words for a reel of these pictures, from what the host saw in them. */
  pictures: z.object({ occasion: z.enum(PICTURE_OCCASIONS).optional() }).optional(),
})

export const EmphasisPayloadSchema = z.object({
  words: z.array(z.string().max(60)).min(1).max(6000),
  language: Language,
  chapters: z.boolean().optional(),
})

/** Resolves the LLM for a job (the shared, lazily started instance in production). */
export type LlmResolver = (ctx: JobContext) => LlmPort

const requireLlm = async (llm: LlmPort): Promise<LlmPort> => {
  if (!(await llm.available())) throw new LlmUnavailableError()
  return llm
}

/** Fill only the visuals the ranker needs. Speech scoring and prompts use the
 * transcript alone. Decide per cut, since a talking clip can also contain B-roll. */
export async function addSourceVisuals(
  ctx: JobContext,
  sources: SourceInput[],
  assets: ReadonlyMap<string, Asset>,
): Promise<void> {
  const pending = new Map<string, SourceInput[]>()
  for (const source of sources) {
    if (source.kind === 'video' && isSpeechSource(source)) continue
    const group = pending.get(source.assetId)
    if (group) group.push(source)
    else pending.set(source.assetId, [source])
  }
  // Share one iterator so two workers can never claim the same asset. The original
  // source array stays in timeline order regardless of decoding order.
  const queue = pending.entries()
  const worker = async () => {
    for (const [id, group] of queue) {
      if (ctx.signal.aborted) return
      const stats = await assetVisualStats(
        ctx.tools.ffmpeg,
        ctx.paths,
        assets.get(id)!,
        ctx.signal,
      ).catch(() => undefined)
      if (stats) for (const source of group) source.visual = stats
    }
  }
  await Promise.all(
    ctx.tools.cpuThreads >= 4 && pending.size > 1 ? [worker(), worker()] : [worker()],
  )
  ctx.signal.throwIfAborted()
}

/** Builds the per-source inputs from cached analysis on the assets. */
const loadSources = async (
  ctx: JobContext,
  sources: z.infer<typeof HighlightsPayloadSchema>['sources'],
): Promise<SourceInput[]> => {
  const assets = new Map<string, Asset>()
  const out: SourceInput[] = []
  for (const s of sources) {
    const asset = assets.get(s.assetId) ?? ctx.store.getAsset(s.assetId)
    if (!asset) throw new Error(`asset ${s.assetId} not found`)
    if (asset.kind === 'audio') continue
    assets.set(asset.id, asset)
    const dur = asset.duration ?? 0
    const start = Math.min(s.start ?? 0, dur)
    const end = Math.min(s.end ?? dur, dur || Number.MAX_SAFE_INTEGER)
    out.push({
      assetId: asset.id,
      kind: asset.kind === 'image' ? 'image' : 'video',
      start,
      end: Math.max(start, end),
      ...(asset.transcript ? { words: asset.transcript } : {}),
      ...(asset.scenes ? { scenes: asset.scenes } : {}),
      ...(asset.blackRanges?.length ? { blackRanges: asset.blackRanges } : {}),
    })
  }
  if (!out.length) throw new Error('Add video clips or photos to cut a reel from')
  // A quick scene scan can beat the filmstrip on a new upload. Share one
  // short wait across all sources. Never block speech or wait on failed jobs.
  const pending = out.filter(
    (s) => s.kind === 'video' && s.end - s.start >= 4_500_000 && !isSpeechSource(s),
  )
  if (!out.some(isSpeechSource)) {
    for (
      let retry = 0;
      retry < 32 && pending.some((s) => ctx.store.getAsset(s.assetId)?.thumbnails === 'pending');
      retry++
    ) {
      // oxlint-disable-next-line no-await-in-loop
      await delay(100, undefined, { signal: ctx.signal })
    }
  }
  await addSourceVisuals(ctx, out, assets)
  return out
}

/**
 * `smallOf` resolves the model for index-style tasks (emphasis); it defaults to `llmOf`.
 */
export const createLlmJobs = (
  llmOf: LlmResolver,
  smallOf: LlmResolver = llmOf,
): JobDefinition[] => [
  {
    kind: 'highlights',
    resource: 'ai',
    defaultPriority: 35,
    handler: async (ctx) => {
      const o = parsePayload(HighlightsPayloadSchema, ctx.payload)
      ctx.progress(0.02, 'Reading the footage')
      const sources = await loadSources(ctx, o.sources)
      // Only resolve the language model when the prompt has a creator brief
      // or actual speech inside a selected cut. Match buildSegments so sparse
      // lyrics and off-cut words stay with the visual ranker.
      const needsLanguageModel =
        o.useLlm !== false &&
        (!!o.topic || sources.some((s) => s.kind === 'video' && isSpeechSource(s)))
      const llm = needsLanguageModel ? llmOf(ctx) : undefined
      const smart = llm ? await llm.available() : false
      ctx.progress(0.1, smart ? 'Finding the best moments (AI)' : 'Finding the best moments')
      const result = await computeHighlights({
        sources,
        sample: async (assetId, targets) => {
          const asset = ctx.store.getAsset(assetId)
          if (!asset) return []
          return sceneSamples(ctx.tools.ffmpeg, ctx.paths, asset, targets, ctx.signal).catch(
            () => [],
          )
        },
        ...subjectLocator(
          ctx,
          sources.map((s) => s.assetId),
        ),
        target: o.target,
        ...(o.vibe ? { vibe: o.vibe } : {}),
        ...(o.topic ? { topic: o.topic } : {}),
        ...(smart && llm ? { llm } : {}),
        signal: ctx.signal,
      })
      ctx.progress(1, `${result.variants[0]?.moments.length ?? 0} moments`)
      return result
    },
  },
  {
    kind: 'copywriter',
    resource: 'ai',
    defaultPriority: 35,
    handler: async (ctx) => {
      const o = parsePayload(CopywriterPayloadSchema, ctx.payload)
      const llm = await requireLlm(llmOf(ctx))
      const assets = o.assetIds.map((id) => ctx.store.getAsset(id)).filter((a) => a !== undefined)
      if (o.pictures) {
        ctx.progress(0.1, 'Writing')
        const words = await writePictureWords({
          llm,
          pictures: assets.filter((a) => a.read?.seen),
          ...(o.pictures.occasion ? { occasion: o.pictures.occasion } : {}),
          ...(o.language && o.language !== 'auto' ? { language: o.language } : {}),
          signal: ctx.signal,
        })
        ctx.progress(1, 'Words ready')
        return words
      }
      const transcript = assets
        .map((a) => (a.transcript ?? []).map((w) => w.text.trim()).join(' '))
        .filter(Boolean)
        .join('\n')
      ctx.progress(0.1, 'Writing hooks and caption')
      const result = await writeCopy({
        llm,
        ...(transcript ? { transcript } : {}),
        ...(o.language && o.language !== 'auto' ? { language: o.language } : {}),
        ...(o.vibe ? { vibe: o.vibe } : {}),
        ...(o.topic ? { topic: o.topic } : {}),
        // "IMG_2041" and "20251206_1012" say nothing: the model would write about the name.
        names: assets
          .map((a) => a.name.replace(/\.[^.]+$/, ''))
          .filter((n) =>
            /\p{L}{3,}/u.test(
              n.replace(
                /^(img|dsc|pxl|vid|mov|dji|gopr|screenshot|whatsapp image|photo|image)\b|^(img|dsc|pxl|vid)_/iu,
                '',
              ),
            ),
          ),
        shows: assets.flatMap((a) =>
          a.kind === 'image' && a.subject?.labels?.length ? [a.subject.labels.join(', ')] : [],
        ),
        signal: ctx.signal,
      })
      ctx.progress(1, 'Copy ready')
      return result
    },
  },
  {
    kind: 'emphasis',
    resource: 'ai',
    defaultPriority: 35,
    handler: async (ctx) => {
      const o = parsePayload(EmphasisPayloadSchema, ctx.payload)
      const llm = await requireLlm(smallOf(ctx))
      ctx.progress(0.05, 'Choosing key words')
      const result = await computeEmphasis({
        llm,
        words: o.words,
        ...(o.language && o.language !== 'auto' ? { language: o.language } : {}),
        ...(o.chapters !== undefined ? { chapters: o.chapters } : {}),
        signal: ctx.signal,
        onProgress: (p) => ctx.progress(0.05 + 0.93 * p, 'Choosing key words'),
      })
      ctx.progress(1, `${result.marks.length} key words`)
      return result
    },
  },
]
