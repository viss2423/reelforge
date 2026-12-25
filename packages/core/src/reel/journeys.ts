/**
 * Ideas one camera carries from the first picture to the last. Every photo is whole and large
 * when it has its turn, and the ones around it stay part of the picture.
 *
 *   tour    the photos hang on one large wall; the camera goes from each to the next on the beat
 *           and at last steps back until it has them all
 *   table   each photo lands large and is then put down with the others; when a table is full
 *           one looks at all of it
 *   pulled  the camera pulls back, and what was the whole picture is a print lying in the next
 *
 * One layer for each photo that is in view and nothing but moves, so it costs a phone little.
 */
import { clone } from '../ops/errors.ts'
import { LOSS } from '../ops/framing.ts'
import { hashSeed, seededRng, type Rng } from '../ops/seed.ts'
import type { Easing, MediaClip, Us } from '../schema.ts'
import { clamp, H, key, layOnTop, RUNS, setPoses, W, wholeFrame, type Pose } from './layers.ts'
import type { Shot, Stage } from './stage.ts'
import { lostBy, wholePose } from './whole.ts'

const SEC = 1_000_000

export const JOURNEYS = ['tour', 'table', 'pulled'] as const
export type Journey = (typeof JOURNEYS)[number]

interface Key {
  t: Us
  pose: Pose
  easing?: Easing
}

/** Keys on whole frames of the clip, in order. */
const inOrder = (keys: readonly Key[], fps: number, long: Us): Key[] => {
  const out: Key[] = []
  for (const k of keys) {
    const t = Math.min(wholeFrame(Math.max(0, k.t), fps), long)
    if (out.length && t <= out.at(-1)!.t) continue
    out.push({ ...k, t })
  }
  return out
}

const beginOf = (st: Stage, i: number): Us => st.shots[i]?.e.start ?? st.shots.at(-1)!.e.end

/** The shot below its layers stands as the photo does in its turn. */
const under = (st: Stage, s: Shot, pose: Pose, ground: string): void => {
  setPoses(s.clip, [{ t: 0, pose }])
  s.clip.backdrop = ground
  s.clip.motionOrigin = clone(st.run.origin)
}

/* ------------------------------------------------------------------ a wall */

interface Hung {
  x: number
  y: number
  w: number
  h: number
}

/** What the camera sees: the point in the middle of the canvas and how close it is. */
interface Camera {
  x: number
  y: number
  z: number
}

const NEAR = 0.9 * W
const BETWEEN = 34

/** The photos in columns, in an order in which every step leads to one beside the last. */
const hang = (shots: readonly Shot[], rng: Rng): Hung[] => {
  const n = shots.length
  const columns = n < 5 ? 1 : n < 12 ? 2 : 3
  const down = columns === 1 ? 0 : 0.5
  const foot = Array.from({ length: columns }, (_, c) => (c % 2 ? -down * NEAR * 0.75 : 0))
  let c = columns === 1 ? 0 : rng.int(columns)
  let way = c === columns - 1 ? -1 : 1
  return shots.map((s, i) => {
    if (i && columns > 1) {
      // Mostly on to the next column, now and then straight down.
      if (c + way < 0 || c + way >= columns) way = -way
      const other = c + way
      if (foot[other]! <= foot[c]! + NEAR * 0.4 || rng.chance(0.75)) c = other
    }
    const h = (NEAR * s.h) / s.w
    const at = { x: c * (NEAR + BETWEEN) + NEAR / 2, y: foot[c]! + h / 2, w: NEAR, h }
    foot[c] = foot[c]! + h + BETWEEN
    return at
  })
}

