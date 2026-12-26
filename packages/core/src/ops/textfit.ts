/**
 * Reels typography for Auto edit: text sized and broken like a creator would set it, kept in
 * the platform safe zone and off the photo's subject.
 *
 * - Size: roles (hook / kicker line / ending) are specified as the RENDERED cap height, the
 *   size a viewer actually sees. libass sizes a font by its ascent + descent, so the same
 *   `fontSize` draws Montserrat caps at 0.44 of it and Caveat at 0.62; `FONT_METRICS` holds
 *   what each bundled family measures through the real export, so every family reads at the
 *   same size. The largest cap height in the role's range whose wrap stays within the
 *   role's line count (never splitting a word) wins.
 * - Line breaks: balanced — the narrowest box that keeps the line count — so a hook never
 *   ends on one orphan word ("the summer we stopped / planning").
 * - Place: a vertical position inside `SAFE_ZONE` (clear of the top bar, the caption /
 *   username block in the bottom ~20 % and the right-hand button column) that overlaps the
 *   subject of the photos under it as little as possible, near the style's preferred height.
 *
 * Line breaks use the estimate the ASS generator wraps with (`wrapText`), so the lines
 * measured here are the lines that render; real widths are the estimate × the family's
 * measured width ratio.
 */
import { evaluate } from '../animation.ts'
import { fontSpec, measureText, wrapText } from '../ass/layout.ts'
import {
  TextStyle,
  type Animatable,
  type Asset,
  type MediaClip,
  type Project,
  type TextClip,
  type Transform,
  type Us,
} from '../schema.ts'
import { coverSize, subjectFocus, type Focus } from './kenburns.ts'
import { mainTrackLayout } from './project.ts'

const CANVAS_W = 1080
const CANVAS_H = 1920
/** Largest wrap width the schema allows (estimate units). */
const MAX_WRAP = 1080

/**
 * Where text is safe on a 1080×1920 Reel / TikTok / Short: below the top bar (~11 %),
 * above the caption + username block (bottom 20 %), left of the like / comment / share
 * column (~140 px). A block centred on x = 540 stays inside when ≤ `SAFE_TEXT_WIDTH` wide.
 */
export const SAFE_ZONE = { left: 60, right: 940, top: 220, bottom: 1536 } as const
/** Widest text block that stays in the safe zone when centred. */
export const SAFE_TEXT_WIDTH = 2 * Math.min(540 - SAFE_ZONE.left, SAFE_ZONE.right - 540)

export interface Rect {
  x0: number
  y0: number
  x1: number
  y1: number
}

export interface TextRole {
  /** Rendered cap-height range (canvas px). */
  cap: readonly [number, number]
  maxLines: number
}

/**
 * Sizes that read on a phone at arm's length (1080 px wide canvas): a hook's capitals are
 * ~3.5–4.5 % of the frame height, like the big text creators set by hand.
 */
export const TEXT_ROLES = {
  hook: { cap: [58, 80], maxLines: 3 },
  line: { cap: [46, 62], maxLines: 2 },
  end: { cap: [50, 68], maxLines: 2 },
} as const satisfies Record<string, TextRole>

/**
 * Per bundled family, measured through the export (libass, `fontSize` 100, weight 800):
 * rendered width ÷ `measureText` for mixed case and all caps (+0.03 slack so text never
 * runs wider than planned), and rendered cap height ÷ `fontSize`.
 */
