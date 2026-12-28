/**
 * Project → FFmpeg render plan. Pure: no I/O. The server writes `filterGraph` to
 * `filterGraphPath` and runs `ffmpeg ...args`.
 *
 * Graph shape (see ARCHITECTURE.md "Render compiler"): per main-track clip
 * decode/trim/speed → one scale to its export-resolution size → look → geometry → effects,
 * joined by concat / xfade transitions → overlay-track sprites → `ass` (text + captions) →
 * output format + BT.709 tags. Audio: per-clip chains → buses (ducking) → amix → loudnorm.
 *
 * Everything is composited directly at the export resolution (each source is resampled once,
 * with lanczos at high/max quality), so there is no separate output scaling pass.
 *
 * Only the public surface lives here because `@reelforge/core` re-exports this module.
 */
import type { ExportSettings, Project } from '../schema.ts'
import { buildAudio, type LoudnessPass } from './audio.ts'
import { CompileError } from './errors.ts'
import { secs } from './expr.ts'
import { Graph } from './graph.ts'
import { frameToUs, renderLayout, renderDuration, renderWindow, type FrameSpan } from './layout.ts'
import type { CompileContext, RenderPlan } from './types.ts'
import {
  applyBehindText,
  applyLetterbox,
  applyText,
  buildPicture,
  finishVideo,
  hasSubject,
  pictureParts,
} from './video.ts'
import { CANVAS_W, type VideoEnv } from './visual.ts'
import { Warps } from './warp.ts'

export type {
  CompileAsset,
  CompileContext,
  EncoderChoice,
  LoudnessMeasurement,
  RenderPlan,
} from './types.ts'
export { CompileError } from './errors.ts'
export { escapeFilterPath } from './escape.ts'
export { Warps, type Affine, type WarpProgram } from './warp.ts'
export { Graph } from './graph.ts'
export { joinTransition } from './transitions.ts'
export { ADJUSTMENT_MAPPING, chromaCurve, lumaCurve, lutyuvFilter } from './adjustments.ts'
export { AUTO_MOTION, BACKGROUND_BLUR_SIGMA, MATTE_FEATHER_SIGMA, STICKER_BOX } from './visual.ts'
export { LOUDNESS, isLinearLoudness, type LoudnessPass } from './audio.ts'

/** Output size for an export resolution preset (always 9:16, even dimensions). */
export function exportSize(resolution: ExportSettings['resolution']): {
  width: number
  height: number
} {
  switch (resolution) {
    case '720p':
      return { width: 720, height: 1280 }
    case '1080p':
      return { width: 1080, height: 1920 }
    case '1440p':
      return { width: 1440, height: 2560 }
    case '2160p':
      return { width: 2160, height: 3840 }
  }
}

/** swscale flags per export quality (the one resampling every source goes through). */
const SCALERS: Readonly<Record<ExportSettings['quality'], string>> = {
  draft: 'bilinear',
  standard: 'bicubic',
  high: 'lanczos',
  max: 'lanczos+accurate_rnd+full_chroma_int',
}

interface Prepared {
  fps: number
  window: FrameSpan
  frames: number
  layout: ReturnType<typeof renderLayout>
}

function prepare(project: Project, ctx: Pick<CompileContext, 'settings'>): Prepared {
  const fps = ctx.settings.fps ?? project.settings.fps
  const layout = renderLayout(project)
  const total = renderDuration(project, layout)
  if (total <= 0) throw new CompileError('empty_project', `project ${project.id} has no clips`)
  const window = renderWindow(total, ctx.settings.range, fps)
  const frames = window.end - window.start
  if (frames <= 0) throw new CompileError('empty_range', 'export range contains no frames')
  return { fps, window, frames, layout }
}

const durationUs = (frames: number, fps: number): number => Math.round((frames * 1e6) / fps)

/** Shorter pieces of a reel are not worth a program of their own. */
const PIECE_MIN_S = 0.75

/**
 * The stretches of a reel that can be rendered side by side (`only: 'picture'` with that range) and
 * joined without encoding them again (`only: 'sound'`). Undefined where one run does better: FFmpeg
 * works on one stretch after the other, which only takes long where many layers are laid.
 */
export function renderPieces(
  project: Project,
  ctx: Pick<CompileContext, 'settings'>,
): { start: number; end: number }[] | undefined {
  const { fps, window, layout } = prepare(project, ctx)
  const cuts = pictureParts(project, layout, window, fps)
  const pieces: FrameSpan[] = []
  for (const part of cuts) {
    const last = pieces.at(-1)
    if (last && last.end - last.start < PIECE_MIN_S * fps) last.end = part.end
    else pieces.push({ ...part })
  }
  const tail = pieces.at(-1)!
  if (pieces.length > 1 && tail.end - tail.start < PIECE_MIN_S * fps) {
    pieces.pop()
    pieces.at(-1)!.end = tail.end
  }
  if (pieces.length < 2) return undefined
  return pieces.map((s) => ({ start: frameToUs(s.start, fps), end: frameToUs(s.end, fps) }))
}

