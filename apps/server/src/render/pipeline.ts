/**
 * The render pipeline shared by exports and previews:
 *
 *   project → assets (+ colour info) → pack lookups → baked LUT mixes → ASS (text/captions)
 *   → [loudness analysis pass] → compileRender → ffmpeg (GPU encoder, CPU fallback)
 *   → atomic rename → poster
 *
 * All intermediate files live in a per-job work directory under `paths.tmp` that is removed
 * when the job ends, whatever the outcome.
 */
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import {
  buildAss,
  musicCredits,
  hasBehindText,
  compileLoudnessAnalysis,
  compileRender,
  exportSize,
  reelLength,
  isLinearLoudness,
  renderPieces,
  type AssContext,
  type CompileContext,
  type ExportSettings,
  type LoudnessPass,
  type Project,
  type RenderPlan,
} from '@reelforge/core'
import type { JobContext } from '../contracts.ts'
import { readyMatte } from '../ai/matte/index.ts'
import { readyCleanVoice } from '../ai/denoise/index.ts'
import {
  activeHwDecode,
  applyHwaccelOverride,
  disableHwDecode,
  isHwDecodeFailure,
} from '../media/hwdecode.ts'
import { flatFontsDir } from '../packs/fonts.ts'
import { activeLocalDir, localPacksRoot } from '../packs/local.ts'
import { collectAssets } from './assets.ts'
import { cpuEncoder, pickEncoder, type EncoderPick } from './encoders.ts'
import { isWarpFailure, stopWarps, warpDevice } from './gpuWarp.ts'
import {
  DiskFullError,
  FfmpegAbortError,
  isDiskFull,
  FfmpegError,
  parseEbur128,
  parseLoudnorm,
  FfmpegStalledError,
  runFfmpeg,
  type RunFfmpegOptions,
  type RunFfmpegResult,
  type FfmpegProgress,
} from './ffmpeg.ts'
import { bakeLutMix, quantizeIntensity } from './lut.ts'
import { exportLeft, exportTime, type TellLeft } from './left.ts'
import { loadPackResolvers, projectRefs, type PackResolvers } from './packs.ts'

/** Pluggable collaborators (tests substitute a handwritten ASS until core's builder lands). */
export interface RenderDeps {
  buildAss: (project: Project, ctx: AssContext) => string
}

export const defaultDeps: RenderDeps = { buildAss }

export interface RenderRequest {
  project: Project
  settings: ExportSettings
  /** Final output file (written atomically). */
  output: string
  /** Override the output size (previews). */
  size?: { width: number; height: number }
  /** Interactive preview: fastest encoder presets, no loudness analysis pass, no poster. */
  preview?: boolean
}

export interface RenderOutcome {
  /** Credits from the rendered revision, retained when the timeline later changes. */
  musicCredits?: string[]
  file: string
  size: number
  /** Output duration (us). */
  duration: number
  width: number
  height: number
  fps: number
  /** It has many layers and was rendered stretch by stretch. */
  layered?: true
  encoder: string
  fallbackUsed: boolean
  /** Why the hardware encoder was abandoned (when `fallbackUsed`). */
  fallbackReason?: string
  /** Media seconds produced per wall-clock second for the whole job. */
  realtimeFactor: number
  /** Poster frame (JPEG next to the output), when written. */
  poster?: string
}

/** True when the project has anything for the ASS builder to draw. */
export function hasText(p: Project): boolean {
  if (p.captions?.enabled && p.captions.words.length > 0) return true
  return p.tracks.some(
    (t) =>
      t.kind === 'text' && !t.hidden && t.clips.some((c) => c.type === 'text' && c.text.trim()),
  )
}

