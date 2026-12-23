import { expect, it } from 'vitest'
import {
  assembleAutoEdit,
  mainTrackLayout,
  meetGoal,
  validateProject,
  withEverySource,
  type AutoEditPlan,
} from '../src/index.ts'
import { asset, project } from './helpers.ts'

const sec = 1_000_000
const montage = (
  starts: number[],
  scenes: number[],
  target: number,
  weights: number[],
  style: 'travel' | 'chaos' = 'travel',
) => {
  const p = project()
  const a = asset({ duration: 60 * sec, scenes: scenes.map((x) => x * sec) })
  const assets = { [a.id]: a }
  const ranked = starts.map((x) => ({ assetId: a.id, start: x * sec, end: (x + 1) * sec }))
  const moments = withEverySource(
    ranked,
    [{ assetId: a.id, image: false, start: 0, end: a.duration! }],
    target * sec,
  )
  expect(moments).toEqual(ranked)
  const plan: AutoEditPlan = {
    moments,
    creative: {
      style: 'natural',
      target: target * sec,
      montage: style,
      seed: 2,
      template: { slots: weights.map((d) => ({ duration: d * sec })) },
    },
  }
  assembleAutoEdit(p, plan, assets)
  const before = mainTrackLayout(p)
  const end = before.at(-1)?.end
  meetGoal(p, { seconds: target, atMost: false }, assets)
  expect(validateProject(p, assets)).toEqual([])
  const list = mainTrackLayout(p)
  return { list, end }
}
it('redistributes a long template hold over other scenes in the same source, even with a later hook', () => {
  const { list, end } = montage([20, 0, 7], [2, 18, 21], 10, [20, 2, 1], 'chaos')
  expect(list.map((e) => e.clip.in / sec)).toEqual([20, 0, 7])
  expect(end).toBe(10 * sec)
  expect(list[0]?.clip.duration).toBeLessThanOrEqual(sec)
  expect(list[1]?.clip.duration).toBeLessThanOrEqual(2 * sec)
  expect(list.at(-1)?.end).toBe(10 * sec)
})
it('does not borrow adjacent selected frames or extend through a cut when the target exceeds the usable duration', () => {
  const { list, end } = montage([5, 0, 2], [6], 14, [2, 1, 1])
  expect(end).toBe(6 * sec)
  // The six seconds before the cut are shared by weight, in windows that never overlap.
  expect(list.map((e) => e.clip.duration / sec)).toEqual([3, 1.5, 1.5])
  const windows = list.map(({ clip: c }) => [c.in / sec, (c.in + c.duration) / sec])
  expect(windows).toEqual([
    [3, 6],
    [0, 1.5],
    [1.5, 3],
  ])
  expect(list.at(-1)?.overlap).toBe(0)
  expect(list.at(-1)?.end).toBe(6 * sec)
})
it('merges duplicate source in-points without suppressing neighbouring selections', () => {
  const { list } = montage([9, 0, 9, 4], [], 9, [1, 1, 1, 1], 'chaos')
  expect(list.map((e) => e.clip.in / sec)).toEqual([9, 0, 4])
  expect(list.at(-1)?.end).toBe(9 * sec)
})
it('keeps a dissolve when both sides still have spare frames', () => {
  const { list } = montage([0, 10, 20], [8, 18, 28], 9, [1, 1, 1])
  expect(list.at(-1)?.overlap).toBeGreaterThan(0)
  expect(list.at(-1)?.end).toBe(9 * sec)
})

it('respects a sub-beat scene boundary on a freeform cut and redistributes the rest', () => {
  const p = project()
  const source = asset({ duration: 60 * sec, scenes: [230_000, sec * 8] })
  const assets = { [source.id]: source }
  const plan: AutoEditPlan = {
    moments: [0, 2].map((start) => ({
      assetId: source.id,
      start: start * sec,
      end: (start + 1) * sec,
    })),
    music: { beats: Array.from({ length: 10 }, (_, i) => i * 500_000) },
    creative: { target: 4 * sec, style: 'natural', seed: 7 },
  }
  assembleAutoEdit(p, plan, assets)
  meetGoal(p, { seconds: 4, atMost: false }, assets)
  const list = mainTrackLayout(p)
  expect(list).toHaveLength(2)
  expect(list[0]?.clip.duration).toBeLessThanOrEqual(230_000)
  expect(list.at(-1)?.end).toBe(4 * sec)
  expect(validateProject(p, assets)).toEqual([])
})
