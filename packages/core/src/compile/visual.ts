/**
 * Visual clip pipelines: decode → static "pre" stage (crop, flip, one high-quality scale,
 * HDR tone-map, look) → geometry → output.
 *
 * Performance model (measured on the reference Ryzen 7 8840U at 1080×1920):
 * - every clip is scaled exactly ONCE from its source resolution, straight to the size it
 *   needs at the export resolution (no 1080p intermediate followed by an output scale);
 * - stills are decoded and processed once, then repeated with `loop` (no per-frame scaling);
 * - time is normalised (`fps`) BEFORE any pixel work, so 4× speed never processes the
 *   dropped frames and every downstream filter sees exactly the output frames;
 * - geometry picks the cheapest correct path:
 *     crop         static transform that covers the canvas → a pointer-offset `crop`;
 *     perspective  animated zoom/pan/rotation that always covers the canvas → one
 *                  sub-pixel `perspective` warp (no per-frame scaler re-initialisation);
 *     sprite       anything that leaves canvas visible (contain fit, PiP, opacity, keying)
 *                  → alpha sprite composited with `overlay` (warped only when animated).
 */
import type {
  Adjustments,
  ClipBackground,
  ClipBorder,
  FilterRef,
  MediaClip,
  StickerClip,
  Transform,
} from '../schema.ts'
import type { AnimationPreset } from '../packs.ts'
import { sampledCommands, sendcmdFilter } from './cmd.ts'
import { isHdr, tonemapFilters, displaySize } from './color.ts'
import { applyPixelEffects, effectMotion, resolveEffects, type ResolvedEffect } from './effects.ts'
import { filter } from './escape.ts'
import { num, piecewise } from './expr.ts'
import {
  inverseAffine,
  inverseAffinePoint,
  perspectiveFilter,
  rotateZoomInverse,
  type Placement,
} from './geometry.ts'
import type { Graph, MaybeFilter } from './graph.ts'
import type { ClipWindow } from './layout.ts'
import { adjustmentFilters, adjustmentsNeutral, applyLut, chromaKeyFilter } from './look.ts'
import {
  add,
  constant,
  fromAnimatable,
  fromKeyframes,
  fromPresetTrack,
  mul,
  signalRange,
  type Signal,
} from './signal.ts'
import { sliceSpeedMap, sourceAt, speedMap, videoSpeedFilter } from './speed.ts'
import { hwaccelFor, type CompileAsset, type CompileContext } from './types.ts'
import type { Warps } from './warp.ts'

/** Canvas size in canvas px (all transforms are authored in this space). */
export const CANVAS_W = 1080
export const CANVAS_H = 1920

/**
 * Stickers have no meaningful pixel size (SVG, emoji PNGs of any resolution), so at
 * transform scale 1 a sticker fits inside a STICKER_BOX × STICKER_BOX canvas-px square,
 * aspect preserved. The web preview uses the same constant.
 */
export const STICKER_BOX = 540

/** Ken Burns parameters for image `autoMotion` (shared with the web preview). */
export const AUTO_MOTION = {
  /** Zoom reached by zoomIn / started from by zoomOut. */
  ZOOM: 1.15,
  /** Constant zoom during pans (gives the pan room without revealing edges). */
  PAN_ZOOM: 1.12,
} as const

/** Reverse playback buffers frames in memory; chunking bounds that to this much source. */
const REVERSE_CHUNK_US = 2_000_000

/** Shared state of one compilation. */
export interface VideoEnv {
  g: Graph
  ctx: CompileContext
  /** Output (export) size. */
  W: number
  H: number
  /** Export px per canvas px. */
  S: number
  fps: number
  /** swscale flags for the one-time source scale. */
  scaler: string
  /**
   * Subject pass (text behind subject): main clips are rendered as their matte-cut subject
   * over transparency (yuva420p), without pixel effects, so the result can be laid over
   * text drawn on the normal composite.
   */
  subject?: boolean
  /** Set when the graphics chip works out the warps. */
  warps?: Warps
}

const even = (x: number): number => Math.max(2, Math.round(x / 2) * 2)
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x))
const framesToUs = (frames: number, fps: number): number => (frames * 1e6) / fps

/** Clip-local time expression for a stream whose timestamps start at the window head. */
export const localTime = (headUs: number, t = 't'): string =>
  headUs > 0 ? `(${t}+${num(headUs / 1e6)})` : t

/** The frame `overlay` is at, counted from frame `from` of its stream. */
const frameAt = (fps: number, from = 0): string => `(floor(t*${fps}+0.5)-${from})`

/** `0xRRGGBB` for FFmpeg colour options (alpha of 8-digit hex dropped). */
export const ffColor = (hex: string): string => `0x${hex.slice(1, 7)}`

/* ------------------------------------------------------------------ sources */

/** What a visual clip reads from. */
export interface VisualSource {
  path: string
  kind: 'video' | 'image'
  asset?: CompileAsset
  /** Display (rotation-applied) size in px when known. */
  width?: number
  height?: number
  hdr: boolean
}

/** Resolve the input of a media or sticker clip (undefined → clip is skipped). */
export function resolveSource(
  ctx: CompileContext,
  clip: MediaClip | StickerClip,
): VisualSource | undefined {
  if (clip.type === 'sticker') {
    const asset = clip.assetId ? ctx.assets[clip.assetId] : undefined
    const path = asset?.path ?? (clip.ref ? ctx.resolveSticker(clip.ref) : undefined)
    return path ? { path, kind: 'image', asset, hdr: false } : undefined
  }
  const asset = ctx.assets[clip.assetId]
  if (!asset) return undefined
  const size = displaySize(asset)
  return {
    path: asset.path,
    kind: clip.type === 'image' || asset.kind === 'image' ? 'image' : 'video',
    asset,
    width: size?.width,
    height: size?.height,
    hdr: isHdr(asset),
  }
}

/** Source size after the clip's crop (px; 1080×1920 assumed when not probed). */
function croppedSize(src: VisualSource, clip: MediaClip): { w: number; h: number } {
  const c = clip.crop
  const w = (src.width ?? CANVAS_W) * Math.max(0.01, 1 - c.left - c.right)
  const h = (src.height ?? CANVAS_H) * Math.max(0.01, 1 - c.top - c.bottom)
  return { w, h }
}

/** Scale-1 size of a media clip on the canvas (canvas px) for its `fit`. */
export function fitSize(fit: MediaClip['fit'], w: number, h: number): { w: number; h: number } {
  if (fit === 'fill') return { w: CANVAS_W, h: CANVAS_H }
  const k =
    fit === 'cover' ? Math.max(CANVAS_W / w, CANVAS_H / h) : Math.min(CANVAS_W / w, CANVAS_H / h)
  return { w: w * k, h: h * k }
}

/**
 * Normalised rectangle (0..1) of the clip's cropped and flipped frame — the coordinate space
 * the fit/transform math works in.
 */
export interface Region {
  x0: number
  y0: number
  x1: number
  y1: number
}

const FULL: Region = { x0: 0, y0: 0, x1: 1, y1: 1 }

/**
 * One `crop` selecting `region` of the source, folded together with the clip's own crop and
 * expressed in pre-flip source coordinates (flips run after it). Cropping BEFORE the one
 * high-quality scale means only pixels that can reach the canvas are resampled: a 16:9
 * clip cover-fitted to 9:16 scales a 608×1080 window instead of the whole frame (≈3× less
 * work for lanczos and every filter after it).
 */
export function regionCropFilter(clip: MediaClip, region: Region): string | undefined {
  const c = clip.crop
  const cw = Math.max(0.01, 1 - c.left - c.right)
  const ch = Math.max(0.01, 1 - c.top - c.bottom)
  const [rx0, rx1] = clip.transform.flipH ? [1 - region.x1, 1 - region.x0] : [region.x0, region.x1]
  const [ry0, ry1] = clip.transform.flipV ? [1 - region.y1, 1 - region.y0] : [region.y0, region.y1]
  const fx = c.left + rx0 * cw
  const fy = c.top + ry0 * ch
  const fw = (rx1 - rx0) * cw
  const fh = (ry1 - ry0) * ch
  if (fx <= 1e-6 && fy <= 1e-6 && fw >= 1 - 1e-6 && fh >= 1 - 1e-6) return undefined
  return filter('crop', {
    w: `iw*${num(fw)}`,
    h: `ih*${num(fh)}`,
    x: `iw*${num(fx)}`,
    y: `ih*${num(fy)}`,
  })
}

/**
 * Whole-pixel span [offset, offset + size) of a P-px axis covering the fraction [a, b], with
 * an even size (yuv420p) that stays inside the axis when possible.
 */
export function snapSpan(a: number, b: number, P: number): [offset: number, size: number] {
  const limit = Math.max(2, Math.floor(P))
  let o = clamp(Math.floor(a * P), 0, limit - 2)
  let n = Math.min(limit, Math.ceil(b * P)) - o
  if (n % 2 !== 0) {
    if (o + n < limit) n++
    else if (o > 0) {
      o--
      n++
    } else n--
  }
  return [o, Math.max(2, n)]
}

/** The same, from an even pixel on. */
function evenSpan(a: number, b: number, P: number): [offset: number, size: number] {
  const [o, n] = snapSpan(a, b, P)
  return [o - (o % 2), Math.min(P, even(n + 2 * (o % 2)))]
}

/** Clamp a region to the unit square, padded by `pad` (fractions) on every side. */
function clampRegion(r: Region, padX: number, padY: number): Region {
  return {
    x0: clamp(r.x0 - padX, 0, 1),
    y0: clamp(r.y0 - padY, 0, 1),
    x1: clamp(r.x1 + padX, 0, 1),
    y1: clamp(r.y1 + padY, 0, 1),
  }
}