const tour = (st: Stage, ground: string, seed: number, hard: boolean): void => {
  const { shots, fps } = st
  const rng = seededRng(hashSeed(`${seed}|tour`))
  const wall = hang(shots, rng)
  const end = shots.at(-1)!.e.end
  const last = shots.length - 1
  /** Every time the camera is somewhere, and how it gets there. */
  const path: { t: Us; cam: Camera; easing?: Easing }[] = []
  wall.forEach((p, i) => {
    const from = beginOf(st, i)
    const long = beginOf(st, i + 1) - from
    const move = Math.min(hard ? 300_000 : 460_000, long * 0.5)
    const here = { x: p.x, y: p.y, z: 1 }
    const next = wall[i + 1]
    if (i) path.push({ t: from + move * 0.6, cam: here, easing: 'easeInOut' })
    else path.push({ t: from, cam: here })
    // It never quite stands: on toward the next one, slowly.
    const lean = next
      ? {
          x: here.x + clamp(next.x - p.x, -1, 1) * 26,
          y: here.y + clamp(next.y - p.y, -1, 1) * 26,
          z: 1.02,
        }
      : { ...here, z: 1.02 }
    if (next) {
      const go =
        Math.min(
          300_000,
          hard ? 300_000 : 460_000,
          (beginOf(st, i + 2) - beginOf(st, i + 1)) * 0.5,
        ) * 0.4
      path.push({ t: beginOf(st, i + 1) - go, cam: lean })
    }
  })
  // At last all of it, or as much as can be seen at half its size.
  const [x0, x1] = [
    Math.min(...wall.map((p) => p.x - p.w / 2)),
    Math.max(...wall.map((p) => p.x + p.w / 2)),
  ]
  const [y0, y1] = [
    Math.min(...wall.map((p) => p.y - p.h / 2)),
    Math.max(...wall.map((p) => p.y + p.h / 2)),
  ]
  const held = end - beginOf(st, last)
  const z = clamp(Math.min(W / (x1 - x0 + 2 * BETWEEN), H / (y1 - y0 + 2 * BETWEEN)), 0.5, 1)
  const back = beginOf(st, last) + held * 0.42
  const finale = held >= 1.1 * SEC && z < 0.86
  if (finale) {
    const seen = H / z / 2
    const y = y1 - y0 <= 2 * seen ? (y0 + y1) / 2 : clamp(wall[last]!.y, y0 + seen, y1 - seen)
    const cam = { x: (x0 + x1) / 2, y, z }
    path.push(
      { t: back, cam: { ...path.at(-1)!.cam, z: 1.01 } },
      { t: back + Math.min(520_000, held * 0.35), cam, easing: 'easeInOut' },
      { t: end, cam: { ...cam, z: z * 0.985 } },
    )
  } else path.push({ t: end, cam: { ...path.at(-1)!.cam, z: 1.05 } })

  const poseOf = (p: Hung, s: Shot, cam: Camera): Pose => ({
    x: W / 2 + (p.x - cam.x) * cam.z,
    y: H / 2 + (p.y - cam.y) * cam.z,
    s: (p.w * cam.z) / s.w,
  })
  const inView = (p: Hung, cam: Camera): boolean =>
    Math.abs(p.x - cam.x) * cam.z < W / 2 + (p.w * cam.z) / 2 - 2 &&
    Math.abs(p.y - cam.y) * cam.z < H / 2 + (p.h * cam.z) / 2 - 2
  wall.forEach((p, i) => {
    const s = shots[i]!
    // The parts of the way on which any of it is seen.
    const seen = path.map((k, j) => {
      const before = path[j - 1]
      if (!before) return inView(p, k.cam)
      return [0, 0.2, 0.4, 0.6, 0.8, 1].some((e) =>
        inView(p, {
          x: before.cam.x + (k.cam.x - before.cam.x) * e,
          y: before.cam.y + (k.cam.y - before.cam.y) * e,
          z: before.cam.z + (k.cam.z - before.cam.z) * e,
        }),
      )
    })
    let a = 0
    while (a < path.length) {
      if (!seen[a]) {
        a++
        continue
      }
      let b = a
      while (b + 1 < path.length && seen[b + 1]) b++
      const from = a ? path[a - 1]!.t : path[0]!.t
      const start = wholeFrame(from, fps)
      const to = b === path.length - 1 ? end : wholeFrame(path[b]!.t, fps)
      if (to - start >= 100_000) {
        const c = st.layer(s, RUNS.tour, start, to)
        setPoses(
          c,
          inOrder(
            path.slice(Math.max(0, a - 1), b + 1).map((k) => ({
              t: k.t - start,
              pose: poseOf(p, s, k.cam),
              easing: k.easing ?? 'linear',
            })),
            fps,
            to - start,
          ),
        )
        layOnTop(st.p, c)
      }
      a = b + 1
    }
    under(st, s, poseOf(p, s, { x: p.x, y: p.y, z: 1 }), ground)
  })
}

/* ------------------------------------------------------------------ a table */

/** Where the photos of a full table lie (middle, share of the canvas) and how they are turned. */
const PLACES: Readonly<Record<number, readonly { x: number; y: number; turn: number }[]>> = {
  2: [
    { x: 0.5, y: 0.3, turn: -2.5 },
    { x: 0.5, y: 0.7, turn: 2 },
  ],
  3: [
    { x: 0.44, y: 0.22, turn: -3 },
    { x: 0.57, y: 0.5, turn: 2.5 },
    { x: 0.44, y: 0.78, turn: -1.5 },
  ],
  4: [
    { x: 0.3, y: 0.27, turn: -4 },
    { x: 0.7, y: 0.36, turn: 3 },
    { x: 0.3, y: 0.62, turn: 2.5 },
    { x: 0.7, y: 0.73, turn: -3 },
  ],
  5: [
    { x: 0.3, y: 0.2, turn: -4 },
    { x: 0.7, y: 0.27, turn: 3 },
    { x: 0.5, y: 0.5, turn: -2 },
    { x: 0.3, y: 0.75, turn: 3 },
    { x: 0.7, y: 0.8, turn: -3.5 },
  ],
}

