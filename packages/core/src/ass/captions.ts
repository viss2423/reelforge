/**
 * Captions → ASS events.
 *
 * Words are grouped into pages (see groupCaptionPages). Every page is split into contiguous
 * word intervals — word k is "active" from its start until the next word starts — and each
 * interval becomes one event per line and pass, so highlighting never flickers and the
 * centisecond grid guarantees adjacent events neither gap nor overlap. Words that are not
 * yet spoken in cumulative modes are rendered fully transparent rather than omitted, which
 * keeps the line layout perfectly stable while words appear.
 *
 * Modes:
 * - `karaoke`      full page visible; the active word takes activeColor and activeScale.
 * - `word-by-word` words appear as they are spoken; the active word is highlighted.
 * - `line`         the page appears as a whole, no per-word highlight.
 * - `pop`          words appear as spoken and the active word pops in (overshoot scale).
 * - `bounce`       full page visible; the active word bounces (damped scale oscillation).
 * - `typewriter`   characters of each word are revealed across the word's duration.
 *
 * Keywords (word.emphasis with emphasizeKeywords) use keywordColor when not active. An
 * optional box behind the active word (activeBackgroundColor) and the base background box
 * share the `box` pass; with rounded corners they are drawings (plate.ts). Emojis are appended
 * after their word (libass renders monochrome).
 */
import type { Captions, CaptionStyle, Us, Word } from '../schema.ts'
import { alphaTags, bandClip, scaledPassTags, type EventSink } from './events.ts'
import { assColor, escapeAssText, num, parseHex, toCs } from './format.ts'
import {
  captionWordText,
  fontSpec,
  groupCaptionPages,
  measureText,
  type CaptionPage,
} from './layout.ts'
import { exactWidth, PLATE_SCALE, platePath, type PlateLine } from './plate.ts'
import {
  PASS_LAYER,
  hasBox,
  hasHardShadow,
  hasSoftShadow,
  passAlphas,
  type Pass,
  type PassAlphas,
  type StyleRegistry,
} from './styles.ts'

const CANVAS_CENTER_X = 540

/** Scale keyframes (ms, multiplier of activeScale) of the active-word animations. */
const POP_STEPS: ReadonlyArray<readonly [number, number]> = [
  [0, 0.55],
  [90, 1.18],
  [160, 1],
]
const BOUNCE_STEPS: ReadonlyArray<readonly [number, number]> = [
  [0, 0.78],
  [80, 1.2],
  [160, 0.92],
  [240, 1.04],
  [300, 1],
]

/** Tags scaling an element through `steps`, as multiples of `target` percent. */
function scaleSteps(steps: ReadonlyArray<readonly [number, number]>, target: number): string {
  const at = (k: number): string => num(target * steps[k]![1])
  let tags = `\\fscx${at(0)}\\fscy${at(0)}`
  for (let k = 1; k < steps.length; k++)
    tags += `\\t(${steps[k - 1]![0]},${steps[k]![0]},\\fscx${at(k)}\\fscy${at(k)})`
  return tags
}

const HIDDEN: PassAlphas = { fill: 0, outline: 0, shadow: 0 }

const hasActiveBox = (style: CaptionStyle): boolean =>
  style.activeBackgroundColor !== undefined && parseHex(style.activeBackgroundColor).a > 0

interface WordState {
  visible: boolean
  active: boolean
}

/** One event interval of a page: `active` is the flattened word index (−1 = none). */
interface Interval {
  start: Us
  end: Us
  active: number
}

function intervals(
  page: CaptionPage,
  words: readonly Word[],
  mode: CaptionStyle['mode'],
): Interval[] {
  if (mode === 'line') return [{ start: page.start, end: page.end, active: -1 }]
  const flat = page.lines.flat()
  const out: Interval[] = []
  let cursor = page.start
  flat.forEach((wi, k) => {
    const start = k === 0 ? page.start : Math.max(cursor, words[wi]!.start)
    const nextWord = flat[k + 1]
    const end = nextWord === undefined ? page.end : Math.max(start, words[nextWord]!.start)
    out.push({ start, end: Math.min(end, page.end), active: k })
    cursor = start
  })
  return out
}

function stateOf(mode: CaptionStyle['mode'], j: number, active: number): WordState {
  const cumulative = mode === 'word-by-word' || mode === 'pop' || mode === 'typewriter'
  return {
    visible: !cumulative || j <= active,
    active: j === active && mode !== 'typewriter' && mode !== 'line',
  }
}

/** Builds the inline-tag text of one caption line for one pass. */
class LineWriter {
  private out = ''
  private color: string
  private alpha: string
  private scale = '100'
  /** Box colour of the previous word in the box pass (undefined = no box). */
  private prevBox: string | undefined

  private readonly style: CaptionStyle
  private readonly pass: Pass

