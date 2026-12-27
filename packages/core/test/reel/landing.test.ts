/** Something that is laid down brakes to the speed it drifts on with, and never stands still. */
import { describe, expect, it } from 'vitest'
import { evalKeyframes } from '../../src/compile/expr.ts'
import { driftOf, landOn } from '../../src/reel/layers.ts'

const LAND = 250_000
const LONG = 1_500_000
const way = driftOf(0, LONG - LAND)

describe.each([30, 60])('at %i pictures a second', (fps) => {
  const steps = (from: number, to: 1 | -1): number[] => {
    const keys = landOn(from, 500, LAND, way, to)
    expect(evalKeyframes(keys, LAND, 0)).toBe(500)
    const at = Array.from({ length: (LONG * fps) / 1e6 }, (_, k) =>
      evalKeyframes(keys, (k * 1e6) / fps, 0),
    )
    return at.slice(1).map((v, i) => (v - at[i]!) * to)
  }
  it.each([
    ['from the left', -400, 1],
    ['from the right', 1400, -1],
    ['from above, over its place', 500, 1],
  ] as const)('goes on at an even speed when it comes %s', (_, from, to) => {
    const step = steps(from, to)
    const landed = Math.ceil((LAND * fps) / 1e6)
    const drift = step[landed + 1]!
    expect(drift).toBeGreaterThan(0.5)
    // Until well after it lies there: always on, and never slower than the drift that follows.
    expect(Math.min(...step.slice(0, landed + 3))).toBeGreaterThan(drift * 0.85)
    // It brakes all the way, without a jerk.
    const slower = step.slice(1, landed).every((v, i) => v <= step[i]! + 0.21)
    expect(slower).toBe(true)
  })
})

it('comes to its place and stays there when it does not drift', () => {
  const keys = landOn(-400, 500, LAND, way, 0)
  expect(keys.map((k) => [k.t, k.value])).toEqual([
    [0, -400],
    [LAND, 500],
  ])
})