/** Bake partial-intensity LUTs up front so the compiler's resolver is synchronous. */
async function bakeLuts(
  p: Project,
  packs: PackResolvers,
  cacheDir: string,
): Promise<Map<string, string>> {
  const jobs = new Map<string, Promise<string | undefined>>()
  for (const track of p.tracks) {
    for (const c of track.clips) {
      if ((c.type !== 'video' && c.type !== 'image') || !c.filter) continue
      const k = quantizeIntensity(c.filter.intensity)
      if (k <= 0 || k >= 1) continue
      const key = `${c.filter.ref}@${k}`
      const src = packs.resolveLut(c.filter.ref)
      if (!src || jobs.has(key)) continue
      jobs.set(
        key,
        bakeLutMix(src, k, cacheDir).catch(() => undefined),
      )
    }
  }
  const baked = await Promise.all([...jobs].map(async ([key, job]) => [key, await job] as const))
  const out = new Map<string, string>()
  for (const [key, file] of baked) if (file) out.set(key, file)
  return out
}

/** Progress reporting for one ffmpeg pass mapped into [from, to] of the job. */
function passProgress(
  ctx: JobContext,
  durationUs: number,
  from: number,
  to: number,
  label: string,
  /** For more than this pass: what is told instead of its own time. */
  left?: (done?: number, rest?: number) => number,
): (p: FfmpegProgress) => void {
  return (p) => {
    if (p.outTimeUs === undefined) return
    const f = Math.min(1, p.outTimeUs / Math.max(1, durationUs))
    const parts = [label]
    if (p.speed !== undefined && p.speed > 0) parts.push(`${p.speed.toFixed(1)}x`)
    if (p.fps !== undefined && p.fps > 0) parts.push(`${Math.round(p.fps)} fps`)
    const rest =
      p.speed !== undefined && p.speed > 0
        ? Math.round((durationUs - Math.min(durationUs, p.outTimeUs)) / p.speed)
        : undefined
    const eta = left ? left(f, rest === undefined ? undefined : rest / 1000) : rest
    ctx.progress(from + (to - from) * f, parts.join(' · '), eta)
  }
}

/** Puts what FFmpeg reads besides its arguments where the plan says. */
const writePlan = (plan: RenderPlan): Promise<unknown> =>
  Promise.all([
    writeFile(plan.filterGraphPath, plan.filterGraph),
    ...plan.programs.map((p) => writeFile(p.path, p.text)),
  ])

/** So long a program may do nothing at all before it counts as hung. */
const STALLED_MS = 45_000

/**
 * FFmpeg for a save. One that hangs is started once more before it counts as failed, unless the
 * graphics chip moves its photos: then that is what is left out the next time.
 */
async function runWatched(
  ctx: JobContext,
  o: Omit<RunFfmpegOptions, 'bin' | 'stalledMs'>,
  again = true,
): Promise<RunFfmpegResult> {
  const run = (): Promise<RunFfmpegResult> =>
    runFfmpeg({ ...o, bin: ctx.tools.ffmpeg, stalledMs: STALLED_MS })
  try {
    return await run()
  } catch (err) {
    if (!again || !(err instanceof FfmpegStalledError)) throw err
    ctx.log.warn({ job: ctx.job.id, stderr: err.stderr.slice(-500) }, 'FFmpeg hung; once more')
    return run()
  }
}

/**
 * A save whose progress goes on by the clock between two reports: the first can take a minute, and
 * a bar that stands still looks broken. Something that really hangs is ended by `runWatched`.
 */
function clocked(ctx: JobContext, left: TellLeft): { ctx: JobContext; stop: () => void } {
  let message = 'Preparing'
  const say = (): void => {
    const { progress, eta, late } = left.shown()
    if (eta === undefined) delete ctx.job.eta
    ctx.progress(progress, late ? 'Taking longer than usual' : message, eta)
  }
  const timer = setInterval(say, 1000)
  timer.unref()
  return {
    ctx: {
      ...ctx,
      progress: (p, now) => {
        if (p >= 1) return ctx.progress(p, now)
        message = now ?? message
        say()
      },
    },
    stop: () => clearInterval(timer),
  }
}

/** Programs at once for one export. Each keeps one or two cores busy; the app needs some too. */
const AT_ONCE = Math.min(4, Math.max(1, Math.floor(availableParallelism() / 4)))

/**
 * Renders stretches of a reel side by side, then joins them as they are and adds the sound. Returns
 * its duration. The first failure ends the others.
 */
