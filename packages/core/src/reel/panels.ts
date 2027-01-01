import { H, W, RUNS, setPoses } from './layers.ts'
import { sameScene } from './read.ts'
import { filling, placed, type Rect, type Shot, type Stage } from './signatures.ts'

// A close pair, a wide establishing shot over two details, or three stripes.
// Each panel has a new source. The camera moves across the whole composition.
function layouts(n: number): Rect[][] {
  const row = (y: number, h: number) => ({ x: 0, y, w: W, h })
  const pair = (y: number, h: number) => [0, W / 2].map((x) => ({ x, y, w: W / 2, h }))
  return n === 2
    ? [
        [row(0, 960), row(960, 960)],
        [row(0, 1200), row(1200, 720)],
        [row(0, 720), row(720, 1200)],
      ]
    : [
        [row(0, 920), ...pair(920, 1000)],
        [...pair(0, 1000), row(1000, 920)],
        [row(0, 640), row(640, 640), row(1280, 640)],
      ]
}

/** Choose the page by the area each crop keeps, rejecting any that cut through a head. */
function fit(s: Shot, rect: Rect): number {
  const pose = filling(s, rect)
  const w = s.w * pose.s,
    h = s.h * pose.s
  if (s.head && (s.head.w * w > rect.w || s.head.h * h > rect.h)) return -Infinity
  return (rect.w * rect.h) / (w * h)
}

export function panelPages(
  st: Stage,
  held: number | undefined,
  take: number,
  showSolo: (s: Shot) => void,
) {
  const used = new Set<number>()
  const { shots } = st
  // Leave room for the opening, peak, finale and two distinct spreads.
  if (shots.length < 16 || shots.some((s) => s.view)) return used
  let last = -1
  let next = 2 + (take % 3)
  let count = 0
  for (const first of shots) {
    const i = first.e.index
    if (i < next) continue
    let best: { group: Shot[]; rects: Rect[]; layout: number; score: number } | undefined
    for (const n of [2, 3]) {
      if (i + n >= shots.length) continue
      const group = shots.slice(i, i + n)
      const end = group.at(-1)!.e.end
      const length = end - first.e.start
      if (
        length < 520_000 ||
        (length > 2_800_000 && (n !== 2 || group.some((s) => s.e.end - s.e.start < 1_200_000))) ||
        group.some(
          (s) =>
            s.e.end - s.e.start < 320_000 ||
            s.fixed ||
            s.moving ||
            s.e.overlap ||
            s.e.index === held ||
            s.e.index === (held ?? -2) + 1 ||
            st.titled(s),
        ) ||
        new Set(group.map((s) => s.moment)).size !== n ||
        !st.free(first.e.start, end)
      )
        continue
      const related = group.slice(1).some((s) => sameScene(s.read, first.read))
      for (const [k, rects] of layouts(n).entries()) {
        const layout = n * 10 + k
        if (layout === last) continue
        const fits = group.map((s, j) => fit(s, rects[j]!))
        if (Math.min(...fits) < 0.38) continue
        const score =
          fits.reduce((a, b) => a + b, 0) / n +
          (related ? 0.15 : 0) +
          (n === 3 && length < 1_500_000 ? 0.09 : 0)
        if (!best || score > best.score) best = { group, rects, layout, score }
      }
    }
    if (!best) continue
    const { group, rects, layout } = best
    // Long shots keep their individual entrances and exits. Use a spread
    // only across the cut, one beat on each side of it.
    const tail = group.at(-1)!
    const bridge = tail.e.end - first.e.start > 2_800_000
    const beat = Math.max(350_000, Math.min(680_000, st.run.beat))
    const start = bridge ? st.frame(first.e.end - beat) : first.e.start
    const end = bridge ? st.frame(first.e.end + beat) : tail.e.end
    const duration = end - start
    const distance = Math.min(42, duration * 0.000025)
    const dir = (count + take) % 2 ? -1 : 1
    const vertical = (count + take) % 3 === 1
    const dx = vertical ? 0 : distance
    const dy = vertical ? distance : 0
    // The same translation on both sides of every seam, with bleed only on the
    // outside. Split layers at source cuts so later edits retain valid anchors.
    const frames = rects.map((r) => ({
      ...r,
      x: r.x === 0 ? -dx : r.x,
      w: r.w + (r.x === 0 ? dx : 0) + (r.x + r.w === W ? dx : 0),
      y: r.y === 0 ? -dy : r.y,
      h: r.h + (r.y === 0 ? dy : 0) + (r.y + r.h === H ? dy : 0),
    }))
    if (
      group.some((s, j) => {
        if (!s.head) return false
        const r = rects[j]!
        const pose = filling(s, frames[j]!, 1, undefined, r)
        const x = pose.x + (s.head.x - 0.5) * s.w * pose.s
        const y = pose.y + (s.head.y - 0.5) * s.h * pose.s
        return (
          y - dy / 2 < r.y ||
          y + s.head.h * s.h * pose.s + dy / 2 > r.y + r.h ||
          x - dx / 2 < r.x ||
          x + s.head.w * s.w * pose.s + dx / 2 > r.x + r.w
        )
      })
    )
      continue
    for (const on of group) {
      if (bridge) showSolo(on)
      const from = Math.max(on.e.start, start),
        to = Math.min(on.e.end, end)
      const layers = group.map((s, j) => {
        const frame = frames[j]!
        const pose = placed(frame)
        const at = (t: number) => ({
          ...pose,
          x: pose.x + dir * dx * ((t - start) / duration - 0.5),
          y: pose.y + dir * dy * ((t - start) / duration - 0.5),
        })
        const c = st.window(
          st.layer(s, RUNS.band, from, to),
          s,
          filling(s, frame, 1, undefined, rects[j]!),
          frame,
        )
        setPoses(c, [
          { t: 0, pose: at(from) },
          { t: to - from, pose: at(to) },
        ])
        return c
      })
      st.lay(layers, on)
      used.add(on.moment)
    }
    last = layout
    count++
    next = i + group.length + (group.length === 3 ? 3 : 4)
  }
  return used
}