/** How large a photo is on a full table: the smaller the more there are, never a stamp. */
const putDown = (s: Shot, n: number): number => {
  const a = s.w / s.h
  const w = n <= 2 ? 0.86 : n === 3 ? 0.74 : 0.56
  const high = n <= 2 ? 0.42 : n === 3 ? 0.3 : 0.36
  return clamp(Math.min(w * W, high * H * a), 0.45 * W, w * W)
}

/** How many go on each table. */
export const tablesOf = (n: number): number[] => {
  if (n < 2) return [n]
  const many = Math.max(1, Math.round(n / 4.2))
  return Array.from(
    { length: many },
    (_, k) => Math.round(((k + 1) * n) / many) - Math.round((k * n) / many),
  )
}

const table = (st: Stage, grounds: readonly string[]): void => {
  const { fps } = st
  let at = 0
  tablesOf(st.shots.length).forEach((n, k) => {
    const shots = st.shots.slice(at, at + n)
    at += n
    const end = shots.at(-1)!.e.end
    const places = PLACES[n] ?? PLACES[5]!
    const mirror = k % 2 === 1
    shots.forEach((s, i) => {
      const long = end - s.e.start
      const c = st.layer(s, RUNS.table, s.e.start, end)
      c.border = { width: 14, color: '#FBFAF6' }
      const spot = places[i % places.length]!
      const w = putDown(s, n)
      const there: Pose = {
        x: W * (mirror ? 1 - spot.x : spot.x),
        y: H * spot.y,
        s: w / s.w,
      }
      const turn = spot.turn * (mirror ? -1 : 1)
      const large = { ...wholePose(s), s: Math.min(wholePose(s).s * 0.93, (0.82 * H) / s.h) }
      const own = (shots[i + 1]?.e.start ?? end) - s.e.start
      const land = Math.min(200_000, own * 0.35)
      // Put down as the next one lands; the last one early enough to look at all of them.
      const leaves = i < n - 1 ? own - 60_000 : own * 0.5
      const rests = leaves + Math.min(360_000, own * 0.4)
      const lying = n > 1 || own > 1.6 * SEC
      const keys: Key[] = [
        { t: 0, pose: { ...large, s: large.s * 1.25 } },
        { t: land, pose: large, easing: 'easeOut' },
        ...(lying
          ? [
              { t: leaves, pose: { ...large, s: large.s * 1.02 } },
              { t: rests, pose: there, easing: 'easeInOut' as const },
            ]
          : [{ t: long, pose: { ...large, s: large.s * 1.04 } }]),
      ]
      setPoses(c, inOrder(keys, fps, long))
      const a = (turn < 0 ? 1 : -1) * 1.4
      c.transform.rotation.value = a * 3
      c.transform.rotation.keyframes = inOrder(keys, fps, long).map((q, j) =>
        key(q.t, j === 0 ? a * 3 : j < 3 ? a : turn, q.easing),
      )
      layOnTop(st.p, c)
      under(st, s, large, grounds[k % grounds.length]!)
    })
  })
}

/* ------------------------------------------------------------------ a picture in the next */

/** The place for the print of the last photo in this one: where it hides least of who is there. */
const placeIn = (
  s: Shot,
  whole: Pose,
  w: number,
  h: number,
  turn: number,
): { x: number; y: number } => {
  const [pw, ph] = [s.w * whole.s, s.h * whole.s]
  const [left, top] = [whole.x - pw / 2, whole.y - ph / 2]
  const pad = 26
  const spots = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0.5, 1],
    [0.5, 0],
  ].map(([u, v]) => ({
    x: clamp(left + pad + w / 2 + u! * (pw - w - 2 * pad), w / 2, W - w / 2),
    y: clamp(top + pad + h / 2 + v! * (ph - h - 2 * pad), h / 2 + 90, H - h / 2 - 90),
  }))
  const b = s.subject
  const hides = (q: { x: number; y: number }): number => {
    if (!b) return 0
    const [bx0, bx1] = [left + b.x * pw, left + (b.x + b.w) * pw]
    const [by0, by1] = [top + b.y * ph, top + (b.y + b.h) * ph]
    const ox = Math.max(0, Math.min(bx1, q.x + w / 2) - Math.max(bx0, q.x - w / 2))
    const oy = Math.max(0, Math.min(by1, q.y + h / 2) - Math.max(by0, q.y - h / 2))
    return (ox * oy) / Math.max(1, (bx1 - bx0) * (by1 - by0))
  }
  return spots
    .map((q, i) => ({ q, cost: hides(q) + 0.02 * ((i + turn) % spots.length) }))
    .toSorted((x, y) => x.cost - y.cost)[0]!.q
}

