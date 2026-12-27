/**
 * AI job definitions, registered by the job queue:
 *
 * | kind       | resource | module               |
 * | ---------- | -------- | -------------------- |
 * | transcribe | ai       | transcribe/index.ts  |
 * | silence    | cpu      | silence.ts           |
 * | beats      | cpu      | beats/index.ts       |
 * | scenes     | cpu      | scenes.ts            |
 * | film       | cpu      | film/index.ts        |
 * | denoise    | cpu      | denoise/index.ts     |
 * | reframe    | ai       | reframe/index.ts     |
 * | matte      | ai       | matte/index.ts       |
 * | highlights | ai       | llm/jobs.ts          |
 * | copywriter | ai       | llm/jobs.ts          |
 * | emphasis   | ai       | llm/jobs.ts          |
 * | assistant  | ai       | assist/jobs.ts       |
 * | translate  | ai       | assist/jobs.ts       |
 * | shorts     | ai       | assist/jobs.ts       |
 *
 * Every handler validates its payload, reports progress, honours `ctx.signal` (child
 * processes are killed, workers terminated) and cleans up its temp files. Benchmarks and
 * backend choices are documented in README.md next to this file.
 */
import type { DataPaths, JobDefinition } from '../contracts.ts'
import { beatsJob } from './beats/index.ts'
import { denoiseJob } from './denoise/index.ts'
import { filmJob } from './film/index.ts'
import { matteJob } from './matte/index.ts'
import { reframeJob } from './reframe/index.ts'
import { scenesJob } from './scenes.ts'
import { silenceJob } from './silence.ts'
import { createAssistJobs } from './assist/jobs.ts'
import { exclusiveAi, llmJobs, sharedLlm, withExclusiveGpu } from './llm/index.ts'
import { cutsAnything, MATTE_MODELS, matteModelPath } from './matte/models.ts'
import { releaseSegmenters, Segmenter } from './matte/segmenter.ts'
import { createTranscribeJob } from './transcribe/index.ts'

/**
 * GPU-heavy work holds the iGPU alone and unloads the LLM first (ai/gpu.ts): matting
 * (DirectML) always, transcription only on its whisper-GPU path. CPU models (Parakeet,
 * reframe's YuNet + D-FINE, beats, scenes) leave a loaded LLM alone, so the next LLM call
 * does not pay a reload.
 */
export const aiJobs: JobDefinition[] = [
  createTranscribeJob({ withGpu: withExclusiveGpu }),
  silenceJob,
  beatsJob,
  scenesJob,
  filmJob,
  denoiseJob,
  reframeJob,
  exclusiveAi(matteJob),
  ...llmJobs,
  ...createAssistJobs((ctx) => sharedLlm(ctx.paths, ctx.log)),
]

const WARM_AGAIN_MS = 30_000
/** Until many photos have been read, the first of which may show nothing to cut out. */
const WARM_FOR_MS = 180_000
let warmed = 0

/**
 * Photos for a reel are on their way: loads what cuts them out while they are sent. The first
 * cut-out after a pause waits for this otherwise, up to half a minute on a busy computer.
 */
export const warmCutOuts = async (paths: DataPaths, signal: AbortSignal): Promise<void> => {
  if (!cutsAnything(paths) || Date.now() - warmed < WARM_AGAIN_MS) return
  warmed = Date.now()
  await withExclusiveGpu({ paths, signal }, async () => {
    const s = await Segmenter.create(MATTE_MODELS.birefnet, matteModelPath(paths, 'birefnet'), {
      idleMs: WARM_FOR_MS,
    })
    try {
      // The first picture is the slow one, whatever it shows.
      await s.run(new Uint8Array(64 * 64 * 3), 64, 64)
    } finally {
      s.close()
    }
  })
}

/** Lets go of it again: it holds gigabytes, and the next photos get it ready anew. */
export const coolCutOuts = (): void => {
  warmed = 0
  releaseSegmenters()
}
