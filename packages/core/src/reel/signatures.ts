/**
 * What each idea of `concept.ts` looks like: a form of its own that one would know with the
 * sound off, at the opening, at a turn or the peak, and at the end. Between them the pictures
 * stand alone and fill the frame.
 *
 *   chapters  a contact sheet: the camera moves over it from one frame to the next
 *   daylight  the whole day in bands of sky, from morning at the top to night at the bottom
 *   colours   fields of one colour out of the picture, with the picture as a print on them
 *   closer    a dark frame with a window on the detail that opens in steps to the whole
 *   match     the subject stays in its place while the picture around it changes on the beat
 *   pulse     the same strip three times over, hard on the beat
 *
 * Those need time: a second or so at each place. Where the pictures go by faster, or a form
 * found no room, one of three runs through the whole reel instead, a step with every cut:
 *
 *   bands     the canvas in three, and on every cut one of them goes on to the next picture
 *   wall      the newest large, those before it in a wall that grows until all are in it
 *   pile      prints that land on each other, on a colour out of the one on top
 *
 * And one is made by hand from end to end, of paper pieces the host cut out of the photos:
 *
 *   collage   prints and cut-outs laid on a sheet of paper (collage.ts)
 *
 * Everything lies over the shots as ordinary clips (reel/layers.ts); the shots keep their own
 * framing, length and order, so each picture is still shown by itself.
 *
 * A phone plays only a few videos at a time. So a form is made of photos, and the one video in
 * it is the shot it lies on, which runs on in it in step with itself (`Stage.with`).
 */
import { clone } from '../ops/errors.ts'
import { insertTextClip } from '../ops/insert.ts'
import { coverSize } from '../ops/kenburns.ts'
import { mainTrackLayout, type MainLayoutEntry } from '../ops/project.ts'
import { isView, isWhole, partOf } from '../ops/part.ts'
import { isScreenshot } from './screens.ts'
import { fitText, SAFE_ZONE, textBlock } from '../ops/textfit.ts'
import {
  contrastRatio,
  luminance,
  removeTexts,
  roomyTextTrack,
  textSpans,
} from '../ops/textlayout.ts'
import type {
  Asset,
  Crop,
  Easing,
  MediaClip,
  Origin,
  Project,
  TextClip,
  TextStyle,
  Us,
} from '../schema.ts'
import { QUICK_FORM, type ConceptId } from './concept.ts'
import {
  clamp,
  DRIFT_MOST,
  drifted,
  driftOf,
  key,
  landOn,
  H,
  lay,
  layerOf,
  poseAt,
  PREFIX,
  RUNS,
  setPoses,
  TYPE,
  W,
  wholeFrame,
  type Pose,
} from './layers.ts'
import { isAlive } from './views.ts'
import { around, tooWide } from './around.ts'
import { collage } from './collage.ts'
import { openAhead } from './ahead.ts'
import { enterPrint } from './inset.ts'
import { readAt } from './film.ts'
import { hueOf, sameMoment, sameScene, type PictureRead } from './read.ts'

/** What an edit wants from its idea's form. */
export interface Signature {
  id: ConceptId
  /** Shots where something new begins, or the peak: the form comes back there. */
  turns: readonly number[]
  /** Another one gives another version of it. */
  seed?: number
  /** How many times this reel has been asked for again. */
  take?: number
  /** Words may be added that say what is seen (they are English). */
  words?: boolean
  /** The pictures go by quickly: the form runs through all of them. */
  fast?: boolean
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
  /** The heads of whoever is in the photo, 0..1 of it: a strip of it shows them whole. */
  head?: Rect
  /** A video. */
  moving: boolean
  /** Shown in a way the geometry here does not cover: no form goes on it. */
  fixed: boolean
  /** The part of its photo the shot shows, when that is not all of it. */
  view?: Crop
  /** Takes of one moment, and a photo that was added twice, have the same number. */
  moment: number
}

export const FULL: Rect = { x: 0, y: 0, w: W, h: H }
/** The picture is always seen by itself for at least this long in its own shot. */
export const ALONE: Us = 700_000
/** A title is up for at least this long; without the time it stays the usual one. */
const READABLE: Us = 900_000
/** A form that is there for less than this is a flicker. */
export const SEEN: Us = 500_000

/* ------------------------------------------------------------------ pieces of pictures */

/** A part of what the shot shows, as a part of the photo: the shot may show only a part itself. */
const within = (s: Shot, c: Crop): Crop => {
  const v = s.view
  if (!v) return c
  const [w, h] = [1 - v.left - v.right, 1 - v.top - v.bottom]
  return {
    left: v.left + c.left * w,
    right: v.right + c.right * w,
    top: v.top + c.top * h,
    bottom: v.bottom + c.bottom * h,
  }
}

/** The other way round: a part of the photo as a part of what the shot shows. */
const without = (s: Shot, c: Crop): Crop => {
  const v = s.view
  if (!v) return c
  const [w, h] = [1 - v.left - v.right, 1 - v.top - v.bottom]
  return {
    left: (c.left - v.left) / w,
    right: (c.right - v.right) / w,
    top: (c.top - v.top) / h,
    bottom: (c.bottom - v.bottom) / h,
  }
}