function flipFilters(t: Transform): string[] {
  const out: string[] = []
  if (t.flipH) out.push('hflip')
  if (t.flipV) out.push('vflip')
  return out
}

/**
 * The one high-quality scale of a source. RGB stills are converted with the BT.709 matrix
 * (matching the output tags); video keeps its matrix (phones tag BT.709 already) and HDR
 * keeps its high bit depth for the tone-mapper.
 */
function scaleFilter(env: VideoEnv, src: VisualSource, w: number, h: number): string {
  return filter('scale', {
    w,
    h,
    flags: env.scaler,
    out_color_matrix: src.kind === 'image' ? 'bt709' : undefined,
    out_range: src.kind === 'image' ? 'tv' : undefined,
  })
}

/** Static look of a clip (adjustments + LUT) applied to `label`. */
function applyLook(
  env: VideoEnv,
  label: string,
  look: { adjustments?: Adjustments; filter?: FilterRef },
): string {
  let cur = label
  if (look.adjustments) cur = env.g.chain(cur, adjustmentFilters(look.adjustments, env.S))
  if (look.filter) cur = applyLut(env.g, cur, look.filter, env.ctx)
  return cur
}

/* ------------------------------------------------------------------ decode */

/** Source range (absolute source us) a video clip window reads, plus the sliced speed map. */
export function sourceWindow(
  clip: Pick<MediaClip, 'in' | 'duration' | 'speed' | 'speedRamp' | 'reverse'>,
  headUs: number,
  lenUs: number,
): { start: number; span: number; map: ReturnType<typeof speedMap> } {
  const full = speedMap(clip)
  const map = sliceSpeedMap(full, headUs, headUs + lenUs)
  const u0 = sourceAt(full, headUs)
  const start = clip.reverse
    ? clip.in + Math.max(0, full.sourceSpan - u0 - map.sourceSpan)
    : clip.in + u0
  return { start: Math.round(start), span: map.sourceSpan, map }
}

/** One frame repeated: `frames` of them, timestamps from 0. */
const holdStill = (frames: number, fps: number): (string | undefined)[] => [
  frames > 1 ? `loop=loop=${frames - 1}:size=1:start=0` : undefined,
  'setpts=N',
  `fps=${fps}`,
  `trim=end_frame=${frames}`,
]

/** So many pixels a warp has to work out before it is worth a program of its own. */
const WORTH_A_PROGRAM = 20_000_000

/**
 * Moves, turns and grows a picture: `frames` pictures of w×h, each with what `at` says. A still
 * comes as one picture and is only repeated here, so what was done to it before was done once. The
 * graphics chip does it when it may, otherwise the `filters`.
 */
function warp(
  env: VideoEnv,
  label: string,
  o: {
    still: boolean
    frames: number
    w: number
    h: number
    pixFmt: 'yuv420p' | 'yuva420p'
    at: (frame: number) => Placement
    before?: MaybeFilter
    filters: readonly MaybeFilter[]
  },
): string {
  const hold = o.still ? holdStill(o.frames, env.fps) : []
  const program =
    env.warps && o.frames * o.w * o.h >= WORTH_A_PROGRAM
      ? env.warps.add(
          o.w,
          Array.from({ length: o.frames }, (_, k) => inverseAffine(o.at(k))),
        )
      : undefined
  if (!program) return env.g.chain(label, [o.before, ...hold, ...o.filters])
  return env.g.chain(label, [
    'hwupload',
    ...hold,
    filter('program_opencl', {
      source: program.path.replaceAll('\\', '/'),
      kernel: program.kernel,
      size: `${o.w}x${o.h}`,
    }),
    'hwdownload',
    `format=${o.pixFmt}`,
  ])
}

/** Extra source read past the window so `fps`/`tpad` always have a closing frame. */
export const SOURCE_MARGIN_US = 100_000

/**
 * Decode a clip window into exactly `win.frames` CFR frames with timestamps starting at 0
 * (= clip-local time `head`). `pre` is the static per-pixel stage; it runs after time
 * normalisation for forward video, per chunk before `reverse` for reversed video (so the
 * reverse buffer holds small, already-scaled frames) and once before `loop` for stills.
 */
export function decode(
  env: VideoEnv,
  clip: MediaClip | StickerClip,
  src: VisualSource,
  win: ClipWindow,
  pre: (label: string) => string,
): string {
  const { g, fps } = env
  const exact = [`tpad=stop_mode=clone:stop=${win.frames}`, `trim=end_frame=${win.frames}`]
  if (src.kind === 'image' || clip.type === 'sticker') {
    const i = g.input({ path: src.path, still: true })
    // Timestamps are rebuilt in a 1/fps time base: `N/(fps*TB)` in the image demuxer's
    // 1/25 base rounds two frames onto one pts and `fps` would drop one.
    return g.chain(pre(`${i}:v`), [`settb=1/${fps}`, ...holdStill(win.frames, fps)])
  }
  const headUs = framesToUs(win.head, fps)
  const lenUs = framesToUs(win.frames, fps)
  const sw = sourceWindow(clip, headUs, lenUs)
  const speed = videoSpeedFilter(sw.map) ?? 'setpts=PTS-STARTPTS'
  const hwaccel = hwaccelFor(env.ctx, src.asset)
  if (!clip.reverse) {
    const i = g.input({
      path: src.path,
      seek: sw.start,
      duration: sw.span + SOURCE_MARGIN_US,
      hwaccel,
    })
    return pre(g.chain(`${i}:v`, [speed, `fps=${fps}`, ...exact]))
  }
  // Reverse in bounded chunks: chunk k covers reversed-stream offsets [k·C, (k+1)·C), i.e.
  // source [end − (k+1)·C, end − k·C), each reversed on its own and concatenated in order.
  const chunks: string[] = []
  const end = sw.start + sw.span
  for (let off = 0; off < sw.span; off += REVERSE_CHUNK_US) {
    const len = Math.min(REVERSE_CHUNK_US, sw.span - off)
    const i = g.input({ path: src.path, seek: end - off - len, duration: len, hwaccel })
    chunks.push(g.chain(pre(g.chain(`${i}:v`, ['setpts=PTS-STARTPTS'])), ['reverse']))
  }
  const joined =
    chunks.length === 1 ? chunks[0]! : g.add(chunks, [`concat=n=${chunks.length}:v=1:a=0`])[0]!
  return g.chain(joined, [speed, `fps=${fps}`, ...exact])
}

/* ------------------------------------------------------------------ motion */

/** Animated placement of a clip in canvas px; rotation in radians. */
export interface ClipMotion {
  cx: Signal
  cy: Signal
  z: Signal
  rot: Signal
  opacity: Signal
}

/** Ken Burns motion of an image over its duration. */
export function autoMotion(
  kind: MediaClip['autoMotion'],
  durationUs: number,
  baseW: number,
): { dx: Signal; zoom: Signal } {
  const lin = (a: number, b: number): Signal =>
    fromKeyframes(
      [
        { t: 0, value: a, easing: 'linear' },
        { t: durationUs, value: b, easing: 'linear' },
      ],
      a,
    )
  switch (kind) {
    case 'zoomIn':
      return { dx: constant(0), zoom: lin(1, AUTO_MOTION.ZOOM) }
    case 'zoomOut':
      return { dx: constant(0), zoom: lin(AUTO_MOTION.ZOOM, 1) }
    case 'panLeft':
    case 'panRight': {
      // Travel the full slack the pan zoom creates on a cover-fitted frame.
      const slack = Math.max(0, (baseW * AUTO_MOTION.PAN_ZOOM - CANVAS_W) / 2)
      const s = kind === 'panLeft' ? 1 : -1
      return { dx: lin(s * slack, -s * slack), zoom: constant(AUTO_MOTION.PAN_ZOOM) }
    }
    case 'none':
      return { dx: constant(0), zoom: constant(1) }
  }
}

/** Sticker/text-style in/out animation contributions (pack AnimationPreset tracks). */
function presetMotion(presets: { preset: AnimationPreset; start: number; duration: number }[]): {
  dx: Signal
  dy: Signal
  zoom: Signal
  rot: Signal
  opacity: Signal
} {
  const dx: Signal[] = []
  const dy: Signal[] = []
  const zoom: Signal[] = []
  const rot: Signal[] = []
  const opacity: Signal[] = []
  for (const { preset, start, duration } of presets) {
    const tr = preset.tracks
    dx.push(fromPresetTrack(tr.x, 0, start, duration))
    dy.push(fromPresetTrack(tr.y, 0, start, duration))
    zoom.push(fromPresetTrack(tr.scale, 1, start, duration))
    rot.push(fromPresetTrack(tr.rotation, 0, start, duration))
    opacity.push(fromPresetTrack(tr.opacity, 1, start, duration))
  }
  return {
    dx: add(...dx),
    dy: add(...dy),
    zoom: mul(...zoom),
    rot: add(...rot),
    opacity: mul(...opacity),
  }
}

