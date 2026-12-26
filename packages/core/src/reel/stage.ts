/**
 * What every form of a reel (signatures.ts, quick.ts, collage.ts) is made with: the shots as a
 * form sees them, pieces of pictures laid over them, colours out of the pictures, and type.
 */
import { clone } from '../ops/errors.ts'
import { insertTextClip } from '../ops/insert.ts'
import { coverSize } from '../ops/kenburns.ts'
import { mainTrackLayout, type MainLayoutEntry } from '../ops/project.ts'
import { fitText, textBlock } from '../ops/textfit.ts'
import {
  contrastRatio,
  luminance,
  removeTexts,
  roomyTextTrack,
  textSpans,
} from '../ops/textlayout.ts'
import type {
  Asset,
  Easing,
  MediaClip,
  Origin,
  Project,
  TextClip,
  TextStyle,
  Us,
} from '../schema.ts'
import type { ConceptId } from './concept.ts'
import {
  clamp,
  H,
  lay,
  layerOf,
  poseAt,
  PREFIX,
  setPoses,
  TYPE,
  W,
  wholeFrame,
  type Pose,
} from './layers.ts'
import { readAt } from './film.ts'
import { hueOf, type PictureRead } from './read.ts'

/** What an edit wants from its idea's form. */
export interface Signature {
  id: ConceptId
  /** Shots where something new begins, or the peak: the form comes back there. */
  turns: readonly number[]
  /** Words may be added that say what is seen (they are English). */
  words?: boolean
  /** The pictures go by quickly: the form runs through all of them. */
  fast?: boolean
  /** Another take may look different. */
  seed?: number
}

