/**
 * `transcribe` job: word-level speech recognition.
 *
 * Backends (chosen automatically, overridable with `payload.backend`):
 * - `parakeet` (default when installed and the language is one of its 25 European
 *   languages or 'auto'): NVIDIA Parakeet-TDT-0.6B-v3 on the CPU (parakeet.ts) — text,
 *   punctuation and word timings in one pass, and the iGPU stays free for the LLM. With
 *   language 'auto', a transcript that does not look like a supported language (low
 *   confidence, no known function words) is redone with whisper below.
 * - `hybrid` (default when FFmpeg has the `whisper` filter): the large model runs through
 *   FFmpeg's GPU-offloaded whisper for the TEXT while, concurrently, a small model runs in
 *   whisper-cli on the CPU with DTW for word TIMING; the two are aligned word-by-word.
 *   On a Ryzen 7 8840U / Radeon 780M this is ~10× faster than large-v3-turbo on the CPU
 *   (see README.md in this directory for the benchmark).
 * - `cli`: one whisper-cli run of the requested model with DTW timing (also used when the
 *   requested model is the small timing model itself).
 *
 * Both paths decode the media once into a 16 kHz WAV while measuring 10 ms levels, which
 * refine word boundaries acoustically and filter hallucinations in silence.
 */
import os from 'node:os'
import path from 'node:path'
import type { Word } from '@reelforge/core'
import type { JobContext, JobDefinition } from '../../contracts.ts'
import { cacheOnAsset, resolveAsset, streamPcm, withTempDir } from '../media.ts'
import { parsePayload, TranscribePayloadSchema, type TranscribeOptions } from '../payloads.ts'
import { LevelMeter } from '../silence.ts'
import { alignToTimedWords } from './align.ts'
import {
  alignmentModel,
  hasWhisperFilter,
  listModels,
  physicalCores,
  resolveModel,
  runFfmpegWhisper,
  runWhisperCli,
  whisperCliPath,
  type ModelInfo,
} from './engines.ts'
import { judgeParakeet } from './lang.ts'
import { findParakeet, PARAKEET_ID, PARAKEET_LANGUAGES, transcribeParakeet } from './parakeet.ts'
import { refineWithLevels } from './refine.ts'
import type { RawWord } from './whisper-json.ts'
import { markEmphasis, markFillers, sanitizeTimings } from './words.ts'

const SAMPLE_RATE = 16_000
/** Share of the progress bar spent decoding audio. */
const DECODE_SHARE = 0.08
/** Conservative GPU realtime factor used to animate progress while FFmpeg reports none. */
const FILTER_RTF_ESTIMATE = 0.3

export interface TranscribeResult {
  language: string
  backend: 'hybrid' | 'cli' | 'parakeet'
  model: string
  /** Model that timed the words (differs from `model` in hybrid mode). */
  timingModel: string
  words: Word[]
  /** Recognition wall time / audio duration (lower is faster). */
  realtimeFactor: number
  /** Parakeet ran first but its transcript was not trusted (language 'auto'). */
  fallback?: 'unsupported-language'
}

export interface TranscribeDeps {
  /**
   * Runs GPU-heavy recognition (whisper on the GPU) holding the iGPU alone; production
   * passes `withExclusiveGpu` (unloads the LLM first). CPU engines never call it.
   */
  withGpu?: <T>(ctx: JobContext, fn: () => Promise<T>) => Promise<T>
}

/** Whether Parakeet should handle this request (installed + language + options). */
export const wantsParakeet = (
  opts: Pick<TranscribeOptions, 'backend' | 'model' | 'language'>,
  installed: boolean,
): boolean => {
  if (opts.backend === 'parakeet') return true
  if (!installed || opts.model || (opts.backend && opts.backend !== 'auto')) return false
  const lang = opts.language ?? 'auto'
  return lang === 'auto' || PARAKEET_LANGUAGES.has(lang)
}

interface Plan {
  backend: 'hybrid' | 'cli'
  main: ModelInfo
  timing: ModelInfo
  cli: string
}

const HYBRID_NEEDS =
  'hybrid transcription needs FFmpeg with the whisper filter and a small timing model (base/tiny) different from the main model'

/** Why the hybrid backend can't run with `main` (undefined = it can). */
const hybridBlocker = async (
  ffmpeg: string,
  main: ModelInfo,
  timing: ModelInfo | undefined,
): Promise<string | undefined> => {
  if (timing === undefined) return `${HYBRID_NEEDS} (no timing model installed)`
  if (timing.id === main.id) return `${HYBRID_NEEDS} (the timing model is the main model)`
  if (!(await hasWhisperFilter(ffmpeg)))
    return `${HYBRID_NEEDS} (this FFmpeg has no whisper filter)`
  return undefined
}

/**
 * Why `backend: 'hybrid'` would fail for `model` with this FFmpeg and models directory
 * (undefined = it would run). The same check the job makes, for callers that want to know
 * up front (tests skip on it).
 */