async function encodePieces(
  ctx: JobContext,
  project: Project,
  context: CompileContext,
  o: {
    pieces: { start: number; end: number }[]
    work: string
    from: number
    left: TellLeft
    /** What is measured of the sound meanwhile, for adding it in the end. */
    loudness: Promise<Partial<CompileContext>>
    /** Milliseconds adding it will take. */
    sound: () => number
  },
): Promise<number> {
  const stop = new AbortController()
  const signal = AbortSignal.any([ctx.signal, stop.signal])
  const started = performance.now()
  const total = o.pieces.reduce((n, p) => n + p.end - p.start, 0)
  const done = o.pieces.map(() => 0)
  const report = (): void => {
    const us = done.reduce((n, d) => n + d, 0)
    const part = Math.min(1, us / total)
    // As fast as all of them were together so far.
    const rest = part > 0 ? ((performance.now() - started) * (1 - part)) / part : undefined
    ctx.progress(
      o.from + (0.95 - o.from) * part,
      'Encoding',
      o.left(part, rest === undefined ? undefined : rest + o.sound()),
    )
  }
  const file = (i: number): string => path.join(o.work, `piece-${i}.mp4`)
  const render = async (i: number): Promise<void> => {
    const range = o.pieces[i]!
    const plan = compileRender(
      project,
      {
        ...context,
        settings: { ...context.settings, range },
        filterGraphPath: path.join(o.work, `piece-${i}.txt`),
        ...(context.warps && {
          warps: { ...context.warps, path: (n) => path.join(o.work, `piece-${i}-${n}.cl`) },
        }),
        output: file(i),
      },
      'picture',
    )
    await writePlan(plan)
    await runWatched(
      ctx,
      {
        args: ['-progress', 'pipe:1', '-nostats', ...applyHwaccelOverride(plan.args)],
        signal,
        onProgress: (p) => {
          done[i] = Math.min(plan.duration, Math.max(done[i]!, p.outTimeUs ?? 0))
          report()
        },
      },
      plan.programs.length === 0,
    )
    done[i] = plan.duration
    report()
  }
  let next = 0
  const worker = async (): Promise<void> => {
    // oxlint-disable-next-line no-await-in-loop -- one after the other in each of the workers
    while (next < o.pieces.length) await render(next++)
  }
  const workers = Array.from({ length: Math.min(AT_ONCE, o.pieces.length) }, worker)
  try {
    // (A sound that cannot be measured ends the pictures too.)
    await Promise.all([...workers, o.loudness])
  } catch (err) {
    stop.abort()
    await Promise.allSettled(workers)
    throw err
  }
  const list = path.join(o.work, 'pieces.txt')
  // (Its own folder: file names need no escaping.)
  await writeFile(list, o.pieces.map((_, i) => `file 'piece-${i}.mp4'`).join('\n'))
  const plan = compileRender(project, { ...context, ...(await o.loudness) }, { sound: list })
  await writeFile(plan.filterGraphPath, plan.filterGraph)
  await runWatched(ctx, {
    args: ['-progress', 'pipe:1', '-nostats', ...plan.args],
    signal: ctx.signal,
    onProgress: passProgress(ctx, plan.duration, 0.95, 0.98, 'Adding the sound', (_, rest) =>
      o.left(1, rest ?? o.sound()),
    ),
  })
  return plan.duration
}

/** Source codecs decoded on the GPU when the toolchain offers a hardware decoder. */
const HW_DECODE_CODECS: readonly string[] = ['hevc']

async function removeQuietly(file: string): Promise<void> {
  await rm(file, { force: true }).catch(() => undefined)
}

