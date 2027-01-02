import { H, W, clamp, setPoses, key } from './layers.ts'
import type { Shot, Signature, Stage } from './signatures.ts'

const FULL = { x: 0, y: 0, w: W, h: H }

/** Enter the following picture through a small print. One short-lived layer for
 * the entire reel, and only where it can hand off to an identical full frame. */
export function enterPrint(st: Stage, sign: Signature): void {
  if (
    sign.fast ||
    sign.id === 'collage' ||
    st.shots.length < 8 ||
    sign.seed === undefined ||
    (sign.seed + (sign.take ?? 0)) % 3 !== 1
  )
    return
  let best: { out: Shot; into: Shot; from: number; score: number } | undefined
  for (let i = 2; i < st.shots.length - 1; i++) {
    const out = st.shots[i - 1]!
    const into = st.shots[i]!
    const c = into.clip
    const cut = into.e.start
    if (
      out.moment === into.moment ||
      out.clip.assetId === c.assetId ||
      out.head ||
      out.e.overlap ||
      into.e.overlap ||
      [out, into].some(
        (s) => s.moving || s.fixed || s.view || st.titled(s) || st.touched.has(s.clip.id),
      ) ||
      cut - out.e.start < 900_000 ||
      into.e.end - cut < 500_000 ||
      c.autoMotion !== 'none' ||
      c.fit !== 'cover' ||
      Object.values(c.crop).some(Boolean) ||
      c.transform.flipH ||
      c.transform.flipV ||
      c.transform.rotation.value ||
      c.transform.rotation.keyframes.length ||
      c.transform.opacity.value !== 1 ||
      c.transform.opacity.keyframes.length ||
      c.effects.length ||
      c.border ||
      c.background ||
      c.chromaKey
    )
      continue
    const from = st.frame(cut - clamp(st.run.beat, 490_000, 700_000))
    if (!st.free(from, cut + 200_000)) continue
    const pose = st.pose(into, cut)
    if (
      into.w * pose.s < W + 2 * Math.abs(pose.x - W / 2) - 0.5 ||
      into.h * pose.s < H + 2 * Math.abs(pose.y - H / 2) - 0.5
    )
      continue
    const score =
      (sign.turns.includes(i) ? 2 : 0) +
      (st.run.beats.some((t) => Math.abs(t - cut) < 40_000) ? 1 : 0) -
      Math.abs(i / st.shots.length - 0.62)
    if (!best || score > best.score) best = { out, into, from, score }
  }
  if (!best) return
  const { out, into, from } = best
  const cut = into.e.start
  const print = st.window(st.layer(into, 'Step inside', from, cut), into, st.pose(into, cut), FULL)
  const on = st.pose(out, from)
  const x = clamp(on.x + (out.fx - 0.5) * out.w * on.s, 0.32 * W, 0.68 * W)
  const y = clamp(on.y + (out.fy - 0.5) * out.h * on.s, 0.32 * H, 0.68 * H)
  // The print comes into view over roughly 80 ms. A gradual acceleration keeps the
  // centre travelling with the zoom, then brakes as it meets the next shot.
  print.transform.opacity.keyframes = [key(0, 0.25), key(st.frame(80_000), 1, 'easeOut')]
  setPoses(
    print,
    Array.from({ length: 9 }, (_, i) => {
      const t = i / 8
      const travel = t * t * (3 - 2 * t)
      return {
        t: (cut - from) * t,
        pose: {
          x: x + (W / 2 - x) * travel,
          y: y + (H / 2 - y) * travel,
          s: 0.32 + 0.68 * travel,
        },
      }
    }),
  )
  st.lay([print], out, into)
}
