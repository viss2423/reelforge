import { expect, describe, it } from 'vitest'
import { likeness, PictureRead, READ_VERSION, type Asset } from '@reelforge/core'
import {
  compare,
  facingHead,
  headAt,
  interpret,
  maybeHead,
  measure,
  printOf,
  readPicture,
} from '../../src/ai/pictureRead.ts'
import { PICTURE_DIM, PICTURE_VECTORS } from '../../src/ai/pictureVectors.ts'
import { ALL_PROMPTS } from '../../src/ai/pictureWords.ts'
import { subjectFromFaces } from '../../src/ai/subject.ts'
import { backfillSubjects, looksCloser } from '../../src/media/jobs.ts'

type Rgb = readonly [number, number, number]
const frame = (at: (x: number, y: number) => Rgb, width = 96, height = 64) => {
  const data = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(at(x, y), (y * width + x) * 3)
  return { width, height, data }
}
const beach = frame((_x, y) => (y < 24 ? [40, 90, 160] : [240, 200, 140]))

/** A picture that looks exactly like one of the descriptions. */
const like = (prompt: string): Float32Array => {
  const raw = new Int8Array(Buffer.from(PICTURE_VECTORS, 'base64'))
  const k = ALL_PROMPTS.indexOf(prompt)
  expect(k).toBeGreaterThanOrEqual(0)
  const v = Float32Array.from(raw.subarray(k * PICTURE_DIM, (k + 1) * PICTURE_DIM))
  const norm = Math.hypot(...v)
  return v.map((x) => x / norm)
}
const seen = (prompt: string) => interpret(compare(like(prompt)), measure(beach))

describe('light and colour of a picture', () => {
  it('finds the main colours and the horizon', () => {
    const m = measure(beach)
    expect(m.palette[0]).toEqual({ hex: '#f0c88c', share: 0.625 })
    expect(m.palette[1]).toEqual({ hex: '#285aa0', share: 0.375 })
    expect(m.horizon).toBeCloseTo(24 / 64, 1)
    expect(m.lines).toBe('level')
  })

  it('tells warm from cold, dark from bright, plain from colourful', () => {
    const plain = (c: Rgb) => measure(frame(() => c))
    expect(plain([220, 150, 80]).warmth).toBeGreaterThan(0.5)
    expect(plain([60, 90, 200]).warmth).toBeLessThan(-0.5)
    expect(plain([20, 20, 20]).brightness).toBeLessThan(0.1)
    expect(plain([128, 128, 128])).toMatchObject({ colour: 0, contrast: 0, warmth: 0 })
    expect(plain([128, 128, 128]).lines).toBeUndefined()
  })
})

describe('what a picture shows', () => {
  it('has a vector for every description', () => {
    expect(Buffer.from(PICTURE_VECTORS, 'base64').length).toBe(ALL_PROMPTS.length * PICTURE_DIM)
    expect(new Set(ALL_PROMPTS).size).toBeGreaterThan(ALL_PROMPTS.length - 3)
  })

  it('names the subject and the occasion', () => {
    expect(seen('a dog').subjects[0]).toBe('dog')
    expect(seen('fireworks').subjects[0]).toBe('fireworks')
    expect(seen('a wedding').occasions.wedding).toBeGreaterThan(0.9)
    expect(seen('a dreamy soft hazy scene').moods.dreamy).toBeGreaterThan(0.6)
  })

  it('puts the moments of an occasion in their order', () => {
    const at = (p: string) => seen(p).stages.wedding!
    const order = [
      'a bride getting ready before the wedding',
      'the couple holding hands and exchanging rings',
      'tables set for a wedding dinner',
      'people dancing at a wedding party at night',
    ].map(at)
    expect(order).toEqual(order.toSorted((a, b) => a - b))
  })

  it('keeps how alike two pictures are in the fingerprint', () => {
    const [dog, dogs, sea] = ['a dog', 'a cute dog or cat', 'the ocean'].map((p) => ({
      print: printOf(like(p)),
    }))
    expect(likeness(dog!, dog!)).toBeCloseTo(1)
    expect(likeness(dog!, dogs!)).toBeGreaterThan(likeness(dog!, sea!)!)
  })

  it('still reads light and colour when the model is missing or broken', async () => {
    const errors: unknown[] = []
    const none = await readPicture(beach, {})
    const broken = await readPicture(beach, {
      model: 'nowhere.onnx',
      onError: (e) => errors.push(e),
    })
    expect(errors).toHaveLength(1)
    for (const r of [none, broken]) {
      expect(PictureRead.parse(r)).toEqual(r)
      expect(r).toMatchObject({ v: READ_VERSION, seen: false, light: 'day', moods: {} })
      expect(r.print).toBeUndefined()
    }
  })
})

