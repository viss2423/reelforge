import { expect, it, vi } from 'vitest'
import { computeHighlights } from '../../src/ai/llm/highlights.ts'
import { sampleShots, diverseOrder } from '../../src/ai/llm/shotOrder.ts'
import { buildSegments, type SourceInput } from '../../src/ai/llm/segments.ts'
import type { SceneSample } from '../../src/ai/llm/sceneSamples.ts'

const sec = 1_000_000
const video: SourceInput = {
  assetId: 'movie',
  kind: 'video',
  start: 0,
  end: 18 * sec,
  scenes: [3, 6, 9, 12, 15].map((t) => t * sec),
}
const mock = async (_: string, targets: number[]): Promise<SceneSample[]> =>
  targets.map((t, i) => ({
    t,
    hint: i === 2 ? 'food' : 'landscape',
    embedding: [0, 2, 3, 4, 5].map((j) => Number(j === (i === 1 ? 0 : i))),
  }))

it('keeps the second view of the same scene in reserve, exposing only the hint', async () => {
  const h = await computeHighlights({ target: 8 * sec, sources: [video], sample: mock })
  const shots = h.variants[0]!.moments
  expect(shots.map((m) => m.start / sec)).toEqual([0, 6, 9, 12])
  expect(shots[1]?.sceneHint).toBe('food')
  expect(JSON.stringify(h)).not.toContain('embedding')
  const full = await computeHighlights({ target: 18 * sec, sources: [video], sample: mock })
  expect(full.variants[0]?.moments).toHaveLength(6)
})

it('never assigns an adjacent tile across a cut and still works without any model', async () => {
  const segs = buildSegments([video])
  await sampleShots(segs, async () => [{ t: 3 * sec, hint: 'food', embedding: [1] }])
  expect(segs[0]!.sample).toBeUndefined()
  expect(segs[1]!.sample?.hint).toBe('food')
  expect(diverseOrder(segs.slice(1), segs[0]!)).toBeUndefined()
  const opts = { sources: [video], target: 10 * sec }
  const original = await computeHighlights(opts)
  expect((await computeHighlights({ ...opts, sample: async () => [] })).variants).toEqual(
    original.variants,
  )
})

it('limits decoder count and inferences per job, and preserves speech and cancellation', async () => {
  const samples = vi.fn<typeof mock>(mock)
  const segs = buildSegments(
    Array.from({ length: 8 }, (_, i) => ({ ...video, assetId: 'movie' + i })),
  )
  await sampleShots(segs, samples)
  expect(samples).toHaveBeenCalledTimes(4)
  expect(samples.mock.calls.flatMap((c) => c[1])).toHaveLength(16)
  samples.mockClear()
  await sampleShots([...segs, { ...segs[0]!, kind: 'speech' }], samples)
  expect(samples).not.toHaveBeenCalled()
  await expect(
    sampleShots(segs, samples, AbortSignal.abort(new Error('cancelled'))),
  ).rejects.toThrow('cancelled')
})

it('visits different camera shots before returning to unsampled portions of a strong shot', async () => {
  const spans = buildSegments([{ ...video, end: 36 * sec, scenes: [12 * sec, 24 * sec] }])
  // Several three-second candidates come from each unbroken camera take.
  // Only the first two have thumbnails and these look different.
  const hook = spans[0]!
  await sampleShots(spans, async () => [
    { t: sec, hint: 'other', embedding: [1, 0] },
    { t: 4 * sec, hint: 'other', embedding: [0, 1] },
  ])
  const order = diverseOrder(spans.slice(1), hook)!
  expect(order.slice(0, 2).map((s) => s.start / sec)).toEqual([12, 24])
  expect(order.slice(2, 5).map((s) => s.start / sec)).toEqual([3, 15, 27])
  expect(new Set(order).size).toBe(spans.length - 1)
})

it('uses detected camera takes even if the filmstrip has not arrived', async () => {
  const source = { ...video, end: 32 * sec, scenes: [8, 12, 16, 20, 24, 28].map((s) => s * sec) }
  const h = await computeHighlights({ sources: [source], target: 5 * sec, sample: async () => [] })
  expect(h.variants[0]!.moments.map((m) => m.start / sec)).toEqual([0, 8, 12, 16])
  const long = await computeHighlights({ sources: [source], target: 15 * sec })
  expect(long.variants[0]!.moments.slice(0, 4).map((m) => m.start / sec)).toEqual([0, 8, 12, 16])
})

it('never ranks the black section of a fade, including user trims inside a gap', () => {
  const s = {
    ...video,
    scenes: [4e6],
    end: 9e6,
    blackRanges: [
      { start: 3e6, end: 5e6 },
      { start: 8e6, end: 10e6 },
    ],
  }
  const ranges = (start: number) => buildSegments([{ ...s, start }]).map((m) => [m.start, m.end])
  expect(ranges(0)).toEqual([
    [0, 3e6],
    [5e6, 8e6],
  ])
  expect(ranges(4e6)).toEqual([[5e6, 8e6]])
  expect(ranges(8e6)).toEqual([])
})
