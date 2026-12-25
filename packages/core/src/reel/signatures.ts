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
 * found no room, several pictures share the canvas through the whole reel instead (quick.ts).
 *
 * And one is made by hand from end to end, of paper pieces the host cut out of the photos:
 *
 *   collage   prints and cut-outs laid on a sheet in stop motion (collage.ts)
 *
 * Everything lies over the shots as ordinary clips (reel/layers.ts); the shots keep their own
 * framing, length and order, so each picture is still shown by itself.
 *
 * A phone plays only a few videos at a time. So a form is made of photos, and the one video in
 * it is the shot it lies on, which runs on in it in step with itself (`Stage.with`).
 */
import { clone } from '../ops/errors.ts'
import { LOSS } from '../ops/framing.ts'
import { mainTrackLayout } from '../ops/project.ts'
import type { Easing, MediaClip, Project, TextStyle, Us } from '../schema.ts'
import type { ConceptId } from './concept.ts'
import { clamp, H, setPoses, W, type Pose } from './layers.ts'
import { collage } from './collage.ts'
import { layQuick, type QuickPlan } from './quick.ts'
import type { PictureRead } from './read.ts'
import {
  ALONE,
  BIG,
  darkOf,
  fieldOf,
  filling,
  FULL,
  INK,
  inkOn,
  move,
  paperOf,
  pick,
  placed,
  seenBy,
  Stage,
  typeOver,
  windowOn,
  type Rect,
  type Shot,
  type Signature,
  type SignatureRun,
} from './stage.ts'

import { isFilling, lostBy, wholePose } from './whole.ts'

export type { Signature, SignatureRun } from './stage.ts'

/* ------------------------------------------------------------------ chapters */