it('sees which way a face is turned', () => {
  const face = (nose: number) => ({
    x: 40,
    y: 40,
    w: 40,
    h: 40,
    score: 0.95,
    landmarks: Float32Array.from([50, 55, 70, 55, nose, 62, 52, 70, 68, 70]),
  })
  expect(subjectFromFaces([face(60)], 200, 200)!.facing).toBeUndefined()
  expect(subjectFromFaces([face(68)], 200, 200)!.facing).toBe('right')
  expect(subjectFromFaces([face(52)], 200, 200)!.facing).toBe('left')
})

it('reads earlier pictures in the background once the model is there', async () => {
  const read = await readPicture(beach, {})
  const done = { kind: 'video', thumbnails: 'ready', sceneHint: 'other' }
  const rows = [
    { ...done, id: 'never' },
    { ...done, id: 'colours', read },
    { ...done, id: 'seen', read: { ...read, seen: true } },
    { ...done, id: 'older', read: { ...read, seen: true, v: READ_VERSION - 1 } },
  ] as Asset[]
  const ids: string[] = []
  const queue = (_: string, p: { assetId: string }) => ids.push(p.assetId)
  expect(backfillSubjects(rows, queue, true, true, false)).toBe(0)
  expect(backfillSubjects(rows, queue, true, true, true)).toBe(3)
  expect(ids).toEqual(['never', 'colours', 'older'])
})

describe('where the head of an animal is', () => {
  const at = (...face: number[]) =>
    face.map((f, i) => ({ x: 0.19 + (0.62 * i) / (face.length - 1), face: f }))

  it('is between the cuts that show it, not in the middle of the best one', () => {
    // A dog running to the right: its face is at 0.56 and at the edge of the best cut.
    const x = headAt(at(-1.6, -1.1, 0.4, 0.6, 1.2, -0.5), 0.25)!
    expect(x).toBeGreaterThan(0.54)
    expect(x).toBeLessThan(0.66)
  })

  it('takes one of two animals, not the gap between them', () => {
    const x = headAt(at(1.9, 1.3, -1.4, -0.1, 2.9, 2.8), 0.5)!
    expect(x).toBeGreaterThan(0.68)
  })

  it('is on the animal, not in the grass before it', () => {
    const dog = {
      x: 0.33,
      y: 0.19,
      w: 0.52,
      h: 0.57,
      fx: 0.6,
      fy: 0.4,
      source: 'saliency' as const,
      faces: 0,
      confidence: 0.97,
    }
    const cuts = at(1.8, 1.2, -0.3, -1.4, -1.2, -1)
    expect(headAt(cuts, dog.fx)).toBeLessThan(0.33)
    expect(facingHead(dog, cuts)).toEqual({ ...dog, fx: 0.39 })
  })

  it('may be on the second of two animals', () => {
    const two = {
      x: 0,
      y: 0.2,
      w: 0.49,
      h: 0.6,
      fx: 0.23,
      fy: 0.4,
      source: 'saliency' as const,
      faces: 0,
      confidence: 0.96,
      labels: ['2 dogs'],
    }
    const seen = facingHead(two, at(-1.6, -1.1, 0.4, 0.6, 1.2, -0.5))
    expect(seen.fx).toBeGreaterThan(0.54)
    expect(seen.x + seen.w).toBeGreaterThan(seen.fx)
  })

  it('finds a big face that several cuts show about as well', () => {
    const x = headAt(at(-0.014, 0.046, 0.054, 0.044), 0.455)!
    expect(x).toBeGreaterThan(0.55)
  })

  it('leaves the framing alone when it shows the face as well, or when no cut does', () => {
    expect(headAt(at(0, 0, 0, 0), 0.5)).toBeUndefined()
    expect(headAt([], 0.5)).toBeUndefined()
    expect(headAt(at(0.1, 0.2, 0.505, 0.51, 0.2, 0.1), 0.45)).toBeUndefined()
  })
})

it('looks for a head, which takes long, only where an animal may have one', () => {
  const box = { x: 0.1, y: 0.1, w: 0.5, h: 0.5, fx: 0.3, fy: 0.3, faces: 0, confidence: 0.8 }
  expect(maybeHead({ ...box, source: 'saliency', labels: ['dog'] }, [])).toBe(true)
  expect(maybeHead({ ...box, source: 'saliency' }, ['cat'])).toBe(true)
  expect(maybeHead({ ...box, source: 'saliency' }, ['mountains'])).toBe(false)
  expect(maybeHead({ ...box, source: 'face' }, ['dog'])).toBe(false)
  // Everybody else is cut out while the other photos are still being read.
  const photo = (source: 'face' | 'saliency', subjects: string[]) =>
    ({ subject: { ...box, source }, read: { seen: READ_VERSION, subjects } }) as unknown as Asset
  expect(looksCloser(photo('saliency', ['dog']))).toBe(true)
  expect(looksCloser(photo('face', ['people']))).toBe(false)
})