export const hybridUnavailable = async (
  ffmpeg: string,
  modelsDir: string,
  model?: string,
): Promise<string | undefined> => {
  const models = await listModels(modelsDir)
  let main: ModelInfo
  try {
    main = resolveModel(models, model)
  } catch (err) {
    return (err as Error).message
  }
  return hybridBlocker(ffmpeg, main, alignmentModel(models))
}

const plan = async (ctx: JobContext, opts: TranscribeOptions): Promise<Plan> => {
  const models = await listModels(ctx.paths.models)
  const main = resolveModel(models, opts.model)
  const cli = whisperCliPath(ctx.tools.whisper, ctx.paths.bin)
  if (!cli) throw new Error('whisper.cpp is not installed — run `pnpm bootstrap`')
  const timing = alignmentModel(models)
  const want = opts.backend ?? 'auto'
  const blocker = await hybridBlocker(ctx.tools.ffmpeg, main, timing)
  const hybridOk = blocker === undefined
  if (want === 'hybrid' && blocker !== undefined) throw new Error(blocker)
  if (hybridOk && want !== 'cli' && timing) return { backend: 'hybrid', main, timing, cli }
  return { backend: 'cli', main, timing: main, cli }
}

const toWord = (w: RawWord): Word => ({
  text: w.text,
  start: w.start,
  end: w.end,
  confidence: Math.round(Math.min(1, Math.max(0, w.confidence)) * 1000) / 1000,
  filler: false,
  emphasis: false,
})

export const createTranscribeJob = (deps: TranscribeDeps = {}): JobDefinition => ({
  kind: 'transcribe',
  resource: 'ai',
  defaultPriority: 40,
  handler: async (ctx): Promise<TranscribeResult> => {
    const opts = parsePayload(TranscribePayloadSchema, ctx.payload)
    const { asset, file } = resolveAsset(ctx, opts.assetId)
    if (asset.kind === 'image') throw new Error('images have no audio to transcribe')
    const pk = findParakeet(ctx.paths.models)
    if (opts.backend === 'parakeet' && !pk)
      throw new Error('the Parakeet speech model is not installed — run `pnpm bootstrap`')
    const usePk = pk !== undefined && wantsParakeet(opts, true)
    // whisper is planned up front unless Parakeet runs (then only if it must fall back).
    let p = usePk ? undefined : await plan(ctx, opts)
    const language = opts.language ?? 'auto'
    const total = asset.duration ?? 0
    const withGpu = deps.withGpu ?? (<T>(_c: JobContext, fn: () => Promise<T>) => fn())

    return withTempDir(ctx.paths, 'transcribe', async (dir) => {
      // 1. One decode → 16 kHz s16 WAV for whisper + float levels for boundary refinement.
      const wav = path.join(dir, 'audio.wav')
      const meter = new LevelMeter(SAMPLE_RATE)
      const chunks: Float32Array[] = []
      ctx.progress(0, 'Extracting audio')
      const samples = await streamPcm({
        ffmpeg: ctx.tools.ffmpeg,
        file,
        sampleRate: SAMPLE_RATE,
        signal: ctx.signal,
        extraOutputs: [
          '-map',
          '0:a:0',
          '-vn',
          '-ac',
          '1',
          '-ar',
          String(SAMPLE_RATE),
          '-c:a',
          'pcm_s16le',
          wav,
        ],
        onSamples: (s) => {
          meter.push(s)
          if (usePk) chunks.push(s.slice())
        },
        onTime: (t) => {
          if (total > 0)
            ctx.progress((DECODE_SHARE * Math.min(t, total)) / total, 'Extracting audio')
        },
      })
      const durationUs = Math.round((samples * 1_000_000) / SAMPLE_RATE)
      if (durationUs === 0) throw new Error('the audio track is empty')
      const levels = meter.finish()

      // 2. Recognition.
      const threads = physicalCores(ctx.tools.cpuThreads || os.availableParallelism())
      let started = performance.now()
      let fallback: TranscribeResult['fallback']
      if (usePk && pk) {
        const pcm = new Float32Array(chunks.reduce((n, c) => n + c.length, 0))
        let at = 0
        for (const c of chunks) {
          pcm.set(c, at)
          at += c.length
        }
        chunks.length = 0
        const label = 'Transcribing (Parakeet)'
        ctx.progress(DECODE_SHARE, label)
        const pkWords = await transcribeParakeet({
          model: pk,
          samples: pcm,
          signal: ctx.signal,
          threads,
          onProgress: (f) => ctx.progress(DECODE_SHARE + (0.97 - DECODE_SHARE) * f, label),
        })
        const q = judgeParakeet(pkWords, durationUs)
        if (language !== 'auto' || q.trusted || opts.backend === 'parakeet') {
          const elapsed = performance.now() - started
          const lang = language !== 'auto' ? language : (q.language ?? 'auto')
          return finish(ctx, opts, asset.id, pkWords, levels, durationUs, lang, {
            backend: 'parakeet',
            model: PARAKEET_ID,
            timingModel: PARAKEET_ID,
            elapsed,
          })
        }
        ctx.log.info(
          { assetId: asset.id, meanConfidence: q.meanConfidence },
          'Parakeet transcript not trusted (unsupported language?); using whisper',
        )
        fallback = 'unsupported-language'
        p = await plan(ctx, opts)
        started = performance.now()
      }
      if (!p) throw new Error('no speech recognition engine available')
      const wp = p
      const label =
        wp.backend === 'hybrid'
          ? `Transcribing (${wp.main.id}, GPU)`
          : `Transcribing (${wp.main.id})`
      const recognise = async (): Promise<{ raw: RawWord[]; detected: string | undefined }> => {
        const begun = performance.now()
        let cliP = 0
        const report = (): void => {
          const est =
            wp.backend === 'hybrid'
              ? Math.min(
                  0.95,
                  (performance.now() - begun) / ((durationUs / 1000) * FILTER_RTF_ESTIMATE),
                )
              : cliP
          const f = wp.backend === 'hybrid' ? 0.5 * est + 0.5 * cliP : cliP
          ctx.progress(DECODE_SHARE + (0.97 - DECODE_SHARE) * f, label)
        }
        const ticker = wp.backend === 'hybrid' ? setInterval(report, 500) : undefined
        // If one engine fails, stop the other one instead of letting it run to completion.
        const inner = new AbortController()
        const onOuterAbort = (): void => inner.abort()
        ctx.signal.addEventListener('abort', onOuterAbort, { once: true })
        try {
          const timed = runWhisperCli({
            exe: wp.cli,
            model: wp.timing,
            wav,
            outBase: path.join(dir, 'timing'),
            language,
            threads,
            dtw: true,
            greedy: wp.backend === 'hybrid',
            signal: inner.signal,
            onProgress: (f) => {
              cliP = f
              if (wp.backend === 'cli') report()
            },
          })
          if (wp.backend === 'hybrid') {
            const text = runFfmpegWhisper({
              ffmpeg: ctx.tools.ffmpeg,
              model: wp.main,
              wav,
              dir,
              language,
              durationUs,
              signal: inner.signal,
            })
            const [t, segments] = await Promise.all([timed, text]).catch((err: unknown) => {
              inner.abort()
              throw err
            })
            return { raw: alignToTimedWords(segments, t.words), detected: t.language }
          }
          const t = await timed
          return { raw: t.words, detected: t.language }
        } finally {
          if (ticker) clearInterval(ticker)
          ctx.signal.removeEventListener('abort', onOuterAbort)
        }
      }
      // whisper on the GPU (FFmpeg filter) needs the iGPU alone; the CLI path is CPU-only.
      const { raw, detected } =
        wp.backend === 'hybrid'
          ? await withGpu(ctx, () => {
              started = performance.now()
              return recognise()
            })
          : await recognise()
      const elapsed = performance.now() - started
      const lang = language !== 'auto' ? language : (detected ?? 'auto')
      return finish(ctx, opts, asset.id, raw, levels, durationUs, lang, {
        backend: wp.backend,
        model: wp.main.id,
        timingModel: wp.timing.id,
        elapsed,
        ...(fallback ? { fallback } : {}),
      })
    })
  },
})

