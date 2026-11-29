/**
 * Design-system guard (see the header of src/styles.css): keeps the "AI-generated" look from
 * creeping back, and checks the token pairs the UI relies on still pass WCAG AA.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src')
const CSS = readFileSync(path.join(SRC, 'styles.css'), 'utf8')

/** UI source files (the GPU preview engine is content rendering, not chrome). */
const uiFiles = (dir = SRC): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'preview' ? [] : uiFiles(p)
    return /\.tsx?$/.test(e.name) ? [p] : []
  })

const offenders = (re: RegExp, allow: (file: string) => boolean = () => false): string[] =>
  uiFiles().flatMap((f) => {
    if (allow(f)) return []
    return readFileSync(f, 'utf8')
      .split('\n')
      .flatMap((line, i) => (re.test(line) ? [`${path.relative(SRC, f)}:${i + 1}`] : []))
  })

/** Files whose gradients are content, not chrome: colour pickers and template posters. */
const CONTENT_GRADIENTS = [
  'components/ColorPicker.tsx',
  'editor/panels/ui.tsx', // the "Custom colour" rainbow swatch
  'screens/home/templateLook.ts', // template posters render the template's own look
  'editor/viewer/overlay/TransformOverlay.tsx', // rule-of-thirds lines in crop mode
  'components/Skeleton.tsx', // loading shimmer
].map((p) => path.join(SRC, p))

describe('design guard', () => {
  it('uses no sparkle or wand-with-sparkles icons', () => {
    expect(offenders(/\b(Sparkles?|WandSparkles|Wand2)\b/)).toEqual([])
  })

  it('names no feature "Magic" in visible copy', () => {
    // Visible strings only: JSX text, labels and titles (identifiers like startMagic are fine).
    expect(
      offenders(
        /(>[^<{]*\bMagic\b|(label|title|placeholder|aria-label)[=:]\s*['"`][^'"`]*\bMagic\b)/,
      ),
    ).toEqual([])
  })

  it('puts no gradients on chrome', () => {
    expect(
      offenders(/(bg-gradient-|linear-gradient|radial-gradient)/, (f) =>
        CONTENT_GRADIENTS.includes(f),
      ),
    ).toEqual([])
  })

  it('uses none of the retired v1 utilities or the violet accent', () => {
    expect(
      offenders(
        /\b(bg-magic(-soft)?|panels-cta|panels-magic|shell-magic|shell-gradient|shell-primary|rf-shimmer|animate-rf-\w+|violet)\b/,
      ),
    ).toEqual([])
  })

  it('has no emoji in UI copy', () => {
    expect(offenders(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{266A}\u{266B}]/u)).toEqual([])
  })

  it('runs no infinite animation in the stylesheet except the loading skeleton', () => {
    const infinite = CSS.split('\n').filter(
      (l) => /\binfinite\b/.test(l) && !l.trim().startsWith('*'),
    )
    expect(infinite).toEqual(['  --animate-shimmer: shimmer 1.4s linear infinite;'])
  })

  it('keeps gradients out of the stylesheet', () => {
    expect(CSS).not.toMatch(/linear-gradient|radial-gradient|conic-gradient/)
  })

  it('loads Inter from the app itself (works offline)', () => {
    expect(CSS).toMatch(/@font-face\s*{[^}]*'Inter Variable'[^}]*\/fonts\/inter-latin-wght/)
  })
})

/* ------------------------------------------------------------------ contrast */

const theme = (name: 'dark' | 'light'): Record<string, string> => {
  const block =
    name === 'dark'
      ? /:root,\s*\[data-theme='dark'\]\s*{([^}]*)}/.exec(CSS)?.[1]
      : /\[data-theme='light'\]\s*{([^}]*)}/.exec(CSS)?.[1]
  const out: Record<string, string> = {}
  for (const m of (block ?? '').matchAll(/--rf-([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi))
    out[m[1]!] = m[2]!
  return out
}

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/** [foreground, background, minimum ratio]: 4.5 text, 3 large text / UI parts. */
const PAIRS: ReadonlyArray<readonly [string, string, number]> = [
  ['fg', 'canvas', 4.5],
  ['fg', 'surface', 4.5],
  ['fg', 'surface-2', 4.5],
  ['fg', 'surface-3', 4.5],
  ['muted', 'canvas', 4.5],
  ['muted', 'surface', 4.5],
  ['muted', 'surface-2', 4.5],
  ['muted', 'surface-3', 4.5],
  ['accent-fg', 'accent', 4.5],
  ['accent-fg', 'accent-hover', 4.5],
  ['accent-text', 'surface', 4.5],
  ['accent-text', 'canvas', 4.5],
  ['accent-line', 'surface', 3],
  ['accent-line', 'surface-2', 3],
  ['success', 'surface', 4.5],
  ['warning', 'surface', 4.5],
  ['danger', 'surface', 4.5],
  ['info', 'surface', 4.5],
  ['subtle', 'surface', 3],
]

describe.each(['dark', 'light'] as const)('%s theme contrast (WCAG AA)', (name) => {
  const t = theme(name)
  it.each(PAIRS)('%s on %s ≥ %d', (fg, bg, min) => {
    expect(t[fg], `--rf-${fg}`).toBeTruthy()
    expect(t[bg], `--rf-${bg}`).toBeTruthy()
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(min)
  })
  it('white on the danger fill', () => {
    expect(contrast('#ffffff', t['danger-fill']!)).toBeGreaterThanOrEqual(4.5)
  })
})