  constructor(style: CaptionStyle, pass: Pass) {
    this.style = style
    this.pass = pass
    this.color = pass === 'box' ? '' : style.base.color
    this.alpha = alphaTags(passAlphas(style.base, pass), 1)
  }

  private tag(t: string): void {
    if (t !== '') this.out += `{${t}}`
  }

  /** Append one word (preceded by a space unless first) in the given state. */
  word(
    w: Word,
    text: string,
    st: WordState,
    first: boolean,
    startMs: number,
    reveal?: { endMs: number },
  ): void {
    const { style, pass } = this
    const box = !st.visible
      ? undefined
      : st.active && style.activeBackgroundColor !== undefined
        ? style.activeBackgroundColor
        : style.base.backgroundColor
    if (!first) {
      // In the box pass a space is boxed only between two words sharing the same box, so
      // an active-word box hugs its word instead of swallowing the following space.
      if (pass === 'box' && (box === undefined || box !== this.prevBox)) {
        const hidden = alphaTags(HIDDEN, 1)
        if (hidden !== this.alpha) this.tag(hidden)
        this.alpha = hidden
      }
      this.out += ' '
    }
    this.prevBox = box
    let tags = ''
    let alphas: PassAlphas = HIDDEN
    if (st.visible) {
      if (pass === 'box') {
        if (box !== undefined) {
          if (assColor(box) !== this.color) {
            tags += `\\3c${assColor(box)}`
            this.color = assColor(box)
          }
          alphas = { fill: 0, outline: parseHex(box).a, shadow: 0 }
        }
      } else if (pass === 'main' || !(st.active && hasActiveBox(style))) {
        // A word on its own box casts no soft shadow: it would only smudge the box.
        alphas = passAlphas(style.base, pass)
        if (pass === 'main') {
          const color = st.active
            ? style.activeColor
            : w.emphasis && style.emphasizeKeywords
              ? style.keywordColor
              : style.base.color
          if (color !== this.color) {
            tags += `\\1c${assColor(color)}`
            this.color = color
          }
          alphas = { ...alphas, fill: parseHex(color).a }
        }
      }
    }
    const alpha = alphaTags(alphas, 1)
    const target = st.active ? this.style.activeScale * 100 : 100
    const steps =
      st.active && style.mode === 'pop'
        ? POP_STEPS
        : st.active && style.mode === 'bounce'
          ? BOUNCE_STEPS
          : undefined
    if (steps) {
      tags += scaleSteps(steps, target)
      this.scale = ''
    } else if (num(target) !== this.scale) {
      tags += `\\fscx${num(target)}\\fscy${num(target)}`
      this.scale = num(target)
    }

    if (reveal && st.visible) {
      // Typewriter: hide every character, then reveal each at its share of the word.
      const chars = Array.from(text)
      const hidden = alphaTags(HIDDEN, 1)
      this.tag(tags)
      chars.forEach((ch, m) => {
        const ms = Math.round(startMs + ((reveal.endMs - startMs) * m) / chars.length)
        this.tag(ms <= 0 ? alpha : `${hidden}\\t(${ms - 1},${ms},${alpha})`)
        this.out += escapeAssText(ch)
      })
      this.alpha = ''
      return
    }
    if (alpha !== this.alpha) {
      tags += alpha
      this.alpha = alpha
    }
    this.tag(tags)
    this.out += escapeAssText(text)
  }

  text(): string {
    return this.out
  }
}

interface PlateBoxes {
  style: CaptionStyle
  /** Width of a space, and of each caption word (undefined = unknown), at scale 1. */
  space: number
  widths: readonly (number | undefined)[]
  lineHeight: number
  /** Which boxes the style has: around the visible words, around the active one. */
  base: boolean
  active: boolean
}