/** The job without GPU arbitration (tests); production wires `withExclusiveGpu`. */
export const transcribeJob: JobDefinition = createTranscribeJob()

/** Post-processing shared by every engine: acoustic refinement, fillers, emphasis, cache. */
const finish = (
  ctx: JobContext,
  opts: TranscribeOptions,
  assetId: string,
  raw: RawWord[],
  levels: Float32Array,
  durationUs: number,
  lang: string,
  meta: Pick<TranscribeResult, 'backend' | 'model' | 'timingModel' | 'fallback'> & {
    elapsed: number
  },
): TranscribeResult => {
  // Parakeet's starts are acoustic (token emission frame); whisper's DTW starts are only the
  // previous word's end (refine.ts).
  const refined = refineWithLevels(
    raw.filter((w) => w.start < durationUs),
    levels,
    meta.backend === 'parakeet' ? { onset: 'leading-silence' } : {},
  )
  const words = sanitizeTimings(refined.map(toWord), durationUs)
  markFillers(words, { language: lang, ...(opts.fillers ? { extra: opts.fillers } : {}) })
  markEmphasis(words)
  cacheOnAsset(ctx, assetId, { transcript: words })
  ctx.progress(1, `${words.length} words · ${lang}`)
  const rtf = meta.elapsed / (durationUs / 1000)
  ctx.log.info(
    { assetId, backend: meta.backend, model: meta.model, rtf, fallback: meta.fallback },
    'transcribed',
  )
  return {
    language: lang,
    backend: meta.backend,
    model: meta.model,
    timingModel: meta.timingModel,
    words,
    realtimeFactor: Math.round(rtf * 1000) / 1000,
    ...(meta.fallback ? { fallback: meta.fallback } : {}),
  }
}