const FONT_METRICS: Readonly<Record<string, { w: readonly [number, number]; cap: number }>> = {
  Anton: { w: [0.5, 0.4], cap: 0.5 },
  'Archivo Black': { w: [0.84, 0.82], cap: 0.51 },
  Bangers: { w: [0.43, 0.37], cap: 0.42 },
  'Bebas Neue': { w: [0.53, 0.44], cap: 0.54 },
  Caveat: { w: [0.54, 0.6], cap: 0.62 },
  'Covered By Your Grace': { w: [0.56, 0.52], cap: 0.58 },
  'DM Mono': { w: [0.85, 0.71], cap: 0.54 },
  'Instrument Serif': { w: [0.56, 0.54], cap: 0.55 },
  Inter: { w: [0.71, 0.69], cap: 0.51 },
  'Lilita One': { w: [0.76, 0.74], cap: 0.62 },
  Montserrat: { w: [0.71, 0.68], cap: 0.44 },
  Oswald: { w: [0.5, 0.47], cap: 0.47 },
  Pacifico: { w: [0.44, 0.59], cap: 0.46 },
  'Permanent Marker': { w: [0.71, 0.7], cap: 0.53 },
  'Playfair Display': { w: [0.67, 0.71], cap: 0.49 },
  Poppins: { w: [0.61, 0.54], cap: 0.4 },
  Roboto: { w: [0.77, 0.76], cap: 0.58 },
  Rubik: { w: [0.67, 0.64], cap: 0.45 },
}
/** Unknown families (pack fonts added later): like the sans faces above. */
const DEFAULT_METRICS = { w: [0.72, 0.7], cap: 0.45 } as const

const metricsOf = (family: string): { w: readonly [number, number]; cap: number } =>
  FONT_METRICS[family] ?? DEFAULT_METRICS

const full = (s: Partial<TextStyle>): TextStyle => TextStyle.parse(s)
const shown = (text: string, s: TextStyle): string => (s.uppercase ? text.toUpperCase() : text)

/** Rendered width per estimated width for a style and text. */
export const widthRatio = (s: Pick<TextStyle, 'fontFamily' | 'uppercase'>, text = ''): number => {
  const m = metricsOf(s.fontFamily)
  return s.uppercase || text === text.toUpperCase() ? m.w[1] : m.w[0]
}

/** Rendered cap height (canvas px) of a style. */
export const capHeight = (s: Pick<TextStyle, 'fontFamily' | 'fontSize'>): number =>
  s.fontSize * metricsOf(s.fontFamily).cap

/** Room the outline / shadow / box adds around the glyphs (px each side). */
const edge = (s: TextStyle): number =>
  s.backgroundColor
    ? s.backgroundPadding
    : s.strokeWidth + Math.max(Math.abs(s.shadowY), Math.abs(s.shadowX)) + s.shadowBlur / 2

/**
 * The wrapped block at scale 1: lines and outer size (rendered canvas px), and how far its
 * middle is from the clip's x. The renderer hangs text set to the left or right on the edge of
 * the estimated block, which is wider than what is drawn.
 */
export function textBlock(
  text: string,
  style: Partial<TextStyle>,
): { lines: string[]; width: number; height: number; shift: number } {
  const s = full(style)
  const font = fontSpec(s)
  const lines = wrapText(shown(text, s), font, s.maxWidth)
  const width = Math.max(0, ...lines.map((l) => measureText(l, font)))
  const height = lines.length * s.fontSize * s.lineHeight
  const e = 2 * edge(s)
  const estimate = Math.min(s.maxWidth, width)
  const drawn = estimate * widthRatio(s, text)
  const side = s.align === 'left' ? 1 : s.align === 'right' ? -1 : 0
  return {
    lines,
    width: drawn + e,
    height: height + e,
    shift: side ? (side * (drawn - estimate)) / 2 : 0,
  }
}

/** True when no single word of `text` is wider than `width` (a word is never split). */
const wordsFit = (text: string, s: TextStyle, width: number): boolean =>
  shown(text, s)
    .split(/\s+/)
    .every((w) => measureText(w, fontSpec(s)) <= width)

const linesAt = (text: string, s: TextStyle, width: number): number =>
  wrapText(shown(text, s), fontSpec(s), width).length

/**
 * Size and wrap width for `text` in a role: the largest cap height in the role's range that
 * wraps into at most `maxLines` lines of `maxWidth` rendered px (outline included) without
 * splitting a word, then the narrowest width that keeps that line count (balanced lines).
 * Returns the `fontSize` and `maxWidth` to set on the style. Pure.
 */
