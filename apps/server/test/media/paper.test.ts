import { describe, expect, it } from 'vitest'
import { cutPiece, distanceTo, scrapOf, sheetOf, tornPiece } from '../../src/media/paper/pixels.ts'

const W = 300
const H = 400
const rgb = new Uint8Array(W * H * 3).fill(60)
/** A body with a hole in it and a speck far away. */
const matte = (speck = true): Uint8Array => {
  const a = new Uint8Array(W * H)
  for (let y = 100; y < 300; y++) for (let x = 90; x < 210; x++) a[y * W + x] = 255
  for (let y = 180; y < 200; y++) for (let x = 140; x < 160; x++) a[y * W + x] = 0
  if (speck) for (let y = 20; y < 26; y++) for (let x = 20; x < 26; x++) a[y * W + x] = 255
  return a
}

describe('paper pieces', () => {
  it('measures distances exactly', () => {
    const set = new Uint8Array(7 * 5)
    set[2 * 7 + 3] = 1
    const d = distanceTo(set, 7, 5)
    expect(d[2 * 7 + 3]).toBe(0)
    expect(d[2 * 7]).toBeCloseTo(3)
    expect(d[0]).toBeCloseTo(Math.hypot(3, 2))
    expect(d[34]).toBeCloseTo(Math.hypot(3, 2))
  })

  it('cuts the subject out with a rim, without the speck and the hole', () => {
    const p = cutPiece(rgb, matte(), W, H, 1)!
    const at = (x: number, y: number) => {
      const i = ((y - Math.round(p.box.y * H)) * p.width + x - Math.round(p.box.x * W)) * 4
      return [...p.data.subarray(i, i + 4)]
    }
    expect(p.box.x).toBeGreaterThan(0)
    // The picture itself, then the paper around it, then nothing.
    expect(at(110, 120)[0]).toBeLessThan(80)
    expect(at(110, 120)[3]).toBe(255)
    expect(at(86, 200)[0]).toBeGreaterThan(200)
    expect(at(150, 190)[3]).toBe(255)
    expect(p.data[3]).toBe(0)
  })

  it('leaves out what stands far off and is much smaller', () => {
    const a = matte(false)
    // A third of the body's size, by itself in the corner.
    for (let y = 320; y < 390; y++) for (let x = 230; x < 295; x++) a[y * W + x] = 255
    const alone = cutPiece(rgb, matte(false), W, H, 1)!
    const both = cutPiece(rgb, a, W, H, 1)!
    expect(both.box).toEqual(alone.box)
  })

  it('cuts nothing out where it cannot tell which of two parts is meant', () => {
    const a = matte(false)
    // Half the body's size: too much to drop, too little to be the same thing.
    for (let y = 310; y < 395; y++) for (let x = 170; x < 295; x++) a[y * W + x] = 255
    expect(cutPiece(rgb, a, W, H, 1)).toBeUndefined()
  })

  it('has nothing to cut out of an empty matte, or one that is all subject', () => {
    expect(cutPiece(rgb, new Uint8Array(W * H), W, H, 1)).toBeUndefined()
    expect(cutPiece(rgb, new Uint8Array(W * H).fill(255), W, H, 1)).toBeUndefined()
  })

  it('tears a print that is whole in the middle and clear at the corners', () => {
    const p = tornPiece(rgb, W, H, { x: 0.5, y: 0.5 }, 3)
    const mid = (Math.floor(p.height / 2) * p.width + Math.floor(p.width / 2)) * 4
    expect(p.data[mid + 3]).toBe(255)
    expect(p.data[mid]).toBeLessThan(80)
    expect(p.data[3]).toBe(0)
    expect(tornPiece(rgb, W, H, { x: 0.5, y: 0.5 }, 3).data).toEqual(p.data)
  })

  it('makes sheets in their colours, and scraps of them', () => {
    const mean = (d: Uint8Array) => d.reduce((a, b) => a + b, 0) / d.length
    expect(mean(sheetOf('black', 90, 160))).toBeLessThan(50)
    expect(mean(sheetOf('cream', 90, 160))).toBeGreaterThan(210)
    const s = scrapOf('red', 220, 120)
    expect(s.width).toBeGreaterThan(s.height * 1.3)
  })
})