/** Combined motion of a clip: transform keyframes + motion effects + auto motion + presets. */
export function clipMotion(
  clip: MediaClip | StickerClip,
  effects: readonly ResolvedEffect[],
  baseW: number,
  anim: Pick<CompileContext, 'resolveAnimation'>,
): ClipMotion {
  const t = clip.transform
  const fx = effectMotion(effects)
  const auto = clip.type === 'image' ? autoMotion(clip.autoMotion, clip.duration, baseW) : undefined
  const presets: { preset: AnimationPreset; start: number; duration: number }[] = []
  if (clip.type === 'sticker' && anim.resolveAnimation) {
    const inP = clip.animationIn && anim.resolveAnimation(clip.animationIn.ref)
    if (inP && clip.animationIn) {
      presets.push({
        preset: inP,
        start: 0,
        duration: Math.min(clip.animationIn.duration, clip.duration),
      })
    }
    const outP = clip.animationOut && anim.resolveAnimation(clip.animationOut.ref)
    if (outP && clip.animationOut) {
      const d = Math.min(clip.animationOut.duration, clip.duration)
      presets.push({ preset: outP, start: clip.duration - d, duration: d })
    }
  }
  const pm = presets.length > 0 ? presetMotion(presets) : undefined
  const DEG = Math.PI / 180
  return {
    cx: add(fromAnimatable(t.x), fx.dx, auto?.dx ?? constant(0), pm?.dx ?? constant(0)),
    cy: add(fromAnimatable(t.y), fx.dy, pm?.dy ?? constant(0)),
    z: mul(fromAnimatable(t.scale), fx.zoom, auto?.zoom ?? constant(1), pm?.zoom ?? constant(1)),
    rot: pm
      ? add(fromAnimatable(t.rotation, DEG), mul(pm.rot, constant(DEG)))
      : fromAnimatable(t.rotation, DEG),
    opacity: pm ? mul(fromAnimatable(t.opacity), pm.opacity) : fromAnimatable(t.opacity),
  }
}

/** Clip-local sample times (us) of every frame in the window (capped for long clips). */
function sampleTimes(win: ClipWindow, fps: number): number[] {
  const n = win.frames
  const stride = Math.max(1, Math.floor(n / 600))
  const out: number[] = []
  for (let k = 0; k < n; k += stride) out.push(framesToUs(win.head + k, fps))
  out.push(framesToUs(win.head + n - 1, fps))
  return out
}

/**
 * What a photo that ends exactly at the canvas edge can fall short by, in canvas px: its place is
 * kept to 0.1 and its scale to 0.0001. The warp repeats the edge there. (Taken for a gap, such a
 * photo was warped whole, laid down in whole-pixel steps, with a trace of black along the edge.)
 */
const ROUNDING = 0.15

/**
 * True when the transformed clip (base size bw×bh canvas px) covers the whole canvas in
 * every frame of the window, i.e. every canvas corner maps inside the clip.
 */
export function coversCanvas(
  m: ClipMotion,
  bw: number,
  bh: number,
  win: ClipWindow,
  fps: number,
  /** How far an edge may miss the canvas edge, in canvas px. */
  slack = 0.01,
): boolean {
  const corners = [
    [0, 0],
    [CANVAS_W, 0],
    [0, CANVAS_H],
    [CANVAS_W, CANVAS_H],
  ] as const
  for (const us of sampleTimes(win, fps)) {
    const cx = m.cx.at(us)
    const cy = m.cy.at(us)
    const z = m.z.at(us)
    const th = m.rot.at(us)
    const c = Math.cos(th)
    const s = Math.sin(th)
    const hw = (bw * z) / 2 + slack
    const hh = (bh * z) / 2 + slack
    for (const [u, v] of corners) {
      const dx = u - cx
      const dy = v - cy
      if (Math.abs(dx * c + dy * s) > hw || Math.abs(dy * c - dx * s) > hh) return false
    }
  }
  return true
}

const isStatic = (s: Signal): boolean => s.constant !== undefined

/** Range of a signal over the window. */
function windowRange(s: Signal, win: ClipWindow, fps: number): { min: number; max: number } {
  if (s.constant !== undefined) return { min: s.constant, max: s.constant }
  let min = Infinity
  let max = -Infinity
  for (const us of sampleTimes(win, fps)) {
    const v = s.at(us)
    if (v < min) min = v
    if (v > max) max = v
  }
  // Include easing overshoot between frames.
  const r = signalRange(s, framesToUs(win.head + win.frames, fps), fps)
  return { min: Math.min(min, r.min), max: Math.max(max, r.max) }
}

/* ------------------------------------------------------------------ sprites */

/** A sprite stream ready for `overlay`, with its centre position in export px. */
export interface Sprite {
  label: string
  /** Overlay x/y expressions (top-left); `frame` counts the frames of the sprite from 0. */
  x: (frame: string) => string
  y: (frame: string) => string
  /** True when x/y change over time (overlay needs eval=frame). */
  animated: boolean
}

/** Input description shared by main-track and overlay sprites. */
export interface SpriteInput {
  clip: MediaClip | StickerClip
  src: VisualSource
  win: ClipWindow
  /** Scale-1 size on the canvas (canvas px). */
  base: { w: number; h: number }
  motion: ClipMotion
  /** Effects applied to the sprite pixels (overlay clips); empty for main clips. */
  effects: readonly ResolvedEffect[]
  /** Split off a copy of the decoded frames for a blurred background fill. */
  wantFill: boolean
  /** It moves, grows or turns at some time: placed by fractions of a pixel. */
  glides: boolean
  /** Keep still-image transparency (overlay tracks). */
  keepAlpha: boolean
}

