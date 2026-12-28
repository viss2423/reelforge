/** A camera over photos that lie still, for the looks that are one move from end to end. */
import type { Us } from '../schema.ts'
import { H, W, type Pose } from './layers.ts'
import { placed, type Shot } from './signatures.ts'

/** The width of a photo when it is its turn, and the most it is high. */
const WIDE = 1010
const HIGH = 1640
/** The printed edge of a photo, at that size. */
export const EDGE = 16

/** A point the camera is over and how near it is. */
export interface Camera {
  x: number
  y: number
  k: number
}
/** Where a photo lies: its middle and its width. */
export interface Lying {
  x: number
  y: number
  w: number
}
export type Path = readonly { t: Us; cam: Camera }[]

export const shapeOf = (s: Shot): number => s.h / s.w
export const widthOf = (s: Shot): number => Math.min(WIDE, HIGH / shapeOf(s))

/** From one place to another as a camera goes back: evenly for the eye, about one fixed point. */
export const between = (a: Camera, b: Camera, u: number): Camera => {
  if (Math.abs(Math.log(a.k / b.k)) < 0.01)
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, k: a.k + (b.k - a.k) * u }
  const k = a.k * (b.k / a.k) ** u
  const at = (p: 'x' | 'y'): number => {
    const still = (a[p] * a.k - b[p] * b.k) / (a.k - b.k)
    return still - ((still - a[p]) * a.k) / k
  }
  return { x: at('x'), y: at('y'), k }
}

/** A photo as it is seen from there. */
export const seenFrom = (cam: Camera, s: Shot, at: Lying): Pose => {
  const w = at.w * cam.k
  const h = w * shapeOf(s)
  const mid = { x: W / 2 + (at.x - cam.x) * cam.k, y: H / 2 + (at.y - cam.y) * cam.k }
  return placed({ x: mid.x - w / 2, y: mid.y - h / 2, w, h })
}
/** It fills the canvas all the way. */
export const coversAlong = (path: Path, s: Shot, at: Lying): boolean =>
  path.every(({ cam }) => {
    const w = at.w * cam.k
    const h = w * shapeOf(s)
    return (
      Math.abs((at.x - cam.x) * cam.k) <= (w - W) / 2 + 1 &&
      Math.abs((at.y - cam.y) * cam.k) <= (h - H) / 2 + 1
    )
  })
/** Something of it is on the canvas somewhere on the way. */
export const metAlong = (path: Path, s: Shot, at: Lying): boolean =>
  path.some(({ cam }, i) => {
    const [w, h] = [at.w * cam.k, at.w * cam.k * shapeOf(s)]
    const far = (c: Camera, p: 'x' | 'y'): number => (at[p] - c[p]) * c.k
    // Between two points of the way it can come past as well.
    const next = path[i + 1]?.cam ?? cam
    const near = (p: 'x' | 'y', half: number): boolean => {
      const [a, b] = [far(cam, p), far(next, p)]
      return Math.min(a, b) < half && Math.max(a, b) > -half
    }
    return near('x', (w + W) / 2 + 30) && near('y', (h + H) / 2 + 30)
  })