/** The picture from its layers to the pixel format of the encoder; returns the output label. */
function buildVideo(
  g: Graph,
  project: Project,
  ctx: CompileContext,
  p: Prepared,
  warps: Warps | undefined,
): string {
  const { fps, window, layout } = p
  const { width: W, height: H } = ctx.size ?? exportSize(ctx.settings.resolution)
  const env: VideoEnv = {
    g,
    ctx,
    W,
    H,
    S: W / CANVAS_W,
    fps,
    scaler: SCALERS[ctx.settings.quality],
    warps,
  }
  let video = buildPicture(env, project, layout, window)
  if (ctx.assBehindPath) {
    const behind = { path: ctx.assBehindPath, fontsDir: ctx.fontsDir }
    // Without a matte there is no subject to hide behind: the text is drawn normally.
    video = hasSubject(env, project)
      ? applyBehindText(env, project, video, layout, window, behind)
      : applyText(env, video, window, behind)
  }
  video = applyLetterbox(env, project, video)
  video = applyText(
    env,
    video,
    window,
    ctx.assPath ? { path: ctx.assPath, fontsDir: ctx.fontsDir } : undefined,
  )
  return finishVideo(env, video, ctx.encoder.pixFmt ?? 'yuv420p')
}

/** Compile a project into the full export command, or into the picture or the sound of it. */
export function compileRender(
  project: Project,
  ctx: CompileContext,
  only?: 'picture' | { sound: string },
): RenderPlan {
  const prepared = prepare(project, ctx)
  const { fps, window, frames, layout } = prepared
  const { width, height } = ctx.size ?? exportSize(ctx.settings.resolution)
  const g = new Graph()
  // The pictures come from a list of files (concat demuxer) when only the sound is to be made.
  const joined = typeof only === 'object' ? only.sound : undefined
  const warps = ctx.warps && new Warps(ctx.warps.path)
  const video = joined === undefined ? buildVideo(g, project, ctx, prepared, warps) : undefined
  const programs = warps?.programs() ?? []
  const audio =
    only === 'picture'
      ? undefined
      : buildAudio({ g, ctx, fps, analysis: false }, project, layout, window)
  const duration = durationUs(frames, fps)
  const tag = ctx.encoder.args.indexOf('-tag:v')
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    ...(programs.length > 0
      ? ['-init_hw_device', `opencl=warp:${ctx.warps!.device}`, '-filter_hw_device', 'warp']
      : []),
    ...g.inputArgs(),
    ...(joined === undefined ? [] : ['-f', 'concat', '-safe', '0', '-i', joined]),
    '-/filter_complex',
    ctx.filterGraphPath,
    ...(video === undefined
      ? [
          '-map',
          `${g.inputCount}:v`,
          '-c:v',
          'copy',
          ...(tag < 0 ? [] : ctx.encoder.args.slice(tag, tag + 2)),
        ]
      : ['-map', `[${video}]`]),
    ...(audio === undefined ? ['-an'] : ['-map', `[${audio}]`]),
    ...(video === undefined
      ? []
      : ['-c:v', ctx.encoder.video, ...ctx.encoder.args, '-fps_mode', 'cfr']),
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-colorspace',
    'bt709',
    '-color_range',
    'tv',
    ...(audio === undefined
      ? []
      : ['-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '320k', '-ar', '48000', '-ac', '2']),
    '-t',
    secs(duration),
    '-map_metadata',
    '-1',
    // Fine enough that where the pieces meet no frame moves.
    ...(only === undefined ? [] : ['-video_track_timescale', '90000']),
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    ctx.output,
  ]
  return {
    args,
    filterGraph: g.toString(),
    filterGraphPath: ctx.filterGraphPath,
    programs,
    duration,
    frames,
    width,
    height,
  }
}

/** A loudness analysis command: audio-only decode → measuring filter → null. */
export interface AnalysisPlan {
  args: string[]
  filterGraph: string
  filterGraphPath: string
  duration: number
}

/**
 * Compile the fast first pass of a two-pass loudness normalisation: only audio streams are
 * opened (`-vn`), the same mix as the export is built, and the measurement is printed on
 * stderr (parse it and pass it back as `ctx.loudness`): the `ebur128` summary for a `quick`
 * pass, `loudnorm`'s JSON for a `full` one. Quick is enough when {@link isLinearLoudness}.
 * Returns undefined when the project has no audible audio.
 */
export function compileLoudnessAnalysis(
  project: Project,
  ctx: CompileContext,
  pass: LoudnessPass = 'full',
): AnalysisPlan | undefined {
  const { fps, window, frames, layout } = prepare(project, ctx)
  const g = new Graph()
  const audio = buildAudio({ g, ctx, fps, analysis: pass }, project, layout, window)
  if (g.inputCount === 0) return undefined
  return {
    args: [
      '-hide_banner',
      '-nostdin',
      ...g.inputArgs(),
      '-/filter_complex',
      ctx.filterGraphPath,
      '-map',
      `[${audio}]`,
      '-f',
      'null',
      '-',
    ],
    filterGraph: g.toString(),
    filterGraphPath: ctx.filterGraphPath,
    duration: durationUs(frames, fps),
  }
}
