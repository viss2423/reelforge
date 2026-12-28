/**
 * Video side of the graph: main track (clips joined by concat / xfade transitions) →
 * overlay tracks → text & captions (libass) → output pixel format and colour tags.
 */
import type { MediaClip, Project, StickerClip } from '../schema.ts'
import { letterboxBar } from '../ops/style.ts'
import { filter } from './escape.ts'
import { num } from './expr.ts'
import {
  clipWindow,
  frameSpan,
  usToFrame,
  type ClipWindow,
  type FrameSpan,
  type MainLayout,
} from './layout.ts'
import { drawTogether } from './together.ts'
import { joinTransition } from './transitions.ts'
import {
  activeBackground,
  coversEverything,
  ffColor,
  renderMainClip,
  renderOverlayClip,
  transparent,
  type VideoEnv,
} from './visual.ts'

/** Solid background frames (missing media or an empty main track); clear in the subject pass. */
function solid(env: VideoEnv, color: string, frames: number): string {
  if (env.subject) return transparent(env, frames)
  return env.g.source([
    filter('color', { c: ffColor(color), s: `${env.W}x${env.H}`, r: env.fps }),
    'format=yuv420p',
    `trim=end_frame=${frames}`,
  ])
}

/**
 * Main track over the output window: hard cuts are concatenated, transitions are `xfade`s
 * whose overlap follows the layout (the incoming clip starts `overlap` frames before the
 * previous clip ends). The result is padded with the background to the window length.
 */
export function buildMainTrack(
  env: VideoEnv,
  project: Project,
  layout: MainLayout,
  window: FrameSpan,
  hidden?: Hidden,
): string {
  const { g, fps } = env
  const total = window.end - window.start
  const bg = project.settings.background
  const items = layout.track?.hidden ? [] : layout.items
  let acc: string | undefined
  let accFrames = 0
  let pending: string[] = []
  let pendingFrames = 0
  const flush = (): void => {
    if (pending.length === 0) return
    const inputs = acc === undefined ? pending : [acc, ...pending]
    acc = g.concatCfr(inputs, fps)
    accFrames += pendingFrames
    pending = []
    pendingFrames = 0
  }
  for (const item of items) {
    const span = { start: usToFrame(item.start, fps), end: usToFrame(item.end, fps) }
    const win = clipWindow(span, window)
    if (!win) continue
    const label =
      (hidden?.under(0, win)
        ? undefined
        : renderMainClip(env, item.clip, win, {
            background: bg,
            backgroundBlur: project.settings.backgroundBlur,
          })) ?? solid(env, bg, win.frames)
    const overlap = accFrames + pendingFrames - (win.start - window.start)
    const transition = item.clip.transitionIn
    if (overlap > 0 && transition && (acc !== undefined || pending.length > 0)) {
      flush()
      acc = joinTransition(g, acc!, label, transition.type, {
        offset: accFrames - overlap,
        frames: overlap,
        w: env.W,
        h: env.H,
        fps,
        alpha: env.subject,
      })
      accFrames += win.frames - overlap
    } else {
      pending.push(label)
      pendingFrames += win.frames
    }
  }
  flush()
  if (acc === undefined) return solid(env, bg, total)
  if (accFrames < total) {
    acc = g.chain(acc, [
      filter('tpad', {
        stop_mode: 'add',
        stop: total - accFrames,
        color: env.subject ? 'black@0' : ffColor(bg),
      }),
    ])
  }
  return acc
}

type Laid = MediaClip | StickerClip

/** The clips of all visible overlay tracks as they are laid on the picture, bottom one first. */
const laidClips = (project: Project): Laid[] =>
  project.tracks.flatMap((track) =>
    track.kind !== 'overlay' || track.hidden
      ? []
      : track.clips
          .filter(
            (c): c is Laid => c.type === 'video' || c.type === 'image' || c.type === 'sticker',
          )
          .toSorted((a, b) => a.start - b.start),
  )

/** What nobody sees: below a sheet of paper that fills the canvas, say. */
interface Hidden {
  /** Whether something above `level` covers all of it in every frame (0: the main track). */
  under(level: number, win: ClipWindow): boolean
}

const hiddenBelow = (env: VideoEnv, clips: readonly Laid[], window: FrameSpan): Hidden => {
  /** Per frame, the topmost layer that covers the whole canvas (0: none does). */
  const top = new Uint32Array(window.end - window.start)
  clips.forEach((clip, i) => {
    const win = clipWindow(frameSpan(clip.start, clip.duration, env.fps), window)
    if (win && coversEverything(env, clip, win))
      top.fill(i + 1, win.start - window.start, win.start - window.start + win.frames)
  })
  return {
    under(level, win) {
      const from = win.start - window.start
      return top.subarray(from, from + win.frames).every((t) => t > level)
    },
  }
}

/** Composite these overlay-track clips, the bottom one first. */
function buildOverlays(
  env: VideoEnv,
  clips: readonly Laid[],
  comp: string,
  window: FrameSpan,
): string {
  const total = window.end - window.start
  return clips.reduce((cur, clip) => {
    const win = clipWindow(frameSpan(clip.start, clip.duration, env.fps), window)
    return win ? renderOverlayClip(env, cur, clip, win, window.start, total) : cur
  }, comp)
}

