/**
 * All the photos lie on one table, as prints, and the camera flies over them: from one to the next,
 * across, down and back again, in a single move. Where the song opens up it rises until many are
 * seen at once and comes down on one that then has all of the canvas; at the end it rises again.
 *
 * It goes over them at one height, so that a save only has to move the pictures and not to scale
 * them, except for the two times it rises.
 */
import { ease } from '../animation.ts'
import { clone } from '../ops/errors.ts'
import { seededRng } from '../ops/seed.ts'
import type { MediaClip, Us } from '../schema.ts'
import {
  between,
  coversAlong,
  EDGE,
  metAlong,
  seenFrom,
  shapeOf,
  widthOf,
  type Camera,
  type Lying,
} from './camera.ts'
import { H, RUNS, setPoses, W } from './layers.ts'
import { filling, FULL, paperOf, type Shot, type Stage } from './signatures.ts'

/** From one print to the next; a quicker one is never at rest. */
const WAY: Us = 480_000
const QUICK: Us = 420_000
/** Between two prints. */
const GAP = 26
/** So many are seen from above. */
const ABOVE = 0.4
/** How long it takes to rise, and to look. */
const RISE: Us = 520_000
const LOOK: Us = 420_000

export function table(st: Stage, turn: number | undefined, seed = 0): void {
  const { shots } = st
  const n = shots.length
  const rng = seededRng(seed + 7)
  const side = rng.next() < 0.5 ? 1 : -1
  const ground = paperOf(st)

  /* Where they lie: each next to the one before it, where there is most room. */
  const cols = n <= 6 ? 2 : 3
  const pitch = 1010 + GAP
  const deep = Array.from({ length: cols }, (_, c) => (c % 2 ? -340 : 0))
  let col = 0
  const lying = shots.map((s, i): Lying => {
    const w = widthOf(s)
    const h = w * shapeOf(s)
    if (i) {
      const near = deep
        .map((y, c) => ({ y, c }))
        .filter(({ c }) => Math.abs(c - col) <= 1)
        .toSorted((a, b) => a.y - b.y || (rng.next() < 0.5 ? 1 : -1))
      col = near[0]!.c
    }
    const y = deep[col]! + h / 2
    deep[col]! += h + GAP
    return { x: side * (col - (cols - 1) / 2) * pitch, y, w }
  })
  const turned = shots.map(() => (rng.next() - 0.5) * 3)
  const [top, foot] = [
    Math.min(...lying.map((a, i) => a.y - (a.w * shapeOf(shots[i]!)) / 2)),
    Math.max(...lying.map((a, i) => a.y + (a.w * shapeOf(shots[i]!)) / 2)),
  ]

  const fits = (s: Shot): boolean =>
    s.moving || (s.h > s.w * 1.1 && (!s.subject || s.subject.w * s.w <= W * 1.05))
  const held = turn !== undefined && shots[turn] && fits(shots[turn]) ? turn : undefined
  const on = (i: number, k = 1): Camera => ({ x: lying[i]!.x, y: lying[i]!.y, k })
  /** Over one until it has all of the canvas. */
  const alone = (i: number, zoomed = 1): Camera => {
    const [s, at] = [shots[i]!, lying[i]!]
    const pose = filling(s, FULL, zoomed)
    const k = (s.w * pose.s) / at.w
    return { x: at.x + (W / 2 - pose.x) / k, y: at.y + (H / 2 - pose.y) / k, k }
  }
  /** From above, with this one somewhere in it and as little bare table as can be. */
  const above = (i: number, k = ABOVE): Camera => {
    const half = H / 2 / k
    const y =
      foot - top <= 2 * half
        ? (top + foot) / 2
        : Math.min(foot - half, Math.max(top + half, lying[i]!.y))
    return { x: 0, y, k: Math.max(k, W / (cols * pitch - 40)) }
  }

  let was: Camera | undefined
  for (const [i, s] of shots.entries()) {
    const { start, end } = s.e
    if (s.fixed || s.e.overlap || !st.free(start, end)) {
      was = undefined
      continue
    }
    const long = end - start
    const path: { t: Us; cam: Camera }[] = []
    /** On to there, sampled, so that every picture keeps its place among the others. */
    const go = (
      from: Us,
      to: Us,
      a: Camera,
      b: Camera,
      easing: 'easeOut' | 'easeInOut' | 'linear',
    ) => {
      // At one height a single step is exact.
      const steps = Math.abs(Math.log(a.k / b.k)) < 0.01 && easing === 'linear' ? 1 : 7
      for (let q = path.length ? 1 : 0; q <= steps; q++)
        path.push({
          t: Math.round(from + ((to - from) * q) / steps),
          cam: between(a, b, easing === 'linear' ? q / steps : ease(easing, q / steps)),
        })
    }
    const begin = was ?? on(Math.max(0, i - 1))
    // It never stands still: on a little in the direction it came from.
    const drift = (a: Camera): Camera => {
      const from = i ? lying[i - 1]! : lying[Math.min(1, n - 1)]!
      const [dx, dy] = [a.x - from.x, a.y - from.y]
      const far = Math.hypot(dx, dy) || 1
      return { ...a, x: a.x + (dx / far) * 14, y: a.y + (dy / far) * 26 }
    }
    if (i === held && long >= RISE + LOOK + 600_000) {
      // Up, over all of them, and down on this one.
      const up = st.frame(RISE * 0.8)
      const down = st.frame(up + LOOK)
      const there = Math.min(long, st.frame(down + 420_000))
      go(0, up, begin, above(i), 'easeOut')
      path.push({ t: down, cam: above(i, ABOVE * 1.05) })
      go(down, there, above(i, ABOVE * 1.05), alone(i), 'easeInOut')
      if (long - there > 40_000) path.push({ t: long, cam: alone(i, 1.05) })
    } else if (i === n - 1 && long >= 1_400_000) {
      // The last one, and then all of them.
      const there = st.frame(Math.min(WAY, long * 0.3))
      const up = Math.max(there + 300_000, long - RISE - 900_000)
      go(0, there, begin, on(i), 'easeOut')
      path.push({ t: st.frame(up), cam: drift(on(i)) })
      go(st.frame(up), st.frame(up + RISE), drift(on(i)), above(i), 'easeInOut')
      path.push({ t: long, cam: above(i, ABOVE * 0.97) })
    } else if (!i) {
      // It comes in over the others and stops on the first.
      const from = { ...on(Math.min(2, n - 1)), k: 0.72 }
      const there = st.frame(Math.min(620_000, long * 0.6))
      go(0, there, from, on(0), 'easeOut')
      if (long - there > 40_000) path.push({ t: long, cam: drift(on(0)) })
    } else if (long < QUICK && i !== held) {
      go(0, long, begin, on(i), 'linear')
    } else {
      const there = st.frame(Math.min(WAY, long * 0.62))
      go(0, there, begin, on(i), 'easeOut')
      if (long - there > 40_000) path.push({ t: long, cam: drift(on(i)) })
    }
    was = path.at(-1)!.cam

    const seen = shots.flatMap((x, j) =>
      // A phone plays few videos at once: this one, or the one it comes from.
      (x.moving && j !== i && !(j === i - 1 && !s.moving)) || !metAlong(path, x, lying[j]!)
        ? []
        : [j],
    )
    // The one in turn over the others, and what it covers all the time not at all.
    seen.sort((a, b) => Number(a === i) - Number(b === i) || a - b)
    const lowest = seen.findLastIndex((j) => coversAlong(path, shots[j]!, lying[j]!))
    const layers = seen.slice(Math.max(0, lowest)).map((j): MediaClip => {
      const c = st.layer(shots[j]!, RUNS.table, start, end)
      c.fit = 'contain'
      c.border = { width: EDGE, color: '#FFFFFF' }
      // Straight where it is to fill the canvas.
      c.transform.rotation.value = j === held ? 0 : turned[j]!
      setPoses(
        c,
        path.map(({ t, cam }) => ({ t, pose: seenFrom(cam, shots[j]!, lying[j]!) })),
      )
      return c
    })
    layers[0]!.backdrop = ground
    s.clip.motionOrigin = clone(st.run.origin)
    st.lay(layers, s)
  }
}