/** Render a project to `req.output`. Honours `ctx.signal`; never leaves a partial output. */
export async function renderProject(
  job: JobContext,
  req: RenderRequest,
  deps: RenderDeps = defaultDeps,
): Promise<RenderOutcome> {
  const started = performance.now()
  const { project, settings } = req
  const work = path.join(job.paths.tmp, `render-${job.job.id}`)
  const partial = `${req.output}.part`
  /** What is measured of the sound, and its end when the pictures failed. */
  const stopSound = new AbortController()
  let sound: Promise<Partial<CompileContext>> = Promise.resolve({})
  const size = req.size ?? exportSize(settings.resolution)
  const fps = settings.fps ?? project.settings.fps
  const { start = 0, end = Infinity } = settings.range ?? {}
  const pieces = req.preview ? undefined : renderPieces(project, { settings })
  const left = req.preview
    ? undefined
    : exportLeft(
        exportTime(job.store.listJobs({ active: false }), {
          duration: Math.max(0, Math.min(end, reelLength(project)) - start),
          ...size,
          fps,
          layered: pieces !== undefined,
        }),
      )
  const clock = left && clocked(job, left)
  const ctx = clock?.ctx ?? job
  await mkdir(work, { recursive: true })
  await mkdir(path.dirname(req.output), { recursive: true })
  try {
    ctx.progress(0, 'Preparing', left?.())
    const [assets, packs] = await Promise.all([
      collectAssets(project, {
        store: ctx.store,
        paths: ctx.paths,
        ffprobe: ctx.tools.ffprobe,
        ffmpeg: ctx.tools.ffmpeg,
        signal: ctx.signal,
        onMade: (asset) => ctx.emit({ type: 'asset', asset }),
      }),
      activeLocalDir(localPacksRoot(ctx.paths.root)).then((local) =>
        loadPackResolvers(ctx.paths.packs, projectRefs(project), ctx.log, local ? [local] : []),
      ),
    ])
    const baked = await bakeLuts(project, packs, path.join(ctx.paths.tmp, 'luts'))
    ctx.signal.throwIfAborted()

    let assPath: string | undefined
    let assBehindPath: string | undefined
    // libass scans only one flat directory; pack fonts live in per-family folders.
    let fontsDir = ''
    if (hasText(project)) {
      const resolveAnimation = (r: string): ReturnType<typeof packs.resolveAnimation> =>
        packs.resolveAnimation(r)
      // "Text behind subject" splits the text into two documents: the compiler burns the
      // behind layer under the matte-cut subject (or as plain text without a matte).
      const split = hasBehindText(project)
      assPath = path.join(work, 'text.ass')
      if (split) assBehindPath = path.join(work, 'text-behind.ass')
      ;[fontsDir] = await Promise.all([
        flatFontsDir({ root: ctx.paths.root, packs: packs.root }),
        writeFile(
          assPath,
          deps.buildAss(project, { resolveAnimation, ...(split ? { layer: 'front' } : {}) }),
        ),
        assBehindPath
          ? writeFile(assBehindPath, deps.buildAss(project, { resolveAnimation, layer: 'behind' }))
          : undefined,
      ])
    }

    const target = {
      width: size.width,
      height: size.height,
      fps,
      quality: settings.quality,
      codec: settings.codec,
      preview: req.preview,
    }
    const base: Omit<CompileContext, 'encoder' | 'filterGraphPath' | 'output'> = {
      assets,
      settings,
      assPath,
      ...(assBehindPath ? { assBehindPath } : {}),
      resolveMatte: (id) => readyMatte(ctx.paths, ctx.store.getAsset(id)),
      resolveCleanVoice: (id) => readyCleanVoice(ctx.paths, ctx.store.getAsset(id)),
      fontsDir,
      resolveLut: (r) => packs.resolveLut(r),
      resolveLutMix: (r, k) => baked.get(`${r}@${quantizeIntensity(k)}`),
      resolveSticker: (r) => packs.resolveSticker(r),
      resolveEffect: (r) => packs.resolveEffect(r),
      resolveAnimation: (r) => packs.resolveAnimation(r),
      rnnoiseModel: await findRnnoiseModel(ctx.paths.models),
      size,
      // Measured on the Ryzen 7 8840U / 780M (10 s 2160×3840 → 1080×1920, AMF encode):
      // d3d11va decode is ~19 % faster for HEVC but ~20 % slower for H.264, whose software
      // decoder outruns the GPU→RAM frame copy. So only HEVC (most phone footage) uses it.
      // Hardware decode only with a device that was created at startup and hasn't failed since.
      ...(activeHwDecode(ctx.tools.hwDecode)
        ? { hwaccel: ctx.tools.hwDecode, hwaccelCodecs: HW_DECODE_CODECS }
        : {}),
    }

    let encodeFrom = 0
    const soundFrom = performance.now()
    /** How long it took to go through the sound once. */
    let sounded: number | undefined
    const measure = async (pass: LoudnessPass): Promise<string | undefined> => {
      const analysis = compileLoudnessAnalysis(
        project,
        {
          ...base,
          encoder: { video: 'none', args: [] },
          filterGraphPath: path.join(work, 'loudness.txt'),
          output: '-',
        },
        pass,
      )
      if (!analysis) return undefined
      if (!pieces) encodeFrom = 0.1
      await writeFile(analysis.filterGraphPath, analysis.filterGraph)
      const from = performance.now()
      const { stderr } = await runWatched(ctx, {
        args: ['-progress', 'pipe:1', '-nostats', ...analysis.args],
        signal: AbortSignal.any([ctx.signal, stopSound.signal]),
        // (Beside the pictures, those say how far it is.)
        onProgress: pieces
          ? undefined
          : passProgress(
              ctx,
              analysis.duration,
              0,
              encodeFrom,
              'Analysing audio',
              left && (() => left()),
            ),
      })
      sounded = performance.now() - from
      return stderr
    }
    const measureSound = async (): Promise<Partial<CompileContext>> => {
      if (!settings.normalizeLoudness || req.preview) return {}
      // Most mixes only need one constant gain, for which the quick measurement is enough.
      // The slow loudnorm pass runs when the export has to use its dynamic mode.
      const quick = await measure('quick')
      if (quick === undefined) return {}
      let loudness = parseEbur128(quick)
      if (!loudness || !isLinearLoudness(loudness, settings.loudnessTarget))
        loudness = parseLoudnorm((await measure('full')) ?? '')
      // Unmeasurable (digital silence): normalising would only amplify noise.
      return loudness ? { loudness } : { settings: { ...settings, normalizeLoudness: false } }
    }
    sound = measureSound()
    // Pictures rendered by themselves do not need to wait for it.
    const measured = pieces ? {} : await sound

    let hwDecode = base.hwaccel !== undefined
    let warps = req.preview ? undefined : await warpDevice(ctx.tools, ctx.paths.tmp, ctx.log)
    ctx.signal.throwIfAborted()
    const encodeOnce = async (encoder: EncoderPick): Promise<number> => {
      const { hwaccel: _hw, hwaccelCodecs: _codecs, ...soft } = base
      const context: CompileContext = {
        ...(hwDecode ? base : soft),
        // (Not with the encoder of the processor: then the graphics chip has just failed.)
        ...(warps && encoder.hardware
          ? { warps: { device: warps, path: (n) => path.join(work, `warp-${n}.cl`) } }
          : {}),
        ...measured,
        encoder,
        filterGraphPath: path.join(work, 'graph.txt'),
        output: partial,
      }
      if (pieces && left)
        return encodePieces(ctx, project, context, {
          pieces,
          work,
          from: encodeFrom,
          left,
          loudness: sound,
          sound: () => sounded ?? performance.now() - soundFrom,
        })
      const plan = compileRender(project, context)
      await writePlan(plan)
      await runWatched(
        ctx,
        {
          args: ['-progress', 'pipe:1', '-nostats', ...applyHwaccelOverride(plan.args)],
          signal: ctx.signal,
          onProgress: passProgress(ctx, plan.duration, encodeFrom, 0.98, 'Encoding', left),
        },
        plan.programs.length === 0,
      )
      return plan.duration
    }
    // The decode device could not be set up (GPU gone, RDP, session 0): decode in software,
    // for this render and the rest of the session.
    const encode = async (encoder: EncoderPick): Promise<number> => {
      try {
        return await encodeOnce(encoder)
      } catch (err) {
        if (!(err instanceof FfmpegError)) throw err
        const hung = err instanceof FfmpegStalledError
        if (warps && encoder.hardware && (hung || isWarpFailure(err.stderr))) {
          stopWarps(err.message, ctx.log)
          warps = undefined
          await removeQuietly(partial)
          return encode(encoder)
        }
        if (!hwDecode || !isHwDecodeFailure(err.stderr)) throw err
        disableHwDecode(err.message, ctx.log)
        hwDecode = false
        await removeQuietly(partial)
        return encodeOnce(encoder)
      }
    }

    let encoder = pickEncoder(settings.encoder, ctx.tools.hwEncoders, target, ctx.tools.swEncoders)
    let fallbackReason: string | undefined
    let duration: number
    try {
      duration = await encode(encoder)
    } catch (err) {
      // (On a full disk the processor would work for minutes and fail as well.)
      if (!encoder.hardware || !(err instanceof FfmpegError) || isDiskFull(err)) throw err
      // The GPU encoder failed (driver hiccup, session limit, unsupported size…): redo the
      // whole render on the CPU rather than fail the export.
      fallbackReason = err.message
      ctx.log.warn({ encoder: encoder.video, err: err.message }, 'GPU encode failed; using CPU')
      await removeQuietly(partial)
      // No CPU encoder for this codec in this FFmpeg: the GPU error is the one worth showing.
      if (ctx.tools.swEncoders && !ctx.tools.swEncoders[target.codec]) throw err
      encoder = cpuEncoder(target, ctx.tools.swEncoders)
      duration = await encode(encoder)
    }

    await rename(partial, req.output)
    let poster: string | undefined
    if (!req.preview) {
      poster = await writePoster(ctx, req.output, duration).catch(() => undefined)
    }
    const { size: bytes } = await stat(req.output)
    const wall = (performance.now() - started) / 1000
    ctx.progress(1, 'Done')
    return {
      file: req.output,
      musicCredits: musicCredits(project, assets, { range: settings.range, forPost: true }),
      size: bytes,
      duration,
      width: size.width,
      height: size.height,
      fps,
      ...(pieces ? { layered: true } : {}),
      encoder: encoder.video,
      fallbackUsed: fallbackReason !== undefined,
      ...(fallbackReason !== undefined ? { fallbackReason } : {}),
      realtimeFactor: Math.round((duration / 1e6 / Math.max(1e-3, wall)) * 100) / 100,
      ...(poster ? { poster } : {}),
    }
  } catch (err) {
    await removeQuietly(partial)
    if (err instanceof FfmpegAbortError || ctx.signal.aborted) {
      throw ctx.signal.reason instanceof Error ? ctx.signal.reason : new FfmpegAbortError()
    }
    if (isDiskFull(err)) {
      ctx.log.error({ err }, 'no room for the video')
      throw new DiskFullError(err instanceof FfmpegError ? err.stderr : '')
    }
    throw err
  } finally {
    clock?.stop()
    stopSound.abort()
    await sound.catch(() => undefined)
    await rm(work, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** First RNNoise model (`<models>/rnnoise/*.rnnn`), if installed. */
async function findRnnoiseModel(models: string): Promise<string | undefined> {
  try {
    const dir = path.join(models, 'rnnoise')
    const file = (await readdir(dir)).toSorted().find((f) => f.endsWith('.rnnn'))
    return file ? path.join(dir, file) : undefined
  } catch {
    return undefined
  }
}

/** A 540-px-wide JPEG poster next to the output (`<name>.jpg`). */
async function writePoster(ctx: JobContext, video: string, durationUs: number): Promise<string> {
  const poster = video.replace(/\.mp4$/i, '') + '.jpg'
  const at = Math.min(durationUs / 3, 3_000_000) / 1e6
  await runWatched(ctx, {
    args: [
      '-hide_banner',
      '-nostdin',
      '-y',
      '-ss',
      at.toFixed(3),
      '-i',
      video,
      '-frames:v',
      '1',
      '-vf',
      'scale=540:-2:flags=bicubic',
      '-q:v',
      '3',
      poster,
    ],
    signal: ctx.signal,
  })
  return poster
}