/** The part of a picture inside `rect`, with the picture standing at `pose`. */
const windowOn = (c: MediaClip, s: Shot, pose: Pose, rect: Rect): MediaClip => {
  const [w, h] = [s.w * pose.s, s.h * pose.s]
  const u = (x: number): number => clamp((x - pose.x) / w + 0.5, 0, 1)
  const v = (y: number): number => clamp((y - pose.y) / h + 0.5, 0, 1)
  c.crop = within(s, {
    left: u(rect.x),
    right: 1 - u(rect.x + rect.w),
    top: v(rect.y),
    bottom: 1 - v(rect.y + rect.h),
  })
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

/** The heads in a photo: of what was found of people that is head and shoulders. */
const headOf = (a: Asset): Rect | undefined => {
  const b = a.subject
  if (!b || !isAlive(a)) return undefined
  if (b.source !== 'face') {
    // Of one who sits or stands, the head is as high as the box is wide.
    const upright = (0.8 * b.w * a.width!) / a.height!
    return { x: b.x, y: b.y, w: b.w, h: Math.min(0.62 * b.h, upright) }
  }
  if (b.faces > 1) return { x: b.x + 0.04 * b.w, y: b.y, w: 0.92 * b.w, h: 0.8 * b.h }
  const [w, h] = [0.62 * b.w, 0.6 * b.h]
  return { x: b.fx - w / 2, y: Math.max(0, b.fy - 0.55 * h), w, h }
}
const cover = (s: Shot, rect: Rect): number => Math.max(rect.w / s.w, rect.h / s.h)
/** Filled with the photo, `rect` can still show all of the heads in it. */
const showsHeads = (s: Shot, rect: Rect): boolean => {
  const k = cover(s, rect)
  return !s.head || (s.head.w * s.w * k <= rect.w && s.head.h * s.h * k <= rect.h)
}

/** Where the picture stands when `rect` shows its point of interest, `zoom` times closer than
 * needed to fill it. `at`: where in the rect that point goes, 0..1. The heads in it are inside
 * `clear` where they fit, and it comes no nearer than that allows. */
export const filling = (
  s: Shot,
  rect: Rect,
  zoom = 1,
  at = { x: 0.5, y: 0.5 },
  clear = rect,
): Pose => {
  const b = s.head
  const least = cover(s, rect)
  const most = b ? Math.min(clear.w / (b.w * s.w), clear.h / (b.h * s.h)) : Infinity
  const k = Math.max(least, Math.min(least * zoom, most))
  const [w, h] = [s.w * k, s.h * k]
  let x = rect.x + rect.w * at.x - (s.fx - 0.5) * w
  let y = rect.y + rect.h * at.y - (s.fy - 0.5) * h
  if (b && b.w * w <= clear.w)
    x = clamp(x, clear.x - (b.x - 0.5) * w, clear.x + clear.w - (b.x + b.w - 0.5) * w)
  if (b && b.h * h <= clear.h)
    y = clamp(y, clear.y - (b.y - 0.5) * h, clear.y + clear.h - (b.y + b.h - 0.5) * h)
  return {
    s: k,
    x: clamp(x, rect.x + rect.w - w / 2, rect.x + w / 2),
    y: clamp(y, rect.y + rect.h - h / 2, rect.y + h / 2),
  }
}

/** The point of a pose that stands still when everything is scaled by a camera. */
const seenBy = (pose: Pose, cam: { x: number; y: number; k: number }): Pose => ({
  s: pose.s * cam.k,
  x: W / 2 + (pose.x - cam.x) * cam.k,
  y: H / 2 + (pose.y - cam.y) * cam.k,
})

/* ------------------------------------------------------------------ colour */

const hsl = (h: number, s: number, l: number): string => {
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
const inkOn = (hex: string): string => (luminance(hex) > 0.3 ? '#141311' : '#FBF8F2')

/** The picture's own colour, strong and plain enough to stand as a field. */
const fieldOf = (s: Shot): string => {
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
/** The same colour as a paper would have it: under many prints a full one is all one sees. */
const matOf = (s: Shot): string => {
  const c = hueOf(fieldOf(s))
  return c.s < 0.2 ? fieldOf(s) : hsl(c.h, Math.min(0.34, c.s * 0.55), clamp(c.l + 0.04, 0.42, 0.6))
}
/** Whether one takes them for the same colour. */
const sameColour = (a: string, b: string): boolean => {
  const [x, y] = [hueOf(a), hueOf(b)]
  const turn = Math.abs(((x.h - y.h + 540) % 360) - 180)
  return Math.abs(x.l - y.l) < 0.25 && (turn < 28 || Math.min(x.s, y.s) < 0.08)
}
/** Nearly black, with a trace of the picture's darkest colour. */
const darkOf = (s: Shot): string => {
  const d = (s.read?.palette ?? []).map((c) => hueOf(c.hex)).toSorted((a, b) => a.l - b.l)[0]
  return d ? hsl(d.h, Math.min(d.s, 0.35), 0.055) : '#0D0D0E'
}
/** Black on something light. */
const INK = '#191714'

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
const isPlainVideo = (c: MediaClip): boolean =>
  c.fit === 'cover' &&
  !Object.values(c.crop).some(Boolean) &&
  !c.speedRamp.length &&
  !c.reverse &&
  !c.transform.rotation.value &&
  !c.transform.rotation.keyframes.length &&
  !c.transform.flipH &&
  !c.transform.flipV

/* ------------------------------------------------------------------ the reel as a form sees it */

/** Only ordinary stills can be used again on a neighbouring shot. */
const reusable = (s: Shot): boolean => !s.moving && !s.fixed

export class Stage {
  readonly shots: readonly Shot[]
  readonly #screens: readonly MainLayoutEntry[]
  readonly touched = new Set<string>()
  /** The shot each layer is a picture of. */
  readonly of = new Map<string, Shot>()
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
      const own = run.assets[c.assetId]
      const view = c.type === 'image' && isView(c) && !isWhole(c.crop) ? c.crop : undefined
      const a = own && view ? partOf(own, view) : own
      if ((c.type !== 'image' && c.type !== 'video') || !a?.width || !a.height) return []
      const size = coverSize(a.width, a.height)
      const moving = c.type === 'video'
      const head = moving ? undefined : headOf(a)
      // Of a video what counts is the part that is shown, not its poster.
      const read = moving ? readAt(a, c.in, c.in + Math.round(c.duration * c.speed)) : a.read
      const subject = read?.subject ?? (moving ? undefined : a.subject)
      const focus = moving ? undefined : a.subject
      // In a band across one of so few photos it is the head that has to be there.
      const high =
        c.view && focus && isAlive(a) ? Math.min(focus.fy, focus.y + 0.22 * focus.h) : undefined
      return [
        {
          e,
          clip: c,
          ...(read ? { read } : {}),
          w: size.w,
          h: size.h,
          fx: focus?.fx ?? (subject ? subject.x + subject.w / 2 : 0.5),
          fy: high ?? focus?.fy ?? (subject ? subject.y + subject.h / 2 : 0.45),
          ...(subject ? { subject } : {}),
          ...(head ? { head } : {}),
          ...(view ? { view } : {}),
          moving,
          fixed: moving ? !isPlainVideo(c) : isScreenshot(own),
          moment: 0,
        },
      ]
    })
    this.#screens = this.shots.filter((s) => s.fixed && !s.moving).map((s) => s.e)
    for (const [i, s] of this.shots.entries()) {
      // Parts of one photo are one picture as well.
      const twin = this.shots
        .slice(0, i)
        .find(
          (x) => sameMoment(x.read, s.read) || (!!s.clip.view && x.clip.assetId === s.clip.assetId),
        )
      s.moment = twin ? twin.moment : i
    }
  }

  /** What a form over these shots can be made of: the photos, and the one video among them. */
  with(...on: readonly Shot[]): Shot[] {
    if (on.filter((s) => s.moving).length > 1) return []
    return this.once(
      this.shots.filter((s) => !s.fixed && (!s.moving || on.includes(s))),
      on,
    )
  }

  /**
   * One of each moment, for what is seen together: twice on one page it looks like one picture
   * shown again. Those in `first` before the others.
   */
  once(shots: readonly Shot[], first: readonly Shot[] = []): Shot[] {
    const seen = new Set(first.map((s) => s.moment))
    return shots.filter((s) => {
      if (first.includes(s)) return true
      if (seen.has(s.moment)) return false
      seen.add(s.moment)
      return true
    })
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
      !this.#screens.some((e) => e.start < to && e.end > from) &&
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
    this.of.set(c.id, s)
    // (`windowOn` takes a part of that part.)
    if (s.view) c.crop = { ...s.view }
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

  /** The part of a layer's picture inside `rect`, with the picture standing at `pose`. */
  window(c: MediaClip, s: Shot, pose: Pose, rect: Rect): MediaClip {
    return windowOn(c, s, pose, rect)
  }

  /** A title is over it. */
  titled(s: Shot): boolean {
    const hook = this.#hook()
    return !!hook && hook.start < s.e.end && hook.start + hook.duration > s.e.start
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
            clamp(
              spot.y,
              Math.min(960, SAFE_ZONE.top + b.height / 2),
              Math.max(960, SAFE_ZONE.bottom - b.height / 2),
            )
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
const move = (c: MediaClip, a: Pose, b: Pose, from: Us, to: Us, easing: Easing): void => {
  setPoses(c, [
    { t: 0, pose: a },
    ...(from > 0 ? [{ t: from, pose: a }] : []),
    { t: to, pose: b, easing },
  ])
}

/** `n` of the shots, evenly spread, with these among them, in the order of the reel. */
const pick = (shots: readonly Shot[], n: number, must: readonly Shot[] = []): Shot[] => {
  if (shots.length <= n) return [...shots]
  const out = new Set(must.slice(0, n))
  for (let k = 0; out.size < n && k < shots.length * 2; k++) {
    const s = shots[Math.round(((k * 0.618) % 1) * (shots.length - 1))]!
    out.add(s)
  }
  for (const s of shots) if (out.size < n) out.add(s)
  return shots.filter((s) => out.has(s))
}

/* ------------------------------------------------------------------ chapters */

/** Fewer pictures than this do not make a sheet. */
const SHEET_MIN = 4
/** Where the pictures begin, with the title above them. */
const SHEET_TOP = 384
const sheetOf = (n: number, top: number): { cells: Rect[]; cols: number } => {
  const cols = n <= 4 ? 2 : 3
  const rows = Math.ceil(n / cols)
  const gap = 22
  const high = Math.min(1840 - top, 1660)
  const h = Math.min(
    (high - gap * (rows - 1)) / rows,
    ((W - 2 * 84 - gap * (cols - 1)) / cols) * (H / W),
  )
  const w = (h * W) / H
  const x0 = (W - cols * w - (cols - 1) * gap) / 2
  // A last row that is not full stands in the middle.
  const short = n % cols ? ((cols - (n % cols)) * (w + gap)) / 2 : 0
  const cells = Array.from({ length: n }, (_, i) => ({
    x: x0 + (i % cols) * (w + gap) + (i >= n - (n % cols) ? short : 0),
    y: top + Math.floor(i / cols) * (h + gap),
    w,
    h,
  }))
  return { cells, cols }
}

/** The sheet with the camera going through `stops` (a cell, or all of it) at the given times. */
const sheet = (
  st: Stage,
  frames: readonly Shot[],
  from: Us,
  to: Us,
  stops: readonly { t: Us; on?: Shot; easing?: Easing }[],
  poses: ReadonlyMap<Shot, Pose>,
  paper: string,
): void => {
  const { cells } = sheetOf(frames.length, SHEET_TOP)
  const camera = (on: Shot | undefined) => {
    if (!on) return { x: W / 2, y: H / 2, k: 1 }
    const c = cells[frames.indexOf(on)]!
    return { x: c.x + c.w / 2, y: c.y + c.h / 2, k: W / c.w }
  }
  st.lay(
    frames.map((s, i) => {
      const c = st.layer(s, 'Contact sheet', from, to)
      windowOn(c, s, poses.get(s) ?? st.pose(s, s.e.start), FULL)
      const cell = placed(cells[i]!)
      setPoses(
        c,
        stops.map(({ t, on, easing }) => ({
          t: t - from,
          pose: seenBy(cell, camera(on)),
          ...(easing ? { easing } : {}),
        })),
      )
      if (!i) c.backdrop = paper
      return c
    }),
  )
}

const chapters = (st: Stage, turns: readonly Shot[]): void => {
  const { shots } = st
  const [first, last] = [shots[0]!, shots.at(-1)!]
  const usual = [first, last, ...turns, ...turns.map((t) => shots[shots.indexOf(t) - 1]!)]
  /** The frames of a sheet that goes into or out of these shots; none: too few for a sheet. */
  const framesFor = (...on: Shot[]): Shot[] => {
    const all = st.with(...on)
    return all.length < SHEET_MIN
      ? []
      : pick(
          all,
          9,
          [...on, ...usual].filter((s) => all.includes(s)),
        )
  }
  const paper = paperOf(st)
  const serif = {
    fontFamily: 'Instrument Serif',
    fontWeight: 400,
    color: inkOn(paper),
    letterSpacing: -2,
  }
  const long = st.room(first, 1_900_000, st.title ? st.reading + 350_000 : 900_000)
  const opening = framesFor(first)
  if (long && opening.length && st.free(first.e.start, first.e.start + long)) {
    const from = first.e.start
    const to = st.frame(from + long)
    const go = st.frame(to - Math.min(620_000, long * 0.45, st.title ? long - st.reading : long))
    sheet(
      st,
      opening,
      from,
      to,
      [{ t: from }, { t: go }, { t: to, on: first, easing: 'easeInOut' }],
      new Map([[first, st.pose(first, to)]]),
      paper,
    )
    st.touched.add(first.clip.id)
    st.takeTitle()
    if (st.title)
      st.type(st.title, from, go, serif, {
        x: sheetOf(opening.length, SHEET_TOP).cells[0]!.x,
        y: SHEET_TOP - 36,
        edge: 'bottom',
        width: 900,
        cap: [58, 104],
        lines: 1,
      })
  }
  // Out of the last picture of a chapter, over the sheet, into the first one of the next.
  for (const s of turns) {
    const before = shots[shots.indexOf(s) - 1]
    const room = st.room(s, 1_300_000, 800_000)
    const frames = before ? framesFor(before, s) : []
    if (!before || !room || !frames.includes(s) || !frames.includes(before)) continue
    const from = s.e.start
    const to = st.frame(from + room)
    if (!st.free(from, to)) continue
    const out = st.frame(from + room * 0.42)
    const go = st.frame(from + room * 0.55)
    sheet(
      st,
      frames,
      from,
      to,
      [
        { t: from, on: before },
        { t: out, easing: 'easeInOut' },
        { t: go },
        { t: to, on: s, easing: 'easeInOut' },
      ],
      new Map([
        [before, st.pose(before, before.e.end)],
        [s, st.pose(s, to)],
      ]),
      paper,
    )
    st.touched.add(s.clip.id)
  }
  // At the end all of them lie there together.
  const room = st.room(last, 1_500_000, 900_000)
  const frames = framesFor(last)
  if (room && frames.length && last !== first) {
    const to = last.e.end
    const from = st.frame(to - room)
    if (st.free(from, to)) {
      sheet(
        st,
        frames,
        from,
        to,
        [{ t: from, on: last }, { t: st.frame(from + 700_000), easing: 'easeInOut' }, { t: to }],
        new Map([[last, st.pose(last, from)]]),
        paper,
      )
      st.touched.add(last.clip.id)
    }
  }
}

/* ------------------------------------------------------------------ daylight */

const LIGHT_WORD: Partial<Record<PictureRead['light'], string>> = {
  golden: 'golden hour',
  night: 'night',
}

const daylight = (st: Stage, turns: readonly Shot[]): void => {
  const { shots } = st
  const [first, last] = [shots[0]!, shots.at(-1)!]
  /** The day as it is told over this shot. */
  const dayFor = (on: Shot): Shot[] => {
    // (Somebody whose face is higher than a band is not cut to one.)
    const all = st.with(on).filter((s) => showsHeads(s, { ...FULL, h: H / 5 }))
    return pick(
      all,
      5,
      [on, first, last, ...turns].filter((s) => all.includes(s)),
    )
  }
  const opening = dayFor(first)
  const serif = {
    fontFamily: 'Instrument Serif',
    fontWeight: 400,
    italic: true,
    color: '#FFFFFF',
    letterSpacing: -2,
    shadowColor: '#00000055',
    shadowBlur: 24,
  }
  const onSky = (s: Shot): Partial<TextStyle> =>
    (s.read?.brightness ?? 0) > 0.55 ? { ...serif, color: INK, shadowColor: '#00000000' } : serif
  /** One band of the sky, which drifts along it from the first frame on. */
  const band = (s: Shot, i: number, high: number, from: Us, to: Us) => {
    const far = Math.ceil(drifted(to - from))
    // Whoever is at the side comes further in.
    const way = (s.head ? s.head.x + s.head.w / 2 < 0.5 : i % 2) ? 1 : -1
    const row = { x: 0, y: Math.floor(i * high) - 1, w: W, h: Math.ceil(high) + 2 }
    const at = { ...row, x: way > 0 ? -far : 0, w: W + far }
    const sky = s.read?.horizon
    const look = { ...s, fy: sky !== undefined ? clamp(sky - 0.04, 0.1, 0.9) : s.fy }
    const pose = filling(look, at, 1, undefined, { ...row, w: W - far })
    const c = windowOn(st.layer(s, 'Band of the day', from, to), s, pose, at)
    return { c, at, way }
  }
  /** The band goes from `a` to `b` in its time, and drifts on all the while. */
  const travel = (c: MediaClip, way: number, a: Pose, b: Pose, from: Us, to: Us, how: Easing) => {
    move(c, a, b, from, to, how)
    c.transform.x.keyframes = driftOf(0, c.duration).map((w) => key(w.t, a.x + way * w.far))
  }
  /** Where a band goes when it leaves: the morning up, the rest of the day down. */
  const away = (at: Rect, i: number): Pose => ({
    ...placed(at),
    y: i ? H + at.h * (i - 0.4) : -at.h,
  })
  const long = st.room(first, 2_300_000, st.title ? st.reading + 450_000 : 1_000_000)
  if (long && opening.length >= 4 && st.free(first.e.start, first.e.start + long)) {
    const day = opening
    const high = H / day.length
    const from = first.e.start
    const to = st.frame(from + long)
    const go = Math.max(long * 0.5, st.title ? st.reading : 0)
    const layers = day.map((s, i) => {
      const { c, at, way } = band(s, i, high, from, to)
      // Night goes first.
      const start = go + ((day.length - 1 - i) / day.length) * (long - go) * 0.45
      travel(c, way, placed(at), away(at, i), st.frame(start), to - from, 'easeInOut')
      return c
    })
    st.lay(layers, first)
    st.takeTitle()
    if (st.title) {
      // In the quietest band, not one that an app covers with its own buttons.
      const busy = (s: Shot): number => (s.read?.contrast ?? 0.5) + (s.subject ? 0.5 : 0)
      const calm = day.slice(1, -1).toSorted((a, b) => busy(a) - busy(b))[0]!
      const at = { x: W / 2, y: (day.indexOf(calm) + 0.5) * high }
      st.type(
        st.title,
        from,
        st.frame(from + go),
        onSky(calm),
        { ...at, align: 'center', edge: 'middle', width: 940, cap: [66, 130], lines: 1 },
        'fade',
      )
    }
  }
  // The word for the light, where the light changes.
  if (st.words) {
    const said = new Set<string>()
    for (const s of turns) {
      const word = s.read && LIGHT_WORD[s.read.light]
      const { from, to } = st.clear(s)
      if (!word || said.has(word) || st.title?.includes(word) || to - from < 900_000) continue
      if (!st.free(from, to)) continue
      said.add(word)
      const box = s.subject
      const pose = st.pose(s, from)
      const low = box ? pose.y + (box.y + box.h / 2 - 0.5) * s.h * pose.s < H * 0.5 : false
      st.type(
        word,
        from,
        st.frame(Math.min(to, from + 2_000_000)),
        onSky(s),
        {
          x: W / 2,
          y: low ? 1440 : 420,
          align: 'center',
          edge: 'middle',
          width: 940,
          cap: [90, 150],
          lines: 1,
        },
        'fade',
      )
    }
  }
  const room = st.room(last, 1_700_000, 1_000_000)
  const day = dayFor(last)
  if (room && day.length >= 4 && last !== first) {
    const high = H / day.length
    const to = last.e.end
    const from = st.frame(to - room)
    if (!st.free(from, to)) return
    st.lay(
      day.map((s, i) => {
        const { c, at, way } = band(s, i, high, from, to)
        const start = st.frame((i / day.length) * room * 0.35)
        const there = st.frame(start + room * 0.45)
        travel(c, way, away(at, i), placed(at), start, there, 'easeOut')
        return c
      }),
      last,
    )
  }
}

/* ------------------------------------------------------------------ colours */

const colours = (st: Stage, turns: readonly Shot[]): void => {
  const { shots } = st
  const [first, last] = [shots[0]!, shots.at(-1)!]
  const print = (s: Shot, k: number, titled: boolean): void => {
    const long = st.room(s, 1_800_000, titled ? st.reading + 350_000 : 700_000)
    if (!long) return
    const from = s.e.start
    const to = st.frame(from + long)
    if (!st.free(from, to)) return
    const field = fieldOf(s)
    if (s === first && !st.legible(field)) return
    const c = st.layer(s, 'Colour field', from, to)
    c.backdrop = field
    // As large as a print on a page: all of it, or as much of a wide one as fits a 4:5.
    const end = st.pose(s, to)
    const part = Math.min(1, 0.8 / (s.w / s.h))
    const middle = clamp(0.5 + (W / 2 - end.x) / (s.w * end.s), part / 2, 1 - part / 2)
    c.crop = within(s, {
      left: middle - part / 2,
      right: 1 - middle - part / 2,
      top: 0,
      bottom: 0,
    })
    c.fit = 'contain'
    const [w, h] = [s.w * part, s.h]
    /** What `contain` makes of the cropped picture before it is scaled. */
    const base = Math.min(W / w, H / h)
    const size = Math.min(880 / w, 1180 / h)
    const y = H - 110 - (h * size) / 2
    const small = { x: W / 2, y: titled ? y : k % 2 ? 1080 : 840, s: size / base }
    const full = {
      x: end.x + (middle - 0.5) * s.w * end.s,
      y: end.y,
      s: end.s / base,
    }
    const go = st.frame(long - Math.min(480_000, long * 0.4, titled ? long - st.reading : long))
    setPoses(c, [
      { t: 0, pose: small },
      { t: go, pose: { ...small, s: small.s * 1.03 } },
      { t: to - from, pose: full, easing: 'easeInOut' },
    ])
    st.lay([c], s)
    if (titled) st.takeTitle()
    if (titled && st.title) {
      const top = small.y - (h * size) / 2
      st.type(
        st.title,
        from,
        from + go,
        { fontFamily: 'Poppins', fontWeight: 700, color: inkOn(field), letterSpacing: -5 },
        {
          x: (W - w * size) / 2,
          y: top - 60,
          edge: 'bottom',
          width: 880,
          cap: [76, 150],
          lines: 2,
        },
      )
    }
  }
  print(first, 2, !!st.title)
  turns.forEach((s, k) => print(s, k, false))
  if (last !== first) print(last, 1, false)
}

/* ------------------------------------------------------------------ closer */

const closer = (st: Stage, turns: readonly Shot[]): void => {
  const { shots } = st
  const [first, last] = [shots[0]!, shots.at(-1)!]
  const open = (s: Shot, titled: boolean): void => {
    const long = st.room(s, 2_100_000, titled ? st.reading : 800_000)
    if (!long) return
    const from = s.e.start
    const cuts = [from, ...st.steps(from, long, 3)]
    const to = cuts.at(-1)!
    if (!st.free(from, to) || to > st.clear(s).to - ALONE * 0.8) return
    const pose = st.pose(s, to)
    const at = {
      x: clamp(pose.x + (s.fx - 0.5) * s.w * pose.s, 260, W - 260),
      y: clamp(pose.y + (s.fy - 0.5) * s.h * pose.s, 460, H - 560),
    }
    const dark = darkOf(s)
    if (s === first && !st.legible(dark)) return
    // (Large enough from the first frame: it is the picture on the cover.)
    const sizes = [
      { w: 760, h: 1060 },
      { w: 870, h: 1300 },
      { w: 960, h: 1500 },
    ]
    st.lay(
      sizes.map((size, i) => {
        const x = clamp(at.x - size.w / 2, 60, W - 60 - size.w)
        const y = clamp(at.y - size.h / 2, 60, H - 340 - size.h)
        const c = windowOn(st.layer(s, 'Window', cuts[i]!, cuts[i + 1]!), s, pose, {
          x,
          y,
          ...size,
        })
        c.backdrop = dark
        return c
      }),
      s,
    )
    if (titled) st.takeTitle()
    // Like the line under a plate, where the window never comes.
    if (titled && st.title)
      st.type(
        st.title,
        from,
        to,
        { fontFamily: 'DM Mono', fontWeight: 500, color: '#F4F1EA', letterSpacing: 0 },
        { x: 90, y: H - 290, width: 860, cap: [34, 42], lines: 2 },
      )
  }
  open(first, !!st.title)
  // A closer look, on the picture itself.
  const s = turns.find((x) => x !== first && x !== last)
  if (s) {
    const { from, to } = st.clear(s)
    const at = st.frame(from + Math.max(450_000, (to - from) * 0.4))
    if (to - at >= 450_000 && !s.fixed && !s.e.overlap && st.free(from, to)) {
      // The picture in itself, twice, each time closer to the same point.
      const pose = st.pose(s, at)
      const x = pose.x + (s.fx - 0.5) * s.w * pose.s
      const y = pose.y + (s.fy - 0.5) * s.h * pose.s
      const late = st.frame(at + Math.min(st.run.beat, (to - at) / 2))
      st.lay(
        (s.moving ? [0.58] : [0.72, 0.42]).map((k, i) => {
          const size = { w: W * k, h: H * k }
          const box = {
            x: clamp(x - size.w / 2, 70, W - 70 - size.w),
            y: clamp(y - size.h / 2, 120, H - 120 - size.h),
            ...size,
          }
          const c = st.layer(s, 'Closer look', i ? late : at, s.e.end)
          const near = filling(s, box, 1)
          const zoom = Math.max(1, (pose.s * (i ? 2 : 1.4)) / near.s)
          windowOn(c, s, filling(s, box, zoom), box)
          c.border = { width: 6, color: '#FFFFFF' }
          return c
        }),
        s,
      )
    }
  }
  if (last !== first) open(last, false)
}

/* ------------------------------------------------------------------ match */

/** A picture of a match cut stays at least this long: faster is a flicker, and hard on the eyes. */
const GLANCE: Us = 340_000

/**
 * A match cut: the subject stays where it is, as large as it is, and on every beat it is another
 * one in another place. The pictures are always whole; the idea has pinned their subjects already.
 */
const matched = (st: Stage): void => {
  const { shots } = st
  const [first, last] = [shots[0]!, shots.at(-1)!]
  /** Where a subject stands on the canvas in its own shot. */
  const span = (x: Shot): { x: number; y: number; h: number } | undefined => {
    if (!x.subject) return undefined
    const pose = st.pose(x, x.e.start)
    const b = x.subject
    return {
      x: pose.x + (b.x + b.w / 2 - 0.5) * x.w * pose.s,
      y: pose.y + (b.y + b.h / 2 - 0.5) * x.h * pose.s,
      h: b.h * x.h * pose.s,
    }
  }
  const used = new Set<Shot>()
  /** The ones whose subject takes the same place, those not seen yet and the nearest first. */
  const alike = (s: Shot): Shot[] => {
    const m = span(s)
    if (!m) return []
    return shots
      .flatMap((x) => {
        const o = x === s || !reusable(x) ? undefined : span(x)
        if (!o) return []
        const size = Math.max(o.h / m.h, m.h / o.h)
        const off = Math.hypot((o.x - m.x) / W, (o.y - m.y) / H)
        if (size > 1.7 || off > 0.2) return []
        return [{ x, off: off * 4 + size + (used.has(x) ? 5 : 0) }]
      })
      .toSorted((a, b) => a.off - b.off)
      .map((o) => o.x)
  }
  // Of a slow song the halves and quarters of a beat.
  const step = [0.25, 0.5, 1, 2].map((k) => k * st.run.beat).find((u) => u >= GLANCE)
  if (!step) return
  /** Runs through the others over a shot; `lead`: its own picture is seen first. */
  const run = (s: Shot, long: Us | undefined, lead: boolean): void => {
    if (!long) return
    const others = alike(s)
    const own = Number(lead)
    const n = Math.min(4 + own, others.length + own, Math.floor((long * 1.02) / step))
    if (n - own < 2) return
    const from = s.e.start
    const cuts = [from, ...st.steps(from, n * step, n)]
    const to = cuts.at(-1)!
    if (!st.free(from, to) || to > st.clear(s).to - ALONE * 0.8) return
    for (let i = own; i < n; i++) {
      const x = others[i - own]!
      used.add(x)
      const pose = st.pose(x, x.e.start)
      st.lay([windowOn(st.layer(x, 'Match cut', cuts[i]!, cuts[i + 1]!), x, pose, FULL)], s)
    }
    if (!lead) return
    st.takeTitle()
    if (!st.title) return
    const m = span(s)!
    const top = m.y - m.h / 2
    st.type(
      st.title,
      from,
      to,
      {
        fontFamily: 'Bebas Neue',
        fontWeight: 400,
        uppercase: true,
        color: '#FFFFFF',
        shadowColor: '#00000066',
        shadowBlur: 18,
      },
      {
        x: W / 2,
        y: top > 560 ? top - 70 : 215,
        align: 'center',
        edge: top > 560 ? 'bottom' : 'top',
        width: 980,
        cap: [70, 190],
        lines: 1,
      },
    )
  }
  run(first, st.room(first, 2_300_000, Math.max(3 * step, st.title ? st.reading : 0)), true)
  if (last !== first) run(last, st.room(last, 2_000_000, 2 * step), false)
}

/* ------------------------------------------------------------------ pulse */

const pulse = (st: Stage, turns: readonly Shot[]): void => {
  const { shots } = st
  const [first, last] = [shots[0]!, shots.at(-1)!]
  const three = [0, 1, 2].map((i) => ({ x: 0, y: i * 640 - 1, w: W, h: 642 }))
  const strip = (s: Shot, name: string, i: number, from: Us, to: Us, zoom: number): MediaClip => {
    const at = three[i]!
    return windowOn(st.layer(s, name, from, to), s, filling(s, at, zoom), at)
  }
  /** Of a face that is higher than a strip: all of the shot four times, those below go first. */
  const tiles = (s: Shot, cuts: readonly Us[]): MediaClip[] =>
    [3, 3, 1, 2].map((end, i) => {
      const at = { x: (i % 2) * 540 - 1, y: Math.floor(i / 2) * 960 - 1, w: 542, h: 962 }
      const c = st.layer(s, 'Repeat', cuts[0]!, cuts[end]!)
      windowOn(c, s, st.pose(s, cuts[3]!), FULL)
      setPoses(c, [{ t: 0, pose: placed(at) }])
      return c
    })
  const repeat = (s: Shot, cuts: readonly Us[], pieces: () => MediaClip[]): void =>
    st.lay(showsHeads(s, three[0]!) ? pieces() : tiles(s, cuts), s)
  /**
   * A video runs in the middle, between two photos that go one after the other: three times over
   * it would have to be played three times at once.
   */
  const between = (s: Shot, long: Us): boolean => {
    const from = s.e.start
    const cuts = [from, ...st.steps(from, long, 2)]
    const near = st
      .with()
      .filter((x) => showsHeads(x, three[0]!))
      .toSorted((a, b) => Math.abs(a.e.index - s.e.index) - Math.abs(b.e.index - s.e.index))
      .slice(0, 2)
    if (near.length < 2 || !st.free(from, cuts[2]!)) return false
    if (cuts[2]! > st.clear(s).to - ALONE * 0.8) return false
    st.lay(
      [0, 2].map((i, k) => strip(near[k]!, 'Repeat', i, from, cuts[2 - k]!, 1)),
      s,
    )
    return true
  }
  // The same strip three times over, a whole picture from the first frame; on every beat one of
  // them gives way to the shot itself, until it is there.
  const long = st.room(first, 1_900_000, st.title ? st.reading : 750_000)
  if (long && first.moving) between(first, long)
  else if (long) {
    const from = first.e.start
    const cuts = [from, ...st.steps(from, long, 3)]
    const to = cuts.at(-1)!
    if (st.free(from, to) && to <= st.clear(first).to - ALONE * 0.8) {
      repeat(first, cuts, () =>
        three.map((_, i) => strip(first, 'Repeat', i, from, cuts[i + 1]!, 1)),
      )
      st.takeTitle()
      const type = {
        fontFamily: 'Anton',
        fontWeight: 400,
        uppercase: true,
        color: '#FFFFFF',
        shadowColor: '#00000073',
        shadowBlur: 26,
      }
      const spot = { x: W / 2, align: 'center', edge: 'middle', width: 980 } as const
      const words = st.title?.split(/\s+/) ?? []
      // A line of it on each strip; words that were asked for stay in one text.
      const per = Math.ceil(words.length / 3)
      const lines = Array.from({ length: per ? Math.ceil(words.length / per) : 0 }, (_, i) =>
        words.slice(i * per, (i + 1) * per).join(' '),
      )
      // A date or a long word is not taken apart.
      const whole = st.asked || /\d/.test(st.title ?? '') || lines.some((l) => l.length > 9)
      if (st.title && whole) {
        const { y, way } = clearOf(st, st.title, type, to)
        st.type(st.title, from, to, type, { ...spot, y, ...way })
      } else
        for (const [i, line] of lines.entries())
          st.type(line, from, to, type, {
            ...spot,
            y: i * 640 + 320,
            cap: [150, 290],
            lines: 1,
          })
    }
  }
  // Before a long shot, the quick ones once more, together.
  for (const s of turns.filter((x) => x !== last && x !== first).slice(0, 2)) {
    const i = shots.indexOf(s)
    const quick = [...shots.slice(0, i).filter(reusable).slice(-3), s]
    const room = st.room(s, 1_100_000, 500_000)
    if (!room || quick.length < 4) continue
    const from = s.e.start
    const cuts = [from, ...st.steps(from, room, 2)]
    const to = cuts.at(-1)!
    if (!st.free(from, to) || to > st.clear(s).to - ALONE * 0.8) continue
    st.lay(
      quick.map((x, q) => {
        const at = { x: (q % 2) * 540 - 1, y: Math.floor(q / 2) * 960 - 1, w: 542, h: 962 }
        return windowOn(st.layer(x, 'Four at once', from, to), x, filling(x, at), at)
      }),
      s,
    )
  }
  // Three steps closer at once, let go one after the other.
  const close = st.room(last, 1_700_000, 750_000)
  if (close && last.moving) between(last, close)
  else if (close && last !== first) {
    const from = last.e.start
    const cuts = [from, ...st.steps(from, close, 3)]
    const to = cuts.at(-1)!
    if (st.free(from, to) && to <= st.clear(last).to - ALONE * 0.8)
      repeat(last, cuts, () =>
        [2.6, 1.7, 1].map((zoom, i) => strip(last, 'Repeat', i, from, cuts[3 - i]!, zoom)),
      )
  }
}

/* ------------------------------------------------------------------ through the whole reel */

/** How long a piece takes to its place: quick, and on the cut. */
const LAND: Us = 250_000
const landing = (s: Shot): Us => Math.min(LAND, Math.round(s.clip.duration * 0.55))
const gone = (p: Pose, to: { x: number; y: number }, far: number): Pose => ({
  ...p,
  x: p.x + to.x * far,
  y: p.y + to.y * far,
})
/** Comes from `a` to its place on the cut, and drifts on from there. */
const land = (c: MediaClip, s: Shot, a: Pose, to: { x: number; y: number }): void => {
  const there = poseAt(c, 0)
  const at = landing(s)
  setPoses(c, [
    { t: 0, pose: a },
    { t: at, pose: there, easing: 'easeOut' },
  ])
  const way = driftOf(0, c.duration - at)
  const { x, y } = c.transform
  x.keyframes = landOn(a.x, there.x, at, way, to.x)
  y.keyframes = landOn(a.y, there.y, at, way, to.y)
  for (const axis of [x, y]) axis.value = axis.keyframes[0]!.value
}
/** Lies there since `since`, and is still drifting. */
const adrift = (c: MediaClip, since: Us, to: { x: number; y: number }): MediaClip => {
  const there = poseAt(c, 0)
  const from = Math.max(0, c.start - since)
  setPoses(
    c,
    driftOf(from, from + c.duration).map((w) => ({ t: w.t, pose: gone(there, to, w.far) })),
  )
  return c
}

/** How the title may stand: large on up to three lines, or smaller on one. */
const WAYS = [
  { cap: [110, 270], lines: 3 },
  { cap: [70, 150], lines: 1 },
  { cap: [56, 84], lines: 1 },
] as const

/**
 * Where a title is in nobody's way for as long as it is up: off the faces of every picture that is
 * there in that time, then off the bodies, then not half on the edge of a print.
 */
const clearOf = (st: Stage, title: string, look: Partial<TextStyle>, to: Us) => {
  interface Thing {
    at: Rect
    much: number
    face?: boolean
    edge?: boolean
  }
  const things: Thing[] = []
  const add = (s: Shot, c: MediaClip | undefined, from: Us, end: Us): void => {
    const long = Math.min(end, to) - Math.max(0, from)
    if (long <= 0) return
    const pose = c ? poseAt(c, c.duration) : st.pose(s, from)
    const { left, right, top, bottom } = c
      ? without(s, c.crop)
      : { left: 0, right: 0, top: 0, bottom: 0 }
    const [u, v] = [1 - left - right, 1 - top - bottom]
    if (u <= 0 || v <= 0) return
    // `contain`: a layer is as high as its cut-out part, in the shape it was given.
    const k = c ? Math.min(W / (s.w * u), H / (s.h * v)) * pose.s : pose.s
    const [w, h] = [s.w * u * k, s.h * v * k]
    const seen = { x: pose.x - w / 2, y: pose.y - h / 2, w, h }
    /** A part of the picture on the canvas, as far as it is shown. */
    const part = (x: number, y: number, pw: number, ph: number): Rect => {
      const at = (n: number, from0: number, size: number): number => clamp((n - from0) / size, 0, 1)
      const [x0, x1] = [at(x, left, u), at(x + pw, left, u)]
      const [y0, y1] = [at(y, top, v), at(y + ph, top, v)]
      return { x: seen.x + x0 * w, y: seen.y + y0 * h, w: (x1 - x0) * w, h: (y1 - y0) * h }
    }
    const share = long / to
    const f = s.view ? undefined : st.run.assets[s.clip.assetId]?.subject
    const b = f ?? s.subject
    if (b) {
      const half = 0.28 * Math.min(b.w * s.w, b.h * s.h)
      const [hw, hh] = [half / s.w, half / s.h]
      // An animal has a head too, at the top of what was found.
      const face =
        f?.source === 'face'
          ? part(f.fx - hw, f.fy - hh, 2 * hw, 2 * hh)
          : part(b.x, b.y, b.w, b.h * 0.5)
      things.push(
        // The picture it opens on is the cover too.
        { at: face, much: (from <= 0 ? 8 : 3) * (0.4 + share), face: true },
        { at: part(b.x, b.y, b.w, b.h), much: 0.5 * share },
      )
    }
    if (w < W * 0.98 || h < H * 0.6) things.push({ at: seen, much: 0.2 * share, edge: true })
  }
  const laid = st.p.tracks.flatMap((t) => (t.kind === 'overlay' ? t.clips : []))
  for (const s of st.shots) {
    if (s.e.start >= to) break
    const over = laid.filter((c) => c.start < s.e.end && c.start + c.duration > s.e.start)
    // The shot itself, from when the first of its layers is gone.
    const bare = Math.min(s.e.end, ...over.map((c) => c.start + c.duration))
    if (!over.length) add(s, undefined, s.e.start, s.e.end)
    else if (bare < s.e.end - 40_000) add(s, undefined, bare, s.e.end)
    for (const c of over) {
      const own =
        st.of.get(c.id) ??
        st.shots.find(
          (x) => x.clip.type === c.type && 'assetId' in c && x.clip.assetId === c.assetId,
        )
      if (own && c.type === 'image') add(own, c, c.start, c.start + c.duration)
    }
  }
  const over = (a: number, l: number, b: number, m: number): number =>
    Math.max(0, Math.min(a + l, b + m) - Math.max(a, b))
  return WAYS.flatMap((way, k) => {
    const fit = fitText(title, look, { cap: way.cap, maxLines: way.lines }, 940)
    const block = textBlock(title, {
      ...look,
      fontSize: fit.fontSize,
      maxWidth: fit.maxWidth,
      lineHeight: Math.min(fit.lineHeight, look.lineHeight ?? 3),
    })
    // Inside what the buttons and captions of the apps leave free.
    const room = Math.max(0, Math.floor((SAFE_ZONE.bottom - SAFE_ZONE.top - block.height) / 20))
    return Array.from({ length: room + 1 }, (_, n) => {
      const y = room ? SAFE_ZONE.top + block.height / 2 + n * 20 : 960
      let hit = false
      const cost = things.reduce((sum, { at, much, edge, face }) => {
        const x = over(W / 2 - block.width / 2, block.width, at.x, at.w)
        const z = over(y - block.height / 2, block.height, at.y, at.h)
        if (!x || !z || !at.w || !at.h) return sum
        // On a print is worse than beside it, half on it the worst.
        if (edge) return sum + much * (z < block.height - 8 ? 1 : 0.5)
        const part = Math.min(
          1,
          (x * z) / (0.5 * Math.min(at.w * at.h, block.width * block.height)),
        )
        // On a chin or on the hair for a moment is on a face.
        if (face && part > 0.01) hit = true
        return sum + much * (face && part > 0.01 ? 0.5 + 0.5 * part : part)
      }, 0)
      // The middle when all are equal, and large where that is as good.
      return { y, way, hit, cost: cost + 0.12 * k + (0.05 * Math.abs(y - 960)) / 720 }
    })
  }).toSorted((a, b) => a.cost - b.cost)[0]!
}

/** Type that stands still while the pictures go by behind it. */
const typeOver = (st: Stage, look: Partial<TextStyle>): void => {
  if (!st.title) return
  // Until a cut, once it can have been read, and over by the middle of the reel.
  const end = st.shots.at(-1)!.e.end
  const least = Math.max(1_300_000, st.reading)
  const to = Math.min(
    st.shots.find((s) => s.e.start >= least)?.e.start ?? end,
    Math.max(least, Math.round(end * 0.5)),
  )
  if (to > end) return
  // Dark on what is light all the time, else white, on a soft shadow.
  const lights = st.shots.filter((s) => s.e.start < to).map((s) => s.read?.brightness ?? 0.5)
  const mean = lights.reduce((a, b) => a + b, 0) / lights.length
  const dark = mean > 0.62 && Math.min(...lights) > 0.5
  const color = dark ? INK : '#FFFFFF'
  const own = {
    fontWeight: 400,
    color,
    shadowColor: dark ? '#FFFFFF99' : '#000000B8',
    shadowBlur: 34,
    ...look,
  }
  // Until then, or until an earlier cut when only that keeps every face free.
  const until = [
    to,
    ...st.shots
      .map((s) => s.e.start)
      .filter((x) => x >= 850_000 && x < to)
      .toReversed(),
  ].map((x) => ({ x, ...clearOf(st, st.title!, own, x) }))
  const {
    x: over,
    y,
    way,
  } = until.find((o) => !o.hit) ?? until.toSorted((a, b) => a.cost - b.cost)[0]!
  st.type(st.title, 0, st.frame(over), own, {
    x: W / 2,
    y,
    align: 'center',
    edge: 'middle',
    width: 940,
    ...way,
  })
}
const BIG: Readonly<Record<ConceptId, Partial<TextStyle>>> = {
  chapters: { fontFamily: 'Instrument Serif', letterSpacing: -3, lineHeight: 0.95 },
  daylight: { fontFamily: 'Instrument Serif', letterSpacing: -3, lineHeight: 0.95 },
  colours: { fontFamily: 'Instrument Serif', letterSpacing: -3, lineHeight: 0.95 },
  closer: { fontFamily: 'Bebas Neue', uppercase: true },
  match: { fontFamily: 'Bebas Neue', uppercase: true },
  collage: { fontFamily: 'Instrument Serif', letterSpacing: -3, lineHeight: 0.95 },
  pulse: { fontFamily: 'Anton', uppercase: true },
}

/** A video plays in its own shot only; what stays on the canvas after its shot is a photo. */
const bands = (st: Stage, shots: readonly Shot[] = st.shots): void => {
  const rects = [0, 1, 2].map((i) => ({ x: 0, y: i * 640 - 1, w: W, h: 642 }))
  /** The same with something over at both sides, for as far as they drift. */
  const wide = rects.map((r) => ({ ...r, x: -DRIFT_MOST, w: W + 2 * DRIFT_MOST }))
  const able = shots.filter((s) => reusable(s) && showsHeads(s, rects[0]!))
  // They begin on the opening picture; when its face has no room in them, on the closing one.
  const photo = able[0] === shots.find(reusable) ? able[0] : able.at(-1)
  if (!photo) return
  /** Where a head stays on the canvas however far its band has drifted. */
  const inner = rects.map((r) => ({ ...r, x: DRIFT_MOST, w: W - 2 * DRIFT_MOST }))
  /** The picture in each band; the opening one is still whole. */
  const held: Array<{ s: Shot; whole: boolean; since: Us; to: number }> = rects.map(() => ({
    s: photo,
    whole: photo === shots[0],
    since: 0,
    to: 0,
  }))
  /** The bands that its face goes through. */
  const facing = [0, 1, 2].filter((i) => {
    const [pose, b] = [st.pose(photo, photo.e.end), photo.head]
    const top = b ? pose.y + (b.y - 0.5) * photo.h * pose.s : H
    return !!b && top < (i + 1) * 640 && top + b.h * photo.h * pose.s > i * 640
  })
  const piece = (h: (typeof held)[number], on: Shot, i: number): MediaClip => {
    const at = h.to ? wide[i]! : rects[i]!
    const pose = h.whole
      ? st.pose(h.s, h.s.e.end)
      : filling(h.s, at, 1, undefined, h.to ? inner[i]! : at)
    return windowOn(st.layer(h.s, RUNS.band, on.e.start, on.e.end), h.s, pose, at)
  }
  let k = 0
  for (const s of shots.slice(1, -1)) {
    if (s.fixed || s.e.overlap || !st.free(s.e.start, s.e.end)) continue
    // Somebody whose face is higher than a band has the canvas alone.
    if (!s.moving && !showsHeads(s, rects[0]!)) continue
    const turn = [1, 0, 2][k % 3]!
    // The face of the opening picture is in the bands that are left of it as a whole, or anew.
    if (facing.includes(turn)) for (const i of facing) held[i]!.whole = false
    // Through the band whose turn it is a video is seen itself.
    const layers = held.flatMap((h, i) => {
      if (s.moving && i === turn) return []
      const c = piece(h, s, i)
      return [h.to ? adrift(c, h.since, { x: h.to, y: 0 }) : c]
    })
    if (!s.moving) {
      // On in the direction it came in.
      const to = k % 2 ? 1 : -1
      held[turn] = { s, whole: false, since: s.e.start + landing(s), to }
      const c = piece(held[turn], s, turn)
      const there = poseAt(c, 0)
      land(c, s, { ...there, x: there.x - to * wide[turn]!.w }, { x: to, y: 0 })
      layers.push(c)
    }
    st.lay(layers, s)
    k++
  }
}

/** `n` cells in rows that fill `area` to its edges, whatever `n` is. */
const mosaic = (n: number, area: Rect): Rect[] => {
  if (!n) return []
  // Cells as close to the shape of a portrait photo as the rows allow.
  const cell = (rows: number): number =>
    Math.abs(Math.log((area.w * rows * rows) / (n * area.h) / 0.72))
  const rows = Array.from({ length: Math.min(n, 6) }, (_, i) => i + 1).toSorted(
    (a, b) => cell(a) - cell(b),
  )[0]!
  const h = area.h / rows
  const least = Math.floor(n / rows)
  // The rows with one more stand at the bottom.
  const short = rows - (n % rows)
  return Array.from({ length: rows }, (_, i) => i).flatMap((i) => {
    const cols = least + (i >= short ? 1 : 0)
    const w = area.w / cols
    return Array.from({ length: cols }, (_, k) => ({
      x: area.x + k * w - 1,
      y: area.y + i * h - 1,
      w: w + 2,
      h: h + 2,
    }))
  })
}
/** More than this at once are stamps, and too much for a phone to draw. */
const MOSAIC_MOST = 16

/** The newest picture large, those before it in a wall over it that grows with every cut. */
const wall = (st: Stage, shots: readonly Shot[] = st.shots, finale = true): void => {
  const photos = shots.filter(reusable)
  if (photos.length < SHEET_MIN) return bands(st, shots)
  const last = shots.at(-1)!
  /** With something over at both sides, for as far as it drifts. */
  const over = (r: Rect): Rect => ({ ...r, x: r.x - DRIFT_MOST, w: r.w + 2 * DRIFT_MOST })
  const put = (x: Shot, on: Shot, at: Rect, from = on.e.start): MediaClip =>
    windowOn(st.layer(x, RUNS.wall, from, on.e.end), x, filling(x, at), at)
  for (const [n, s] of photos.entries()) {
    if (!n || s.e.overlap || !st.free(s.e.start, s.e.end)) continue
    if (s === last) {
      // By itself first, then all of them.
      if (!finale) continue
      const from = st.frame(s.e.start + Math.max(ALONE, s.clip.duration * 0.4))
      if (s.e.end - from < SEEN) continue
      const all = st.once(photos, [s]).slice(-MOSAIC_MOST)
      const cells = mosaic(all.length, over(FULL))
      st.lay(
        all.map((x, i) => adrift(put(x, s, cells[i]!, from), from, { x: 1, y: 0 })),
        s,
      )
      continue
    }
    const prev = photos[n - 1]!
    const others = st.once(photos.slice(0, n), [prev]).filter((x) => x.moment !== s.moment)
    const before = (others.length ? others : [prev]).slice(1 - MOSAIC_MOST)
    const high = before.length < 4 ? 640 : 860
    const cells = mosaic(before.length, over({ x: 0, y: 0, w: W, h: high }))
    const at = over({ x: 0, y: high - 1, w: W, h: H - high + 2 })
    const c = put(s, s, at)
    const there = placed(at)
    const to = n % 2 ? 1 : -1
    land(c, s, { ...there, y: there.y + at.h }, { x: to, y: 0 })
    // Under the one that comes in, the one before it stays until it is covered.
    const under = adrift(put(prev, s, at), prev.e.start + landing(prev), { x: -to, y: 0 })
    // The wall as one: its pictures stay joined.
    const up = before.map((x, i) => adrift(put(x, s, cells[i]!), s.e.start, { x: -to, y: 0 }))
    st.lay([under, ...up, c], s)
  }
}

/** Where the prints of a pile come to lie, and how far they are turned: high and low in turns. */
const PLACES = [
  { x: -40, y: -390, turn: -3.5 },
  { x: 110, y: 440, turn: 4 },
  { x: -120, y: -340, turn: -5 },
  { x: -100, y: 390, turn: -2 },
  { x: 90, y: -380, turn: 3 },
  { x: -20, y: 420, turn: 5 },
  { x: 120, y: -400, turn: -2.5 },
  { x: 60, y: 350, turn: -4 },
] as const

/** Over a whole reel, or over a part of one: the last of `shots` has the canvas to itself. */
export const pile = (st: Stage, shots: readonly Shot[] = st.shots): void => {
  const photos = shots.filter(reusable)
  /** It opens on one that is large and whole, with room for the title under it. */
  const titled = !!st.title && shots[0] === st.shots[0]
  const rectOf = (s: Shot, place: (typeof PLACES)[number]): Rect => {
    if (s === photos[0] && s === shots[0]) {
      const ratio = s.h / s.w
      const w = Math.min(titled && ratio < 1 ? 900 : 960, 1300 / ratio)
      return { x: (W - w) / 2, y: 130, w, h: w * ratio }
    }
    const ratio = clamp(s.h / s.w, 0.8, 1.3)
    const w = ratio > 1 ? 720 : 960
    return {
      x: W / 2 - w / 2 + place.x,
      y: H / 2 - (w * ratio) / 2 + place.y,
      w,
      h: w * ratio,
    }
  }
  /** Where the face in a print is on the canvas, else the upper half of whoever it shows. */
  const faceIn = (s: Shot, at: Rect): Rect | undefined => {
    const f = st.run.assets[s.clip.assetId]?.subject
    const b = f ?? s.subject
    if (!b) return undefined
    const pose = filling(s, at)
    const [w, h] = [s.w * pose.s, s.h * pose.s]
    const half = 0.3 * Math.min(b.w * w, b.h * h)
    const x = pose.x + ((f ? f.fx : b.x + b.w / 2) - 0.5) * w
    const y = pose.y + ((f ? f.fy : b.y + 0.3 * b.h) - 0.5) * h
    return { x: x - half, y: y - half, w: 2 * half, h: 2 * half }
  }
  const hides = (at: Rect, face: Rect): number =>
    (Math.max(0, Math.min(at.x + at.w, face.x + face.w) - Math.max(at.x, face.x)) *
      Math.max(0, Math.min(at.y + at.h, face.y + face.h) - Math.max(at.y, face.y))) /
    (face.w * face.h)
  /** In turns, but not over the face of one that has only just come. */
  const places: (typeof PLACES)[number][] = []
  /** How much of its face there the next one has to hide, wherever that comes to lie. */
  const spoilt = (s: Shot, place: (typeof PLACES)[number], next: Shot): number => {
    const face = faceIn(s, rectOf(s, place))
    return face ? Math.min(...PLACES.map((p) => hides(rectOf(next, p), face))) : 0
  }
  for (const [n, s] of photos.entries()) {
    const next = photos[n + 1]
    const old = photos.slice(Math.max(0, n - 3), n).map((x, k, all) => {
      const at = places[n - all.length + k]!
      const beats = st.run.beats.filter((b) => b > x.e.start + 40_000 && b <= s.e.start).length
      const fresh = beats < 1 || s.e.start - x.e.start < 600_000 || k === all.length - 1
      return { at, face: faceIn(x, rectOf(x, at)), much: fresh ? 1 : 0.15 }
    })
    const cost = (place: (typeof PLACES)[number], turn: number): number =>
      old.reduce((sum, x) => sum + (x.face ? x.much * hides(rectOf(s, place), x.face) : 0), 0) +
      (old.at(-1)?.at === place ? 1 : 0) +
      (next ? spoilt(s, place, next) : 0) +
      0.01 * turn
    const all = PLACES.map((_, k) => PLACES[(n + k) % PLACES.length]!)
    places.push(all.map((p, k) => ({ p, c: cost(p, k) })).toSorted((a, b) => a.c - b.c)[0]!.p)
  }
  const print = (s: Shot, on: Shot, n: number): MediaClip => {
    const place = places[n]!
    const at = rectOf(s, place)
    const c = windowOn(st.layer(s, RUNS.print, on.e.start, on.e.end), s, filling(s, at), at)
    c.transform.rotation.value = place.turn
    return c
  }
  /** Under a wide one there is another one from the start: no half-empty page. */
  const first = photos[0]
  const begun =
    first && photos.length > 4 && first === shots[0] && rectOf(first, PLACES[0]).h < 1000
      ? photos
          .slice(3)
          .filter((x) => x.moment !== first.moment)
          .toSorted((a, b) => b.h / b.w - a.h / a.w)[0]
      : undefined
  let ground = ''
  /** The last two of them. */
  const were: string[] = []
  let since = 0
  for (const s of shots.slice(0, -1)) {
    const n = photos.indexOf(s)
    // The colour changes with the picture, but never faster than twice a second.
    if (n < 0 || s.e.overlap || !st.free(s.e.start, s.e.end)) continue
    if (!ground || s.e.start - since >= 480_000) {
      const all = [matOf(s), darkOf(s), '#FAFAF8'].filter((c) => st.legible(c))
      // Pictures of one place have one colour: after two pages of it another one.
      const next = all.find((c) => !(were.length > 1 && were.every((x) => sameColour(x, c))))
      ground = next ?? all[0] ?? matOf(s)
      were.push(ground)
      if (were.length > 2) were.shift()
      since = s.e.start
    }
    /** Since when it lies there: the first one from the start. */
    const down = (x: Shot): Us => x.e.start + (x === photos[0] ? 0 : landing(x))
    /** Each its own way, for as long as it lies there. */
    const way = (x: Shot): { x: number; y: number } => {
      const k = photos.indexOf(x) % 4
      return [
        { x: 1, y: 0 },
        { x: 0, y: -1 },
        { x: -1, y: 0 },
        { x: 0, y: 1 },
      ][k]!
    }
    const layers = photos
      .slice(Math.max(0, n - 2), n)
      .map((x) => adrift(print(x, s, photos.indexOf(x)), down(x), way(x)))
    const top = print(s, s, n)
    const there = poseAt(top, 0)
    if (n) land(top, s, { ...there, s: there.s * 1.28 }, way(s))
    else adrift(top, down(s), way(s))
    layers.push(top)
    if (begun && n < 2) {
      const h = Math.min(titled ? 860 : 1020, 860 * (begun.h / begun.w))
      const at = { x: 170, y: H - 50 - h, w: 860, h }
      const c = windowOn(
        st.layer(begun, RUNS.print, s.e.start, s.e.end),
        begun,
        filling(begun, at),
        at,
      )
      c.transform.rotation.value = 3
      layers.unshift(adrift(c, 0, { x: -1, y: 0 }))
    }
    layers[0]!.backdrop = ground
    st.lay(layers, s)
  }
}

/** Bands go through faces that fill the picture: a reel of those gets the prints. */
const bandsOrPile = (st: Stage): void => {
  const photos = st.shots.filter(reusable)
  const able = photos.filter((s) => showsHeads(s, { ...FULL, h: 640 }))
  return (able.length * 2 < photos.length ? pile : bands)(st)
}
/** Keep one visual rhythm until the pictures themselves change shape. A row of
 * landscapes reads well in bands, while a run of upright portraits needs
 * the height of a print. Leave a full-frame shot between the two layouts. */
function pairLayouts(st: Stage, form: (typeof QUICK_FORM)[ConceptId]): boolean {
  const { shots } = st
  if (form !== 'bands' && form !== 'pile') return false
  if (shots.length < 10 || shots.some((s) => s.moving || s.fixed || s.e.overlap)) return false
  const firstWide = form === 'bands'
  const fitsBands = (s: Shot) => showsHeads(s, { ...FULL, h: 640 })
  // Count clear preferences only. A nearly square print can go either way.
  const scores = shots.map((s) =>
    s.w > 1.2 * s.h && fitsBands(s) ? 1 : s.h > 1.2 * s.w || !fitsBands(s) ? -1 : 0,
  )
  const total = scores.reduce<number>((sum, x) => sum + x, 0)
  let left = 0
  let best = 0
  let cut = 0
  for (let i = 1; i <= shots.length - 5; i++) {
    left += scores[i - 1]!
    if (i < 5) continue
    const a = firstWide ? left : -left
    const b = firstWide ? left - total : total - left
    if (a < i / 2 || b < (shots.length - i) / 2 || a + b <= best) continue
    cut = i
    best = a + b
  }
  if (!cut) return false
  const before = shots.slice(0, cut)
  const after = shots.slice(cut)
  if (firstWide) {
    bands(st, before)
    pile(st, after)
  } else {
    pile(st, before)
    bands(st, after)
  }
  return true
}

// Keep a visual phrase intact, then change at a musical or scene boundary.
// Each phrase owns its pictures so a previous stack cannot follow it around.
function sequence(st: Stage, opening: (typeof QUICK_FORM)[ConceptId]): boolean {
  const { shots, run } = st
  if (shots.length < 20 || shots.some((s) => !reusable(s) || s.e.overlap || s.view)) return false
  let previous: 'bands' | 'pile' | 'wall' | undefined
  for (let from = 0; from < shots.length;) {
    let end = shots.length
    if (end - from >= 11) {
      let best = -Infinity
      for (let i = from + 5; i <= Math.min(from + 9, shots.length - 5); i++) {
        const left = shots[i - 1]!,
          right = shots[i]!
        const scene = left.read && right.read && !sameScene(left.read, right.read)
        const beat = run.beats.some((t) => Math.abs(t - right.e.start) < 45_000)
        const shape = left.w > left.h !== right.w > right.h
        const score =
          (scene ? 2 : 0) + (beat ? 1 : 0) + (shape ? 1 : 0) - 0.35 * Math.abs(i - from - 7)
        if (score > best) {
          best = score
          end = i
        }
      }
    }
    const part = shots.slice(from, end)
    const wide = part.filter((s) => s.w > s.h).length / part.length
    const people = part.filter((s) => s.head).length / part.length
    const safe = part.every((s) => showsHeads(s, { ...FULL, h: 640 }))
    const scores = {
      bands: safe ? 1.6 * wide : -Infinity,
      pile: 1 - wide + people,
      wall: people ? -Infinity : 0.75,
    }
    const preferred = opening === 'paper' ? 'pile' : opening
    if (!from) scores[preferred] += 2
    if (previous) scores[previous] = -Infinity
    const style = (['bands', 'pile', 'wall'] as const).toSorted((a, b) => scores[b] - scores[a])[0]!
    // A portrait with a large face is better alone than divided by a seam.
    if (scores[style] === -Infinity) previous = undefined
    else {
      if (style === 'wall') wall(st, part, end === shots.length)
      else if (style === 'pile') pile(st, part)
      else bands(st, part)
      previous = style
    }
    from = end
  }
  return true
}

const RUNNING = { wall, pile, bands: bandsOrPile, paper: pile } as const

const FORMS: Readonly<Record<ConceptId, (st: Stage, turns: readonly Shot[]) => void>> = {
  chapters,
  daylight,
  colours,
  closer,
  match: matched,
  collage: () => undefined,
  pulse,
}

/**
 * Lays the form of the idea over the reel. Returns the shots it is on, which nothing else should
 * touch.
 */
export function applySignature(p: Project, sign: Signature, run: SignatureRun): Set<string> {
  const st = new Stage(p, run, !!sign.words)
  const all = mainTrackLayout(p)
  if (st.shots.length !== all.length || all.length < 4) return new Set()
  // One photo, or two or three, seen several times each.
  const few = st.shots.some((s) => s.clip.view)
  const alone = few && st.shots.every((s) => s.moment === 0)
  if (few && sign.id !== 'collage') {
    // Forms of several pictures need several, and bands go through heads.
    const heads = st.shots.some((s) => isAlive(st.run.assets[s.clip.assetId]!))
    const bands = sign.id === 'pulse' || sign.id === 'chapters'
    if (
      !alone &&
      !sign.fast &&
      !(bands && heads) &&
      !st.shots.some((s) => tooWide(st.run.assets[s.clip.assetId]!))
    )
      FORMS[sign.id](
        st,
        sign.turns.flatMap((i) => (i > 0 && i < st.shots.length - 1 ? (st.shots[i] ?? []) : [])),
      )
    around(st, sign.id, (sign.seed ?? 0) + (sign.take ?? 0), alone)
    return st.touched
  }
  // Made of its own pictures, it runs through the whole reel at any pace.
  if (sign.id === 'collage') collage(st, sign.seed, sign.turns[0], sign.take)
  // Without room for it at the opening there is none later either: it would come from nowhere.
  else if (!sign.fast && st.room(st.shots[0]!, 700_000))
    FORMS[sign.id](
      st,
      sign.turns.flatMap((i) => (i > 0 && i < st.shots.length - 1 ? (st.shots[i] ?? []) : [])),
    )
  // No reel is left with bare cuts because its form did not fit.
  if (!st.touched.size) {
    // The title first: it must not be in the way of what it will stand over.
    st.takeTitle()
    const form = QUICK_FORM[sign.id]
    if (!sign.fast || (!sequence(st, form) && !pairLayouts(st, form))) RUNNING[form](st)
    typeOver(st, BIG[sign.id])
  }
  enterPrint(st, sign)
  openAhead(st, sign)
  return st.touched
}
