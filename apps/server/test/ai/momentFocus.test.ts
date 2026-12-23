import { expect, it, vi } from 'vitest'
import { buildSegments } from '../../src/ai/llm/segments.ts'
import { computeHighlights } from '../../src/ai/llm/highlights.ts'
import { focusOf, locateSubjects, type Locator } from '../../src/ai/llm/momentFocus.ts'

const det = (label: number, x: number, w: number, h = 0.5, score = 0.9) => ({
  label,
  score,
  x: x * 640,
  y: 0.3 * 360,
  w: w * 640,
  h: h * 360,
})
const PERSON = 0
const CAR = 2
const CHAIR = 56

it('frames the person before the car beside them, and ignores furniture and specks', () => {
  const f = focusOf([det(CHAIR, 0, 0.6), det(CAR, 0.1, 0.2), det(PERSON, 0.7, 0.18)], 640, 360)
  expect(f?.x).toBeCloseTo(0.79, 2)
  expect(focusOf([det(PERSON, 0.4, 0.01, 0.05)], 640, 360)).toBeUndefined()
  expect(focusOf([det(CHAIR, 0.2, 0.5)], 640, 360)).toBeUndefined()
})

it('takes two people in when one upright crop holds both, else the larger one', () => {
  const near = focusOf([det(PERSON, 0.5, 0.12), det(PERSON, 0.65, 0.11)], 640, 360)
  expect(near?.box).toMatchObject({ x: 0.5, w: 0.26 })
  const far = focusOf([det(PERSON, 0.1, 0.12), det(PERSON, 0.8, 0.11)], 640, 360)
  expect(far?.box).toMatchObject({ x: 0.1, w: 0.12 })
})

it('looks at a moment once however many versions use it, and stops at the budget', async () => {
  const focus = { x: 0.7, y: 0.5, box: { x: 0.6, y: 0.3, w: 0.2, h: 0.4 } }
  const locate = vi.fn<Locator>(async () => focus)
  const moments = [0, 0, 3e6].map((start) => ({ assetId: 'a', start, end: start + 2e6 }))
  await locateSubjects(moments, locate)
  expect(locate).toHaveBeenCalledTimes(2)
  expect(moments.every((m) => 'focus' in m)).toBe(true)

  const slow = vi.fn<Locator>(
    (_id, _at, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('stopped')))
      }),
  )
  const many = Array.from({ length: 9 }, (_, i) => ({ assetId: 'a', start: i, end: i + 2e6 }))
  await locateSubjects(many, slow, undefined, 30)
  expect(slow).toHaveBeenCalledTimes(4)
  expect(many.some((m) => 'focus' in m)).toBe(false)
})

const visual = (soft: (t: number) => boolean) =>
  Array.from({ length: 30 }, (_, i) => ({
    t: i * 5e5,
    brightness: 0.45,
    contrast: 0.2,
    sharpness: soft(i * 5e5) ? 0.03 : 0.06,
    // A sweeping or focusing camera changes every pixel.
    motion: soft(i * 5e5) ? 0.2 : 0.08,
  }))

it('marks a window well below its own recording’s sharpness as weak', () => {
  const source = { assetId: 'a', kind: 'video' as const, start: 0, end: 15e6 }
  const segs = buildSegments([{ ...source, visual: visual((t) => t < 3e6) }])
  expect(segs[0]!.score).toBeLessThan(0.35)
  expect(Math.min(...segs.slice(1).map((s) => s.score))).toBeGreaterThan(0.5)
  // Footage that is soft throughout (fog, an old camera) is not punished for it.
  const even = buildSegments([{ ...source, visual: visual(() => true) }])
  expect(Math.min(...even.map((s) => s.score))).toBeGreaterThan(0.5)
})

it('offers the best part of every recording, preferring one with somebody in shot', async () => {
  const locate: Locator = async (_id, at) =>
    at >= 6e6 && at < 9e6 ? { x: 0.8, y: 0.5, box: { x: 0.7, y: 0.3, w: 0.2, h: 0.4 } } : undefined
  const r = await computeHighlights({
    sources: [{ assetId: 'a', kind: 'video', start: 0, end: 9e6, visual: visual(() => false) }],
    target: 5e6,
    locate,
  })
  expect(r.best).toEqual([{ assetId: 'a', start: 6e6, end: 9e6, focus: expect.anything() }])
  // The cut itself uses the part with somebody in it, once.
  for (const v of r.variants) {
    expect(v.moments.some((m) => m.focus)).toBe(true)
    expect(new Set(v.moments.map((m) => m.start)).size).toBe(v.moments.length)
  }
})
