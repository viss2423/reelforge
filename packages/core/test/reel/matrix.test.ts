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

describe('The canvas', () => {
  // One pass over every length and number, so that no pair of them is left out.
  it.each(['landscape', 'portrait', 'mixed', 'both'] satisfies Kind[])(
    'is never bare for more than a third, and never empty: %s',
    (kind) => {
      const bare: string[] = []
      for (const seconds of [5, 7, 10, 15, 30])
        for (const items of [1, 2, 3, 5, 8, 15, 21, 40]) {
          const seed = 1 + ((seconds + items) % 4)
          const song = SONGS[(seconds + items) % SONGS.length]!
          const { project, assets } = makeReel(core, pool, { seconds, items, kind, song, seed })
          const m = measureReel(project, assets)
          if (m.empty > 150_000 || m.none > 0)
            bare.push(`${items} in ${seconds} s, ${song.name} ${seed}: ${m.emptiest}`)
        }
      expect(bare).toEqual([])
    },
  )
})

describe('A reel of many photos', () => {
  it('has something happen on the beat, also once a page is complete', () => {
    const still: string[] = []
    for (const [items, seconds] of [
      [8, 5],
      [8, 10],
      [15, 10],
      [15, 15],
      [21, 10],
      [21, 15],
    ] as const)
      for (const seed of [1, 2, 3, 4]) {
        const song = SONGS[2]!
        const cell = { seconds, items, kind: 'landscape' as const, song, seed }
        const { project, assets } = makeReel(core, pool, cell)
        const { idle } = measureReel(project, assets)
        if (idle > 1_750_000) still.push(`${items} in ${seconds} s, ${seed}: ${idle / SEC} s`)
      }
    expect(still).toEqual([])
  })
})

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
          for (const a of [clip.transform.x, clip.transform.scale])
            a.keyframes.forEach((k, i) => {
              if (i && k.easing === 'hold') waits.push(k.t - a.keyframes[i - 1]!.t)
            })
      }
    expect(waits.length).toBeGreaterThan(20)
    // One frame, and no more.
    expect(Math.max(...waits)).toBeLessThan(40_000)
  })
})
