/** How long a fast reel is decides how it is told (reel/quick.ts). */
import { describe, expect, it } from 'vitest'

import { planQuick, type QuickPlan } from '../../src/reel/quick.ts'

const SEC = 1_000_000

/** The songs: slow, in the middle, fast. */
const grids = [72, 104, 142].map((bpm) => {
  const beat = Math.round((60 * SEC) / bpm)
  const times = Array.from({ length: 200 }, (_, i) => i * beat)
  return {
    times,
    beat,
    bars: new Set(times.flatMap((_, i) => (i % 4 ? [] : [i]))),
    energy: times.map(() => 0.6),
    synthetic: false,
  }
})

const plans = (seconds: number, counts: readonly number[]): QuickPlan[] =>
  counts.flatMap((n) =>
    grids.flatMap((grid) =>
      [1, 2, 3, 4].map((seed) => {
        const items = Array.from({ length: n }, (_, i) => ({
          aspect: i % 3 ? 4 / 3 : 3 / 2,
          moving: false,
          worth: ((i * 7) % 10) / 10,
        }))
        const plan = planQuick(items, {
          target: seconds * SEC,
          grid,
          seed,
          fps: 30,
        })
        if (!plan) throw new Error(`no plan for ${n} in ${seconds} s`)
        return plan
      }),
    ),
  )

/** The forms of its parts, one after the other. */
const parts = (plan: QuickPlan): string[] => plan.scenes.filter((s) => s.opens).map((s) => s.kind)

describe('The length of a fast reel', () => {
  it('of five seconds is one form with no more than one hit in the middle', () => {
    for (const plan of plans(5, [5, 8, 15])) {
      expect(parts(plan)).toHaveLength(1)
      const kind = plan.scenes[0]!.kind
      if (kind !== 'roll') expect(plan.scenes.length).toBeLessThanOrEqual(4)
    }
  })

  it('of ten seconds is two forms, and the second goes faster', () => {
    const faster = plans(10, [15, 21]).map((plan) => {
      const [a, b] = parts(plan)
      expect(parts(plan)).toHaveLength(2)
      expect(a).not.toBe(b)
      const middle = plan.scenes.findIndex((s, i) => i > 0 && s.opens)
      const each = (from: number, to: number): number => {
        const some = plan.scenes.slice(from, to)
        const [first, last] = [some[0]!, some.at(-1)!]
        return (plan.cuts[last.at + last.n]! - plan.cuts[first.at]!) / (last.at + last.n - first.at)
      }
      return each(1, middle) / each(middle + 1, plan.scenes.length - 1)
    })
    // On a grid of beats not each of them, but the reels as a whole.
    expect(faster.reduce((a, b) => a + b, 0) / faster.length).toBeGreaterThan(1.1)
  })

  it('from fifteen on is chapters, each beginning with a picture that is held', () => {
    for (const seconds of [15, 20, 30])
      for (const plan of plans(seconds, [Math.ceil(seconds * 1.2)])) {
        const forms = parts(plan)
        expect(forms.length).toBeGreaterThanOrEqual(3)
        forms.forEach((form, i) => expect(form).not.toBe(forms[i - 1]))
        const held = plan.scenes
          .filter((s) => s.opens && s.at)
          .map((s) => plan.cuts[s.at + 1]! - plan.cuts[s.at]!)
        const others = plan.cuts.slice(1, -1).map((c, i) => c - plan.cuts[i]!)
        others.sort((a, b) => a - b)
        expect(Math.max(...held)).toBeGreaterThanOrEqual(1.5 * SEC)
        const mean = held.reduce((a, b) => a + b, 0) / held.length
        expect(mean).toBeGreaterThan(2 * others[others.length >> 1]!)
      }
  })
})
