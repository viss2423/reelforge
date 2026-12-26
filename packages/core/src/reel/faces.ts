/**
 * Where the faces of people and animals are on the canvas while the pictures change, so that no
 * words lie across them.
 */
import { evaluate } from '../animation.ts'
import type { Focus } from '../ops/kenburns.ts'
import { mainTrackLayout } from '../ops/project.ts'
import {
  overlapArea,
  SAFE_ZONE,
  subjectRect,
  subjectsShown,
  textRect,
  type Rect,
} from '../ops/textfit.ts'
import { removeTexts, textSpans } from '../ops/textlayout.ts'
import type { Asset, MediaClip, Project, TextClip, TextStyle, Us } from '../schema.ts'
import { clamp, FORM_TEXT, wholeFrame } from './layers.ts'
import { LIVING } from './read.ts'

/** How often it is looked at. */
const STEP: Us = 100_000
/** A print lies a little askew; more than this and it is on its way out. */
const ASKEW = 20
/** The least time in which our own few words can be read. */
const WORDS_LEAST: Us = 900_000

/** The face in a picture, 0..1: the one that was found, or the upper part of an animal or a body. */
const faceOf = (a: Asset | undefined, own: Focus | undefined): Focus | undefined => {
  if (own?.head) return { ...own, box: own.head }
  const s = a?.subject ?? a?.read?.subject
  if (!s) return undefined
  if (a?.subject?.source === 'face') {
    const { fx, fy } = a.subject
    // Head and shoulders are around it.
    const [w, h] = [s.w * 0.56, s.h * 0.48]
    return { x: fx, y: fy, box: { x: fx - w / 2, y: fy - h / 2, w, h } }
  }
  if (!a?.read?.subjects.slice(0, 2).some((x) => LIVING.has(x))) return undefined
  const box = { x: s.x + s.w * 0.15, y: s.y, w: s.w * 0.7, h: s.h * 0.6 }
  return { x: box.x + box.w / 2, y: box.y + box.h / 2, box }
}

/** How much of the box the clip's crop leaves. */
const partOf = (b: NonNullable<Focus['box']>, { crop }: MediaClip): number => {
  const w = Math.min(b.x + b.w, 1 - crop.right) - Math.max(b.x, crop.left)
  const h = Math.min(b.y + b.h, 1 - crop.bottom) - Math.max(b.y, crop.top)
  return (Math.max(0, w) * Math.max(0, h)) / Math.max(1e-6, b.w * b.h)
}

const ALL: Focus = { x: 0.5, y: 0.5, box: { x: 0, y: 0, w: 1, h: 1 } }

/** The faces one sees at each moment from `from` to `to`: not those another picture lies on. */
export function facesSeen(
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  from: Us,
  to: Us,
  focus: Readonly<Record<string, Focus>> = {},
): { at: Us; faces: Rect[] }[] {
  const main = mainTrackLayout(p)
  const over = p.tracks.flatMap((t) =>
    t.kind === 'overlay' && !t.hidden
      ? t.clips.filter((c): c is MediaClip => c.type === 'image' || c.type === 'video')
      : [],
  )
  const flat = (c: MediaClip, t: Us): MediaClip =>
    Math.abs(evaluate(c.transform.rotation, t)) <= ASKEW
      ? { ...c, transform: { ...c.transform, rotation: { value: 0, keyframes: [] } } }
      : c
  const out: { at: Us; faces: Rect[] }[] = []
  for (let at = from; at < to; at += STEP) {
    const e = main.findLast((x) => x.start <= at)
    const up = [
      ...(e ? [{ c: e.clip as MediaClip, t: at - e.start }] : []),
      ...over
        .filter((c) => c.start <= at && c.start + c.duration > at)
        .map((c) => ({ c, t: at - c.start })),
    ].filter(({ c, t }) => evaluate(c.transform.opacity, t) > 0.5)
    const frames = up.map(({ c, t }) => subjectRect(flat(c, t), assets[c.assetId], t, ALL))
    const faces = up.flatMap(({ c, t }, i) => {
      const a = assets[c.assetId]
      const face = faceOf(a, focus[c.assetId])
      const r = face && subjectRect(flat(c, t), a, t, face)
      // A slice of it is colour and no face.
      if (!r || partOf(face.box!, c) < 0.6) return []
      const [x, y] = [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2]
      const hidden = frames
        .slice(i + 1)
        .some((f) => f && f.x0 <= x && f.x1 >= x && f.y0 <= y && f.y1 >= y)
      return hidden || x < 0 || x > 1080 || y < 0 || y > 1920 ? [] : [r]
    })
    out.push({ at, faces })
  }
  return out
}

interface Way {
  dy: number
  k: number
}
/** Large type has no room beside a face that fills the canvas; smaller type has, up to a point. */
const SIZES = [1, 0.8, 0.62, 0.5, 0.4] as const
const SMALLEST = 108
/** `apart`: one of several that keep their places to each other; else it gets fewer lines. */
const smaller = (style: TextStyle, k: number, apart: boolean): TextStyle => ({
  ...style,
  fontSize: Math.round(style.fontSize * k),
  maxWidth: apart ? Math.round(style.maxWidth * k) : Math.max(style.maxWidth, 900),
  letterSpacing: style.letterSpacing * k,
})

