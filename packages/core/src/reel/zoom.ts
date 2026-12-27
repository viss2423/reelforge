/**
 * A photo in a photo: each one lies as a print on the next, and the camera goes back from one to
 * the other in a single move. Half way it stops on one that has all of the canvas, and from there
 * it goes the other way, into the prints. Nothing is needed of the photos but themselves.
 *
 * Every photo is there as a whole, over nearly all of the width. What is seen around it is the
 * next one from very near, never a blurred copy of itself.
 */
import { ease } from '../animation.ts'
import { clone } from '../ops/errors.ts'
import { seededRng } from '../ops/seed.ts'
import type { MediaClip, Us } from '../schema.ts'
import { H, RUNS, setPoses, W, type Pose } from './layers.ts'
import { filling, FULL, placed, type Shot, type Stage } from './signatures.ts'

/** The width of a photo when it is its turn, and the most it is high. */
const WIDE = 1010
const HIGH = 1640
/** How much of the width of the one it lies on a print takes. */
const PRINT = 0.44
/** The way from one to the next; shorter ones are never at rest. */
const WAY: Us = 560_000
const QUICK: Us = 420_000
/** A print that is in the way of the last look goes off in this time. */
const OFF: Us = 340_000
const EDGE = 16

/** A point the camera is over and how near it is. */
interface Camera {
  x: number
  y: number
  k: number
}
/** Where a photo lies: its middle and its width, 0/0 being the middle of the photo in turn. */
interface Lying {
  x: number
  y: number
  w: number
}

const REST: Camera = { x: 0, y: 0, k: 1 }

/** From one place to another as a camera goes back: evenly for the eye, about one fixed point. */
const between = (a: Camera, b: Camera, u: number): Camera => {
  if (Math.abs(Math.log(a.k / b.k)) < 0.01)
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, k: a.k + (b.k - a.k) * u }
  const k = a.k * (b.k / a.k) ** u
  const at = (p: 'x' | 'y'): number => {
    const still = (a[p] * a.k - b[p] * b.k) / (a.k - b.k)
    return still - ((still - a[p]) * a.k) / k
  }
  return { x: at('x'), y: at('y'), k }
}

