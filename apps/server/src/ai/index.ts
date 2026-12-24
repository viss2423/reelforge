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
import type { JobDefinition } from '../contracts.ts'
import { beatsJob } from './beats/index.ts'
import { denoiseJob } from './denoise/index.ts'
import { filmJob } from './film/index.ts'
import { matteJob } from './matte/index.ts'
import { reframeJob } from './reframe/index.ts'
import { scenesJob } from './scenes.ts'
import { silenceJob } from './silence.ts'
import { createAssistJobs } from './assist/jobs.ts'
import { exclusiveAi, llmJobs, sharedLlm, withExclusiveGpu } from './llm/index.ts'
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