export interface SignatureRun {
  assets: Readonly<Record<string, Asset>>
  beats: readonly Us[]
  beat: Us
  origin: Origin
  /** The text over the opening; `set` when the creator styled it: then it stays as it is. */
  title?: { id: string; set: boolean; asked: boolean } | undefined
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Shot {
  e: MainLayoutEntry
  clip: MediaClip
  read?: PictureRead
  /** The picture's size where it just fills the canvas. */
  w: number
  h: number
  /** The point to look at, 0..1 of the picture. */
  fx: number
  fy: number
  subject?: { x: number; y: number; w: number; h: number }
  /** A video. */
  moving: boolean
  /** Shown in a way the geometry here does not cover: no form goes on it. */
  fixed: boolean
  /** The style never goes along a photo. */
  still?: boolean
}

export const FULL: Rect = { x: 0, y: 0, w: W, h: H }
/** The picture is always seen by itself for at least this long in its own shot. */
export const ALONE: Us = 700_000
/** A title is up for at least this long; without the time it stays the usual one. */
export const READABLE: Us = 900_000
/** A form that is there for less than this is a flicker. */
export const SEEN: Us = 500_000

/* ------------------------------------------------------------------ pieces of pictures */

/** The part of a picture inside `rect`, with the picture standing at `pose`. */
export const windowOn = (c: MediaClip, s: Shot, pose: Pose, at: Rect): MediaClip => {
  const [w, h] = [s.w * pose.s, s.h * pose.s]
  // Where the picture ends inside of it, the window does too.
  const [x0, x1] = [Math.max(at.x, pose.x - w / 2), Math.min(at.x + at.w, pose.x + w / 2)]
  const [y0, y1] = [Math.max(at.y, pose.y - h / 2), Math.min(at.y + at.h, pose.y + h / 2)]
  const rect = x1 - x0 > 1 && y1 - y0 > 1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : at
  const u = (x: number): number => clamp((x - pose.x) / w + 0.5, 0, 1)
  const v = (y: number): number => clamp((y - pose.y) / h + 0.5, 0, 1)
  c.crop = {
    left: u(rect.x),
    right: 1 - u(rect.x + rect.w),
    top: v(rect.y),
    bottom: 1 - v(rect.y + rect.h),
  }
  c.fit = 'contain'
  setPoses(c, [{ t: 0, pose: placed(rect) }])
  return c
}

/** The pose that puts a clip with the shape of `rect` there. */
export const placed = (r: Rect): Pose => ({
  x: r.x + r.w / 2,
  y: r.y + r.h / 2,
  s: r.w / Math.min(W, (H * r.w) / r.h),
})

/** Where the picture stands when `rect` shows its point of interest, `zoom` times closer than
 * needed to fill it. `at`: where in the rect that point goes, 0..1. */
export const filling = (s: Shot, rect: Rect, zoom = 1, at = { x: 0.5, y: 0.5 }): Pose => {
  const k = Math.max(rect.w / s.w, rect.h / s.h) * zoom
  const [w, h] = [s.w * k, s.h * k]
  const x = rect.x + rect.w * at.x - (s.fx - 0.5) * w
  const y = rect.y + rect.h * at.y - (s.fy - 0.5) * h
  return {
    s: k,
    x: clamp(x, rect.x + rect.w - w / 2, rect.x + w / 2),
    y: clamp(y, rect.y + rect.h - h / 2, rect.y + h / 2),
  }
}

/** The point of a pose that stands still when everything is scaled by a camera. */
export const seenBy = (pose: Pose, cam: { x: number; y: number; k: number }): Pose => ({
  s: pose.s * cam.k,
  x: W / 2 + (pose.x - cam.x) * cam.k,
  y: H / 2 + (pose.y - cam.y) * cam.k,
})

/* ------------------------------------------------------------------ colour */

export const hsl = (h: number, s: number, l: number): string => {
  const f = (n: number): string => {
    const k = (n + h / 30) % 12
    const a = s * Math.min(l, 1 - l)
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}
/** Black or white, whichever reads on `hex`. */
export const inkOn = (hex: string): string => (luminance(hex) > 0.3 ? '#141311' : '#FBF8F2')

/** The picture's own colour, strong and plain enough to stand as a field. */
export const fieldOf = (s: Shot): string => {
  const best = (s.read?.palette ?? [])
    .map((c) => ({ ...hueOf(c.hex), share: c.share }))
    .toSorted(
      (a, b) =>
        b.s * (1 - Math.abs(2 * b.l - 1)) * Math.sqrt(b.share) -
        a.s * (1 - Math.abs(2 * a.l - 1)) * Math.sqrt(a.share),
    )[0]
  if (!best || best.s < 0.08) return '#E9E4DA'
  return hsl(best.h, clamp(best.s * 1.15, 0.3, 0.78), clamp(best.l, 0.36, 0.66))
}
/** Nearly black, with a trace of the picture's darkest colour. */
export const darkOf = (s: Shot): string => {
  const d = (s.read?.palette ?? []).map((c) => hueOf(c.hex)).toSorted((a, b) => a.l - b.l)[0]
  return d ? hsl(d.h, Math.min(d.s, 0.35), 0.055) : '#0D0D0E'
}
/** Black on something light. */
export const INK = '#191714'

/**
 * What the pictures lie on, from their own light and colour: nearly black for a night, white or
 * grey where there is little colour, else a muted tint of the colour they share.
 */
export const paperOf = (st: Stage): string => {
  const reads = st.shots.flatMap((s) => s.read ?? [])
  const mean = (of: (r: PictureRead) => number): number =>
    reads.reduce((n, r) => n + of(r), 0) / (reads.length || 1)
  let [x, y] = [0, 0]
  for (const r of reads)
    for (const { hex, share } of r.palette) {
      const c = hueOf(hex)
      const strong = c.s * (1 - Math.abs(2 * c.l - 1)) * share
      x += Math.cos((c.h * Math.PI) / 180) * strong
      y += Math.sin((c.h * Math.PI) / 180) * strong
    }
  const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
  const [light, colour] = [mean((r) => r.brightness), mean((r) => r.colour)]
  const night = hsl(hue, 0.16, 0.075)
  const paper = !reads.length
    ? '#F4F4F2'
    : light < 0.34
      ? night
      : colour < 0.29
        ? light > 0.52
          ? '#FAFAF8'
          : hsl(hue, 0.05, 0.82)
        : colour < 0.42
          ? hsl(hue, 0.26, 0.89)
          : hsl(hue, 0.3, 0.77)
  // A title the creator has set must be readable on it.
  return [paper, night, '#FAFAF8'].find((c) => st.legible(c)) ?? paper
}

/** A video that fills the canvas at an even pace. */
export const isPlainVideo = (c: MediaClip): boolean =>
  c.fit === 'cover' &&
  !Object.values(c.crop).some(Boolean) &&
  !c.speedRamp.length &&
  !c.reverse &&
  !c.transform.rotation.value &&
  !c.transform.rotation.keyframes.length &&
  !c.transform.flipH &&
  !c.transform.flipV

/* ------------------------------------------------------------------ the reel as a form sees it */

export class Stage {
  readonly shots: readonly Shot[]
  readonly touched = new Set<string>()
  readonly fps: number
  /** The title, for the form to set. */
  readonly title: string | undefined
  /** The least time it takes to read. */
  readonly reading: Us

  readonly p: Project
  readonly run: SignatureRun
  readonly words: boolean

  constructor(p: Project, run: SignatureRun, may: boolean) {
    this.p = p
    this.run = run
    this.words = may
    const hook = this.#hook()
    const words = hook?.text.trim().split(/\s+/).length ?? 0
    // More than a line or two is not a title: it stays as it is, over the form.
    this.title = hook && !run.title?.set && hook.text.length <= 44 ? hook.text : undefined
    this.reading = clamp(words * 260_000, READABLE, 1_700_000)
    this.fps = p.settings.fps
    this.shots = mainTrackLayout(p).flatMap((e): Shot[] => {
      const c = e.clip
      const a = run.assets[c.assetId]
      if ((c.type !== 'image' && c.type !== 'video') || !a?.width || !a.height) return []
      const size = coverSize(a.width, a.height)
      const moving = c.type === 'video'
      // Of a video what counts is the part that is shown, not its poster.
      const read = moving ? readAt(a, c.in, c.in + Math.round(c.duration * c.speed)) : a.read
      const subject = read?.subject ?? (moving ? undefined : a.subject)
      const focus = moving ? undefined : a.subject
      return [
        {
          e,
          clip: c,
          ...(read ? { read } : {}),
          w: size.w,
          h: size.h,
          fx: focus?.fx ?? (subject ? subject.x + subject.w / 2 : 0.5),
          fy: focus?.fy ?? (subject ? subject.y + subject.h / 2 : 0.45),
          ...(subject ? { subject } : {}),
          moving,
          fixed: moving && !isPlainVideo(c),
        },
      ]
    })
  }

  /** What a form over these shots can be made of: the photos, and the one video among them. */
  with(...on: readonly Shot[]): Shot[] {
    if (on.filter((s) => s.moving).length > 1) return []
    return this.shots.filter((s) => !s.moving || (on.includes(s) && !s.fixed))
  }

  frame(t: Us): Us {
    return wholeFrame(t, this.fps)
  }

  /** The time in a shot in which no transition touches it. */
  clear(s: Shot): { from: Us; to: Us } {
    const next = this.shots.find((x) => x.e.index === s.e.index + 1)
    return { from: s.e.start + s.e.overlap, to: s.e.end - (next?.e.overlap ?? 0) }
  }

  /** Nothing of the creator's lies over the picture then. */
  free(from: Us, to: Us): boolean {
    const meets = (a: { start: Us; duration: Us }): boolean =>
      a.start < to && a.start + a.duration > from
    // The title is over the opening, whoever set it.
    const own = from < (this.shots[0]?.e.end ?? 0) ? this.#hook()?.id : undefined
    return (
      !this.p.tracks.some((t) => t.kind === 'overlay' && !t.hidden && t.clips.some(meets)) &&
      !textSpans(this.p).some((s) => meets(s.clip) && s.clip.id !== own)
    )
  }

  /** How long a form can last at the beginning (or the end) of a shot: whole beats if it can. */
  room(s: Shot, want: Us, least: Us = SEEN): Us | undefined {
    const { from, to } = this.clear(s)
    const most = Math.min(want, to - from - ALONE)
    if (s.fixed || s.e.overlap || most < least) return undefined
    return most
  }

  /** Beats (or their halves) in a shot at which a form changes, `n` of them within `long`. */
  steps(from: Us, long: Us, n: number): Us[] {
    const units = [2, 1, 0.5, 0.25].map((k) => k * this.run.beat)
    const on = units.find((u) => u * n <= long * 1.02 && u >= 230_000)
    if (on) {
      const first = this.run.beats.find((b) => b >= from - 40_000) ?? from
      const base = Math.abs(first - from) < 60_000 ? first : from
      return Array.from({ length: n }, (_, i) => this.frame(base + on * (i + 1)))
    }
    return Array.from({ length: n }, (_, i) => this.frame(from + (long * (i + 1)) / n))
  }

  layer(s: Shot, name: string, from: Us, to: Us): MediaClip {
    const c = layerOf(s.clip, name, this.run.origin, from, to - from)
    if (s.moving) {
      // In step with the shot below, and on from its end when that is over.
      const { speed } = s.clip
      c.speed = speed
      const all = this.run.assets[s.clip.assetId]?.duration ?? Infinity
      const at = s.clip.in + Math.round(Math.max(0, from - s.e.start) * speed)
      c.in = Math.max(0, Math.min(at, Math.floor(all - (to - from) * speed)))
    }
    return c
  }

  /**
   * The photo before this one, filling the canvas: what a form over `s` is laid on, so that it
   * never stands on bare ground. None: it is the first, or a video.
   */
  under(s: Shot, from: Us, to: Us, name = 'Before'): MediaClip | undefined {
    const last = this.shots[this.shots.indexOf(s) - 1]
    if (!last || last.moving || last.fixed) return undefined
    const c = this.layer(last, name, from, to)
    windowOn(c, last, filling(last, FULL), FULL)
    const there = placed(FULL)
    setPoses(c, [
      { t: 0, pose: there },
      { t: to - from, pose: { ...there, s: 1.06 } },
    ])
    return c
  }

  /** Where the shot's own picture is at a time of the reel. */
  pose(s: Shot, t: Us): Pose {
    return poseAt(s.clip, clamp(t - s.e.start, 0, s.clip.duration))
  }

  lay(layers: readonly MediaClip[], ...shots: readonly Shot[]): void {
    lay(this.p, layers)
    for (const s of shots) this.touched.add(s.clip.id)
  }

  #hook(): TextClip | undefined {
    const id = this.run.title?.id
    const own = id ? textSpans(this.p).find((s) => s.clip.id === id) : undefined
    return own && !own.track.locked ? own.clip : undefined
  }

  /** The words were asked for: they stay one text. */
  get asked(): boolean {
    return !!this.run.title?.asked
  }

  /** Whether the text that stays over the opening can be read on this colour. */
  legible(ground: string): boolean {
    const hook = this.title ? undefined : this.#hook()
    if (!hook) return true
    const { color, backgroundColor, strokeColor, strokeWidth } = hook.style
    if (backgroundColor) return true
    return (
      contrastRatio(color, ground) >= 3 ||
      (strokeWidth >= 4 && !!strokeColor && contrastRatio(strokeColor, ground) >= 3)
    )
  }

  /** Takes the title off the project; the form sets it instead. */
  takeTitle(): void {
    const hook = this.title ? this.#hook() : undefined
    if (!hook) return
    this.#origin = hook.origin
    removeTexts(this.p, (c) => c.id === hook.id)
  }

  /** Lays out a title of the form's own making; `from` 0: it is the creator's title. */
  label(text: string, from: Us, to: Us, style: Partial<TextStyle>): TextClip {
    const track = roomyTextTrack(this.p, from, to)
    const clip = insertTextClip(this.p, {
      at: from,
      duration: to - from,
      text,
      style,
      ...(track ? { trackId: track } : {}),
    })
    clip.name = `${PREFIX}${TYPE}`
    clip.origin = clone(this.#origin ?? this.run.origin)
    return clip
  }

  /** Whose words the title is. */
  #origin: Origin | undefined

  type(
    text: string,
    from: Us,
    to: Us,
    look: Partial<TextStyle>,
    spot: {
      x: number
      y: number
      /** Which of its edges `x` and `y` are. */
      align?: 'left' | 'center' | 'right'
      edge?: 'top' | 'middle' | 'bottom'
      width: number
      cap: readonly [number, number]
      lines?: number
    },
    enter: 'cut' | 'fade' = 'cut',
  ): void {
    const align = spot.align ?? 'left'
    const base: Partial<TextStyle> = {
      strokeWidth: 0,
      shadowColor: '#00000000',
      shadowY: 0,
      align,
      ...look,
    }
    const fit = fitText(text, base, { cap: spot.cap, maxLines: spot.lines ?? 3 }, spot.width)
    const style = {
      ...base,
      fontSize: fit.fontSize,
      maxWidth: fit.maxWidth,
      lineHeight: Math.min(fit.lineHeight, look.lineHeight ?? 3),
    }
    const b = textBlock(text, style)
    const mid =
      align === 'left' ? spot.x + b.width / 2 : align === 'right' ? spot.x - b.width / 2 : spot.x
    const edge = spot.edge ?? 'top'
    const y =
      edge === 'top'
        ? spot.y + b.height / 2
        : edge === 'bottom'
          ? spot.y - b.height / 2
          : // However tall it is, it stays clear of what the apps lay over a reel.
            clamp(spot.y, Math.min(960, 240 + b.height / 2), Math.max(960, 1680 - b.height / 2))
    const track = roomyTextTrack(this.p, from, to)
    const clip = insertTextClip(this.p, {
      at: from,
      duration: to - from,
      text,
      style,
      ...(track ? { trackId: track } : {}),
    })
    clip.name = `${PREFIX}${TYPE}`
    clip.origin = clone((from === 0 && this.#origin) || this.run.origin)
    clip.transform.x.value = Math.round(mid - b.shift)
    clip.transform.y.value = Math.round(y)
    if (enter !== 'cut') {
      const duration = Math.min(450_000, Math.floor((to - from) / 3))
      clip.animationIn = { ref: 'essentials/fade-in', duration }
      clip.animationOut = { ref: 'essentials/fade-out', duration }
    }
  }
}

/** Moves a layer from one pose to another within its time, and holds it before and after. */
export const move = (c: MediaClip, a: Pose, b: Pose, from: Us, to: Us, easing: Easing): void => {
  setPoses(c, [
    { t: 0, pose: a },
    ...(from > 0 ? [{ t: from, pose: a }] : []),
    { t: to, pose: b, easing },
  ])
}

/** `n` of the shots, evenly spread, with these among them, in the order of the reel. */
export const pick = (shots: readonly Shot[], n: number, must: readonly Shot[] = []): Shot[] => {
  if (shots.length <= n) return [...shots]
  const out = new Set(must.slice(0, n))
  for (let k = 0; out.size < n && k < shots.length * 2; k++) {
    const s = shots[Math.round(((k * 0.618) % 1) * (shots.length - 1))]!
    out.add(s)
  }
  for (const s of shots) if (out.size < n) out.add(s)
  return shots.filter((s) => out.has(s))
}

/* ------------------------------------------------------------------ through the whole reel */

/** How long a piece takes to its place: quick, and on the cut. */
export const LAND: Us = 170_000
export const landing = (s: Shot): Us => Math.min(LAND, Math.round(s.clip.duration * 0.4))

/**
 * The height at which a title covers least of who and what is in the pictures behind it until
 * `to`: over a face it is in the way, however good it looks.
 */
export const clearOf = (st: Stage, to: Us): number => {
  const high = 460
  /** What is on the canvas: the subjects of the layers, else of the shot below. */
  const boxes: Array<{ top: number; bottom: number; long: number }> = []
  const add = (s: Shot, c: MediaClip | undefined, from: Us, end: Us): void => {
    const b = s.subject
    const long = Math.min(end, to) - Math.max(0, from)
    if (!b || long <= 0) return
    const pose = c ? poseAt(c, c.duration) : st.pose(s, from)
    const [t, l] = c ? [c.crop.top, 1 - c.crop.top - c.crop.bottom] : [0, 1]
    if (l <= 0) return
    // `contain`: a layer is as high as its cut-out part, in the shape it was given.
    const wide = c ? s.w * (1 - c.crop.left - c.crop.right) : s.w
    const tall = c ? s.h * l * Math.min(W / wide, H / (s.h * l)) * pose.s : s.h * pose.s
    const at = (v: number): number => pose.y + (clamp((v - t) / l, 0, 1) - 0.5) * tall
    // Heads are at the top of who is in the picture.
    boxes.push({ top: at(b.y), bottom: at(b.y + b.h * 0.6), long })
  }
  const laid = st.p.tracks.flatMap((t) => (t.kind === 'overlay' ? t.clips : []))
  for (const s of st.shots) {
    if (s.e.start >= to) break
    const over = laid.filter((c) => c.start < s.e.end && c.start + c.duration > s.e.start)
    if (!over.length) add(s, undefined, s.e.start, s.e.end)
    for (const c of over) {
      const own = st.shots.find(
        (x) => x.clip.type === c.type && 'assetId' in c && x.clip.assetId === c.assetId,
      )
      if (own && c.type === 'image') add(own, c, c.start, c.start + c.duration)
    }
  }
  const cost = (y: number): number =>
    boxes.reduce((n, b) => {
      const shared = Math.min(b.bottom, y + high / 2) - Math.max(b.top, y - high / 2)
      return n + (Math.max(0, shared) / high) * (b.long / to)
    }, 0)
  // Inside what the buttons and captions of the apps leave free; the middle when all are equal.
  return [960, 1240, 700, 500, 1330].toSorted(
    (a, b) => cost(a) - cost(b) || Math.abs(a - 960) - Math.abs(b - 960),
  )[0]!
}

/** Type that stands still while the pictures go by behind it. */
export const typeOver = (st: Stage, look: Partial<TextStyle>): void => {
  if (!st.title) return
  // Until a cut, once it can have been read, and over by the middle of the reel.
  const end = st.shots.at(-1)!.e.end
  // Of five seconds a title takes no more than one.
  const least = end < 7_500_000 ? 1_000_000 : Math.max(1_300_000, st.reading)
  const to = Math.min(
    st.shots.find((s) => s.e.start >= least)?.e.start ?? end,
    Math.max(least, Math.round(end * 0.5)),
  )
  if (to > end) return
  st.type(
    st.title,
    0,
    st.frame(to),
    { fontWeight: 400, color: '#FFFFFF', shadowColor: '#00000080', shadowBlur: 30, ...look },
    {
      x: W / 2,
      y: clearOf(st, to),
      align: 'center',
      edge: 'middle',
      width: 940,
      cap: [110, 270],
      lines: 3,
    },
  )
}
export const BIG: Readonly<Record<ConceptId, Partial<TextStyle>>> = {
  chapters: { fontFamily: 'Instrument Serif', letterSpacing: -3, lineHeight: 0.95 },
  daylight: { fontFamily: 'Instrument Serif', letterSpacing: -3, lineHeight: 0.95 },
  colours: { fontFamily: 'Instrument Serif', letterSpacing: -3, lineHeight: 0.95 },
  closer: { fontFamily: 'Bebas Neue', uppercase: true },
  match: { fontFamily: 'Bebas Neue', uppercase: true },
  collage: { fontFamily: 'Instrument Serif', letterSpacing: -3, lineHeight: 0.95 },
  pulse: { fontFamily: 'Anton', uppercase: true },
}
