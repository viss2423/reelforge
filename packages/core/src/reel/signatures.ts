/**
 * What each idea of `concept.ts` looks like: a form of its own that one would know with the
 * sound off, at the opening, at a turn or the peak, and at the end. Between them the pictures
 * stand alone and fill the frame.
 *
 *   chapters  a contact sheet: the camera moves over it from one frame to the next
 *   daylight  the whole day in bands of sky, from morning at the top to night at the bottom
 *   colours   fields of one colour out of the picture, with the picture as a print on them
 *   closer    a dark frame with a window on the detail that opens in steps to the whole
 *   match     one figure put together from bands of several pictures, then a single one
 *   pulse     the same strip three times over, hard on the beat
 *
 * Everything lies over the shots as ordinary clips (reel/layers.ts); the shots keep their own
 * framing, length and order, so each picture is still shown by itself.
 */
import { clone } from '../ops/errors.ts'
import { insertTextClip } from '../ops/insert.ts'
import { coverSize } from '../ops/kenburns.ts'
import { mainTrackLayout, type MainLayoutEntry } from '../ops/project.ts'
import { fitText, textBlock } from '../ops/textfit.ts'
import { removeTexts, roomyTextTrack, textSpans } from '../ops/textlayout.ts'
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
import { hueOf, type PictureRead } from './read.ts'

/** What an edit wants from its idea's form. */
export interface Signature {
  id: ConceptId
  /** Shots where something new begins, or the peak: the form comes back there. */
  turns: readonly number[]
  /** Words may be added that say what is seen (they are English). */
  words?: boolean
}

