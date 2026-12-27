/**
 * Thrown off: behind each photo the next one already has all of the canvas. On the beat the one in
 * front is thrown off to a side, and the one behind it steps back and is there as a whole, with the
 * next one behind it. The held one and the last do not step back: they keep the canvas.
 *
 * Every photo is whole when it is its turn, nothing is ever bare, and three pictures are enough.
 */
import { clone } from '../ops/errors.ts'
import { seededRng } from '../ops/seed.ts'
import type { MediaClip, Us } from '../schema.ts'
import { EDGE, shapeOf, widthOf } from './camera.ts'
import { H, RUNS, setPoses, W, type Pose } from './layers.ts'
import { filling, FULL, placed, type Shot, type Stage } from './signatures.ts'

/** A photo is gone in this time, and the one behind it whole. */
const OFF: Us = 300_000
const BACK: Us = 380_000
/** Behind the one in front it is a little nearer than it has to be, and comes nearer still. */
const NEAR = 1.04
const NEARER = 1.1

export function thrown(st: Stage, turn: number | undefined, seed = 0): void {
  const { shots } = st
  const n = shots.length
  const rng = seededRng(seed + 11)
  /** It can have all of the canvas and still show whoever it is of. */
  const fits = (s: Shot): boolean =>
    s.moving || (s.h > s.w * 1.1 && (!s.subject || s.subject.w * s.w <= W * 1.05))
  const alone = (i: number): boolean => (i === turn || i === n - 1) && fits(shots[i]!)
  const ways = [
    { x: -1, y: -0.12 },
    { x: 1, y: -0.12 },
    { x: 0.15, y: -1 },
    { x: 1, y: 0.2 },
    { x: -1, y: 0.2 },
  ]
  const first = Math.floor(rng.next() * ways.length)
  const lean = shots.map((_, i) => (i % 2 ? 1 : -1) * (0.6 + rng.next() * 1.6))
  /** A phone plays few videos at once: only the one in turn. */
  const plays = (x: Shot | undefined): x is Shot => !!x && !x.moving
  // Whatever is behind has the canvas: the next photo, else the first one that is another.
  const behindOf = (i: number): Shot | undefined =>
    [shots[i + 1], shots[i + 2], ...shots].find(
      (x): x is Shot => plays(x) && x !== shots[i] && x !== shots[i - 1],
    )
  /** How far from the middle a print lies: nobody looks out from under it without a head. */
  const down = shots.map((s, i) => {
    const b = behindOf(i)
    const who = b?.subject
    if (!b || !who || alone(i)) return 0
    const pose = filling(b, FULL, NEAR)
    const at = (y: number): number => pose.y + (y - 0.5) * b.h * pose.s
    const [top, foot] = [at(who.y), at(who.y + who.h)]
    const head = top + 0.3 * (foot - top)
    const h = widthOf(s) * shapeOf(s)
    const most = Math.max(0, (H - h) / 2 - 60)
    /** How much of the head it hides while more than that looks out below. */
    const cost = (y: number): number => {
      const [y0, y1] = [H / 2 + y - h / 2, H / 2 + y + h / 2]
      const hidden = Math.max(0, Math.min(head, y1) - Math.max(top, y0)) / (head - top)
      const out = Math.max(0, foot - Math.max(y1, head)) / (foot - top)
      return hidden * (out > 0.15 ? 1 : 0)
    }
    return [0, 0.35 * most, -0.35 * most, 0.7 * most, -0.7 * most, most, -most].toSorted(
      (p, q) => Math.round(8 * cost(p)) - Math.round(8 * cost(q)) || Math.abs(p) - Math.abs(q),
    )[0]!
  })
  /** As a print, whole. */
  const card = (s: Shot, k = 1): Pose => {
    const w = widthOf(s) * k
    const h = w * shapeOf(s)
    return placed({ x: (W - w) / 2, y: (H - h) / 2 + (down[shots.indexOf(s)] ?? 0), w, h })
  }
  // A layer is measured in its own shape (`contain`), a photo of the main track by what it fills.
  const full = (s: Shot, zoomed: number): Pose => {
    const pose = filling(s, FULL, zoomed)
    const [w, h] = [s.w * pose.s, s.h * pose.s]
    return placed({ x: pose.x - w / 2, y: pose.y - h / 2, w, h })
  }

  for (const [i, s] of shots.entries()) {
    const { start, end } = s.e
    if (s.fixed || s.e.overlap || !st.free(start, end)) continue
    const long = end - start
    const layers: MediaClip[] = []
    const layer = (x: Shot, to = end): MediaClip => {
      const c = st.layer(x, RUNS.throw, start, to)
      c.fit = 'contain'
      return c
    }
    const before = shots[i - 1]
    const behind = behindOf(i)
    if (!alone(i) && behind) {
      const c = layer(behind)
      setPoses(c, [
        { t: 0, pose: full(behind, NEARER) },
        { t: long, pose: full(behind, NEAR) },
      ])
      layers.push(c)
    }
    const own = layer(s)
    if (alone(i)) {
      setPoses(own, [
        { t: 0, pose: full(s, NEAR) },
        { t: long, pose: full(s, NEARER) },
      ])
    } else {
      own.border = { width: EDGE, color: '#FFFFFF' }
      const back = st.frame(Math.min(BACK, long * 0.7))
      if (i)
        setPoses(own, [
          { t: 0, pose: full(s, NEAR) },
          { t: back, pose: card(s), easing: 'easeOut' },
          { t: long, pose: card(s, 0.975) },
        ])
      else {
        // It opens on the photo alone, which steps back on the beat.
        const beat = st.run.beats.find((b) => b >= start + 300_000) ?? start + 450_000
        const go = st.frame(Math.min(beat - start, long * 0.45))
        setPoses(own, [
          { t: 0, pose: full(s, NEARER) },
          { t: go, pose: full(s, NEAR) },
          { t: Math.min(long, go + BACK), pose: card(s), easing: 'easeOut' },
        ])
      }
      own.transform.rotation.value = 0
    }
    layers.push(own)
    // (Over the canvas of a last one there is room for it as well.)
    if (before && plays(before) && (behind || alone(i)) && !before.fixed && !before.e.overlap) {
      const off = Math.min(OFF, long)
      // In a short shot it stays, off the canvas: a layer that is over sooner is pushed about.
      const c = layer(before, long < 700_000 ? end : start + off)
      const way = ways[(first + i * 2) % ways.length]!
      const from = alone(i - 1) ? full(before, NEARER) : card(before, 0.975)
      // As a layer is measured: whole inside the canvas, times its scale.
      const w = Math.min(W, H / shapeOf(before)) * from.s
      const h = w * shapeOf(before)
      const far = { x: way.x * (W / 2 + w / 2 + 0.2 * h), y: way.y * (H / 2 + h / 2 + 0.2 * w) }
      if (!alone(i - 1)) c.border = { width: EDGE, color: '#FFFFFF' }
      setPoses(c, [
        { t: 0, pose: from },
        { t: off, pose: { ...from, x: from.x + far.x, y: from.y + far.y }, easing: 'easeIn' },
      ])
      // It turns as it goes.
      c.transform.rotation = {
        value: 0,
        keyframes: [
          { t: 0, value: 0, easing: 'linear' },
          { t: off, value: (way.x < 0 ? -1 : 1) * (9 + 4 * Math.abs(lean[i]!)), easing: 'easeIn' },
        ],
      }
      layers.push(c)
    }
    s.clip.motionOrigin = clone(st.run.origin)
    st.lay(layers, s)
  }
  if (alone(n - 1)) st.touched.add(shots[n - 1]!.clip.id)
}