/** Fewer pictures than this do not make a sheet. */
const SHEET_MIN = 4
/** Where the pictures begin, with the title above them. */
const SHEET_TOP = 384
/** Narrower than this a picture on the sheet is a stamp. */
const FRAME_LEAST = 340
/** How a picture lies on the sheet: as it stands in its own shot. */
const shapeOf = (s: Shot): number => (lostBy(s) > LOSS ? s.w / s.h : W / H)
/** Rows of two, each picture in its own shape and as high as the one beside it. */
const sheetOf = (frames: readonly Shot[], top: number): Rect[] => {
  const gap = 22
  const across = W - 2 * 70
  const high = Math.min(1840 - top, 1660)
  const rows = Array.from({ length: Math.ceil(frames.length / 2) }, (_, r) => {
    const row = frames.slice(r * 2, r * 2 + 2).map(shapeOf)
    // One by itself is no larger than the others.
    const all = row.length > 1 ? row[0]! + row[1]! : row[0]! * 2
    return { row, h: (across - gap) / all }
  })
  const own = rows.reduce((n, r) => n + r.h, 0)
  const k = Math.min(1, (high - gap * (rows.length - 1)) / own)
  let y = top + Math.max(0, (high - own * k - gap * (rows.length - 1)) / 2) * 0.35
  return rows.flatMap(({ row, h }) => {
    let x = (W - row.reduce((n, r) => n + r * h * k, 0) - gap * (row.length - 1)) / 2
    const cells = row.map((r) => {
      const cell = { x, y, w: r * h * k, h: h * k }
      x += cell.w + gap
      return cell
    })
    y += h * k + gap
    return cells
  })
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
  const cells = sheetOf(frames, SHEET_TOP)
  const camera = (on: Shot | undefined) => {
    if (!on) return { x: W / 2, y: H / 2, k: 1 }
    const c = cells[frames.indexOf(on)]!
    return { x: c.x + c.w / 2, y: c.y + c.h / 2, k: W / c.w }
  }
  st.lay(
    frames.map((s, i) => {
      const c = st.layer(s, 'Contact sheet', from, to)
      const whole = lostBy(s) > LOSS
      windowOn(c, s, whole ? wholePose(s) : (poses.get(s) ?? st.pose(s, s.e.start)), FULL)
      const at = cells[i]!
      const cell = whole ? { x: at.x + at.w / 2, y: at.y + at.h / 2, s: at.w / W } : placed(at)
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
    if (all.length < SHEET_MIN) return []
    const must = [...on, ...usual].filter((s) => all.includes(s))
    for (let n = 8; n > SHEET_MIN; n -= 2) {
      const frames = pick(all, n, must)
      if (sheetOf(frames, SHEET_TOP).every((c) => c.w >= FRAME_LEAST)) return frames
    }
    return pick(all, SHEET_MIN, must)
  }
  const paper = paperOf(st)
  // The camera goes into a picture that is all there, and stays on it.
  for (const s of new Set(usual))
    if (!s.moving && !s.fixed && lostBy(s) > LOSS && isFilling(s.clip)) {
      setPoses(s.clip, [{ t: 0, pose: wholePose(s) }])
      s.clip.backdrop = paper
      s.clip.motionOrigin = clone(st.run.origin)
    }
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
        x: sheetOf(opening, SHEET_TOP)[0]!.x,
        y: sheetOf(opening, SHEET_TOP)[0]!.y - 36,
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
    const all = st.with(on)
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
  const band = (s: Shot, i: number, high: number, from: Us, to: Us): { c: MediaClip; at: Rect } => {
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
  const long = st.room(first, 2_300_000, st.title ? st.reading + 450_000 : 1_000_000)
  if (long && opening.length >= 4 && st.free(first.e.start, first.e.start + long)) {
    const day = opening
    const high = H / day.length
    const from = first.e.start
    const to = st.frame(from + long)
    const go = Math.max(long * 0.5, st.title ? st.reading : 0)
    const layers = day.map((s, i) => {
      const { c, at } = band(s, i, high, from, to)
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
  const day = dayFor(last)
  if (room && day.length >= 4 && last !== first) {
    const high = H / day.length
    const to = last.e.end
    const from = st.frame(to - room)
    if (!st.free(from, to)) return
    st.lay(
      day.map((s, i) => {
        const { c, at } = band(s, i, high, from, to)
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
    const long = st.room(s, 1_800_000, titled ? st.reading + 350_000 : 700_000)
    if (!long) return
    const from = s.e.start
    const to = st.frame(from + long)
    if (!st.free(from, to)) return
    const field = fieldOf(s)
    if (s === first && !st.legible(field)) return
    const c = st.layer(s, 'Colour field', from, to)
    c.backdrop = field
    // As large as a print on a page: all of a photo, as much of a wide video as fits a 4:5.
    const end = st.pose(s, to)
    const part = s.moving ? Math.min(1, 0.8 / (s.w / s.h)) : 1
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
  // All of them side by side: the reel as a row of colours, that parts for the last one.
  const long = st.room(last, 1_500_000, 800_000)
  const all = st.with(last)
  if (all.length < 4) {
    if (last !== first) print(last, 1, false)
  } else if (long && last !== first) {
    const from = last.e.start
    const to = st.frame(from + long)
    if (!st.free(from, to)) return
    const row = pick(
      all,
      5,
      [first, last].filter((s) => all.includes(s)),
    )
    const wide = W / row.length
    const go = st.frame(long * 0.5)
    st.lay(
      row.map((s, i) => {
        const at = { x: Math.floor(i * wide) - 1, y: 0, w: Math.ceil(wide) + 2, h: H }
        // Out of focus and close: what is left of a picture is its colour, however busy it is.
        const c = windowOn(st.layer(s, 'Row of colours', from, to), s, filling(s, at, 2.4), at)
        c.adjustments = { ...c.adjustments, blur: 100, sharpen: 0, grain: 0 }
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
        const o = x === s || x.moving ? undefined : span(x)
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
  /**
   * A video runs in the middle, between two photos that go one after the other: three times over
   * it would have to be played three times at once.
   */
  const between = (s: Shot, long: Us): boolean => {
    const from = s.e.start
    const cuts = [from, ...st.steps(from, long, 2)]
    const near = st
      .with()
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
      st.lay(
        three.map((_, i) => strip(first, 'Repeat', i, from, cuts[i + 1]!, 1)),
        first,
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
      if (st.title && whole)
        st.type(st.title, from, to, type, { ...spot, y: 960, cap: [90, 240], lines: 3 })
      else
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
    const quick = [
      ...shots
        .slice(0, i)
        .filter((x) => !x.moving)
        .slice(-3),
      s,
    ]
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
  // Made of its own pictures, it runs through the whole reel at any pace.
  if (sign.id === 'collage') collage(st, sign.seed)
  // Without room for it at the opening there is none later either: it would come from nowhere.
  else if (!sign.fast && st.room(st.shots[0]!, 700_000))
    FORMS[sign.id](
      st,
      sign.turns.flatMap((i) => (i > 0 && i < st.shots.length - 1 ? (st.shots[i] ?? []) : [])),
    )
  // Without its paper there is still the colour of the photos.
  if (!st.touched.size && sign.id === 'collage') colours(st, [])
  // No opening is left without its title set because the form did not fit.
  if (!st.touched.size) {
    st.takeTitle()
    typeOver(st, BIG[sign.id])
  }
  return st.touched
}

/** Lays a fast reel's form over it (quick.ts), with the title over the first pictures. */
export function applyQuick(
  p: Project,
  plan: QuickPlan,
  run: SignatureRun,
  hard: boolean,
  sign?: Signature,
): Set<string> {
  const st = new Stage(p, run, !!sign?.words)
  if (sign) st.takeTitle()
  layQuick(st, plan, hard)
  if (sign) typeOver(st, BIG[sign.id])
  return st.touched
}

/** What a photo that does not fill the canvas lies on: one colour for the reel, or its own. */
export const groundOf = (st: Stage, seed: number): ((s: Shot) => string) => {
  const one = paperOf(st)
  return seed % 3 === 1 ? darkOf : () => one
}