/** Pre stage for a sticker: fit into the sticker box and pad to an exact square. */
function stickerPre(env: VideoEnv, px: number): (l: string) => string {
  return (l) =>
    env.g.chain(l, [
      filter('scale', {
        w: px,
        h: px,
        force_original_aspect_ratio: 'decrease',
        flags: env.scaler,
        out_color_matrix: 'bt709',
        out_range: 'tv',
      }),
      'format=yuva420p',
      `pad=${px}:${px}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
    ])
}

/* ------------------------------------------------------------------ AI background (matte) */

/** Background σ in canvas px per unit of `ClipBackground.blur` (shared with the preview). */
export const BACKGROUND_BLUR_SIGMA = 0.4
/** Matte feather σ in canvas px per unit of `ClipBackground.feather` (shared with the preview). */
export const MATTE_FEATHER_SIGMA = 0.08

/** The clip's AI background and matte file, when it applies (mode ≠ keep, matte ready). */
export function activeBackground(
  ctx: CompileContext,
  clip: MediaClip | StickerClip,
  forceRemove = false,
): { bg: ClipBackground; matte: string } | undefined {
  if (clip.type === 'sticker') return undefined
  const bg = clip.background
  if (!forceRemove && (!bg || bg.mode === 'keep')) return undefined
  if (!forceRemove && bg?.mode === 'image' && !(bg.assetId && ctx.assets[bg.assetId]))
    return undefined
  const matte = ctx.resolveMatte?.(clip.assetId)
  if (!matte) return undefined
  const base: ClipBackground = bg ?? {
    mode: 'remove',
    color: '#000000',
    blur: 50,
    feather: 0,
  }
  return { bg: forceRemove ? { ...base, mode: 'remove' } : base, matte }
}

/** The clip's printed edge, unless it is off or the picture is cut out. */
function printedBorder(env: VideoEnv, clip: MediaClip): ClipBorder | undefined {
  if (!clip.border || clip.border.width <= 0) return undefined
  return activeBackground(env.ctx, clip, env.subject)?.bg.mode === 'remove'
    ? undefined
    : clip.border
}

/** Matte pre stage: exactly the clip's crop/flip/scale, as 8-bit gray (full range). */
function maskPre(
  env: VideoEnv,
  clip: MediaClip,
  size: { w: number; h: number; region?: Region },
  feather: number,
): (l: string) => string {
  const sigma = feather * MATTE_FEATHER_SIGMA * env.S
  return (l) =>
    env.g.chain(l, [
      'format=gray',
      regionCropFilter(clip, size.region ?? FULL),
      ...flipFilters(clip.transform),
      filter('scale', { w: size.w, h: size.h, flags: 'bilinear' }),
      sigma >= 0.3 ? filter('gblur', { sigma: num(sigma, 3) }) : undefined,
    ])
}

/**
 * A still image cover-fitted to the clip's whole frame, of which `region` (w×h px) is kept,
 * for exactly `frames` frames (pts from 0). Covering the whole frame (not just the region a
 * crop path decodes) keeps the framing identical to the preview's per-layer cover fit.
 */
function imageLayer(
  env: VideoEnv,
  path: string,
  size: { w: number; h: number; region?: Region },
  frames: number,
): string {
  const { g, fps } = env
  const r = size.region ?? FULL
  const fw = even(size.w / Math.max(1e-6, r.x1 - r.x0))
  const fh = even(size.h / Math.max(1e-6, r.y1 - r.y0))
  const x = clamp(Math.round(r.x0 * fw), 0, Math.max(0, fw - size.w))
  const y = clamp(Math.round(r.y0 * fh), 0, Math.max(0, fh - size.h))
  const i = g.input({ path, still: true })
  return g.chain(`${i}:v`, [
    filter('scale', {
      w: fw,
      h: fh,
      force_original_aspect_ratio: 'increase',
      flags: env.scaler,
      out_color_matrix: 'bt709',
      out_range: 'tv',
    }),
    `crop=${fw}:${fh}`,
    fw === size.w && fh === size.h ? undefined : `crop=${size.w}:${size.h}:${x}:${y}`,
    'format=yuv420p',
    `settb=1/${fps}`,
    ...holdStill(frames, fps),
  ])
}

/**
 * Decode a media clip window through its pre stage and, when it has an active AI
 * background, composite it in the clip's own frame space (before geometry): the matte is
 * decoded with the same timing, crop, flips and size, then
 * - remove → `alphamerge` (yuva420p: the caller must composite it as a sprite)
 * - blur / color / image → the subject (alpha = matte) `overlay`ed on that background.
 */
function decodeMedia(
  env: VideoEnv,
  clip: MediaClip,
  src: VisualSource,
  win: ClipWindow,
  size: { w: number; h: number; alpha?: boolean; region?: Region },
): string {
  const { g } = env
  const fg = decode(env, clip, src, win, mediaPre(env, clip, src, size))
  const active = activeBackground(env.ctx, clip, env.subject)
  if (!active) return fg
  const { bg, matte } = active
  const mask = decode(
    env,
    clip,
    { path: matte, kind: src.kind, hdr: false },
    win,
    maskPre(env, clip, size, bg.feather),
  )
  if (bg.mode === 'remove') return g.add([fg, mask], ['alphamerge'])[0]!
  let back: string
  let subject: string
  if (bg.mode === 'blur') {
    const [a, b] = g.pair(fg)
    const sigma = bg.blur * BACKGROUND_BLUR_SIGMA * env.S
    back = sigma >= 0.3 ? g.chain(a, [filter('gblur', { sigma: num(sigma, 3) })]) : a
    subject = b
  } else {
    back =
      bg.mode === 'image'
        ? imageLayer(env, env.ctx.assets[bg.assetId!]!.path, size, win.frames)
        : g.source([
            filter('color', { c: ffColor(bg.color), s: `${size.w}x${size.h}`, r: env.fps }),
            'format=yuv420p',
            `trim=end_frame=${win.frames}`,
          ])
    subject = fg
  }
  const cut = g.add([subject, mask], ['alphamerge'])[0]!
  return g.add(
    [back, cut],
    [filter('overlay', { format: 'yuv420', shortest: 1 }), 'format=yuv420p'],
  )[0]!
}

/**
 * Static pre stage for a media clip: `region` of the (cropped, flipped) frame scaled to
 * w×h export px. `alpha` keeps transparency of stills (logos on overlay tracks); main-track
 * media is always opaque.
 */
function mediaPre(
  env: VideoEnv,
  clip: MediaClip,
  src: VisualSource,
  size: { w: number; h: number; alpha?: boolean; region?: Region },
): (l: string) => string {
  // Crop-then-scale: only pixels that can reach the canvas are resampled. `crop` snaps to
  // whole (even) source px, so framing is exact to within one source pixel.
  const geometry = [
    regionCropFilter(clip, size.region ?? FULL),
    ...flipFilters(clip.transform),
    scaleFilter(env, src, size.w, size.h),
  ]
  return (l) => {
    const scaled = env.g.chain(l, [
      ...geometry,
      ...(src.hdr && src.asset ? tonemapFilters(src.asset) : []),
      src.hdr
        ? undefined
        : size.alpha && src.kind === 'image'
          ? 'format=yuva420p'
          : 'format=yuv420p',
    ])
    const look = { adjustments: clip.adjustments, filter: clip.filter }
    const plain =
      !(look.filter && look.filter.intensity > 0) && adjustmentsNeutral(look.adjustments, env.S)
    if (plain || src.hdr || !size.alpha || src.kind !== 'image') return applyLook(env, scaled, look)
    // Colour filters know no transparency: it is set aside and put back, or a cut-out would
    // stand in a black box.
    const [colour, shape] = env.g.pair(scaled)
    return env.g.add(
      [applyLook(env, colour, look), env.g.chain(shape, ['alphaextract'])],
      ['alphamerge'],
    )[0]!
  }
}

/** Opacity (static or animated) applied to a yuva stream via the alpha LUT. */
function applyOpacity(env: VideoEnv, label: string, opacity: Signal, win: ClipWindow): string {
  if (opacity.constant !== undefined) {
    if (opacity.constant >= 0.999) return label
    return env.g.chain(label, [
      filter('lut', { a: `val*${num(clamp(opacity.constant, 0, 1), 4)}` }),
    ])
  }
  const headUs = framesToUs(win.head, env.fps)
  const id = `lut@${env.g.label('op')}`
  const cmds = sampledCommands({
    target: id,
    command: 'a',
    signal: { constant: undefined, expr: () => '1', at: (us) => clamp(opacity.at(us), 0, 1) },
    fromUs: headUs,
    toUs: headUs + framesToUs(win.frames, env.fps),
    fps: env.fps,
    offsetUs: -headUs,
    format: (v) => `val*${num(v, 3)}`,
  })
  const first = clamp(opacity.at(headUs), 0, 1)
  return env.g.chain(label, [sendcmdFilter(cmds), filter(id, { a: `val*${num(first, 3)}` })])
}

/** A still that turns or grows in steps (stop motion) and holds between them. */
interface Pose {
  /** First frame of the window it is held from. */
  from: number
  z: number
  rot: number
}

/**
 * The poses of a still when they are clearly fewer than its frames: the warp, by far the dearest
 * step, is then worked out once for each. Undefined for motion that goes on in every frame.
 */
export function heldPoses(m: ClipMotion, win: ClipWindow, fps: number): Pose[] | undefined {
  const poses: Pose[] = []
  for (let from = 0; from < win.frames; from++) {
    const us = framesToUs(win.head + from, fps)
    const [z, rot] = [m.z.at(us), m.rot.at(us)]
    const last = poses.at(-1)
    if (last && Math.abs(last.z - z) < 1e-6 && Math.abs(last.rot - rot) < 1e-6) continue
    poses.push({ from, z, rot })
    if (poses.length * 1.5 > win.frames) return undefined
  }
  return poses
}

/** A layer that is drawn over more canvases than this is worked out in a frame of the canvas. */
const LARGEST = 6
/** One that is warped in every frame, where all of it costs time: from this many. */
const LARGE = 1.5
/** The most pixels its visible part gets for each of the canvas, along one side. */
const DETAIL = 1.2

/** How many canvases of pixels all of a layer would take, or half as often as it is long. */
const canvases = (
  m: ClipMotion,
  base: { w: number; h: number },
  win: ClipWindow,
  fps: number,
): number => {
  const box = turnedBox(m, base.w, base.h, 1, win, fps)
  const [across, up] = [box.w / CANVAS_W, box.h / CANVAS_H]
  return Math.max(across * up, across / 2, up / 2)
}

/** The size a clip is scaled to before any warp: its static zoom, or the largest one in the window
 * (capped: beyond 2× the warp upsamples, which costs area without adding detail). */
function prescaled(
  m: ClipMotion,
  base: { w: number; h: number },
  win: ClipWindow,
  fps: number,
  S: number,
): { q: number; PW: number; PH: number } {
  const { max } = windowRange(m.z, win, fps)
  const q = isStatic(m.z) ? Math.max(0.01, max) : clamp(max, 0.05, 2)
  return { q, PW: even(base.w * q * S), PH: even(base.h * q * S) }
}

/** True when anything but the opacity of a clip changes. */
const moves = (m: ClipMotion): boolean => ![m.cx, m.cy, m.z, m.rot].every(isStatic)

/**
 * One pixel, and a trace more: a place exactly between two even pixels (a picture that rests on
 * an odd one) goes to the same of them, whoever does the sum: this program, `perspective` or
 * `overlay`.
 */
const EVEN = 1.0001

/** The even pixel nearest to `x`: `overlay` places 4:2:0 pictures on even pixels only. */
const evenPixel = (x: number): number => 2 * Math.floor((x + 1) / 2)

/**
 * Moves the whole path of a clip by less than a pixel, so that it lies on even pixels where it
 * rests the longest: sharp there, and without a jump on the way.
 */
function settled(
  m: ClipMotion,
  base: { w: number; h: number },
  parts: readonly MotionPart[],
  fps: number,
  S: number,
): ClipMotion {
  const at: { x: number; y: number }[] = []
  for (const part of parts) {
    const { PW, PH } = prescaled(part.motion, base, part.win, fps, S)
    for (let k = 0; k < part.win.frames; k++) {
      const us = framesToUs(part.win.head + k, fps)
      at.push({ x: m.cx.at(us) * S - PW / 2, y: m.cy.at(us) * S - PH / 2 })
    }
  }
  const shift = (values: number[], s: Signal): Signal => {
    let [rest, longest, run] = [0, 1, 1]
    values.forEach((v, i) => {
      run = i > 0 && Math.abs(v - values[i - 1]!) < 1e-3 ? run + 1 : 1
      if (run > longest) [rest, longest] = [v, run]
    })
    const by = longest > 2 ? (evenPixel(rest) - rest) / S : 0
    if (by === 0) return s
    return s.constant !== undefined
      ? constant(s.constant + by)
      : { constant: undefined, expr: (t) => `(${s.expr(t)}+${num(by)})`, at: (us) => s.at(us) + by }
  }
  return {
    ...m,
    cx: shift(
      at.map((p) => p.x),
      m.cx,
    ),
    cy: shift(
      at.map((p) => p.y),
      m.cy,
    ),
  }
}

/**
 * Up to so many frames in which a clip moves, each gets its own place and kernel in the graph;
 * FFmpeg reads that in no time. One that moves for longer is warped by a sum over the time: dearer
 * for each frame, but the graph stays short (a minute of lists takes seconds to read).
 */
const LISTED = 240

/** In how many frames of the window a clip is elsewhere than in the frame before. */
function stepsOf(m: ClipMotion, win: ClipWindow, fps: number): number {
  let n = 0
  for (let k = 1; k < win.frames; k++) {
    const [a, b] = [framesToUs(win.head + k - 1, fps), framesToUs(win.head + k, fps)]
    if (m.cx.at(a) !== m.cx.at(b) || m.cy.at(a) !== m.cy.at(b)) n++
  }
  return n
}

/** Weights of a 3×3 kernel that moves a picture by x/y pixels (−1…1), in 4096ths. */
function shiftKernel(x: number, y: number): string {
  const taps = (f: number): number[] => {
    const n = Math.round(f * 64)
    return [Math.max(0, n), 64 - Math.abs(n), Math.max(0, -n)]
  }
  return taps(y)
    .flatMap((v) => taps(x).map((h) => v * h))
    .join('|')
}

/** Moves the frames of a sprite by fractions of a pixel, each by its own (chroma by half). */
function shiftBy(env: VideoEnv, by: readonly { x: number; y: number }[]): string[] {
  const id = `convolution@${env.g.label('mv')}`
  const of = by.map((p) => [shiftKernel(p.x, p.y), shiftKernel(p.x / 2, p.y / 2)] as const)
  const planes = [0, 1, 1, 0] as const
  const cmds = of.flatMap((k, i) =>
    planes.flatMap((c, plane) =>
      i === 0 || of[i - 1]![c] === k[c]
        ? []
        : [{ t: (i - 0.5) / env.fps, target: id, command: `${plane}m`, arg: k[c] }],
    ),
  )
  const still = shiftKernel(0, 0)
  if (cmds.length === 0 && of[0]![0] === still) return []
  const options = Object.fromEntries(
    planes.flatMap((c, plane) => [
      [`${plane}m`, of[0]![c]],
      [`${plane}rdiv`, num(1 / 4096, 12)],
    ]),
  )
  return [sendcmdFilter(cmds), filter(id, options)].filter((f) => f !== undefined)
}

/** The size that holds a turned w×h rectangle in every frame of the window. */
function turnedBox(
  m: ClipMotion,
  w: number,
  h: number,
  q: number,
  win: ClipWindow,
  fps: number,
): { w: number; h: number } {
  const box = { w: 0, h: 0 }
  for (let k = 0; k < win.frames; k++) {
    const us = framesToUs(win.head + k, fps)
    const [z, rot] = [m.z.at(us) / q, m.rot.at(us)]
    const [c, s] = [Math.abs(Math.cos(rot)), Math.abs(Math.sin(rot))]
    box.w = Math.max(box.w, (w * c + h * s) * z)
    box.h = Math.max(box.h, (w * s + h * c) * z)
  }
  return box
}

/** Clear pixels round a picture: what is outside of it is sampled from them. */
const CLEAR = 4

/** A part w×h of a picture scaled to PW×PH, whose corner is at (ox, oy) of it. */
interface Cut {
  PW: number
  PH: number
  ox: number
  oy: number
  w: number
  h: number
}

/** The printed edge, as far as it is in that part. */
function edgeOf(border: ClipBorder, scale: number, { PW, PH, ox, oy, w, h }: Cut): string[] {
  const t = Math.max(1, Math.round(border.width * scale))
  const sides: [boolean, string][] = [
    [oy < t, `x=0:y=0:w=iw:h=${t - oy}`],
    [oy + h > PH - t, `x=0:y=${PH - t - oy}:w=iw:h=${t}`],
    [ox < t, `x=0:y=0:w=${t - ox}:h=ih`],
    [ox + w > PW - t, `x=${PW - t - ox}:y=0:w=${t}:h=ih`],
  ]
  const color = ffColor(border.color)
  return sides.flatMap(([on, at]) => (on ? [`drawbox=${at}:color=${color}:t=fill`] : []))
}

/** The part of a layer that is on the canvas at some time, and where on it that is. */
function partOf(env: VideoEnv, { motion: m, win, base }: SpriteInput) {
  const { S, fps } = env
  const at = { x0: Infinity, y0: Infinity, x1: 0, y1: 0 }
  for (let k = 0; k < win.frames; k++) {
    const us = framesToUs(win.head + k, fps)
    const [z, rot] = [(m.z.at(us) * S) / 2, m.rot.at(us)]
    const [c, s] = [Math.abs(Math.cos(rot)), Math.abs(Math.sin(rot))]
    const [across, up] = [(base.w * c + base.h * s) * z, (base.w * s + base.h * c) * z]
    const [x, y] = [m.cx.at(us) * S, m.cy.at(us) * S]
    at.x0 = Math.min(at.x0, x - across)
    at.x1 = Math.max(at.x1, x + across)
    at.y0 = Math.min(at.y0, y - up)
    at.y1 = Math.max(at.y1, y + up)
  }
  const x = 2 * clamp(Math.floor(at.x0 / 2) - 1, 0, env.W / 2 - 2)
  const y = 2 * clamp(Math.floor(at.y0 / 2) - 1, 0, env.H / 2 - 2)
  const across = clamp(even(at.x1 + 4) - x, 2, env.W - x)
  const up = clamp(even(at.y1 + 4) - y, 2, env.H - y)
  const seen = warpReach(m, win, fps, {
    W: env.W,
    H: env.H,
    S,
    PW: base.w * S,
    PH: base.h * S,
    q: 1,
  })
  const q = Math.max(
    0.01,
    Math.min(
      windowRange(m.z, win, fps).max,
      (DETAIL * env.W) / ((seen.x1 - seen.x0) * base.w * S),
      (DETAIL * env.H) / ((seen.y1 - seen.y0) * base.h * S),
    ),
  )
  const [PW, PH] = [even(base.w * q * S), even(base.h * q * S)]
  const [ox, w] = snapSpan(seen.x0, seen.x1, PW)
  const [oy, h] = snapSpan(seen.y0, seen.y1, PH)
  // (The warp gives back a frame of the size it was given.)
  const [FW, FH] = [Math.max(across, w + 2 * CLEAR), Math.max(up, h + 2 * CLEAR)]
  return { x, y, across, up, q, PW, PH, ox, oy, w, h, W: FW, H: FH }
}

/**
 * A layer that is larger than the canvas: only the part of the picture that is on it at some time
 * is scaled, gets its edge and is warped. All of it at its full size takes gigabytes, and FFmpeg
 * gives up on one that is twenty times the canvas.
 */
function onCanvas(
  env: VideoEnv,
  s: SpriteInput,
  clip: MediaClip,
  part: ReturnType<typeof partOf>,
): Sprite {
  const { g, S, fps } = env
  const { motion: m, win } = s
  const { q, PW, PH, ox, oy, w, h, W: FW, H: FH } = part
  const headUs = framesToUs(win.head, fps)
  const region = { x0: ox / PW, y0: oy / PH, x1: (ox + w) / PW, y1: (oy + h) / PH }
  const still = s.src.kind === 'image' && win.frames > 1
  const once = !moves(m) && still
  const shot = still ? { ...win, frames: 1 } : win
  let label = decodeMedia(env, clip, s.src, shot, { w, h, region, alpha: s.keepAlpha })
  const border = printedBorder(env, clip)
  if (border) label = g.chain(label, edgeOf(border, q * S, part))
  const key = chromaKeyFilter(clip.chromaKey)
  const T = localTime(headUs, `((in-1)/${fps})`)
  const turned = !isStatic(m.rot) || m.rot.constant !== 0
  label = g.chain(label, [
    key ? key : 'format=yuva420p',
    `pad=${FW}:${FH}:${CLEAR}:${CLEAR}:color=black@0`,
  ])
  label = warp(env, label, {
    still: still && !once,
    frames: once ? 1 : win.frames,
    w: part.across,
    h: part.up,
    pixFmt: 'yuva420p',
    at: (k) => {
      const us = framesToUs(win.head + k, fps)
      return {
        ocx: m.cx.at(us) * S - part.x,
        ocy: m.cy.at(us) * S - part.y,
        scx: PW / 2 - ox + CLEAR,
        scy: PH / 2 - oy + CLEAR,
        z: m.z.at(us) / q,
        theta: m.rot.at(us),
      }
    },
    filters: [
      perspectiveFilter(
        FW,
        FH,
        rotateZoomInverse({
          ocx: `(${m.cx.expr(T)}*${num(S)}-${part.x})`,
          ocy: `(${m.cy.expr(T)}*${num(S)}-${part.y})`,
          scx: num(PW / 2 - ox + CLEAR),
          scy: num(PH / 2 - oy + CLEAR),
          z: `(${m.z.expr(T)}/${num(q)})`,
          theta: turned ? m.rot.expr(T) : undefined,
        }),
      ),
      FW === part.across && FH === part.up ? undefined : `crop=${part.across}:${part.up}:0:0`,
    ],
  })
  const hold = (l: string): string => (once ? g.chain(l, holdStill(win.frames, fps)) : l)
  label =
    m.opacity.constant === undefined
      ? applyOpacity(env, hold(label), m.opacity, win)
      : hold(applyOpacity(env, label, m.opacity, win))
  return { label, animated: false, x: () => String(part.x), y: () => String(part.y) }
}

/**
 * Build a sprite: decoded, looked, keyed, warped (only when scale/rotation animate),
 * opacity applied. Returns the sprite and (optionally) a fill copy of the decoded frames.
 */
export function buildSprite(env: VideoEnv, s: SpriteInput): { sprite: Sprite; fill?: string } {
  const { g, S, fps } = env
  const { clip, motion: m, win } = s
  const headUs = framesToUs(win.head, fps)
  const zStatic = isStatic(m.z)
  const rotStatic = isStatic(m.rot)
  const { q, PW, PH } = prescaled(m, s.base, win, fps, S)
  const steps = s.glides ? stepsOf(m, win, fps) : 0
  const warps = !zStatic || !rotStatic || steps > LISTED
  const poses =
    warps && steps <= LISTED && s.src.kind === 'image' && s.effects.length === 0 && !s.wantFill
      ? heldPoses(m, win, fps)
      : undefined
  /** What is worked out of it: all, or of a larger one what is on the canvas at some time. */
  let cut: Cut | undefined
  if (clip.type !== 'sticker' && s.effects.length === 0 && !s.wantFill) {
    const size = canvases(m, s.base, win, fps)
    const straight = !warps && m.rot.constant === 0
    if (straight && size > 1) {
      const o = { W: env.W, H: env.H, S, PW, PH, q }
      const seen = warpReach(m, win, fps, o)
      const [ox, w] = evenSpan(seen.x0, seen.x1, PW)
      const [oy, h] = evenSpan(seen.y0, seen.y1, PH)
      if (w * h < 0.9 * PW * PH) cut = { PW, PH, ox, oy, w, h }
    } else if (size > (warps && !poses ? 1 : LARGEST)) {
      const part = partOf(env, s)
      if (size > LARGEST || part.W * part.H < 0.9 * size * env.W * env.H)
        return { sprite: onCanvas(env, s, clip, part) }
    }
  }
  const [w, h] = cut ? [cut.w, cut.h] : [PW, PH]
  /** How far its middle is from that of the whole picture. */
  const aside = cut ? { x: cut.ox + (w - PW) / 2, y: cut.oy + (h - PH) / 2 } : { x: 0, y: 0 }
  // A still that keeps its size and tilt is worked out once, then held.
  const still = s.src.kind === 'image' && s.effects.length === 0 && !s.wantFill && win.frames > 1
  const once = still && !warps
  // One picture until it is warped: for each pose or frame, or once for all of them.
  const shot = still ? { ...win, frames: 1 } : win
  let label: string
  if (clip.type === 'sticker') {
    label = decode(env, clip, s.src, shot, stickerPre(env, PW))
  } else {
    const region = cut && {
      x0: cut.ox / PW,
      y0: cut.oy / PH,
      x1: (cut.ox + w) / PW,
      y1: (cut.oy + h) / PH,
    }
    label = decodeMedia(env, clip, s.src, shot, { w, h, region, alpha: s.keepAlpha })
  }
  let fill: string | undefined
  if (s.wantFill) [label, fill] = g.pair(label)
  const border = clip.type === 'sticker' ? undefined : printedBorder(env, clip)
  if (border && cut) label = g.chain(label, edgeOf(border, q * S, cut))
  else if (border) {
    const t = Math.max(1, Math.round(border.width * q * S))
    label = g.chain(label, [`drawbox=x=0:y=0:w=iw:h=ih:color=${ffColor(border.color)}:t=${t}`])
  }
  if (s.effects.length > 0) {
    label = applyPixelEffects(g, label, shiftEffects(s.effects, headUs), {
      fps,
      scale: S,
      size: { w: PW, h: PH },
    })
  }
  const key = clip.type === 'sticker' ? undefined : chromaKeyFilter(clip.chromaKey)
  if (key) label = g.chain(label, [key])
  // Warps, rotation and opacity need an alpha plane (chromakey already produces one).
  const needsAlpha =
    s.glides || !rotStatic || !zStatic || m.rot.constant !== 0 || m.opacity.constant !== 1
  if (needsAlpha && !key && clip.type !== 'sticker') label = g.chain(label, ['format=yuva420p'])
  // perspective counts its frames from 1
  const T = localTime(headUs, `((in-1)/${fps})`)
  const posed = (of: (p: Pose) => number): string | undefined =>
    poses &&
    piecewise(
      'in',
      poses.slice(1).map((_, i) => i + 2),
      poses.map((p) => num(of(p))),
    )
  // The frame of the sprite: padded with transparency, so that turning it, or moving it by a
  // fraction of a pixel, samples transparent pixels outside of it.
  // (`pad` moves an odd offset by a pixel: a multiple of 4 more keeps the sprite in the middle.)
  const box = turnedBox(m, w, h, q, win, fps)
  const BW = s.glides ? w + 4 * Math.ceil(Math.max(4, box.w + 6 - w) / 4) : w
  const BH = s.glides ? h + 4 * Math.ceil(Math.max(4, box.h + 6 - h) / 4) : h
  /** Where its top left corner belongs, in fractions of a pixel. */
  const left = (t: string): string => `(${m.cx.expr(t)}*${num(S)}-${num(BW / 2 - aside.x)})`
  const top = (t: string): string => `(${m.cy.expr(t)}*${num(S)}-${num(BH / 2 - aside.y)})`
  if (warps) {
    const rotating = !rotStatic || m.rot.constant !== 0
    // What `overlay` cannot place, unless one warp serves several frames.
    const rest = (of: string): string => (poses ? '' : `+mod(${of}+${EVEN},2)-${EVEN}`)
    label = g.chain(label, [`pad=${BW}:${BH}:(ow-iw)/2:(oh-ih)/2:color=black@0`])
    const frames = poses?.length ?? win.frames
    label = warp(env, label, {
      still: still && frames > 1,
      frames,
      w: BW,
      h: BH,
      pixFmt: 'yuva420p',
      at: (k) => {
        const us = framesToUs(win.head + (poses ? poses[k]!.from : k), fps)
        const over = (v: number): number => (poses ? 0 : v - 2 * Math.floor((v + EVEN) / 2))
        return {
          ocx: BW / 2 + over(m.cx.at(us) * S - BW / 2 + aside.x),
          ocy: BH / 2 + over(m.cy.at(us) * S - BH / 2 + aside.y),
          scx: BW / 2,
          scy: BH / 2,
          z: m.z.at(us) / q,
          theta: m.rot.at(us),
        }
      },
      filters: [
        perspectiveFilter(
          BW,
          BH,
          rotateZoomInverse({
            ocx: `(${num(BW / 2)}${rest(left(T))})`,
            ocy: `(${num(BH / 2)}${rest(top(T))})`,
            scx: num(BW / 2),
            scy: num(BH / 2),
            z: zStatic
              ? num(m.z.constant! / q)
              : (posed((p) => p.z / q) ?? `(${m.z.expr(T)}/${num(q)})`),
            theta: rotating
              ? rotStatic
                ? num(m.rot.constant!)
                : (posed((p) => p.rot) ?? m.rot.expr(T))
              : undefined,
          }),
        ),
      ],
    })
    label = g.chain(label, [
      ...(poses
        ? [
            `setpts='${piecewise(
              'N',
              poses.slice(1).map((_, i) => i + 1),
              poses.map((p) => String(p.from)),
            )}'`,
            // Before `fps`, which would let the last pose go at the end of the stream.
            `tpad=stop_mode=clone:stop=${win.frames - poses.at(-1)!.from}`,
            `fps=${fps}`,
            `trim=end_frame=${win.frames}`,
          ]
        : []),
    ])
  } else if (m.rot.constant !== 0) {
    const a = num(m.rot.constant!)
    label = g.chain(label, [
      filter('rotate', {
        a,
        ow: s.glides ? BW : `rotw(${a})`,
        oh: s.glides ? BH : `roth(${a})`,
        c: 'none',
        bilinear: 1,
      }),
    ])
  } else if (s.glides) {
    label = g.chain(label, [`pad=${BW}:${BH}:(ow-iw)/2:(oh-ih)/2:color=black@0`])
  }
  const hold = (l: string): string => (once ? g.chain(l, holdStill(win.frames, fps)) : l)
  label =
    m.opacity.constant === undefined
      ? applyOpacity(env, hold(label), m.opacity, win)
      : hold(applyOpacity(env, label, m.opacity, win))
  const animated = !isStatic(m.cx) || !isStatic(m.cy)
  if (!s.glides) {
    const by = (v: number): string => (v ? `+${num(v)}` : '')
    const x = `${num(m.cx.constant!)}*${num(S)}-overlay_w/2${by(aside.x)}`
    const y = `${num(m.cy.constant!)}*${num(S)}-overlay_h/2${by(aside.y)}`
    return { sprite: { label, animated, x: () => x, y: () => y }, fill }
  }
  if (warps && !poses) {
    // The same sum as in the warp, so that both change to the next even pixel in the same frame.
    const place = (of: (t: string) => string) => (frame: string) =>
      `2*floor((${of(localTime(headUs, `(${frame}/${fps})`))}+${EVEN})/2)`
    return { sprite: { label, animated, x: place(left), y: place(top) }, fill }
  }
  const at = Array.from({ length: win.frames }, (_, k) => {
    const us = framesToUs(win.head + k, fps)
    return { x: m.cx.at(us) * S - BW / 2 + aside.x, y: m.cy.at(us) * S - BH / 2 + aside.y }
  })
  const by = at.map((p) => ({ x: p.x - evenPixel(p.x), y: p.y - evenPixel(p.y) }))
  label = g.chain(label, shiftBy(env, by))
  const place = (values: number[]) => (frame: string) =>
    piecewise(
      frame,
      values.slice(1).map((_, i) => i + 1),
      values.map((v) => num(evenPixel(v))),
    )
  const sprite: Sprite = {
    label,
    animated,
    x: place(at.map((p) => p.x)),
    y: place(at.map((p) => p.y)),
  }
  return { sprite, fill }
}

