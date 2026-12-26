/**
 * What somebody who watches a reel gets to see of it, in numbers: how long each picture is on
 * screen and whether all of it is, how small the smallest one is, how long nothing happens, and
 * how much of it is there twice in two takes. For the matrix of reels (`matrix.ts`), which runs
 * over every length, number and kind of pictures; what the numbers cannot tell is looked at.
 */
import { evaluate } from '../../src/animation.ts'
import { mainTrackLayout } from '../../src/ops/project.ts'
import type { Asset, MediaClip, Project, Us } from '../../src/schema.ts'

const W = 1080
const H = 1920
/** The canvas as a grid: fine enough for a tile, coarse enough for a thousand reels. */
const COLS = 27
const ROWS = 48
const STEP: Us = 1_000_000 / 30
/** This much of a picture on screen counts as all of it: what an edit may cut off, and a little more. */
const ALL = 0.82
/** Parts of the source, to see whether a camera went over all of it. */
const PART = 12

export interface ItemSeen {
  assetId: string
  /** Time with at least 30 % of it on screen (what filling the canvas leaves of a wide one), at a size one can read. */
  seen: Us
  /** Time with all of it on screen, at least half the canvas wide. */
  whole: Us
  /** Share of it that was on screen at some time, at a size one can read. */
  covered: number
}

export interface ReelMeasure {
  length: Us
  shots: number
  items: ItemSeen[]
  /** Width of the narrowest picture on screen for a quarter of a second, of the canvas. */
  narrowest: number
  /** Longest time in which nothing arrives, leaves or moves with force. */
  idle: Us
  /** Longest time in which more than a third of the canvas is without a picture. */
  empty: Us
  /** Time in which there is no picture at all. */
  none: Us
  /** What was on screen in the emptiest moment (the names of the layers), to find the cause. */
  emptiest: string
  /** Most pictures drawn at once, and most videos played at once. */
  layers: number
  videos: number
  overlays: number
  /** Everything it is made with: kinds of layers, moves and transitions. */
  techniques: string[]
  /** Time the last picture is up. */
  ending: Us
  /** Time at the end in which the last picture fills all of the canvas. */
  full: Us
  /** What is where, at forty moments of the reel. */
  prints: string[]
}

interface Drawn {
  clip: MediaClip
  key: string
  x0: number
  y0: number
  x1: number
  y1: number
  /** Size of the whole picture at this scale. */
  w: number
  h: number
  see: boolean
}

const drawn = (c: MediaClip, a: Asset | undefined, t: Us, start: Us): Drawn | undefined => {
  if (!a?.width || !a.height) return undefined
  const at = t - start
  const [cw, ch] = [
    a.width * (1 - c.crop.left - c.crop.right),
    a.height * (1 - c.crop.top - c.crop.bottom),
  ]
  const k =
    (c.fit === 'cover' ? Math.max(W / cw, H / ch) : Math.min(W / cw, H / ch)) *
    evaluate(c.transform.scale, at)
  const [x, y] = [evaluate(c.transform.x, at), evaluate(c.transform.y, at)]
  return {
    clip: c,
    key: a.paper?.of ?? c.assetId,
    x0: x - (cw * k) / 2,
    x1: x + (cw * k) / 2,
    y0: y - (ch * k) / 2,
    y1: y + (ch * k) / 2,
    w: a.width * k,
    h: a.height * k,
    see: c.background?.mode === 'remove' || !!a.paper,
  }
}

const media = (c: { type: string }): c is MediaClip => c.type === 'image' || c.type === 'video'