const pulled = (st: Stage, ground: (s: Shot) => string, hard: boolean): void => {
  const { shots, fps } = st
  /** A photo as it stands in its own turn. */
  const wholeOf = (s: Shot): Pose =>
    lostBy(s) <= LOSS ? { x: W / 2, y: H / 2, s: 1 } : wholePose(s)
  /** The print of each photo in the next: its middle and scale there. */
  const prints: Pose[] = shots.slice(1).map((next, i) => {
    const s = shots[i]!
    const host = wholeOf(next)
    const area = Math.min(W, next.w * host.s) * Math.min(H, next.h * host.s)
    const a = Math.min(s.w * wholeOf(s).s, W) / Math.min(s.h * wholeOf(s).s, H)
    const w = clamp(Math.sqrt(0.13 * area * a), 0.24 * W, 0.42 * W)
    return {
      ...placeIn(next, host, w, w / a, i),
      s: (w * wholeOf(s).s) / Math.min(s.w * wholeOf(s).s, W),
    }
  })
  shots.forEach((s, i) => {
    const long = s.clip.duration
    const all = wholeOf(s)
    const last = i === shots.length - 1
    s.clip.backdrop = ground(s)
    s.clip.motionOrigin = clone(st.run.origin)
    const slow = 1 - Math.min(0.03, (0.012 * long) / SEC)
    const print = prints[i - 1]
    if (!print) {
      setPoses(s.clip, [
        { t: 0, pose: { ...all, s: all.s * 1.05 } },
        { t: long, pose: { ...all, s: all.s } },
      ])
      return
    }
    const prev = shots[i - 1]!
    const from = wholeOf(prev)
    // So close that the print is the picture the last shot ended on.
    const k = from.s / print.s
    const far = Math.min(hard ? 480_000 : 720_000, long * 0.5)
    const settle = last ? 1 : slow
    /** The camera about the middle of the canvas, at its beginning, when it has come back, and at the end. */
    const see = (p: Pose): Key[] => [
      {
        t: 0,
        pose: { x: W / 2 + (p.x - print.x) * k, y: H / 2 + (p.y - print.y) * k, s: p.s * k },
      },
      { t: far, pose: p, easing: 'easeInOut' },
      {
        t: long,
        pose: {
          x: W / 2 + (p.x - W / 2) * settle,
          y: H / 2 + (p.y - H / 2) * settle,
          s: p.s * settle,
        },
      },
    ]
    // The next pull begins where this one has come to rest.
    setPoses(s.clip, inOrder(see(all), fps, long))
    const lay = (of: Shot, p: Pose, to: Us): MediaClip => {
      const c = st.layer(of, RUNS.pulled, s.e.start, to)
      if (lostBy(of) <= LOSS) {
        // What hangs over the canvas does not hang over the print.
        const [w, h] = [of.w, of.h]
        c.crop = {
          left: Math.max(0, (w - W) / 2 / w),
          right: Math.max(0, (w - W) / 2 / w),
          top: Math.max(0, (h - H) / 2 / h),
          bottom: Math.max(0, (h - H) / 2 / h),
        }
        c.fit = 'contain'
      }
      c.border = { width: 16, color: '#FBFAF6' }
      setPoses(c, inOrder(see(p), fps, to - s.e.start))
      layOnTop(st.p, c)
      return c
    }
    lay(prev, print, s.e.end)
    // The one before lies in that print, until it is too small to see.
    const inner = prints[i - 2]
    if (inner) {
      const host = wholeOf(prev)
      const q = print.s / host.s
      lay(
        shots[i - 2]!,
        {
          x: print.x + (inner.x - host.x) * q,
          y: print.y + (inner.y - host.y) * q,
          s: inner.s * q,
        },
        s.e.end,
      )
    }
  })
}

/** Whether these photos can be told that way at this pace. */
export const canJourney = (form: Journey, n: number, each: Us): boolean => {
  if (n < 4) return false
  switch (form) {
    case 'tour':
      return each >= 0.5 * SEC && n >= 5
    case 'table':
      return each >= 0.42 * SEC
    case 'pulled':
      return each >= 0.8 * SEC && n <= 16
  }
}

export function layJourney(
  st: Stage,
  form: Journey,
  o: { hard: boolean; seed: number; ground: (s: Shot) => string; grounds: readonly string[] },
): void {
  if (form === 'tour') tour(st, o.ground(st.shots[0]!), o.seed, o.hard)
  if (form === 'table') table(st, o.grounds)
  if (form === 'pulled') pulled(st, o.ground, o.hard)
  for (const s of st.shots) st.touched.add(s.clip.id)
}