/** With fewer layers than this over the whole reel they are laid on it in one go. */
const MANY_LAYERS = 6

/**
 * The stretches of the window that share no clip: cuts of the main track that no layer and no
 * transition reaches over.
 */
export function sections(
  main: readonly FrameSpan[],
  layers: readonly FrameSpan[],
  window: FrameSpan,
): FrameSpan[] {
  const all = [...main, ...layers]
  const cuts = [...new Set(main.map((s) => s.start))]
    .filter((f) => f > window.start && f < window.end)
    .filter((f) => !all.some((s) => s.start < f && s.end > f))
    .toSorted((a, b) => a - b)
  return [window.start, ...cuts].map((start, i) => ({ start, end: cuts[i] ?? window.end }))
}

/** The stretches the picture of a reel is put together from: many where it has many layers. */
export function pictureParts(
  project: Project,
  layout: MainLayout,
  window: FrameSpan,
  fps: number,
): FrameSpan[] {
  const layers = laidClips(project)
    .map((c) => frameSpan(c.start, c.duration, fps))
    .filter((s) => s.end > window.start && s.start < window.end)
  if (layers.length < MANY_LAYERS) return [window]
  const main = layout.items.map((i) => ({
    start: usToFrame(i.start, fps),
    end: usToFrame(i.end, fps),
  }))
  return sections(main, layers, window)
}

/**
 * Main track and overlay tracks. Every layer that FFmpeg lays on a picture handles all frames that
 * pass, also those it is not part of, and has its own picture ready from the first one on. So a
 * reel with many short layers is put together stretch by stretch, each with its own few.
 */
export function buildPicture(
  env: VideoEnv,
  project: Project,
  layout: MainLayout,
  window: FrameSpan,
): string {
  const clips = laidClips(project)
  return env.g.concatCfr(
    pictureParts(project, layout, window, env.fps).map((part) => {
      const hidden = hiddenBelow(env, clips, part)
      const seen = clips.filter((clip, i) => {
        const win = clipWindow(frameSpan(clip.start, clip.duration, env.fps), part)
        return win && !hidden.under(i + 1, win)
      })
      const joined = drawTogether(env, seen, part)
      if (joined) return buildOverlays(env, seen.slice(joined.many), joined.label, part)
      const main = buildMainTrack(env, project, layout, part, hidden)
      return buildOverlays(env, seen, main, part)
    }),
    env.fps,
  )
}

/**
 * Text and captions: the server-written ASS (timeline-absolute times) burned in with libass
 * at the export resolution. For range exports the stream is shifted to timeline time around
 * the `ass` filter so event times need no rewriting.
 */
export function applyText(
  env: VideoEnv,
  comp: string,
  window: FrameSpan,
  ass: { path: string; fontsDir: string } | undefined,
): string {
  if (!ass) return comp
  const shift = window.start / env.fps
  return env.g.chain(comp, [
    shift > 0 ? `setpts=PTS+${num(shift)}/TB` : undefined,
    filter('ass', {
      filename: ass.path.replaceAll('\\', '/'),
      fontsdir: ass.fontsDir.replaceAll('\\', '/'),
    }),
    shift > 0 ? 'setpts=PTS-STARTPTS' : undefined,
  ])
}

/** True when some visible main-track clip has a matte, so a subject pass can be built. */
export function hasSubject(env: VideoEnv, project: Project): boolean {
  const main = project.tracks.find((t) => t.kind === 'main')
  if (!main || main.hidden) return false
  return main.clips.some(
    (c) => (c.type === 'video' || c.type === 'image') && !!activeBackground(env.ctx, c, true),
  )
}

/**
 * Text behind subject: `behind` text is burned into the composite, then the main track's
 * matte-cut subject (rendered by the same pipeline in the subject pass) is laid over it.
 */
export function applyBehindText(
  env: VideoEnv,
  project: Project,
  comp: string,
  layout: MainLayout,
  window: FrameSpan,
  ass: { path: string; fontsDir: string },
): string {
  const subject = buildMainTrack({ ...env, subject: true }, project, layout, window)
  const behind = applyText(env, comp, window, ass)
  return env.g.add(
    [behind, subject],
    [filter('overlay', { format: 'yuv420', eof_action: 'pass' }), 'format=yuv420p'],
  )[0]!
}

/** Final pixel format + BT.709 limited-range tags on every frame (read by the encoders). */
export function finishVideo(env: VideoEnv, comp: string, pixFmt: string): string {
  return env.g.chain(comp, [
    `format=${pixFmt}`,
    'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
  ])
}

/**
 * Cinematic bars (`settings.letterbox`): two black boxes over the picture, under text and
 * captions. Bar height is computed on the canvas and scaled to the export size.
 */
export function applyLetterbox(env: VideoEnv, project: Project, comp: string): string {
  const bar = letterboxBar(project.settings.letterbox)
  if (bar <= 0) return comp
  const h = Math.max(1, Math.round(bar * (env.H / 1920)))
  return env.g.chain(comp, [
    filter('drawbox', { x: 0, y: 0, w: 'iw', h, color: 'black', t: 'fill' }),
    filter('drawbox', { x: 0, y: `ih-${h}`, w: 'iw', h, color: 'black', t: 'fill' }),
  ])
}