export function fitText(
  text: string,
  style: Partial<TextStyle>,
  role: TextRole,
  maxWidth: number = SAFE_TEXT_WIDTH,
): { fontSize: number; maxWidth: number; lines: number; lineHeight: number } {
  const base = full(style)
  const m = metricsOf(base.fontFamily)
  const k = widthRatio(base, text)
  // Wrap widths are in the estimate's units (what the renderer wraps with).
  const room = (s: TextStyle): number =>
    Math.min(MAX_WRAP, Math.max(100, (maxWidth - 2 * edge(s)) / k))
  const sized = (cap: number): TextStyle => ({
    ...base,
    fontSize: Math.max(8, Math.min(400, Math.round(cap / m.cap))),
  })
  let pick: TextStyle | undefined
  for (let cap = role.cap[1]; cap >= role.cap[0]; cap -= 2) {
    const s = sized(cap)
    const w = room(s)
    if (wordsFit(text, s, w) && linesAt(text, s, w) <= role.maxLines) {
      pick = s
      break
    }
  }
  // Nothing fits the role: the smallest size, as many lines as it takes.
  pick ??= sized(role.cap[0])
  const w = room(pick)
  const n = linesAt(text, pick, w)
  // Line spacing from the cap height, not the font's em: tall-em families (Anton, Bebas)
  // otherwise leave a gap as tall as a line between lines. Only ever tightened; boxed text
  // keeps its own spacing so the boxes do not overlap.
  const upper = base.uppercase || text === text.toUpperCase()
  const lineHeight = base.backgroundColor
    ? base.lineHeight
    : Math.max(
        0.6,
        Math.min(base.lineHeight, Math.round(m.cap * (upper ? 1.45 : 1.85) * 100) / 100),
      )
  if (n <= 1) {
    const width = Math.ceil(measureText(shown(text, pick), fontSpec(pick)) + pick.fontSize * 0.1)
    return {
      fontSize: pick.fontSize,
      maxWidth: Math.round(Math.max(100, Math.min(w, width))),
      lines: 1,
      lineHeight,
    }
  }
  // Balanced lines: the narrowest box (to 4 px) that still wraps into n lines.
  let lo = Math.max(100, w * 0.4)
  let hi = w
  while (hi - lo > 4) {
    const mid = (lo + hi) / 2
    if (wordsFit(text, pick, mid) && linesAt(text, pick, mid) <= n) hi = mid
    else lo = mid
  }
  // A little slack so the line count survives rounding of the estimate.
  const width = Math.min(w, Math.ceil(hi + pick.fontSize * 0.15))
  return {
    fontSize: pick.fontSize,
    maxWidth: Math.round(Math.max(100, width)),
    lines: n,
    lineHeight,
  }
}

/* ------------------------------------------------------------------ subject on canvas */

/** Focus (with box) of a main-track clip's asset, from the analysis or an override. */
export const focusOfAsset = (
  asset: Asset | undefined,
  overrides: Readonly<Record<string, Focus>> = {},
): Focus | undefined => (asset ? (overrides[asset.id] ?? subjectFocus(asset.subject)) : undefined)

/**
 * The subject's box on the canvas at clip time `t`, as much of it as the clip shows; undefined
 * when the asset has no subject box, the clip is turned or its crop leaves the subject out.
 */
export function subjectRect(
  clip: MediaClip,
  asset: Asset | undefined,
  t: Us,
  focus?: Focus,
): Rect | undefined {
  const box = (focus ?? focusOfAsset(asset))?.box
  if (!box || !asset) return undefined
  const c = clip.crop
  const [u0, u1, v0, v1] = [c.left, 1 - c.right, c.top, 1 - c.bottom]
  const part = {
    x0: (Math.max(box.x, u0) - u0) / (u1 - u0),
    x1: (Math.min(box.x + box.w, u1) - u0) / (u1 - u0),
    y0: (Math.max(box.y, v0) - v0) / (v1 - v0),
    y1: (Math.min(box.y + box.h, v1) - v0) / (v1 - v0),
  }
  if (!(part.x1 > part.x0 && part.y1 > part.y0)) return undefined
  if (evaluate(clip.transform.rotation, t) % 360 !== 0) return undefined
  const sw = (asset.width ?? CANVAS_W) * (u1 - u0)
  const sh = (asset.height ?? CANVAS_H) * (v1 - v0)
  const fit =
    clip.fit === 'fill'
      ? { w: CANVAS_W, h: CANVAS_H }
      : clip.fit === 'contain'
        ? (() => {
            const k = Math.min(CANVAS_W / sw, CANVAS_H / sh)
            return { w: sw * k, h: sh * k }
          })()
        : coverSize(sw, sh)
  const s = evaluate(clip.transform.scale, t)
  const cx = evaluate(clip.transform.x, t)
  const cy = evaluate(clip.transform.y, t)
  const W = fit.w * s
  const H = fit.h * s
  const fx = (u: number): number => cx + (clip.transform.flipH ? 0.5 - u : u - 0.5) * W
  const fy = (v: number): number => cy + (clip.transform.flipV ? 0.5 - v : v - 0.5) * H
  const xs = [fx(part.x0), fx(part.x1)]
  const ys = [fy(part.y0), fy(part.y1)]
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
}

