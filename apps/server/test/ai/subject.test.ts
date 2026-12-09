/**
 * Photo subject analysis (ai/subject.ts): the saliency map finds what stands out (colour,
 * detail, skin) rather than the geometric centre, faces win when there are any, and the
 * learned map blends in when the model is installed.
 */
import { describe, expect, it } from 'vitest'
import {
  blendModelMap,
  saliencyMap,
  subjectFromFaces,
  subjectFromSaliency,
  subjectOfFrame,
} from '../../src/ai/subject.ts'

/** A w×h float RGB image filled by `px(x, y)`. */
const image = (w: number, h: number, px: (x: number, y: number) => [number, number, number]) => {
  const rgb = new Float32Array(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.set(px(x, y), (y * w + x) * 3)
  return rgb
}

/** Same as an 8-bit packed frame. */
const frame = (w: number, h: number, px: (x: number, y: number) => [number, number, number]) => ({
  index: 0,
  width: w,
  height: h,
  data: Uint8Array.from(image(w, h, px)),
})

/** A textured red object at (cx, cy) radius r on a smooth grey-blue gradient. */
const scene =
  (w: number, h: number, cx: number, cy: number, r: number) =>
  (x: number, y: number): [number, number, number] => {
    const d = Math.hypot(x - cx, y - cy)
    if (d < r) {
      const t = (x * 7 + y * 3) % 5 < 2 ? 40 : 0
      return [200 + t / 2, 50 + t, 40]
    }
    const g = 110 + (y / h) * 30
    return [g, g + 5, g + 20]
  }

describe('subject analysis', () => {
  it('finds an off-centre object, not the centre of the frame', () => {
    const w = 128
    const h = 96
    const rgb = image(w, h, scene(w, h, 100, 30, 12))
    const s = subjectFromSaliency(saliencyMap(rgb, w, h), w, h)
    expect(s.source).toBe('saliency')
    expect(s.fx).toBeGreaterThan(0.65)
    expect(s.fy).toBeLessThan(0.5)
    // The box holds the object and is not the whole frame.
    expect(s.x).toBeLessThan(100 / w)
    expect(s.x + s.w).toBeGreaterThan(100 / w)
    expect(s.w * s.h).toBeLessThan(0.5)
    expect(s.confidence).toBeGreaterThan(0.25)
  })

  it('a flat photo has a low-confidence subject near the centre', () => {
    const w = 64
    const h = 64
    const rgb = image(w, h, () => [120, 120, 120])
    const s = subjectFromSaliency(saliencyMap(rgb, w, h), w, h)
    expect(s.confidence).toBeLessThan(0.25)
    expect(Math.abs(s.fx - 0.5)).toBeLessThan(0.2)
  })

  it('frames faces: the largest ones, head and shoulders, focus on the face', () => {
    const s = subjectFromFaces(
      [
        { x: 600, y: 100, w: 120, h: 150, score: 0.95 },
        { x: 100, y: 400, w: 20, h: 25, score: 0.9 }, // a face in the crowd: ignored
        { x: 300, y: 100, w: 100, h: 120, score: 0.5 }, // weak: ignored
      ],
      1000,
      800,
    )!
    expect(s).toMatchObject({ source: 'face', faces: 1 })
    expect(s.fx).toBeCloseTo(0.66, 2)
    expect(s.fy).toBeCloseTo(0.219, 2)
    expect(s.y + s.h).toBeGreaterThan(s.fy + 0.2)
    expect(subjectFromFaces([], 100, 100)).toBeUndefined()
  })

  it('faces win over saliency; the learned map blends in when given', async () => {
    const f = frame(160, 120, scene(160, 120, 30, 90, 14))
    const faces = {
      detect: async () => [{ x: 100, y: 20, w: 30, h: 36, score: 0.9 }],
    } as unknown as Parameters<typeof subjectOfFrame>[1]
    expect((await subjectOfFrame(f, faces)).source).toBe('face')
    const plain = await subjectOfFrame(f)
    expect(plain.fx).toBeLessThan(0.4)
    // A model that sees the subject top-right pulls the result there.
    const S = 320
    const learned = new Float32Array(S * S)
    for (let y = 0; y < S * 0.3; y++)
      for (let x = Math.floor(S * 0.7); x < S; x++) learned[y * S + x] = 1
    const blended = await subjectOfFrame(f, undefined, async () => learned)
    expect(blended.fx).toBeGreaterThan(0.6)
    expect(blended.fy).toBeLessThan(0.4)
    // A model that fails changes nothing.
    const failing = await subjectOfFrame(f, undefined, async () => {
      throw new Error('no model')
    })
    expect(failing).toEqual(plain)
  })

  it('blendModelMap stretches the square map over the frame', () => {
    const map = new Float32Array(4 * 2)
    const model = Float32Array.from([0, 1, 0, 1])
    blendModelMap(map, 4, 2, model, 2, 1)
    expect([...map]).toEqual([0, 0, 1, 1, 0, 0, 1, 1])
  })
})
