/**
 * What makes a reel out of one, two or three photos (reel/views.ts): some of its shots are not the
 * photo filling the screen but all of it as a print on a ground of its own colour, a part of it in
 * a smaller window, two parts together, or the photo coming in piece by piece. Everything is shown
 * at a size its pixels allow, and with all of whoever's head it is.
 */
import { coverSize } from '../ops/kenburns.ts'
import type { Asset, HexColor, MediaClip, Us } from '../schema.ts'
import type { ConceptId } from './concept.ts'
import { clamp, H, setPoses, W, type Pose } from './layers.ts'
import { hueOf } from './read.ts'
import type { Rect, Shot, Stage } from './signatures.ts'
import { isAlive, partsOf, roomFor, SOFT, type Box } from './views.ts'

export const AROUND = {
  print: 'Print of it',
  window: 'Part of it',
  pair: 'Two parts',
  pieces: 'Piece by piece',
  pan: 'Along it',
} as const
type Kind = keyof typeof AROUND

/** What each idea shows a photo in, one after the other. */
const KINDS: Readonly<Record<ConceptId, readonly Kind[]>> = {
  chapters: ['pair', 'print', 'window'],
  daylight: ['pan', 'pair', 'print'],
  colours: ['print', 'window', 'print', 'pair'],
  closer: ['window', 'print', 'window'],
  match: ['window', 'pan', 'pair', 'print'],
  pulse: ['pieces', 'pair', 'pieces', 'window'],
  collage: ['print', 'window'],
}

const hex = (h: number, s: number, l: number): HexColor => {
  const a = s * Math.min(l, 1 - l)
  const at = (n: number): string => {
    const k = (n + h / 30) % 12
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
      .toString(16)
      .padStart(2, '0')
  }
  return `#${at(0)}${at(8)}${at(4)}`
}

/** A colour out of the photo: strong for `colours`, dark for `closer`, else quiet. */
const groundOf = (a: Asset, id: ConceptId, dark: boolean): HexColor => {
  const all = (a.read?.palette ?? []).map((c) => ({ ...hueOf(c.hex), share: c.share }))
  const weight = (c: (typeof all)[number]): number =>
    c.s * (1 - Math.abs(2 * c.l - 1)) * Math.sqrt(c.share)
  const c = all.toSorted((x, y) => weight(y) - weight(x))[0]
  // Next to grey there is no colour to take: of a photo in black and white it would be any.
  if (!c || c.s * (1 - Math.abs(2 * c.l - 1)) < 0.1)
    return dark || id === 'closer' || id === 'pulse' ? '#121212' : '#F4F4F2'
  if (id === 'closer' || id === 'pulse') return hex(c.h, Math.min(c.s, 0.3), 0.07)
  if (id === 'colours' && c.s > 0.12) return hex(c.h, clamp(c.s, 0.3, 0.7), clamp(c.l, 0.36, 0.62))
  return hex(c.h, Math.min(c.s, dark ? 0.35 : 0.22), dark ? 0.12 : 0.9)
}

const poseIn = (r: Rect, k = 1): Pose => ({
  x: r.x + r.w / 2,
  y: r.y + r.h / 2,
  s: (k * r.w) / Math.min(W, (H * r.w) / r.h),
})
const middle = (w: number, h: number, y = H / 2): Rect => ({ x: (W - w) / 2, y: y - h / 2, w, h })

/** How much of the smaller of two parts is in the other one too. */
const meet = (a: Box, b: Box): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return (Math.max(0, w) * Math.max(0, h)) / Math.min(a.w * a.h, b.w * b.h)
}

/** How a print can lie: large in the middle, smaller and higher, large and lower. */
const LAID = [
  { size: 1, y: 960 },
  { size: 0.82, y: 820 },
  { size: 0.94, y: 1040 },
] as const

/** Whoever it is of is wider than the screen shows of it: in full screen a head is cut off. */
export const tooWide = (a: Asset): boolean => {
  const s = a.subject ?? a.read?.subject
  return !!s && isAlive(a) && roomFor(s).w * a.width! > (a.height! * W) / H
}

/**
 * It is wide, and high enough to have the canvas without being soft. (Of somebody who is too wide
 * for it the way along is no larger than the photo in full screen, and shows the head.)
 */
const canPan = (a: Asset): boolean =>
  (H / a.height! <= SOFT || tooWide(a)) && (H * a.width!) / a.height! >= W * 1.3

/** A panorama: all of it across the canvas is only a thin strip. */
const isLong = (a: Asset): boolean => a.width! / a.height! >= 1.9