/**
 * The part of a subject text must never cover: the face (a face subject's box is head and
 * shoulders around it) or the middle of a salient object, around the focus point.
 */
export const coreFocus = (f: Focus): Focus | undefined => {
  const b = f.box
  if (!b) return undefined
  const hw = b.w * 0.28
  const hh = b.h * 0.24
  const x0 = Math.max(b.x, f.x - hw)
  const y0 = Math.max(b.y, f.y - hh)
  const x1 = Math.min(b.x + b.w, f.x + hw)
  const y1 = Math.min(b.y + b.h, f.y + hh)
  return { ...f, box: { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) } }
}

/**
 * Subject boxes on the canvas under [start, end): each main-track clip in the window,
 * sampled at the window's start, middle and end within the clip.
 */
export function subjectRects(
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  start: Us,
  end: Us,
  overrides: Readonly<Record<string, Focus>> = {},
): Rect[] {
  const out: Rect[] = []
  for (const e of mainTrackLayout(p)) {
    const a = Math.max(start, e.start)
    const b = Math.min(end, e.end)
    if (b <= a) continue
    const asset = assets[e.clip.assetId]
    const focus = focusOfAsset(asset, overrides)
    const core = focus ? coreFocus(focus) : undefined
    for (const t of [a, (a + b) / 2, b - 1]) {
      const r = subjectRect(e.clip, asset, t - e.start, focus)
      // A margin, mostly on top: saliency boxes (±1.6 σ of the mass) tend to clip a head.
      if (r) {
        const h = r.y1 - r.y0
        out.push({ x0: r.x0 - 24, x1: r.x1 + 24, y0: r.y0 - Math.max(50, h * 0.23), y1: r.y1 + 24 })
      }
      // The core counts twice more: text may cross a body, never a face.
      const c = core && subjectRect(e.clip, asset, t - e.start, core)
      if (c) out.push(c, c)
    }
  }
  return out
}

/** The subjects one sees in this time: also of the pictures that lie over the main track. */
export function subjectsShown(
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  start: Us,
  end: Us,
  overrides: Readonly<Record<string, Focus>> = {},
): Rect[] {
  const over = p.tracks.flatMap((t) =>
    t.kind === 'overlay' && !t.hidden
      ? t.clips.filter((c): c is MediaClip => c.type === 'image' || c.type === 'video')
      : [],
  )
  const out = over.flatMap((c) => {
    const [a, b] = [Math.max(start, c.start), Math.min(end, c.start + c.duration)]
    const focus = focusOfAsset(assets[c.assetId], overrides)
    const core = focus && coreFocus(focus)
    if (b - a < 100_000 || !core) return []
    const r = subjectRect(c, assets[c.assetId], (a + b) / 2 - c.start, core)
    return r ? [r, r, r] : []
  })
  return [...subjectRects(p, assets, start, end, overrides), ...out]
}

export const overlapArea = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))

/**
 * Vertical centre for a text block of `width`×`height` (centred on x = 540) inside the safe
 * zone: least overlap with the subject rects `avoid` (mean share of the block covered) and
 * the `blocked` bands (e.g. captions), then nearest to `prefer`. It touches one of `never` only
 * when there is no height without. Pure.
 */