/** Shift effect windows into stream time (clip-local minus the window head). */
export function shiftEffects(effects: readonly ResolvedEffect[], headUs: number): ResolvedEffect[] {
  if (headUs <= 0) return [...effects]
  return effects
    .map((e) => ({ ...e, start: e.start - headUs, end: e.end - headUs }))
    .filter((e) => e.end > 0)
}

/* ------------------------------------------------------------------ main-track clip */

/** Background behind a main clip that does not cover the canvas. */
function background(
  env: VideoEnv,
  fill: string | undefined,
  frames: number,
  color: string,
): string {
  const { g, W, H, fps } = env
  if (fill) {
    // Blurred cover-fill computed at ¼ resolution (16× fewer pixels; a heavy blur hides it).
    const w = even(W / 4)
    const h = even(H / 4)
    return g.chain(fill, [
      filter('scale', { w, h, force_original_aspect_ratio: 'increase', flags: 'fast_bilinear' }),
      `crop=${w}:${h}`,
      'boxblur=luma_radius=12:luma_power=2:chroma_radius=6:chroma_power=2',
      'format=yuv420p',
      filter('scale', { w: W, h: H, flags: 'bilinear' }),
    ])
  }
  return g.source([
    filter('color', { c: ffColor(color), s: `${W}x${H}`, r: fps }),
    'format=yuv420p',
    `trim=end_frame=${frames}`,
  ])
}