/** How high such a photo is when one goes along it: as its pixels allow, with ground above and below. */
const longHeight = (a: Asset): number | undefined => {
  const h = Math.min(H, a.height! * SOFT)
  return isLong(a) && h >= 0.55 * H ? h : undefined
}

/** A shot of the photo, seen from here: its layers are parts of all of it, whatever it shows. */
class Around {
  readonly st: Stage
  readonly id: ConceptId
  /** The whole reel on dark grounds, in every other version. */
  readonly dark: boolean
  constructor(st: Stage, id: ConceptId, dark: boolean) {
    this.st = st
    this.id = id
    this.dark = dark
  }

  cut(s: Shot, name: string, b: Box, from: Us, to: Us): MediaClip {
    const c = this.st.layer(s, name, from, to)
    c.crop = { left: b.x, top: b.y, right: 1 - b.x - b.w, bottom: 1 - b.y - b.h }
    for (const k of ['left', 'top', 'right', 'bottom'] as const) c.crop[k] = clamp(c.crop[k], 0, 1)
    c.fit = 'contain'
    return c
  }

  /** Along a wide photo: to the face of whoever it is of, or across a view. */
  pan(s: Shot, a: Asset, turn: number, from: Us, to: Us): MediaClip | undefined {
    const high = longHeight(a) ?? H
    let wide = (high * a.width!) / a.height!
    const long = to - from
    // Of one who is there as a whole anyway it would only cut something off.
    if (!(canPan(a) || longHeight(a)) || (isAlive(a) && !tooWide(a)) || long < 900_000)
      return undefined
    const f = a.subject ?? a.read?.subject
    const face = a.subject?.fx ?? 0.5
    /** Where the photo lies with this point of it in the middle. */
    const at = (u: number): number => clamp(W / 2 - (u - 0.5) * wide, W - wide / 2, wide / 2)
    const way = Math.min(420, 170 + (long / 1e6) * 110)
    let end = at(face)
    let begin = clamp(end + (turn % 2 ? way : -way), W - wide / 2, wide / 2)
    if (f && isAlive(a)) {
      const all = roomFor(f)
      // A subject can be wider than the portrait frame even when the source is quite
      // small. Leave room to move on both sides if it can still fill most of the height.
      const fitted = Math.max(W, (W - 100) / all.w)
      if (fitted < wide && (fitted * a.height!) / a.width! >= 0.55 * H) {
        wide = fitted
        const lo = Math.max(W - wide / 2, (0.5 - all.x) * wide)
        const hi = Math.min(wide / 2, W + (0.5 - all.x - all.w) * wide)
        begin = turn % 2 ? lo : hi
        end = turn % 2 ? hi : lo
      } else {
        // When a subject spans a panorama, travel towards the face.
        const left = all.x + all.w / 2 >= face
        const edge = W / 2 + ((left ? all.x : all.x + all.w) - 0.5) * wide
        const room = left ? 110 - edge : W - 110 - edge
        end = clamp(W / 2 + room, W - wide / 2, wide / 2)
        begin = clamp(at(left ? all.x + all.w : all.x), end - way, end + way)
      }
    } else if (Math.abs(begin - end) < way / 2) {
      begin = end + (turn % 2 ? -way : way)
      if (begin < W - wide / 2 || begin > wide / 2) return undefined
    }
    if (Math.abs(begin - end) < 90) end = begin
    const c = this.cut(s, AROUND.pan, { x: 0, y: 0, w: 1, h: 1 }, from, to)
    const pose = (x: number): Pose => ({ x, y: H / 2, s: wide / W })
    setPoses(c, [
      { t: 0, pose: pose(begin) },
      { t: Math.round(long * 0.85), pose: pose(end), easing: 'easeInOut' },
    ])
    return c
  }

  /** The part `b` of the photo as a layer in `r`, coming a little nearer all the time. */
  put(s: Shot, name: string, b: Box, r: Rect, from: Us, to: Us, drift = 0.035): MediaClip {
    const c = this.cut(s, name, b, from, to)
    setPoses(
      c,
      drift
        ? [
            { t: 0, pose: poseIn(r) },
            { t: to - from, pose: poseIn(r, 1 + drift) },
          ]
        : [{ t: 0, pose: poseIn(r) }],
    )
    return c
  }

  /** As wide as it may be: what is in it is not enlarged more than its pixels allow. */
  wide(a: Asset, b: Box, want: number): number {
    return Math.min(want, b.w * a.width! * SOFT)
  }