export function chooseTextY(
  width: number,
  height: number,
  avoid: readonly Rect[],
  prefer: number,
  blocked: readonly Rect[] = [],
  x = CANVAS_W / 2,
  never: readonly Rect[] = [],
): number {
  const half = height / 2
  const lo = SAFE_ZONE.top + half
  const hi = SAFE_ZONE.bottom - half
  if (hi <= lo) return Math.round((SAFE_ZONE.top + SAFE_ZONE.bottom) / 2)
  const area = Math.max(1, width * height)
  const start = Math.min(hi, Math.max(lo, prefer))
  let best = start
  let bestCost = Infinity
  // The preferred height first (ties keep it), then every 8 px of the safe zone.
  const ys = [start]
  for (let y = lo; y <= hi; y += 8) ys.push(y)
  for (const y of ys) {
    const r = { x0: x - width / 2, x1: x + width / 2, y0: y - half, y1: y + half }
    const cover = avoid.length
      ? avoid.reduce((n, s) => n + overlapArea(r, s), 0) / avoid.length / area
      : 0
    const clash = blocked.reduce((n, s) => n + overlapArea(r, s), 0) / area
    const barred = never.some((s) => overlapArea(r, s) > 0) ? 1000 : 0
    const cost = barred + cover * 4 + clash * 10 + Math.abs(y - prefer) / CANVAS_H
    if (cost < bestCost - 1e-9) {
      best = y
      bestCost = cost
    }
  }
  return Math.round(best)
}

/** The text block's rect on the canvas (scale 1) for a centre (`x`, `y`). */
export const textRect = (text: string, style: Partial<TextStyle>, x: number, y: number): Rect => {
  const b = textBlock(text, style)
  const mid = x + b.shift
  return {
    x0: mid - b.width / 2,
    x1: mid + b.width / 2,
    y0: y - b.height / 2,
    y1: y + b.height / 2,
  }
}

/** Room between a text that moves aside and the ones already there (canvas px). */
export const GAP = 24

const values = (a: Animatable): number[] => [a.value, ...a.keyframes.map((k) => k.value)]

/** Everywhere a layer `b` big at scale 1 is on the canvas while it moves, scales and turns. */
export const sweep = (t: Transform, b: { w: number; h: number }): Rect => {
  const scale = Math.max(...values(t.scale))
  const turn = values(t.rotation).map((r) => (r * Math.PI) / 180)
  const across = (w: number, h: number): number =>
    (Math.max(...turn.map((r) => Math.abs(w * Math.cos(r)) + Math.abs(h * Math.sin(r)))) * scale) /
    2
  const halfW = across(b.w, b.h)
  const halfH = across(b.h, b.w)
  return {
    x0: Math.min(...values(t.x)) - halfW,
    x1: Math.max(...values(t.x)) + halfW,
    y0: Math.min(...values(t.y)) - halfH,
    y1: Math.max(...values(t.y)) + halfH,
  }
}

/** Everywhere the text is on the canvas while it is shown. */
export const areaOf = (c: TextClip): Rect => {
  const b = textBlock(c.text, c.style)
  const at = sweep(c.transform, { w: b.width, h: b.height })
  return b.shift ? { ...at, x0: at.x0 + b.shift, x1: at.x1 + b.shift } : at
}

/** The height nearest to where the text is that keeps it clear of `taken`. */
export const freeHeight = (c: TextClip, taken: readonly Rect[]): number | undefined => {
  const at = areaOf(c)
  const y = c.transform.y.value
  const clear = (to: number): boolean => {
    const box = { ...at, y0: at.y0 + to - y - GAP, y1: at.y1 + to - y + GAP }
    return taken.every((r) => overlapArea(box, r) === 0)
  }
  if (clear(y)) return y
  const half = (at.y1 - at.y0) / 2
  const spots: number[] = []
  for (let to = SAFE_ZONE.top + half; to <= SAFE_ZONE.bottom - half; to += 8)
    spots.push(Math.round(to))
  return spots.toSorted((a, b) => Math.abs(a - y) - Math.abs(b - y)).find(clear)
}