/**
 * The part of a prescaled frame (PW×PH export px, normalised 0..1) that a covering warp
 * samples in any frame of the window: the inverse-mapped canvas corners, unioned over every
 * frame, padded by 2 px for bilinear taps and sub-frame easing.
 */
export function warpReach(
  m: ClipMotion,
  win: ClipWindow,
  fps: number,
  o: { W: number; H: number; S: number; PW: number; PH: number; q: number },
): Region {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  const corners = [
    [0, 0],
    [o.W, 0],
    [0, o.H],
    [o.W, o.H],
  ] as const
  for (let k = 0; k < win.frames; k++) {
    const us = framesToUs(win.head + k, fps)
    const placement = {
      ocx: m.cx.at(us) * o.S,
      ocy: m.cy.at(us) * o.S,
      scx: o.PW / 2,
      scy: o.PH / 2,
      z: m.z.at(us) / o.q,
      theta: m.rot.at(us),
    }
    for (const [u, v] of corners) {
      const p = inverseAffinePoint(u, v, placement)
      x0 = Math.min(x0, p.x)
      y0 = Math.min(y0, p.y)
      x1 = Math.max(x1, p.x)
      y1 = Math.max(y1, p.y)
    }
  }
  return clampRegion(
    { x0: x0 / o.PW, y0: y0 / o.PH, x1: x1 / o.PW, y1: y1 / o.PH },
    2 / o.PW,
    2 / o.PH,
  )
}