  /** A wide photo and a part of it, one above the other: together they fill the canvas. */
  below(a: Asset, ratio: number, turn: number): { all: Rect; near: Rect; b: Box } | undefined {
    const [w, gap] = [this.wide(a, { x: 0, y: 0, w: 1, h: 1 }, 1000), 28]
    const h = w / ratio
    const room = Math.min(900, 1680 - h - gap)
    const { others } = partsOf(a, w / room, 640, 0.2)
    const b = others[(turn >> 1) % Math.max(1, isAlive(a) ? 1 : others.length)]
    const wide = b ? this.wide(a, b, w) : 0
    if (!b || wide < 0.62 * w) return undefined
    const [high, x] = [(wide * room) / w, (W - w) / 2]
    const top = (H - h - gap - high) / 2
    const near = {
      x: turn % 2 ? x : x + w - wide,
      y: turn % 2 ? top : top + h + gap,
      w: wide,
      h: high,
    }
    return { all: { x, y: turn % 2 ? top + high + gap : top, w, h }, near, b }
  }

  lay(s: Shot, a: Asset, kind: Kind, turn: number): boolean {
    const [from, to] = [s.e.start, s.e.end]
    const ground = groundOf(a, this.id, this.dark)
    const ratio = a.width! / a.height!
    const name = AROUND[kind]
    const layers: MediaClip[] = []
    if (kind === 'print') {
      const all = { x: 0, y: 0, w: 1, h: 1 }
      // (A strip of somebody, or a small photo, does not fill the canvas alone.)
      const more = ratio > 1.1 && (!tooWide(a) || isLong(a) || isSmall(a))
      const part = more ? this.below(a, ratio, turn) : undefined
      if (part) {
        // All of it, and on the beat what it is about, from near.
        const beat = this.st.run.beats.find((b) => b >= from + 250_000) ?? to
        const later = Math.min(beat, this.st.frame(from + Math.min(550_000, (to - from) * 0.3)))
        // (The opening is the cover: nothing is missing in it. Nor in a short one.)
        const second = from <= 0 || to - from < 1_200_000 ? from : later
        layers.push(
          this.put(s, name, all, part.all, from, to, 0.02),
          this.put(s, AROUND.window, part.b, part.near, second, to, 0.02),
        )
      } else if (isLong(a)) {
        // As much of it as is high enough to be seen, about what it is of.
        const { whole } = partsOf(a, 1.2, 640)
        const w = this.wide(a, whole, 1040)
        layers.push(this.put(s, AROUND.window, whole, middle(w, w / 1.2), from, to))
      } else if (isSmall(a)) {
        // As large as it can be: there is little enough of it.
        const w = 0.97 * this.wide(a, all, Math.min(W, 1560 * ratio))
        layers.push(this.put(s, name, all, middle(w, w / ratio), from, to, 0.03))
      } else {
        const { size, y } = LAID[(turn + Math.floor(turn / 3)) % LAID.length]!
        const w = this.wide(a, all, size * Math.min(ratio > 1 ? 1040 : 900, 1360 * ratio))
        layers.push(this.put(s, name, all, middle(w, w / ratio, y), from, to))
      }
    } else if (kind === 'pan') {
      const c = this.pan(s, a, turn, from, to)
      if (!c) return false
      layers.push(c)
    } else if (kind === 'window') {
      const shape = turn % 2 ? 1 : 0.8
      const { others } = partsOf(a, shape, 560, 0.2)
      // (It opens on who it is of, not on their paws.)
      const b = others[from <= 0 ? 0 : (turn >> 1) % Math.max(1, Math.min(2, others.length))]
      const w = b && this.wide(a, b, 860)
      if (!w || w < 480) return false
      const r = middle(w, w / shape, 930)
      r.x += (turn % 2 ? 1 : -1) * Math.min(60, (W - w) / 2)
      layers.push(this.put(s, name, b, r, from, to))
    } else if (kind === 'pair') {
      // Two different parts: whoever it is of, and what is below. (With ground between them, or
      // they grow together into something that is not there.)
      const high = turn % 2 ? 830 : 930
      const rects = [
        { x: 40, y: 110, w: 1000, h: high },
        { x: 40, y: 110 + high + 40, w: 1000, h: H - 260 - high },
      ]
      const parts = rects.map((r) => partsOf(a, r.w / r.h, W / SOFT))
      const [one, two] = [parts[0]!.others[0], parts[1]!.others]
      const other = one && two.find((b) => meet(b, one) < 0.08)
      if (!one || !other) return false
      layers.push(
        this.put(s, name, one, rects[0]!, from, to, 0.03),
        this.put(s, name, other, rects[1]!, from, to, 0.03),
      )
    } else {
      // Three strips align in time with the beat. Show all three from the first frame.
      if (isAlive(a)) return false
      const cuts = this.st.steps(from, Math.min(1_100_000, (to - from) * 0.55), 3)
      const last = cuts[2]!
      if (last > to - 500_000 || from <= 0) return false
      const pose = this.st.pose(s, last)
      const order = [
        [0, 1, 2],
        [1, 0, 2],
        [2, 1, 0],
        [0, 2, 1],
      ][turn % 4]!
      const across = turn % 2 === 0
      layers.push(
        ...order.map((k, i) => {
          const r = across ? { x: k * 360, y: 0, w: 360, h: H } : { x: 0, y: k * 640, w: W, h: 640 }
          const c = this.st.layer(s, name, from, last)
          this.st.window(c, s, pose, r)
          const { x, y, scale } = c.transform
          const end = { x: x.value, y: y.value, s: scale.value }
          const offset = (k === 1 ? -1 : 1) * (0.035 + i * 0.018)
          const start = {
            ...end,
            x: end.x + (across ? 0 : W * offset),
            y: end.y + (across ? H * offset : 0),
          }
          const settle = cuts[i]! - from
          setPoses(c, [
            { t: 0, pose: start },
            { t: settle, pose: end, easing: 'easeOut' },
            ...(settle < c.duration ? [{ t: c.duration, pose: end }] : []),
          ])
          return c
        }),
      )
    }
    layers[0]!.backdrop = ground
    this.st.lay(layers, s)
    return true
  }
}

