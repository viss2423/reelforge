/**
 * What every automatic edit owes its pictures, over lengths, numbers and kinds of them: each one
 * is there, long enough and as it was taken; nothing is a stamp; the length is the one asked for.
 */
import { describe, expect, it } from 'vitest'
import * as core from '../../src/index.ts'
import { validateProject } from '../../src/index.ts'
import { madeUp, makeReel, SONGS, type Kind } from './matrix.ts'
import { measureReel } from './measure.ts'

const SEC = 1_000_000
const pool = madeUp(core)
const [slow, , fast] = SONGS

const CELLS = [
  [5, 8],
  [5, 15],
  [5, 21],
  [7, 5],
  [10, 1],
  [10, 40],
  [15, 3],
  [15, 21],
  [30, 8],
  [60, 15],
] as const

describe.each(['landscape', 'portrait', 'mixed'] satisfies Kind[])(
  'A reel of %s photos',
  (kind) => {
    it.each(CELLS)('%s s of %s: all of them, whole, large and in time', (seconds, items) => {
      const least = Math.min(300_000, (seconds / items) * 0.8 * SEC)
      const reels = [slow!, fast!].flatMap((song) =>
        [1, 2].map((seed) => {
          const { project, assets } = makeReel(core, pool, { seconds, items, kind, song, seed })
          const m = measureReel(project, assets)
          return {
            reel: `${song.name} ${seed}`,
            issues: validateProject(project, assets),
            length: m.length,
            pictures: m.items.length,
            brief: m.items.filter((i) => i.seen < least),
            // All of each at once, or a camera that goes along all of it.
            cutOff: m.items.filter((i) => i.whole < least * 0.6 && i.covered < 0.8),
            stamps: m.narrowest < 0.44,
          }
        }),
      )
      expect(reels).toEqual(
        reels.map(({ reel }) => ({
          reel,
          issues: [],
          length: seconds * SEC,
          pictures: items,
          brief: [],
          cutOff: [],
          stamps: false,
        })),
      )
    })
  },
)

describe('A photo that is up for long', () => {
  it('never stands frozen: each look at it has moved all its way before the cut to the next', () => {
    const waits: number[] = []
    for (const [items, seconds] of [
      [1, 10],
      [1, 30],
      [3, 15],
      [5, 30],
    ] as const)
      for (const seed of [1, 2, 3, 4]) {
        const { project } = makeReel(core, pool, {
          seconds,
          items,
          kind: 'landscape',
          song: fast!,
          seed,
        })
        for (const { clip } of core.mainTrackLayout(project))
          clip.transform.x.keyframes.forEach((k, i, all) => {
            const last = all[i - 1]
            // Out of sight while the strips of it come together.
            if (last && last.value > -540 && k.easing === 'hold') waits.push(k.t - last.t)
          })
      }
    expect(waits.length).toBeGreaterThan(20)
    // One frame, and no more.
    expect(Math.max(...waits)).toBeLessThan(40_000)
  })
})