/** Render a main-track clip window to exactly `win.frames` W×H yuv420p frames (pts from 0). */
export function renderMainClip(
  env: VideoEnv,
  clip: MediaClip,
  win: ClipWindow,
  project: { background: string; backgroundBlur: boolean },
): string | undefined {
  const { g, W, H, S, fps, ctx } = env
  const src = resolveSource(ctx, clip)
  if (!src) return undefined
  const headUs = framesToUs(win.head, fps)
  const effects = resolveEffects(clip.effects, clip.duration, (r) => ctx.resolveEffect(r))
  const cs = croppedSize(src, clip)
  const base = fitSize(clip.fit, cs.w, cs.h)
  const m = clipMotion(clip, effects, base.w, ctx)
  const cutout = activeBackground(ctx, clip, env.subject)
  if (env.subject && !cutout) return transparent(env, win.frames)
  const opaque =
    m.opacity.constant !== undefined &&
    m.opacity.constant >= 0.999 &&
    !clip.chromaKey?.enabled &&
    !printedBorder(env, clip) &&
    cutout?.bg.mode !== 'remove'
  const covers = opaque && coversCanvas(m, base.w, base.h, win, fps, ROUNDING)
  let label: string
  if (covers && isStatic(m.cx) && isStatic(m.cy) && isStatic(m.z) && m.rot.constant === 0) {
    // crop path: only the canvas window of the zoomed frame is cropped out of the source and
    // scaled straight to W×H.
    const z = m.z.constant!
    const zw = base.w * z
    const zh = base.h * z
    const x0 = clamp(zw / 2 - m.cx.constant!, 0, Math.max(0, zw - CANVAS_W))
    const y0 = clamp(zh / 2 - m.cy.constant!, 0, Math.max(0, zh - CANVAS_H))
    const region = {
      x0: x0 / zw,
      y0: y0 / zh,
      x1: Math.min(1, (x0 + CANVAS_W) / zw),
      y1: Math.min(1, (y0 + CANVAS_H) / zh),
    }
    label = decodeMedia(env, clip, src, win, { w: W, h: H, region })
  } else if (covers) {
    // perspective path: prescale to the largest zoom (so zoomed frames keep detail), but
    // never beyond the source's own resolution (that adds area, not detail) nor 1.5×; the
    // frame must still cover the output. Only the source window the warp ever samples
    // (union over all frames) is cropped, scaled and warped.
    const zr = windowRange(m.z, win, fps)
    const detail = Math.min(zr.max, 1.5, cs.w / (base.w * S))
    const q = Math.max(detail, W / (base.w * S), H / (base.h * S))
    const PW = base.w * q * S
    const PH = base.h * q * S
    const reach = warpReach(m, win, fps, { W, H, S, PW, PH, q })
    const [ox, BW] = snapSpan(reach.x0, reach.x1, PW)
    const [oy, BH] = snapSpan(reach.y0, reach.y1, PH)
    // the crop selects exactly the whole-pixel window that is then scaled 1:1 to BW×BH, so
    // the warp's centre offset (ox, oy) is exact.
    const region = { x0: ox / PW, y0: oy / PH, x1: (ox + BW) / PW, y1: (oy + BH) / PH }
    const still = src.kind === 'image' && win.frames > 1
    const shot = still ? { ...win, frames: 1 } : win
    const decoded = decodeMedia(env, clip, src, shot, { w: BW, h: BH, region })
    // perspective's output is its input size: pad up to the canvas if the window is smaller.
    const FW = Math.max(W, BW)
    const FH = Math.max(H, BH)
    const T = localTime(headUs, `((in-1)/${fps})`)
    const rotating = !isStatic(m.rot) || m.rot.constant !== 0
    label = warp(env, decoded, {
      still,
      frames: win.frames,
      w: W,
      h: H,
      pixFmt: 'yuv420p',
      at: (k) => {
        const us = framesToUs(win.head + k, fps)
        return {
          ocx: m.cx.at(us) * S,
          ocy: m.cy.at(us) * S,
          scx: PW / 2 - ox,
          scy: PH / 2 - oy,
          z: m.z.at(us) / q,
          theta: m.rot.at(us),
        }
      },
      before: FW > BW || FH > BH ? `pad=${FW}:${FH}:0:0` : undefined,
      filters: [
        perspectiveFilter(
          FW,
          FH,
          rotateZoomInverse({
            ocx: `(${m.cx.expr(T)}*${num(S)})`,
            ocy: `(${m.cy.expr(T)}*${num(S)})`,
            scx: num(PW / 2 - ox),
            scy: num(PH / 2 - oy),
            z: `(${m.z.expr(T)}/${num(q)})`,
            theta: rotating ? m.rot.expr(T) : undefined,
          }),
          { interpolation: 'linear' },
        ),
        FW === W && FH === H ? undefined : `crop=${W}:${H}:0:0`,
      ],
    })
  } else {
    const { sprite, fill } = buildSprite(env, {
      clip,
      src,
      win,
      base,
      motion: moves(m) ? settled(m, base, [{ win, motion: m }], fps, S) : m,
      glides: moves(m),
      effects: [],
      wantFill: project.backgroundBlur && !env.subject,
      keepAlpha: false,
    })
    const bg = env.subject
      ? transparent(env, win.frames)
      : background(env, fill, win.frames, project.background)
    const frame = frameAt(fps)
    label = g.add(
      [bg, sprite.label],
      [
        filter('overlay', {
          x: sprite.x(frame),
          y: sprite.y(frame),
          eval: sprite.animated ? 'frame' : 'init',
          format: 'yuv420',
        }),
      ],
    )[0]!
  }
  if (env.subject) return g.chain(label, ['setsar=1', 'format=yuva420p'])
  label = applyPixelEffects(g, label, shiftEffects(effects, headUs), {
    fps,
    scale: S,
    size: { w: W, h: H },
  })
  return g.chain(label, ['setsar=1', 'format=yuv420p'])
}

/** Fully transparent canvas frames (subject pass). */
export function transparent(env: VideoEnv, frames: number): string {
  return env.g.source([
    filter('color', { c: 'black@0', s: `${env.W}x${env.H}`, r: env.fps }),
    'format=yuva420p',
    `trim=end_frame=${frames}`,
  ])
}

/* ------------------------------------------------------------------ overlay-track clip */

/** A colour as 8-bit limited-range BT.709 (`drawbox` would convert it with BT.601). */
export function yuvOf(hex: string): { y: number; u: number; v: number } {
  const n = Number.parseInt(hex.slice(1, 7), 16)
  const [r, g, b] = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return {
    y: Math.round(16 + 219 * y),
    u: Math.round(128 + (224 * (b - y)) / 1.8556),
    v: Math.round(128 + (224 * (r - y)) / 1.5748),
  }
}

/** Pictures without a clear spot: photos, and the paper a handmade reel is laid on. */
const solidPicture = (asset: CompileAsset | undefined): boolean =>
  asset?.paper ? asset.paper.as === 'sheet' : /^image\/(jpe?g|hei[cf])$/.test(asset?.mime ?? '')

/** True when nothing below an overlay clip can be seen in any frame of the window. */
export function coversEverything(
  env: VideoEnv,
  clip: MediaClip | StickerClip,
  win: ClipWindow,
): boolean {
  // Its page is painted over all there is, however small the piece on it.
  if (clip.type !== 'sticker' && clip.backdrop) return resolveSource(env.ctx, clip) !== undefined
  if (clip.type !== 'image' || clip.blendMode !== 'normal' || clip.chromaKey?.enabled) return false
  const src = resolveSource(env.ctx, clip)
  if (!src || !solidPicture(src.asset) || clip.effects.length > 0) return false
  if (activeBackground(env.ctx, clip)?.bg.mode === 'remove') return false
  const cs = croppedSize(src, clip)
  const base = fitSize(clip.fit, cs.w, cs.h)
  const m = clipMotion(clip, [], base.w, env.ctx)
  return (m.opacity.constant ?? 0) >= 0.999 && coversCanvas(m, base.w, base.h, win, env.fps)
}