/** How much it is enlarged in full screen. */
const enlarged = (a: Asset): number => coverSize(a.width, a.height).w / a.width!
/** It is not there in the size of the screen, nor nearly. */
const isSmall = (a: Asset): boolean => enlarged(a) > SOFT
/** In full screen it is still worth looking at. */
const CLEAR = 2

/**
 * Lays these forms over some of the shots: over every one that would show a part of a photo that
 * was there before, over every other one of a single photo, and one more in between when there are
 * two or three. `seed`: another one begins with another form.
 */
export function around(st: Stage, id: ConceptId, seed = 0, alone = false): void {
  // (Not the same again after a dozen, whatever the steps between them.)
  const version = seed + Math.floor(seed / 12)
  const of = new Around(st, id, version % 2 === 1)
  const kinds = KINDS[id]
  let turn = version % 12
  const shown = new Set<string>()
  let bare = 1
  let pages = 0
  let before = ''
  const keyOf = (s: Shot): string => JSON.stringify([s.clip.assetId, s.clip.crop])
  for (const [i, s] of st.shots.entries()) {
    const a = st.run.assets[s.clip.assetId]
    if (s.moving || !a?.width || !a.height || st.touched.has(s.clip.id)) {
      bare = 0
      continue
    }
    const key = keyOf(s)
    const next = st.shots[i + 1]
    const again = shown.has(key)
    const last = i === st.shots.length - 1
    // The end is the photo itself, as large as it can be: the one before it is not the same.
    const wide = tooWide(a) && canPan(a)
    const closes = !!next && i === st.shots.length - 2
    const twin = closes && keyOf(next) === key
    // After a page the photo has the screen again, unless a head would be cut off.
    const rest = pages > 0 && !last && !twin && !tooWide(a) && enlarged(a) <= CLEAR
    const want =
      wide ||
      (last ? before === key : !rest && (again || twin || bare >= (alone ? 1 : 2) || isSmall(a)))
    const first = i === 0
    const may =
      !s.e.overlap && !st.titled(s) && st.free(s.e.start, s.e.end) && s.e.end - s.e.start > 500_000
    // It opens with a form in every other version.
    if (may && want && (!first || wide || turn % 2 === 0)) {
      // One that is too wide: along it to the face, and in between all of it as a print. (The
      // last one goes along it: not the one before that too.)
      const small: readonly Kind[] = isSmall(a) ? ['print', 'pair'] : []
      const order = isLong(a)
        ? turn % 2
          ? (['print', 'pan'] as const)
          : (['pan', 'print'] as const)
        : wide
          ? last || (turn % 2 && !(closes && next.clip.assetId === s.clip.assetId))
            ? (['pan', 'print'] as const)
            : (['print', 'pan'] as const)
          : [...small, ...kinds.map((_, k) => kinds[(turn + k) % kinds.length]!)]
      for (const kind of order) if (of.lay(s, a, kind, turn)) break
    }
    before = st.touched.has(s.clip.id) ? '' : key
    if (st.touched.has(s.clip.id)) {
      turn++
      bare = 0
      pages++
      continue
    }
    shown.add(key)
    bare++
    pages = 0
  }
}