/** Rounded boxes of one interval of a page whose word widths are all known. */
function plates(
  o: PlateBoxes,
  page: CaptionPage,
  active: number,
  anchorX: number,
): Array<{ color: string; text: string }> {
  const { style, space } = o
  const { base } = style
  const pad = base.backgroundPadding
  const rows: PlateLine[] = []
  let word: PlateLine | undefined
  let k = 0
  page.lines.forEach((line, li) => {
    const cy = style.y + (li - (page.lines.length - 1) / 2) * o.lineHeight
    const cells = line.map((wi, n) => {
      const st = stateOf(style.mode, k++, active)
      const scale = st.active ? style.activeScale : 1
      const gap = n === line.length - 1 ? 0 : space * scale
      return { st, scale, gap, w: o.widths[wi]! * scale }
    })
    const total = cells.reduce((sum, c) => sum + c.w + c.gap, 0)
    let x = anchorX - (base.align === 'left' ? 0 : base.align === 'right' ? total : total / 2)
    let row: PlateLine | undefined
    for (const c of cells) {
      if (c.st.visible) {
        const x1 = x + c.w - base.letterSpacing * c.scale + pad
        row ??= {
          x0: x - pad,
          x1,
          y0: cy - base.fontSize / 2 - pad,
          y1: cy + base.fontSize / 2 + pad,
        }
        row.x1 = x1
        if (c.st.active) {
          const h = (base.fontSize * c.scale) / 2 + pad
          word = { x0: x - pad, x1, y0: cy - h, y1: cy + h }
        }
      }
      x += c.w + c.gap
    }
    if (row) rows.push(row)
  })
  const draw = (lines: PlateLine[], tags = ''): string => {
    const p = platePath(lines, base.backgroundRadius)
    return `{\\q2\\pos(${num(p.cx)},${num(p.cy)})${tags}\\p${PLATE_SCALE}}${p.path}`
  }
  const out: Array<{ color: string; text: string }> = []
  if (o.base && rows.length > 0) out.push({ color: base.backgroundColor!, text: draw(rows) })
  if (o.active && word) {
    const steps =
      style.mode === 'pop' ? POP_STEPS : style.mode === 'bounce' ? BOUNCE_STEPS : undefined
    const tags = steps ? scaleSteps(steps, 100) : ''
    out.push({ color: style.activeBackgroundColor!, text: draw([word], tags) })
  }
  return out
}

/** Emit all caption events on `layerBase`..`layerBase+2`. */
export function emitCaptions(
  captions: Captions,
  layerBase: number,
  styles: StyleRegistry,
  sink: EventSink,
): void {
  if (!captions.enabled || captions.words.length === 0) return
  const style = captions.style
  const base = style.base
  const words = captions.words
  const pages = groupCaptionPages(words, style)
  if (pages.length === 0) return

  const activeBox = hasActiveBox(style)
  const passes: Pass[] = []
  const boxed = hasBox(base) || activeBox
  if (hasSoftShadow(base)) passes.push('shadow')
  passes.push('main')
  const hardShadow = hasHardShadow(base)
  const font = fontSpec(base)
  const lineHeight = base.fontSize * base.lineHeight
  const texts = words.map((w) => captionWordText(w, base.uppercase))
  const space = exactWidth(' ', base) ?? 0
  const pageBoxes: PlateBoxes = {
    style,
    space,
    widths: texts.map((t) =>
      boxed && base.backgroundRadius > 0 ? exactWidth(t, base) : undefined,
    ),
    lineHeight,
    base: hasBox(base),
    active: activeBox,
  }

  for (const page of pages) {
    const flat = page.lines.flat()
    const indexInPage = new Map(flat.map((wi, k) => [wi, k]))
    const widths = page.lines.map((line) =>
      measureText(line.map((wi) => texts[wi]!).join(' '), font),
    )
    const blockWidth = Math.min(base.maxWidth, Math.max(...widths))
    const hx = base.align === 'left' ? -blockWidth / 2 : base.align === 'right' ? blockWidth / 2 : 0

    const rounded = boxed && flat.every((wi) => pageBoxes.widths[wi] !== undefined)
    const pagePasses: Pass[] = boxed && !rounded ? ['box', ...passes] : passes

    for (const iv of intervals(page, words, style.mode)) {
      const start = toCs(iv.start)
      const end = toCs(iv.end)
      if (end <= start) continue
      const startMs = start * 10
      if (rounded) {
        for (const box of plates(pageBoxes, page, iv.active, CANVAS_CENTER_X + hx)) {
          sink.push({
            layer: layerBase + PASS_LAYER.box,
            start,
            end,
            style: styles.plate(base, box.color),
            text: box.text,
          })
        }
      }
      for (const pass of pagePasses) {
        const ox = pass === 'shadow' ? base.shadowX : 0
        const oy = pass === 'shadow' ? base.shadowY : 0
        const styleName = styles.get(base, pass)
        page.lines.forEach((line, li) => {
          const x = CANVAS_CENTER_X + hx + ox
          const y = style.y + (li - (page.lines.length - 1) / 2) * lineHeight + oy
          const writer = new LineWriter(style, pass)
          line.forEach((wi, n) => {
            const j = indexInPage.get(wi)!
            const st = stateOf(style.mode, j, iv.active)
            const w = words[wi]!
            const reveal =
              style.mode === 'typewriter' && j === iv.active
                ? { endMs: Math.round(w.end / 1000) - startMs }
                : undefined
            writer.word(w, texts[wi]!, st, n === 0, Math.round(w.start / 1000) - startMs, reveal)
          })
          let head = `\\q2\\pos(${num(x)},${num(y)})${scaledPassTags(base, pass, 1, hardShadow)}`
          if (pass === 'box' && page.lines.length > 1) {
            head += bandClip(y, lineHeight, li, page.lines.length)
          }
          sink.push({
            layer: layerBase + PASS_LAYER[pass],
            start,
            end,
            style: styleName,
            text: `{${head}}${writer.text()}`,
          })
        })
      }
    }
  }
}