/** Composite an overlay-track clip (video/image/sticker) onto `comp`. */
export function renderOverlayClip(
  env: VideoEnv,
  below: string,
  clip: MediaClip | StickerClip,
  win: ClipWindow,
  windowStart: number,
  compFrames: number,
): string {
  const { fps, ctx } = env
  const src = resolveSource(ctx, clip)
  if (!src) return below
  const comp =
    clip.type !== 'sticker' && clip.backdrop
      ? env.g.chain(below, [
          filter('lutyuv', {
            ...yuvOf(clip.backdrop),
            enable: `between(n,${win.start - windowStart},${win.start - windowStart + win.frames - 1})`,
          }),
        ])
      : below
  const effects =
    clip.type === 'sticker'
      ? []
      : resolveEffects(clip.effects, clip.duration, (r) => ctx.resolveEffect(r))
  const base =
    clip.type === 'sticker'
      ? { w: STICKER_BOX, h: STICKER_BOX }
      : (() => {
          const cs = croppedSize(src, clip)
          return fitSize(clip.fit, cs.w, cs.h)
        })()
  const m = clipMotion(clip, effects, base.w, ctx)
  const mode = clip.type === 'sticker' ? 'normal' : clip.blendMode
  // A still that grows from small to large is worked out in parts, each at the size it has.
  const inParts = clip.type === 'image' && mode === 'normal' && effects.length === 0
  const parts = (inParts ? motionParts(m, base, win, fps) : undefined) ?? [{ win, motion: m }]
  const glides = moves(m)
  const path = glides ? settled(m, base, parts, fps, env.S) : m
  const layer = { clip, src, base, effects, glides }
  return parts.reduce((cur, part) => {
    const us = framesToUs(part.win.head, fps)
    // (A part that stands still has its place as a constant.)
    const placed = (own: Signal, s: Signal): Signal => (isStatic(own) ? constant(s.at(us)) : s)
    const motion = {
      ...part.motion,
      cx: placed(part.motion.cx, path.cx),
      cy: placed(part.motion.cy, path.cy),
    }
    const blend = { mode, compFrames }
    return overlayPart(env, cur, layer, { win: part.win, motion }, windowStart, blend)
  }, comp)
}

/** A stretch of a layer's time with its motion in it. */
interface MotionPart {
  win: ClipWindow
  motion: ClipMotion
}

/** Shorter stretches are not worth a decode of their own. */
const PART_MIN = 4

/**
 * Splits the time of a still that changes size: where it stands still it needs no warp, where
 * it is small a small one does, and where it is off the canvas it is not drawn. Undefined when
 * there is nothing to gain.
 */
export function motionParts(
  m: ClipMotion,
  base: { w: number; h: number },
  win: ClipWindow,
  fps: number,
): MotionPart[] | undefined {
  if (isStatic(m.z) || !isStatic(m.rot) || m.rot.constant !== 0 || win.frames < 2 * PART_MIN)
    return undefined
  const at = Array.from({ length: win.frames }, (_, k) => {
    const us = framesToUs(win.head + k, fps)
    return { x: m.cx.at(us), y: m.cy.at(us), z: m.z.at(us) }
  })
  const top = Math.max(...at.map((p) => p.z))
  // Of one that is larger than the canvas finer steps are worth it.
  const [step, last] = canvases(m, base, win, fps) > LARGE ? [2, 11] : [1, 3]
  type Pose = (typeof at)[number]
  const same = (a: Pose | undefined, b: Pose): boolean =>
    !!a && Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) < 1e-3 && Math.abs(a.z - b.z) < 1e-6
  /** 'off', 'still', or how many halvings below its largest size. */
  const kind = at.map((p, k): string => {
    const [w, h] = [(base.w * p.z) / 2 + 2, (base.h * p.z) / 2 + 2]
    if (p.x + w < 0 || p.x - w > CANVAS_W || p.y + h < 0 || p.y - h > CANVAS_H) return 'off'
    if (same(at[k - 1], p) || (at[k + 1] && same(at[k + 1], p))) return 'still'
    return String(Math.min(last, Math.floor(step * Math.log2(top / Math.max(p.z, 1e-6)))))
  })
  const runs: { kind: string; from: number; to: number }[] = []
  kind.forEach((k, i) => {
    const last = runs.at(-1)
    const held = last?.kind === 'still' && k === 'still' && !same(at[i - 1], at[i]!)
    if (last?.kind === k && !held) last.to = i + 1
    else runs.push({ kind: k, from: i, to: i + 1 })
  })
  // A short one goes with a moving neighbour, at the larger size of the two.
  const moves = (r: { kind: string } | undefined): boolean =>
    !!r && r.kind !== 'off' && r.kind !== 'still'
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!
    if (r.kind === 'off' || r.to - r.from >= PART_MIN) continue
    if (r.kind === 'still') r.kind = '0'
    const j = moves(runs[i - 1]) ? i - 1 : moves(runs[i + 1]) ? i + 1 : undefined
    if (j === undefined) continue
    const n = runs[j]!
    const first = Math.min(i, j)
    runs.splice(first, 2, {
      kind: '0',
      from: Math.min(r.from, n.from),
      to: Math.max(r.to, n.to),
    })
    i = first - 1
  }
  if (runs.length === 1 && runs[0]!.kind !== 'still') return undefined
  return runs.flatMap(({ kind: k, from, to }) => {
    if (k === 'off') return []
    const p = at[from]!
    return [
      {
        win: { start: win.start + from, frames: to - from, head: win.head + from },
        motion:
          k === 'still' ? { ...m, cx: constant(p.x), cy: constant(p.y), z: constant(p.z) } : m,
      },
    ]
  })
}

/** Draws a stretch of an overlay clip over `comp`. */
function overlayPart(
  env: VideoEnv,
  comp: string,
  layer: Pick<SpriteInput, 'clip' | 'src' | 'base' | 'effects' | 'glides'>,
  { win, motion }: MotionPart,
  windowStart: number,
  blend: { mode: MediaClip['blendMode']; compFrames: number },
): string {
  const { g, fps } = env
  const { sprite } = buildSprite(env, {
    ...layer,
    win,
    motion,
    wantFill: false,
    keepAlpha: true,
  })
  const a = win.start - windowStart
  const b = a + win.frames
  const { mode } = blend
  if (mode === 'normal') {
    const off = a / fps
    // Rounded up: setpts cuts off the fraction, and 240.99999 frames would be one too early.
    const shift = Math.ceil(off * 1e6 - 1e-3) / 1e6
    const placed = g.chain(sprite.label, [off > 0 ? `setpts=PTS+${num(shift)}/TB` : undefined])
    // overlay's t is comp time.
    const frame = frameAt(fps, a)
    return g.add(
      [comp, placed],
      [
        filter('overlay', {
          x: sprite.x(frame),
          y: sprite.y(frame),
          eval: sprite.animated ? 'frame' : 'init',
          format: 'yuv420',
          eof_action: 'pass',
          repeatlast: 0,
          enable: `between(n,${a},${b - 1})`,
        }),
      ],
    )[0]!
  }
  return blendWindow(env, comp, sprite, mode, {
    a,
    b,
    compFrames: blend.compFrames,
  })
}

const BLEND_MODES = {
  screen: 'screen',
  multiply: 'multiply',
  overlay: 'overlay',
  lighten: 'lighten',
  darken: 'darken',
  add: 'addition',
} as const

/**
 * Non-normal blend mode over comp frames [a, b): only that window is cut out (split + trim,
 * no pixel cost elsewhere), blended in RGB with the sprite's alpha as the mask, and
 * concatenated back.
 */
function blendWindow(
  env: VideoEnv,
  comp: string,
  sprite: Sprite,
  mode: keyof typeof BLEND_MODES,
  w: { a: number; b: number; compFrames: number },
): string {
  const { g, W, H, fps } = env
  const parts: string[] = []
  const needPre = w.a > 0
  const needPost = w.b < w.compFrames
  const [preL, midL, postL] = (() => {
    const n = 1 + (needPre ? 1 : 0) + (needPost ? 1 : 0)
    const ls = g.split(comp, n)
    let i = 0
    return [needPre ? ls[i++] : undefined, ls[i++]!, needPost ? ls[i++] : undefined]
  })()
  if (preL) parts.push(g.chain(preL, [`trim=end_frame=${w.a}`]))
  const mid = g.chain(midL, [`trim=start_frame=${w.a}:end_frame=${w.b}`, 'setpts=PTS-STARTPTS'])
  const [m1, m2] = g.pair(mid)
  const canvas = g.source([
    filter('color', { c: 'black@0', s: `${W}x${H}`, r: fps }),
    'format=yuva420p',
    `trim=end_frame=${w.b - w.a}`,
  ])
  const frame = frameAt(fps)
  const placed = g.add(
    [canvas, sprite.label],
    [
      filter('overlay', {
        x: sprite.x(frame),
        y: sprite.y(frame),
        eval: sprite.animated ? 'frame' : 'init',
        format: 'yuv420',
      }),
    ],
  )[0]!
  const [sc1, sc2] = g.pair(placed)
  const top = g.chain(sc1, ['format=gbrp'])
  const bottom = g.chain(m1, ['format=gbrp'])
  const blended = g.add(
    [bottom, top],
    [filter('blend', { all_mode: BLEND_MODES[mode] }), 'format=yuv420p'],
  )[0]!
  const mask = g.chain(sc2, ['alphaextract'])
  const withAlpha = g.add([blended, mask], ['alphamerge'])[0]!
  parts.push(g.add([m2, withAlpha], [filter('overlay', { format: 'yuv420' })])[0]!)
  if (postL) parts.push(g.chain(postL, [`trim=start_frame=${w.b}`, 'setpts=PTS-STARTPTS']))
  return g.concatCfr(parts, fps)
}
