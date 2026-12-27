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
import {
  between,
  coversAlong,
  EDGE,
  seenFrom,
  shapeOf,
  widthOf,
  type Camera,
  type Lying,
} from './camera.ts'
import { H, RUNS, setPoses, W } from './layers.ts'
import { filling, FULL, type Shot, type Stage } from './signatures.ts'

/** How much of the width of the one it lies on a print takes. */
const PRINT = 0.44
/** Smaller where it would lie on a face. */
const SIZES = [1, 0.84, 0.7]
/** The way from one to the next; shorter ones are never at rest. */
const WAY: Us = 560_000
const QUICK: Us = 420_000
/** Among longer ones it goes straight through those that are this much shorter than most. */
const DIVE = 0.68
/** A print that is in the way of the last look goes off in this time. */
const OFF: Us = 340_000
const REST: Camera = { x: 0, y: 0, k: 1 }
/** How far (px) it runs on while it is over one, and how much of that in a second at most. */
const RUN = 18
const RUN_RATE = 30

export function zoom(st: Stage, turn: number | undefined, seed = 0): void {
  const { shots } = st
  const { assets } = st.run
  const n = shots.length
  const rng = seededRng(seed + 1)
  /** It can have all of the canvas and still show whoever it is of. */
  const fits = (s: Shot): boolean =>
    s.moving || (s.h > s.w * 1.1 && (!s.subject || s.subject.w * s.w <= W * 1.05))
  const last = shots[n - 1]!
  // The other way from the held one on: only where that one can stand alone.
  const held = turn !== undefined && shots[turn] && fits(shots[turn]) ? turn : undefined
  /** Whether the camera goes back on its way to this one, or in. */
  const out = (i: number): boolean => held === undefined || i <= held
  const alone = (i: number): boolean => (i === held || i === n - 1) && fits(shots[i]!)

  const mean = last.e.end / n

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
    const high = wide * shapeOf(on)
    const b = on.subject ?? { x: 0.3, y: 0.28, w: 0.4, h: 0.44 }
    const f = assets[on.clip.assetId]?.subject
    /** Who it is of, and of that where one looks: the face, else the upper half. */
    const body = { x: (b.x - 0.5) * wide, y: (b.y - 0.5) * high, w: b.w * wide, h: b.h * high }
    const half = 0.24 * Math.min(body.w, body.h)
    const [cx, cy] = f
      ? [(f.fx - 0.5) * wide, (f.fy - 0.5) * high]
      : [body.x + body.w / 2, body.y + body.h * 0.3]
    const face = { x: cx - half, y: cy - half, w: 2 * half, h: 2 * half }
    // Whoever looks away has a head all the same: at the top of who it is.
    const crown = { ...body, h: 0.35 * body.h }
    const hides = (at: Lying, h: number, box: typeof body): number => {
      const over = (a: number, l: number, q: number, m: number): number =>
        Math.max(0, Math.min(a + l / 2, q + m) - Math.max(a - l / 2, q))
      return (over(at.x, at.w, box.x, box.w) * over(at.y, h, box.y, box.h)) / (box.w * box.h)
    }
    const all = SIZES.flatMap((size, z) => {
      const w = Math.min(
        wide * PRINT * size * (child.w > child.h ? 1.16 : 1),
        (0.62 * size * high) / shapeOf(child),
        // So small that the one below is all there is round it: a wide one has to be very near.
        (widthOf(child) * high) / (H * 1.02),
      )
      const h = w * shapeOf(child)
      const near = widthOf(child) / w
      // As far out as it can lie with the canvas still full when the camera is on it.
      const far = {
        x: Math.max(0, Math.min((wide - w) / 2, wide / 2 - W / 2 / near)),
        y: Math.max(0, Math.min((high - h) / 2, high / 2 - H / 2 / near)),
      }
      return [-1, 1].flatMap((sx) =>
        [1, 0.7, 0.4, -0.4, -0.7, -1].map((sy) => {
          const at = { x: sx * far.x, y: sy * far.y, w }
          const cost =
            6 * hides(at, h, face) +
            (f?.source === 'face' ? 0 : 3 * hides(at, h, crown)) +
            hides(at, h, body) +
            (sx === to ? 0 : 0.12) +
            0.15 * z
          return { at, cost }
        }),
      )
    })
    const lying = all.toSorted((q, r) => q.cost - r.cost)[0]!.at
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
  /**
   * Where the camera comes to on this one, and where it is when the next one begins. Over the
   * prints it goes on sideways only: nearer or further, every picture would have to be worked out
   * anew for each frame of a save.
   */
  const stay = (i: number): [Camera, Camera] => {
    if (alone(i)) return [over(i), over(i, 1.07)]
    const { duration } = shots[i]!.e.clip
    const run = Math.min(RUN, (RUN_RATE * Math.max(0.38 * duration, duration - WAY)) / 1e6)
    return [{ ...REST, x: i % 2 ? run : -run, y: i % 4 < 2 ? run : -run }, REST]
  }

  for (const [i, s] of shots.entries()) {
    const { start, end } = s.e
    if (s.fixed || s.e.overlap || !st.free(start, end)) continue
    const long = end - start
    const quick =
      long < Math.max(QUICK, Math.min(700_000, DIVE * mean)) && i > 0 && i < n - 1 && i !== held
    const [there, then] = stay(i)

    /* The camera, in the measure of this photo. */
    const path: { t: Us; cam: Camera }[] = []
    let landed = 0
    if (i) {
      const [, left] = stay(i - 1)
      const was = from(i, i - 1, { x: left.x, y: left.y, w: 1 })
      const begin = { x: was.x, y: was.y, k: left.k / was.w }
      // (Its end on a frame: a layer that ends between two is moved.)
      landed = quick ? long : st.frame(start + Math.min(WAY, long * 0.62)) - start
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
        // Those before the held one and those after it both lie on it: never there together.
        if (held !== undefined && (j - held) * (i - held) < 0) break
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
      const w = Math.max(W * 1.5, (H * 1.1) / shapeOf(shots[0]!))
      seen.push({ j: 0, at: { x: 0, y: 0, w }, rank: -1 })
    }
    seen.sort((a, b) => a.rank - b.rank)

    // Under one that fills the canvas all the time nothing can be seen.
    const lowest = seen.findLastIndex(({ j, at }) => coversAlong(path, shots[j]!, at))
    const layers: MediaClip[] = []
    for (const x of seen.slice(Math.max(0, lowest))) {
      const photo = shots[x.j]!
      const layer = (from: Us, until: Us): MediaClip => {
        const c = st.layer(photo, RUNS.zoom, from, until)
        c.fit = 'contain'
        c.border = { width: EDGE, color: '#FFFFFF' }
        layers.push(c)
        return c
      }
      const poses = path.map(({ t, cam }) => ({ t, pose: seenFrom(cam, photo, x.at) }))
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
        setPoses(layer(start, end), [...poses, { t: go + OFF, pose: gone, easing: 'easeIn' }])
      } else if (!alone(i) && long - landed > 40_000) {
        // On its way, and then at its size: a picture that keeps it is worked out once.
        setPoses(layer(start, start + landed), poses.slice(0, -1))
        const still = layer(start + landed, end)
        setPoses(
          still,
          poses.slice(-2).map((q) => ({ ...q, t: q.t - landed })),
        )
        still.transform.scale.keyframes = []
      } else if (alone(i) && x.rank < 0 && landed && long - landed > 40_000) {
        // From then on the one that is looked at covers it.
        setPoses(layer(start, start + landed), poses.slice(0, -1))
      } else setPoses(layer(start, end), poses)
    }
    s.clip.motionOrigin = clone(st.run.origin)
    st.lay(layers, s)
  }
  // The very last look is the photo itself.
  if (alone(n - 1)) st.touched.add(last.clip.id)
}
