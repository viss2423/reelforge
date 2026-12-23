import { describe, expect, it } from 'vitest'
import { exactWidth, platePath } from '../src/ass/plate.ts'
import { buildAss, Captions, createProject, insertTextClip, TextStyle } from '../src/index.ts'

const style = (s: Partial<TextStyle> = {}) =>
  TextStyle.parse({ fontFamily: 'Inter', backgroundColor: '#111111', backgroundRadius: 20, ...s })

const project = () => createProject({ id: 'p', name: 'p', now: '2026-01-01T00:00:00.000Z' })
const boxed = (text: string, s: Partial<TextStyle> = {}) => {
  const p = project()
  const trackId = p.tracks.find((t) => t.kind === 'text')!.id
  insertTextClip(p, { trackId, text, at: 0, duration: 1_000_000, style: style(s) })
  return buildAss(p, { resolveAnimation: () => undefined })
}
const DRAWING = /\\p4\}m /g

describe('exactWidth', () => {
  it('scales with the size and adds the letter spacing of every character', () => {
    const w = exactWidth('Hello', style({ fontSize: 50 }))!
    expect(w).toBeGreaterThan(50)
    expect(exactWidth('Hello', style({ fontSize: 100 }))).toBeCloseTo(w * 2, 6)
    expect(exactWidth('Hello', style({ fontSize: 50, letterSpacing: 3 }))).toBeCloseTo(w + 15, 6)
  })

  it('treats every weight but regular as bold, as libass does', () => {
    const at = (fontWeight: number) => exactWidth('Hello', style({ fontWeight }))
    expect(at(600)).toBe(at(800))
    expect(at(400)).not.toBe(at(700))
  })

  it('knows nothing about other fonts or emoji', () => {
    expect(exactWidth('Hello', style({ fontFamily: 'Somewhere Sans' }))).toBeUndefined()
    expect(exactWidth('Hi \u{1F600}', style())).toBeUndefined()
  })
})

describe('platePath', () => {
  it('draws one rounded rectangle, centred on the lines', () => {
    const p = platePath([{ x0: -50, x1: 50, y0: -20, y1: 20 }], 10)
    expect([p.cx, p.cy]).toEqual([0, 0])
    expect(p.path.match(/ b /g)).toHaveLength(4)
    expect(p.path.match(/m /g)).toHaveLength(1)
  })

  it('joins touching lines into one shape and keeps separate ones apart', () => {
    const line = (y: number, x: number) => ({ x0: -x, x1: x, y0: y, y1: y + 40 })
    expect(platePath([line(0, 200), line(30, 100)], 10).path.match(/m /g)).toHaveLength(1)
    // Nearly equal edges line up: a plain rectangle, without a nick.
    expect(platePath([line(0, 200), line(30, 195)], 10).path.match(/ b /g)).toHaveLength(4)
    expect(platePath([line(0, 200), line(60, 100)], 10).path.match(/m /g)).toHaveLength(2)
  })
})

describe('rounded boxes', () => {
  it('draws one box behind all lines of a text', () => {
    expect(boxed('one\ntwo').match(DRAWING)).toHaveLength(1)
  })

  it('keeps the square box at radius 0 and where the width is unknown', () => {
    expect(boxed('one', { backgroundRadius: 0 })).not.toMatch(DRAWING)
    expect(boxed('one', { fontFamily: 'Somewhere Sans' })).not.toMatch(DRAWING)
    expect(boxed('one \u{1F600}')).not.toMatch(DRAWING)
  })

  it('draws the box behind the active caption word, once per word', () => {
    const p = project()
    p.captions = Captions.parse({
      enabled: true,
      words: ['good', 'day'].map((text, i) => ({
        id: `w${i}`,
        text,
        start: i * 500_000,
        end: (i + 1) * 500_000,
      })),
      style: {
        base: { ...style(), backgroundColor: undefined },
        mode: 'karaoke',
        activeBackgroundColor: '#FFFFFF',
      },
    })
    expect(buildAss(p, { resolveAnimation: () => undefined }).match(DRAWING)).toHaveLength(2)
    // Its soft shadow would smudge the box: only the other word casts one.
    p.captions.style.base = { ...p.captions.style.base, shadowBlur: 12, shadowColor: '#000000B3' }
    const shadows = buildAss(p, { resolveAnimation: () => undefined })
      .split('\n')
      .filter((l) => l.startsWith('Dialogue') && l.includes('\\blur'))
    expect(shadows).toHaveLength(2)
    expect(shadows[0]).toMatch(/\\3a&HFF&\\4a&HFF&\}good/i)
    expect(shadows[1]).not.toMatch(/\\3a&HFF&\\4a&HFF&\}good/i)
  })
})
