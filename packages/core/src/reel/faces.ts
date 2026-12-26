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
import type { Asset, MediaClip, Project, TextClip, Us } from '../schema.ts'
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
      if (!r) return []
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
    const to = Math.max(...set.map((c) => c.start + c.duration))
    const seen = facesSeen(p, assets, from, to, focus)
    const boxes = (dy: number): Rect[] =>
      set.map((c) =>
        textRect(c.text, c.style, c.transform.x.value, evaluate(c.transform.y, 0) + dy),
      )
    const first = boxes(0)
    const [top, bottom] = [Math.min(...first.map((b) => b.y0)), Math.max(...first.map((b) => b.y1))]
    const areas = o.own(from, to)
    const things = subjectsShown(p, assets, from, to, focus)
    /** Until when nothing alive is under the words there. */
    const clear = (dy: number): Us => {
      const b = boxes(dy)
      return (
        seen.find(({ faces }) =>
          faces.some((r) =>
            b.some((x) => overlapArea(x, r) > 0.06 * (r.x1 - r.x0) * (r.y1 - r.y0)),
          ),
        )?.at ?? to
      )
    }
    const cost = (dy: number): number => {
      const b = boxes(dy)
      const on = (rects: readonly Rect[]): number =>
        rects.reduce((n, r) => n + b.reduce((m, x) => m + overlapArea(x, r), 0), 0)
      const size = b.reduce((n, x) => n + (x.x1 - x.x0) * (x.y1 - x.y0), 0)
      return (
        (on(areas) > 0 ? 100 : 0) +
        (on(captions) / size) * 10 +
        (things.length ? (on(things) / things.length / size) * 2 : 0) +
        Math.abs(dy) / 1920
      )
    }
    const ways = [0]
    if (still)
      for (let y = SAFE_ZONE.top; y + bottom - top <= SAFE_ZONE.bottom; y += 16) ways.push(y - top)
    const words = set.reduce((n, c) => n + c.text.trim().split(/\s+/).length, 0)
    const least = Math.min(to - from, clamp(words * 240_000, WORDS_LEAST, 1_500_000))
    const long = (dy: number): number => Math.min(clear(dy) - from, least * 1.6)
    const best = ways.reduce((a, b) => {
      const [x, y] = [long(a), long(b)]
      return y > x + 90_000 || (y > x - 90_000 && cost(b) < cost(a) - 0.12) ? b : a
    })
    const until = clear(best)
    for (const c of set)
      if (best) c.transform.y.value = Math.round(evaluate(c.transform.y, 0) + best)
    if (until >= to) continue
    if (until - from >= least) {
      // They go with the picture that leaves no room for them.
      for (const c of set) {
        c.duration = wholeFrame(until - c.start, p.settings.fps)
        if (c.duration < 200_000) gone.add(c.id)
        for (const k of ['animationIn', 'animationOut'] as const)
          if (c[k]) c[k].duration = Math.min(c[k].duration, Math.round(c.duration / 3))
      }
    } else if (!title?.asked || !set.some((c) => c.id === title!.id || c.name === FORM_TEXT))
      for (const c of set) gone.add(c.id)
  }
  if (gone.size) removeTexts(p, (c) => gone.has(c.id))
  return gone
}