export interface SignatureRun {
  assets: Readonly<Record<string, Asset>>
  beats: readonly Us[]
  beat: Us
  origin: Origin
  /** The title was written for this edit, not asked for: the form sets it its own way. */
  ownTitle: boolean
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface Shot {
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
}

const FULL: Rect = { x: 0, y: 0, w: W, h: H }
/** The picture is always seen by itself for at least this long in its own shot. */
const ALONE: Us = 700_000
/** A title is up for at least this long; without the time it stays the usual one. */
const READABLE: Us = 900_000
/** A form that is there for less than this is a flicker. */
const SEEN: Us = 500_000

/* ------------------------------------------------------------------ pieces of pictures */

/** The part of a picture inside `rect`, with the picture standing at `pose`. */
const windowOn = (c: MediaClip, s: Shot, pose: Pose, rect: Rect): MediaClip => {
  const [w, h] = [s.w * pose.s, s.h * pose.s]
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
const placed = (r: Rect): Pose => ({
  x: r.x + r.w / 2,
  y: r.y + r.h / 2,
  s: r.w / Math.min(W, (H * r.w) / r.h),
})

/** Where the picture stands when `rect` shows its point of interest, `zoom` times closer than
 * needed to fill it. `at`: where in the rect that point goes, 0..1. */
const filling = (s: Shot, rect: Rect, zoom = 1, at = { x: 0.5, y: 0.5 }): Pose => {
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
const luminance = (hex: string): number => {
  const n = Number.parseInt(hex.slice(1, 7), 16)
  const f = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return (
    0.2126 * f((n >> 16) / 255) + 0.7152 * f(((n >> 8) & 255) / 255) + 0.0722 * f((n & 255) / 255)
  )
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
/** Nearly black, with a trace of the picture's darkest colour. */
const darkOf = (s: Shot): string => {
  const d = (s.read?.palette ?? []).map((c) => hueOf(c.hex)).toSorted((a, b) => a.l - b.l)[0]
  return d ? hsl(d.h, Math.min(d.s, 0.35), 0.055) : '#0D0D0E'
}
const PAPER = '#F1EDE4'
const INK = '#191714'

/* ------------------------------------------------------------------ the reel as a form sees it */

class Stage {
  readonly shots: readonly Shot[]
  readonly touched = new Set<string>()
  readonly fps: number
  /** The title Auto edit wrote, for the form to set. */
  readonly title: string | undefined

  readonly p: Project
  readonly run: SignatureRun
  readonly words: boolean

  constructor(p: Project, run: SignatureRun, words: boolean) {
    this.p = p
    this.run = run
    this.words = words
    this.title = this.#hook()?.text
    this.fps = p.settings.fps
    this.shots = mainTrackLayout(p).flatMap((e): Shot[] => {
      const c = e.clip
      const a = run.assets[c.assetId]
      if (c.type !== 'image' || !a?.width || !a.height) return []
      const size = coverSize(a.width, a.height)
      const subject = a.read?.subject ?? a.subject
      return [
        {
          e,
          clip: c,
          ...(a.read ? { read: a.read } : {}),
          w: size.w,
          h: size.h,
          fx: a.subject?.fx ?? (subject ? subject.x + subject.w / 2 : 0.5),
          fy: a.subject?.fy ?? (subject ? subject.y + subject.h / 2 : 0.45),
          ...(subject ? { subject } : {}),
        },
      ]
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
    const own = this.#hook()?.id
    return (
      !this.p.tracks.some((t) => t.kind === 'overlay' && !t.hidden && t.clips.some(meets)) &&
      !textSpans(this.p).some((s) => meets(s.clip) && s.clip.id !== own)
    )
  }

  /** How long a form can last at the beginning (or the end) of a shot: whole beats if it can. */
  room(s: Shot, want: Us, least: Us = SEEN): Us | undefined {
    const { from, to } = this.clear(s)
    const most = Math.min(want, to - from - ALONE)
    if (s.e.overlap || most < least) return undefined
    return most
  }

  /** Beats (or their halves) in a shot at which a form changes, `n` of them within `long`. */
  steps(from: Us, long: Us, n: number): Us[] {
    const units = [2, 1, 0.5].map((k) => k * this.run.beat)
    const on = units.find((u) => u * n <= long * 1.02 && u >= 230_000)
    if (on) {
      const first = this.run.beats.find((b) => b >= from - 40_000) ?? from
      const base = Math.abs(first - from) < 60_000 ? first : from
      return Array.from({ length: n }, (_, i) => this.frame(base + on * (i + 1)))
    }
    return Array.from({ length: n }, (_, i) => this.frame(from + (long * (i + 1)) / n))
  }

  layer(s: Shot, name: string, from: Us, to: Us): MediaClip {
    return layerOf(s.clip, name, this.run.origin, from, to - from)
  }

  /** Where the shot's own picture is at a time of the reel. */
  pose(s: Shot, t: Us): Pose {
    return poseAt(s.clip, clamp(t - s.e.start, 0, s.clip.duration))
  }

  lay(layers: readonly MediaClip[], ...shots: readonly Shot[]): void {
    lay(this.p, layers)
    for (const s of shots) this.touched.add(s.clip.id)
  }

  /** The title Auto edit wrote for this edit. */
  #hook(): TextClip | undefined {
    if (!this.run.ownTitle) return undefined
    return textSpans(this.p).find(
      (s) => s.clip.name === `${PREFIX}hook` && s.clip.origin?.by === 'autoedit' && !s.track.locked,
    )?.clip
  }

  /** Takes the title off the project; the form sets it instead. */
  takeTitle(): void {
    const hook = this.#hook()
    if (hook) removeTexts(this.p, (c) => c.id === hook.id)
  }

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
      edge === 'top' ? spot.y + b.height / 2 : edge === 'bottom' ? spot.y - b.height / 2 : spot.y
    const track = roomyTextTrack(this.p, from, to)
    const clip = insertTextClip(this.p, {
      at: from,
      duration: to - from,
      text,
      style,
      ...(track ? { trackId: track } : {}),
    })
    clip.name = `${PREFIX}${TYPE}`
    clip.origin = clone(this.run.origin)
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
  const cells = Array.from({ length: n }, (_, i) => ({
    x: x0 + (i % cols) * (w + gap),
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
      if (!i) c.backdrop = PAPER
      return c
    }),
  )
}

const chapters = (st: Stage, turns: readonly Shot[]): void => {
  const { shots } = st
  const [first, last] = [shots[0]!, shots.at(-1)!]
  const frames = pick(shots, 9, [
    first,
    last,
    ...turns,
    ...turns.map((t) => shots[shots.indexOf(t) - 1]!),
  ])
  const serif = { fontFamily: 'Instrument Serif', fontWeight: 400, color: INK, letterSpacing: -2 }
  const long = st.room(first, 1_900_000, st.title ? READABLE + 350_000 : 900_000)
  if (long && st.free(first.e.start, first.e.start + long)) {
    const from = first.e.start
    const to = st.frame(from + long)
    const go = st.frame(to - Math.min(620_000, long * 0.45, st.title ? long - READABLE : long))
    sheet(
      st,
      frames,
      from,
      to,
      [{ t: from }, { t: go }, { t: to, on: first, easing: 'easeInOut' }],
      new Map([[first, st.pose(first, to)]]),
    )
    st.touched.add(first.clip.id)
    st.takeTitle()
    if (st.title)
      st.type(st.title, from, go, serif, {
        x: sheetOf(frames.length, SHEET_TOP).cells[0]!.x,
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
    )
    st.touched.add(s.clip.id)
  }
  // At the end all of them lie there together.
  const room = st.room(last, 1_500_000, 900_000)
  if (room && last !== first) {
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
  const day = pick(shots, 5, [first, last, ...turns])
  const high = H / day.length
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
  const band = (s: Shot, i: number, from: Us, to: Us): { c: MediaClip; at: Rect } => {
    const at = { x: 0, y: Math.floor(i * high) - 1, w: W, h: Math.ceil(high) + 2 }
    const sky = s.read?.horizon
    const look = { ...s, fy: sky !== undefined ? clamp(sky - 0.04, 0.1, 0.9) : s.fy }
    return { c: windowOn(st.layer(s, 'Band of the day', from, to), s, filling(look, at), at), at }
  }
  /** Where a band goes when it leaves: the morning up, the rest of the day down. */
  const away = (at: Rect, i: number): Pose => ({
    ...placed(at),
    y: i ? H + at.h * (i - 0.4) : -at.h,
  })
  const long = st.room(first, 2_300_000, st.title ? READABLE + 450_000 : 1_000_000)
  if (long && st.free(first.e.start, first.e.start + long)) {
    const from = first.e.start
    const to = st.frame(from + long)
    const go = Math.max(long * 0.5, st.title ? READABLE : 0)
    const layers = day.map((s, i) => {
      const { c, at } = band(s, i, from, to)
      // Night goes first.
      const start = go + ((day.length - 1 - i) / day.length) * (long - go) * 0.45
      move(c, placed(at), away(at, i), st.frame(start), to - from, 'easeInOut')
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
  if (room && last !== first) {
    const to = last.e.end
    const from = st.frame(to - room)
    if (!st.free(from, to)) return
    st.lay(
      day.map((s, i) => {
        const { c, at } = band(s, i, from, to)
        const start = (i / day.length) * room * 0.35
        move(c, away(at, i), placed(at), st.frame(start), st.frame(start + room * 0.45), 'easeOut')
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
    const long = st.room(s, 1_800_000, titled ? READABLE + 350_000 : 700_000)
    if (!long) return
    const from = s.e.start
    const to = st.frame(from + long)
    if (!st.free(from, to)) return
    const field = fieldOf(s)
    const c = st.layer(s, 'Colour field', from, to)
    c.backdrop = field
    // As large as a print on a page: all of it, or as much of a wide one as fits a 4:5.
    const end = st.pose(s, to)
    const part = Math.min(1, 0.8 / (s.w / s.h))
    const middle = clamp(0.5 + (W / 2 - end.x) / (s.w * end.s), part / 2, 1 - part / 2)
    c.crop = { left: middle - part / 2, right: 1 - middle - part / 2, top: 0, bottom: 0 }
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
    const go = st.frame(long - Math.min(480_000, long * 0.4, titled ? long - READABLE : long))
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
  // All of them side by side: the reel as a row of colours, that parts for the last one.
  const long = st.room(last, 1_500_000, 800_000)
  if (long && last !== first) {
    const from = last.e.start
    const to = st.frame(from + long)
    if (!st.free(from, to)) return
    const row = pick(shots, 5, [first, last])
    const wide = W / row.length
    const go = st.frame(long * 0.5)
    st.lay(
      row.map((s, i) => {
        const at = { x: Math.floor(i * wide) - 1, y: 0, w: Math.ceil(wide) + 2, h: H }
        const c = windowOn(st.layer(s, 'Row of colours', from, to), s, filling(s, at), at)
        const home = placed(at)
        const start = go + (i / row.length) * (long - go) * 0.4
        move(
          c,
          home,
          { ...home, y: home.y + (i % 2 ? H : -H) },
          st.frame(start),
          Math.min(to - from, st.frame(start + (long - go) * 0.6)),
          'easeIn',
        )
        return c
      }),
      last,
    )
  }
}

/* ------------------------------------------------------------------ closer */

const closer = (st: Stage, turns: readonly Shot[]): void => {
  const { shots } = st
  const [first, last] = [shots[0]!, shots.at(-1)!]
  const open = (s: Shot, titled: boolean): void => {
    const long = st.room(s, 2_100_000, titled ? READABLE : 800_000)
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
    const sizes = [
      { w: 400, h: 400 },
      { w: 660, h: 860 },
      { w: 900, h: 1380 },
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
    if (to - at >= 450_000 && !s.e.overlap && st.free(from, to)) {
      // The picture in itself, twice, each time closer to the same point.
      const pose = st.pose(s, at)
      const x = pose.x + (s.fx - 0.5) * s.w * pose.s
      const y = pose.y + (s.fy - 0.5) * s.h * pose.s
      const late = st.frame(at + Math.min(st.run.beat, (to - at) / 2))
      st.lay(
        [0.72, 0.42].map((k, i) => {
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

const matched = (st: Stage, turns: readonly Shot[]): void => {
  const { shots } = st
  const [first, last] = [shots[0]!, shots.at(-1)!]
  const alike = shots.filter((s) => s.subject)
  if (alike.length < 4 || !first.subject) return
  /** Bands of `parts` in turn, each where its own picture has it, then the shot itself. */
  const compose = (
    s: Shot,
    others: readonly Shot[],
    rounds: number,
    long: Us,
    titled: boolean,
  ): void => {
    const n = others.length + 1
    const from = s.e.start
    const cuts = [from, ...st.steps(from, long, rounds)]
    const to = cuts.at(-1)!
    if (!s.subject || !st.free(from, to) || to > st.clear(s).to - ALONE * 0.8) return
    const pose = st.pose(s, from)
    const top = clamp(pose.y + (s.subject.y - 0.5) * s.h * pose.s, 0, H * 0.55)
    const low = clamp(pose.y + (s.subject.y + s.subject.h - 0.5) * s.h * pose.s, H * 0.45, H)
    const lines = [
      0,
      ...Array.from({ length: n - 1 }, (_, i) => Math.round(top + ((low - top) * (i + 1)) / n)),
      H,
    ]
    const all = [s, ...others]
    for (let r = 0; r < rounds; r++)
      st.lay(
        lines.slice(1).map((y1, i) => {
          const x = all[(i + r) % n]!
          const y0 = lines[i]!
          const at = { x: 0, y: y0, w: W, h: y1 - y0 }
          return windowOn(
            st.layer(x, 'Put together', cuts[r]!, cuts[r + 1]!),
            x,
            st.pose(x, x.e.start),
            at,
          )
        }),
        s,
      )
    if (titled) st.takeTitle()
    if (titled && st.title) {
      // Over the mixed figure only, and above the faces: the picture itself stays clean.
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
  }
  /** The ones whose subject is most like this one's in height, so that the parts meet. */
  const near = (s: Shot, n: number): Shot[] => {
    const span = (x: Shot): [number, number] => {
      const pose = st.pose(x, x.e.start)
      const mid = pose.y + (x.subject!.y + x.subject!.h / 2 - 0.5) * x.h * pose.s
      return [mid, x.subject!.h * x.h * pose.s]
    }
    const [mid, high] = span(s)
    const off = (x: Shot): number => {
      const [m, h] = span(x)
      return Math.abs(m - mid) + Math.abs(h - high) / 2
    }
    return alike
      .filter((x) => x !== s)
      .toSorted((a, b) => off(a) - off(b))
      .slice(0, n)
  }
  const opening = st.room(first, 1_800_000, st.title ? READABLE : 700_000)
  if (opening) compose(first, near(first, 2), opening >= 1_400_000 ? 3 : 2, opening, true)
  for (const s of turns.filter((x) => x !== first && x !== last)) {
    const long = st.room(s, 1_000_000, 450_000)
    if (long) compose(s, near(s, 1), 2, long, false)
  }
  const long = st.room(last, 1_800_000, 800_000)
  if (long && last !== first) compose(last, near(last, 2), long >= 1_400_000 ? 3 : 2, long, false)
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
  // The same strip, once more on every beat, and then all of it.
  const long = st.room(first, 1_900_000, st.title ? READABLE + 200_000 : 750_000)
  if (long) {
    const from = first.e.start
    const cuts = [from, ...st.steps(from, long, 3)]
    const to = cuts.at(-1)!
    if (st.free(from, to) && to <= st.clear(first).to - ALONE * 0.8) {
      st.lay(
        three.map((_, i) => {
          const c = strip(first, 'Repeat', i, cuts[i]!, to, 1)
          if (!i) c.backdrop = '#000000'
          return c
        }),
        first,
      )
      st.takeTitle()
      const words = st.title?.split(/\s+/) ?? []
      if (st.title) {
        // One line of it on each strip.
        const per = Math.ceil(words.length / 3)
        for (let i = 0; i * per < words.length; i++)
          st.type(
            words.slice(i * per, (i + 1) * per).join(' '),
            cuts[i]!,
            to,
            { fontFamily: 'Anton', fontWeight: 400, uppercase: true, color: '#FFFFFF' },
            {
              x: W / 2,
              y: i * 640 + 320,
              align: 'center',
              edge: 'middle',
              width: 980,
              cap: [150, 290],
              lines: 1,
            },
          )
      }
    }
  }
  // Before a long shot, the quick ones once more, together.
  for (const s of turns.filter((x) => x !== last && x !== first).slice(0, 2)) {
    const i = shots.indexOf(s)
    const quick = [...shots.slice(Math.max(0, i - 3), i), s].slice(-4)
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
  if (close && last !== first) {
    const from = last.e.start
    const cuts = [from, ...st.steps(from, close, 3)]
    const to = cuts.at(-1)!
    if (st.free(from, to) && to <= st.clear(last).to - ALONE * 0.8)
      st.lay(
        [2.6, 1.7, 1].map((zoom, i) => strip(last, 'Repeat', i, from, cuts[3 - i]!, zoom)),
        last,
      )
  }
}

const FORMS: Readonly<Record<ConceptId, (st: Stage, turns: readonly Shot[]) => void>> = {
  chapters,
  daylight,
  colours,
  closer,
  match: matched,
  pulse,
}

/**
 * Lays the form of the idea over the reel. Returns the shots it is on, which nothing else should
 * touch; none when the reel leaves no room for it (many pictures in a few seconds).
 */
export function applySignature(p: Project, sign: Signature, run: SignatureRun): Set<string> {
  const st = new Stage(p, run, !!sign.words)
  const all = mainTrackLayout(p)
  if (st.shots.length !== all.length || all.length < 4) return new Set()
  // Without room for it at the opening there is none later either: it would come from nowhere.
  if (!st.room(st.shots[0]!, 700_000)) return new Set()
  FORMS[sign.id](
    st,
    sign.turns.flatMap((i) => (i > 0 && i < st.shots.length - 1 ? (st.shots[i] ?? []) : [])),
  )
  return st.touched
}