export function measureReel(p: Project, assets: Readonly<Record<string, Asset>>): ReelMeasure {
  const main = mainTrackLayout(p)
  const length = main.at(-1)?.end ?? 0
  const over = p.tracks.flatMap((t) =>
    t.kind === 'overlay' && !t.hidden ? (t.clips.filter(media) as MediaClip[]) : [],
  )
  const seen = new Map<string, { seen: Us; whole: Us; parts: Set<number> }>()
  for (const e of main)
    if (media(e.clip)) seen.set(e.clip.assetId, { seen: 0, whole: 0, parts: new Set() })
  const widths = new Map<string, Us>()
  const prints: string[] = []
  let [narrowest, idle, last, layers, videos, printed] = [1, 0, 0, 0, 0, -1]
  let [empty, bare, none, emptiest, full] = [0, 0, 0, '', 0]
  let before: { ids: string; at: Map<string, Drawn> } | undefined
  const end = main.at(-1)!
  const closing =
    media(end.clip) && drawn(end.clip, assets[end.clip.assetId], end.end - 1000, end.start)?.key
  const top = new Int16Array(COLS * ROWS)
  for (let f = 0; f * STEP < length - 1000; f++) {
    const t = Math.round((f + 0.5) * STEP)
    const e = main.findLast((x) => x.start <= t) ?? main[0]!
    const now: Drawn[] = []
    if (media(e.clip)) {
      const d = drawn(e.clip, assets[e.clip.assetId], t, e.start)
      if (d) now.push(d)
    }
    for (const c of over)
      if (c.start <= t && c.start + c.duration > t) {
        // A colour behind a layer hides everything below it.
        if (c.backdrop) now.length = 0
        const d = drawn(c, assets[c.assetId], t, c.start)
        if (d) now.push(d)
      }
    layers = Math.max(layers, now.length)
    videos = Math.max(
      videos,
      new Set(now.filter((d) => d.clip.type === 'video').map((d) => `${d.key}${d.clip.in}`)).size,
    )
    top.fill(-1)
    const cells = now.map(() => 0)
    now.forEach((d, i) => {
      if (d.see) return
      for (let r = Math.max(0, Math.ceil((d.y0 / H) * ROWS - 0.5)); r < ROWS; r++) {
        const y = ((r + 0.5) * H) / ROWS
        if (y > d.y1) break
        for (let c = Math.max(0, Math.ceil((d.x0 / W) * COLS - 0.5)); c < COLS; c++) {
          if (((c + 0.5) * W) / COLS > d.x1) break
          top[r * COLS + c] = i
        }
      }
    })
    for (const i of top) if (i >= 0) cells[i]!++
    const one = now[top[0]!]?.key
    full =
      one === closing && top.every((i) => now[i]?.key === one) && cells.includes(top.length)
        ? full + STEP
        : 0
    const ground = top.filter((i) => i < 0).length / top.length
    bare = ground > 0.345 ? bare + STEP : 0
    if (ground > 0.98) none += STEP
    if (bare > empty) {
      empty = bare
      emptiest = `${(t / 1e6).toFixed(1)} s ${now.map((d) => d.clip.name?.replace('Auto edit · ', '') ?? 'shot').join('+')}`
    }
    const shown = new Map<string, { part: number; wide: number }>()
    now.forEach((d, i) => {
      const area = (cells[i]! * W * H) / (COLS * ROWS)
      const own = d.see ? 0 : Math.min(1, area / (d.w * d.h))
      const wide = Math.min(d.x1, W) - Math.max(d.x0, 0)
      const s = shown.get(d.key)
      if (!s || own > s.part) shown.set(d.key, { part: own, wide: Math.max(d.w, wide) })
      if (!d.see && own > 0.25 && d.clip.type === 'image') {
        const id = `${d.clip.id}`
        const up = (widths.get(id) ?? 0) + STEP
        widths.set(id, up)
        if (up >= 250_000) narrowest = Math.min(narrowest, (d.x1 - d.x0) / W)
      }
    })
    now.forEach((d, i) => {
      const s = seen.get(d.key)
      const x = shown.get(d.key)
      if (!s || !x || !cells[i] || d.see || d.w < W * 0.48) return
      for (let r = 0; r < ROWS; r++)
        for (let c = 0; c < COLS; c++) {
          if (top[r * COLS + c] !== i) continue
          const a = assets[d.clip.assetId]!
          const k = d.w / a.width!
          const u = d.clip.crop.left + (((c + 0.5) * W) / COLS - d.x0) / (a.width! * k)
          const v = d.clip.crop.top + (((r + 0.5) * H) / ROWS - d.y0) / (a.height! * k)
          s.parts.add(Math.floor(u * PART) * 100 + Math.floor(v * PART))
        }
    })
    for (const [k, x] of shown) {
      const s = seen.get(k)
      if (!s) continue
      if (x.part >= 0.3 && x.wide >= W * 0.45) s.seen += STEP
      if (x.part >= ALL && x.wide >= W * 0.48) s.whole += STEP
    }
    // An event: something else is on screen, or what is there moves with force.
    const ids = now.map((d) => d.clip.id).join()
    const at = new Map(now.map((d) => [d.clip.id, d]))
    const force =
      before?.ids === ids &&
      now.some((d) => {
        const b = before!.at.get(d.clip.id)!
        return Math.max(Math.abs(d.x0 - b.x0), Math.abs(d.y0 - b.y0), Math.abs(d.x1 - b.x1)) > 9
      })
    if (before && (before.ids !== ids || force)) last = t
    idle = Math.max(idle, t - last)
    before = { ids, at }
    const tick = Math.floor((t / length) * 40)
    if (tick !== printed) {
      printed = tick
      let s = ''
      for (let r = 2; r < ROWS; r += 4)
        for (let c = 1; c < COLS; c += 3) {
          const i = top[r * COLS + c]!
          s +=
            i < 0
              ? '.'
              : String.fromCodePoint(65 + (([...seen.keys()].indexOf(now[i]!.key) + 60) % 60))
        }
      prints.push(s)
    }
  }
  const moves = main.flatMap((e) => {
    if (!media(e.clip)) return []
    const { transform: m, transitionIn, speedRamp, effects } = e.clip
    const k = m.scale.keyframes
    return [
      ...(transitionIn ? [`join ${transitionIn.type}`] : []),
      ...(speedRamp.length ? ['ramp'] : []),
      ...effects.map((x) => `effect ${x.ref}`),
      ...(k.some((x) => x.easing === 'hold') ? ['step'] : k.length > 2 ? ['reframe'] : []),
      ...(k.length === 2 && Math.abs(k[1]!.value - k[0]!.value) > 0.02 ? ['push'] : []),
      ...(k.length === 2 && Math.abs(evaluate(m.x, e.clip.duration) - evaluate(m.x, 0)) > 60
        ? ['pan']
        : []),
    ]
  })
  return {
    length,
    shots: main.length,
    items: [...seen].map(([assetId, s]) => ({
      assetId,
      seen: Math.round(s.seen),
      whole: Math.round(s.whole),
      covered: s.parts.size / (PART * PART),
    })),
    narrowest,
    idle: Math.round(idle),
    empty,
    none,
    emptiest,
    layers,
    videos,
    overlays: over.length,
    techniques: [
      ...new Set([...over.map((c) => c.name?.replace('Auto edit · ', '') ?? 'layer'), ...moves]),
    ].toSorted(),
    ending: length - (main.at(-1)?.start ?? 0),
    full: Math.round(full),
    prints,
  }
}

/** How much of two reels of the same pictures is the same, at the same time: 0..1. */
export function alike(a: ReelMeasure, b: ReelMeasure): number {
  let same = 0
  let of = 0
  a.prints.forEach((p, i) => {
    const q = b.prints[i] ?? ''
    for (let k = 0; k < p.length; k++) if (p[k] === q[k]) same++
    of += p.length
  })
  return of ? same / of : 0
}