/** The words are gone by then. */
const endAt = (c: TextClip, t: Us, fps: number): void => {
  if (c.start + c.duration <= t) return
  c.duration = wholeFrame(t - c.start, fps)
  for (const k of ['animationIn', 'animationOut'] as const)
    if (c[k]) c[k].duration = Math.min(c[k].duration, Math.round(c.duration / 3))
}

/**
 * Where the pictures have come to stand decides where our own words can, and for how long: they
 * lie across no face and no animal, also when the picture under them changes.
 */
export function wordsOffFaces(
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  o: {
    run: string
    title?: { id: string; set: boolean; asked?: boolean }
    focus?: Readonly<Record<string, Focus>>
    /** Where the captions are. */
    captions: readonly Rect[]
    /** What the creator has put there. */
    own: (from: Us, to: Us) => readonly Rect[]
    /** When the opening ends: words that can be read by then go with it. */
    opening?: Us
  },
): ReadonlySet<string> {
  const { run, title, focus, captions } = o
  const spans = textSpans(p)
  const gone = new Set<string>()
  const done = new Set<TextClip>()
  for (const { clip } of spans) {
    if (done.has(clip) || clip.origin?.run !== run || (title?.set && title.id === clip.id)) continue
    // Words that are set as one stay together.
    const [from, end] = [clip.start, clip.start + clip.duration]
    const set = spans.map((s) => s.clip).filter((c) => c.start < end && c.start + c.duration > from)
    set.forEach((c) => done.add(c))
    if (set.some((c) => c.origin?.run !== run || c.behindSubject)) continue
    const still = set.every((c) => !c.transform.y.keyframes.length)
    const words = set.reduce((n, c) => n + c.text.trim().split(/\s+/).length, 0)
    const enough = clamp(words * 240_000, WORDS_LEAST, 1_500_000)
    const { opening } = o
    if (opening !== undefined && set.every((c) => opening - c.start >= enough))
      for (const c of set) endAt(c, opening, p.settings.fps)
    const to = Math.max(...set.map((c) => c.start + c.duration))
    const seen = facesSeen(p, assets, from, to, focus)
    const y = (c: TextClip): number => evaluate(c.transform.y, 0)
    const plain = set.map((c) => textRect(c.text, c.style, c.transform.x.value, y(c)))
    const [top, bottom] = [Math.min(...plain.map((b) => b.y0)), Math.max(...plain.map((b) => b.y1))]
    const middle = (top + bottom) / 2
    /** The words `k` times as large around their middle, and `dy` further down. */
    const at = (c: TextClip, { dy, k }: Way) => ({
      x: 540 + (c.transform.x.value - 540) * k,
      y: middle + (y(c) - middle) * k + dy,
      style: k === 1 ? c.style : smaller(c.style, k, set.length > 1),
    })
    const boxes = (way: Way): Rect[] =>
      set.map((c) => {
        const to = at(c, way)
        return textRect(c.text, to.style, to.x, to.y)
      })
    const areas = o.own(from, to)
    const things = subjectsShown(p, assets, from, to, focus)
    /** Until when nothing alive is under the words there. */
    const clear = (way: Way): Us => {
      const b = boxes(way)
      return (
        seen.find(({ faces }) =>
          faces.some((r) =>
            b.some((x) => overlapArea(x, r) > 0.06 * (r.x1 - r.x0) * (r.y1 - r.y0)),
          ),
        )?.at ?? to
      )
    }
    const cost = (way: Way): number => {
      const b = boxes(way)
      const on = (rects: readonly Rect[]): number =>
        rects.reduce((n, r) => n + b.reduce((m, x) => m + overlapArea(x, r), 0), 0)
      const size = b.reduce((n, x) => n + (x.x1 - x.x0) * (x.y1 - x.y0), 0)
      return (
        (on(areas) > 0 ? 100 : 0) +
        (on(captions) / size) * 10 +
        (things.length ? (on(things) / things.length / size) * 2 : 0) +
        Math.abs(way.dy) / 1920 +
        (1 - way.k) * 0.6
      )
    }
    const ways: Way[] = [{ dy: 0, k: 1 }]
    if (still)
      for (const k of SIZES) {
        if (k < 1 && set.some((c) => c.style.fontSize * k < SMALLEST)) break
        const b = boxes({ dy: 0, k })
        const [high, low] = [Math.min(...b.map((x) => x.y0)), Math.max(...b.map((x) => x.y1))]
        for (let t = SAFE_ZONE.top; t + low - high <= SAFE_ZONE.bottom; t += 16)
          ways.push({ dy: t - high, k })
      }
    const least = Math.min(to - from, enough)
    const long = (way: Way): number => Math.min(clear(way) - from, least * 1.6)
    const best = ways.reduce((a, b) => {
      const [x, y] = [long(a), long(b)]
      return y > x + 90_000 || (y > x - 90_000 && cost(b) < cost(a) - 0.12) ? b : a
    })
    const until = clear(best)
    if (still)
      for (const c of set) {
        const to = at(c, best)
        c.transform.x.value = Math.round(to.x)
        c.transform.y.value = Math.round(to.y)
        c.style = to.style
      }
    if (until >= to) continue
    if (until - from >= least) {
      // They go with the picture that leaves no room for them.
      for (const c of set) {
        endAt(c, until, p.settings.fps)
        if (c.duration < 200_000) gone.add(c.id)
      }
    } else if (!title?.asked || !set.some((c) => c.id === title!.id || c.name === FORM_TEXT))
      for (const c of set) gone.add(c.id)
  }
  if (gone.size) removeTexts(p, (c) => gone.has(c.id))
  return gone
}