export function zoom(st: Stage, turn: number | undefined, seed = 0): void {
  const { shots } = st
  const n = shots.length
  const rng = seededRng(seed + 1)
  const shape = (s: Shot): number => s.h / s.w
  const widthOf = (s: Shot): number => Math.min(WIDE, HIGH / shape(s))
  /** It can have all of the canvas and still show whoever it is of. */
  const fits = (s: Shot): boolean =>
    s.moving || (s.h > s.w * 1.1 && (!s.subject || s.subject.w * s.w <= W * 1.05))
  const last = shots[n - 1]!
  // The other way from the held one on: only where that one can stand alone.
  const held = turn !== undefined && shots[turn] && fits(shots[turn]) ? turn : undefined
  /** Whether the camera goes back on its way to this one, or in. */
  const out = (i: number): boolean => held === undefined || i <= held
  const alone = (i: number): boolean => (i === held || i === n - 1) && fits(shots[i]!)

  let to = rng.next() < 0.5 ? 1 : -1
  const spots = new Map<string, Lying>()
  /** Where print `c` lies on `p`, off whoever is in that, in turns left and right. */
  const lies = (c: number, p: number): Lying => {
    const id = `${c}>${p}`
    const known = spots.get(id)
    if (known) return known
    to = -to
    const [child, on] = [shots[c]!, shots[p]!]
    const wide = widthOf(on)
    const high = wide * shape(on)
    const w = Math.min(
      wide * PRINT * (child.w > child.h ? 1.16 : 1),
      (0.62 * high) / shape(child),
      // So small that the one below is all there is round it: a wide one has to be very near.
      (widthOf(child) * high) / (H * 1.02),
    )
    const h = w * shape(child)
    const near = widthOf(child) / w
    // As far out as it can lie with the canvas still full when the camera is on it.
    const far = {
      x: Math.max(0, Math.min((wide - w) / 2, wide / 2 - W / 2 / near)),
      y: Math.max(0, Math.min((high - h) / 2, high / 2 - H / 2 / near)),
    }
    const b = on.subject ?? { x: 0.3, y: 0.28, w: 0.4, h: 0.44 }
    const box = { x: (b.x - 0.5) * wide, y: (b.y - 0.5) * high, w: b.w * wide, h: b.h * high }
    const hides = (x: number, y: number): number => {
      const over = (a: number, l: number, q: number, m: number): number =>
        Math.max(0, Math.min(a + l / 2, q + m) - Math.max(a - l / 2, q))
      return (over(x, w, box.x, box.w) * over(y, h, box.y, box.h)) / (box.w * box.h)
    }
    const all = [-1, 1].flatMap((sx) =>
      [1, 0.4, -0.4, -1].map((sy) => ({ x: sx * far.x, y: sy * far.y, own: sx === to ? 0 : 0.12 })),
    )
    const spot = all.toSorted((q, r) => hides(q.x, q.y) + q.own - hides(r.x, r.y) - r.own)[0]!
    const lying = { x: spot.x, y: spot.y, w }
    spots.set(id, lying)
    return lying
  }
  /** `x` as it lies when `a` is in turn, given as it lies when its neighbour `b` is. */
  const from = (a: number, b: number, x: Lying): Lying => {
    if (aLiesOn(b, a)) {
      const at = lies(b, a)
      const r = at.w / widthOf(shots[b]!)
      return { x: at.x + x.x * r, y: at.y + x.y * r, w: x.w * r }
    }
    const at = lies(a, b)
    const r = widthOf(shots[a]!) / at.w
    return { x: (x.x - at.x) * r, y: (x.y - at.y) * r, w: x.w * r }
  }
  /** Of two that follow each other: the earlier lies on the later one while the camera goes back. */
  function aLiesOn(a: number, b: number): boolean {
    return a < b ? out(b) : !out(a)
  }
  const whole = (i: number): Lying => ({ x: 0, y: 0, w: widthOf(shots[i]!) })
  /** The camera over one that has all of the canvas. */
  const over = (i: number, zoomed = 1): Camera => {
    const s = shots[i]!
    const pose = filling(s, FULL, zoomed)
    const k = (s.w * pose.s) / widthOf(s)
    return { x: (W / 2 - pose.x) / k, y: (H / 2 - pose.y) / k, k }
  }
  /** Where the camera comes to on this one, and where it is when the next one begins. */
  const stay = (i: number): [Camera, Camera] =>
    alone(i) ? [over(i), over(i, 1.07)] : [{ ...REST, k: 1.06 }, REST]

  for (const [i, s] of shots.entries()) {
    const { start, end } = s.e
    if (s.fixed || s.e.overlap || !st.free(start, end)) continue
    const long = end - start
    const quick = long < QUICK && i > 0 && i < n - 1 && i !== held
    const [there, then] = stay(i)

    /* The camera, in the measure of this photo. */
    const path: { t: Us; cam: Camera }[] = []
    let landed = 0
    if (i) {
      const [, left] = stay(i - 1)
      const was = from(i, i - 1, { x: left.x, y: left.y, w: 1 })
      const begin = { x: was.x, y: was.y, k: left.k / was.w }
      landed = quick ? long : st.frame(Math.min(WAY, long * 0.62))
      const steps = quick ? 4 : 7
      for (let q = 0; q <= steps; q++)
        path.push({
          t: Math.round((landed * q) / steps),
          cam: between(
            begin,
            long - landed > 40_000 ? there : then,
            quick ? q / steps : ease('easeOut', q / steps),
          ),
        })
    } else {
      // It opens on the photo alone, and on the beat that turns out to lie on another one.
      const beat = st.run.beats.find((b) => b >= start + 350_000) ?? start + 500_000
      const go = Math.min(beat - start, long * 0.5)
      landed = st.frame(Math.min(go + 420_000, long * 0.9))
      const near = over(0)
      path.push({ t: 0, cam: near }, { t: st.frame(go), cam: near })
      for (let q = 1; q <= 6; q++)
        path.push({
          t: Math.round(go + ((landed - go) * q) / 6),
          cam: between(near, long - landed > 40_000 ? there : then, ease('easeOut', q / 6)),
        })
    }
    if (long - landed > 40_000) path.push({ t: long, cam: then })

    /* What can be seen, from the lowest up. */
    interface Seen {
      j: number
      at: Lying
      rank: number
    }
    const seen: Seen[] = [{ j: i, at: whole(i), rank: 0 }]
    const walk = (dir: 1 | -1, steps: number): void => {
      let rank = 0
      let at = (x: Lying): Lying => x
      for (let j = i + dir, k = 0; k < steps && j >= 0 && j < n; j += dir, k++) {
        const [a, b, before] = [j - dir, j, at]
        at = (x) => before(from(a, b, x))
        rank += aLiesOn(b, a) ? 1 : -1
        // A phone plays few videos at once: this one, or the one it comes from.
        if (shots[j]!.moving && !(j === i - 1 && !s.moving)) continue
        seen.push({ j, at: at(whole(j)), rank })
      }
    }
    walk(-1, 2)
    // The next one lies under this one, or on it: not where one is to be looked at alone.
    if (!alone(i)) walk(1, 2)
    // The last one lies on the first: the end leads back to the beginning.
    if (i === n - 1 && !alone(i) && out(i) && !shots[0]!.moving) {
      const w = Math.max(W * 1.5, (H * 1.1) / shape(shots[0]!))
      seen.push({ j: 0, at: { x: 0, y: 0, w }, rank: -1 })
    }
    seen.sort((a, b) => a.rank - b.rank)

    const pose = (x: Shot, at: Lying, cam: Camera): Pose => {
      const w = at.w * cam.k
      const h = w * shape(x)
      const mid = { x: W / 2 + (at.x - cam.x) * cam.k, y: H / 2 + (at.y - cam.y) * cam.k }
      return placed({ x: mid.x - w / 2, y: mid.y - h / 2, w, h })
    }
    const covers = ({ j, at }: Seen): boolean =>
      path.every(({ cam }) => {
        const w = at.w * cam.k
        const h = w * shape(shots[j]!)
        return (
          Math.abs((at.x - cam.x) * cam.k) <= (w - W) / 2 + 1 &&
          Math.abs((at.y - cam.y) * cam.k) <= (h - H) / 2 + 1
        )
      })
    // Under one that fills the canvas all the time nothing can be seen.
    const lowest = seen.findLastIndex(covers)
    const layers: MediaClip[] = []
    for (const x of seen.slice(Math.max(0, lowest))) {
      const photo = shots[x.j]!
      const c = st.layer(photo, RUNS.zoom, start, end)
      c.fit = 'contain'
      c.border = { width: EDGE, color: '#FFFFFF' }
      const poses = path.map(({ t, cam }) => ({ t, pose: pose(photo, x.at, cam) }))
      // Nothing lies on the one that is looked at alone.
      if (alone(i) && x.rank > 0 && long - landed > OFF + 200_000) {
        const go = landed + 80_000
        const rest = poses.findLast((q) => q.t <= landed)!.pose
        const gone = { ...rest, x: rest.x < W / 2 ? -W * 0.4 : W * 1.4 }
        poses.splice(
          poses.findIndex((q) => q.t > landed),
          1,
          { t: go, pose: rest },
        )
        setPoses(c, [...poses, { t: go + OFF, pose: gone, easing: 'easeIn' }])
      } else setPoses(c, poses)
      layers.push(c)
    }
    s.clip.motionOrigin = clone(st.run.origin)
    st.lay(layers, s)
  }
  // The very last look is the photo itself.
  if (alone(n - 1)) st.touched.add(last.clip.id)
}
