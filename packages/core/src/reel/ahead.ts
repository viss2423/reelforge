import type { Us } from '../schema.ts'
import type { ConceptId } from './concept.ts'
import { H, W, clamp } from './layers.ts'
import type { Rect, Shot, Signature, Stage } from './signatures.ts'

/** How the next picture comes in, in the language of the form around it. */
type Way = 'frame' | 'band' | 'half' | 'strip'
const WAYS: Readonly<Partial<Record<ConceptId, readonly [Way, Way]>>> = {
  closer: ['frame', 'half'],
  chapters: ['half', 'frame'],
  daylight: ['band', 'strip'],
  colours: ['frame', 'band'],
  match: ['half', 'strip'],
  pulse: ['strip', 'band'],
}
/** A shot has at least this long to itself before the next one shows. */
const OWN: Us = 560_000

/** The parts of the frame it opens through: each holds the point to look at and the one before. */
const parts = (way: Way, x: number, y: number): Rect[] => {
  const across = (h: number): Rect => ({ x: 0, y: clamp(y - h / 2, 0, H - h), w: W, h })
  const upright = (w: number): Rect => ({ x: clamp(x - w / 2, 0, W - w), y: 0, w, h: H })
  if (way === 'band') return [across(460), across(1120)]
  if (way === 'strip') return [upright(360), upright(720)]
  if (way === 'half') {
    // From the nearer edge, and past the middle where what there is to see would be cut off.
    const h = Math.max(H / 2, Math.min(y, H - y) + 0.22 * H)
    return [{ x: 0, y: y < H / 2 ? 0 : H - h, w: W, h }]
  }
  return [0.46, 0.74].map((k) => ({
    x: clamp(x - (W * k) / 2, 60, W - 60 - W * k),
    y: clamp(y - (H * k) / 2, 90, H - 90 - H * k),
    w: W * k,
    h: H * k,
  }))
}

/** Heads are in it whole, or not at all. */
const keepsHeads = (s: Shot, pose: { x: number; y: number; s: number }, r: Rect): boolean => {
  if (!s.head) return true
  const [w, h] = [s.w * pose.s, s.h * pose.s]
  const x = pose.x + (s.head.x - 0.5) * w
  const y = pose.y + (s.head.y - 0.5) * h
  const [right, bottom] = [x + s.head.w * w, y + s.head.h * h]
  const inside = x >= r.x && y >= r.y && right <= r.x + r.w && bottom <= r.y + r.h
  return inside || right <= r.x || bottom <= r.y || x >= r.x + r.w || y >= r.y + r.h
}

/**
 * Between the places where the form is, a calm reel was one full picture after the other. There,
 * at every second cut, the next picture opens over the one before it, in steps on the half beats,
 * and stands exactly where the cut leaves it.
 */
export function openAhead(st: Stage, sign: Signature): void {
  const ways = WAYS[sign.id]
  if (!ways || sign.fast || st.shots.length < 6) return
  const half = [0.5, 1, 0.25].map((k) => k * st.run.beat).find((t) => t >= 230_000 && t <= 420_000)
  if (!half) return
  const before = new Set(st.touched)
  let way = (sign.seed ?? 0) + (sign.take ?? 0)
  for (let i = 1; i < st.shots.length; i++) {
    const [out, into] = [st.shots[i - 1]!, st.shots[i]!]
    const c = into.clip
    const cut = into.e.start
    if (
      before.has(out.clip.id) ||
      before.has(c.id) ||
      // The last one came this way: a plain cut in between.
      st.touched.has(out.clip.id) ||
      out.moment === into.moment ||
      (out.moving && into.moving) ||
      out.fixed ||
      into.fixed ||
      out.view ||
      into.view ||
      into.e.overlap ||
      st.titled(out) ||
      !st.free(out.e.start, cut) ||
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
    const pose = st.pose(into, cut)
    if (
      into.w * pose.s < W + 2 * Math.abs(pose.x - W / 2) - 0.5 ||
      into.h * pose.s < H + 2 * Math.abs(pose.y - H / 2) - 0.5
    )
      continue
    const x = pose.x + (into.fx - 0.5) * into.w * pose.s
    const y = pose.y + (into.fy - 0.5) * into.h * pose.s
    // The first of the two ways that suits this picture, in turns.
    const able = [0, 1]
      .map((k) => ways[(way + k) % 2]!)
      .map((w) => ({ w, rects: parts(w, x, y).filter((r) => keepsHeads(into, pose, r)) }))
      .find((o) => o.rects.length)
    if (!able) continue
    const long = cut - st.clear(out).from
    const n = Math.min(able.rects.length, Math.floor((long - OWN) / half))
    if (n < 1) continue
    const rects = able.rects.slice(-n)
    const at = [...rects.keys()].map((k) => st.frame(cut - (n - k) * half))
    // Of a video it is what comes right before the cut, so that it runs on through it.
    const lead = (cut - at[0]!) * c.speed
    if (into.moving && c.in < lead) continue
    st.lay(
      rects.map((r, k) => {
        const l = st.window(st.layer(into, 'Ahead', at[k]!, at[k + 1] ?? cut), into, pose, r)
        if (into.moving) l.in = Math.round(c.in - (cut - at[k]!) * c.speed)
        if (able.w === 'frame') l.border = { width: 6, color: '#FFFFFF' }
        return l
      }),
      out,
      into,
    )
    way++
  }
}
