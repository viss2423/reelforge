import { compatibleTempo } from '@/editor/panels/ai/autoedit/reference.ts'
import { expect, it } from 'vitest'
import {
  referenceTiming,
  rememberTimings,
  rememberedTimings,
  referenceTemplate,
} from '@/editor/panels/ai/autoedit/reference.ts'
import { withReference, shapeVariant, chooseCut } from '@/editor/panels/ai/autoedit/creative.ts'
import { makeAsset } from '../../fixtures.ts'

it('keeps only measured timing, removing flashes and duplicate boundaries', () => {
  const t = referenceTiming('Intro.mp4', 5000000, [0, 4000000, 1000000, 1010000, 4000000, 4999999])
  expect(t).toEqual({ name: 'Intro', lengths: [1000000, 3000000, 1000000] })
  expect(referenceTemplate(t).preset.slots.map((s) => s.duration)).toEqual(t.lengths)
  expect(() => referenceTiming('uncut', 5000000, [])).toThrow(/No clear cuts/)
  expect(rememberTimings([t])).toBe(true)
  expect(rememberedTimings()).toEqual([t])
  rememberTimings([])
})
it('reference timing takes precedence while the existing recording and shots stay intact', () => {
  const a = makeAsset({ kind: 'image' })
  const choices = chooseCut(
    { vibe: 'natural', language: 'auto', llm: false, target: 10 },
    [a],
    4,
    100,
  )
  const ref = referenceTiming('trip.mp4', 4000000, [1000000])
  const next = withReference(choices, ref)
  const plan = {
    moments: [{ assetId: a.id, start: 0, end: 2000000 }],
    creative: { style: 'natural' as const, seed: 1 },
    music: { clipId: 'track', beats: [] },
  }
  const result = shapeVariant({ id: 'a', label: 'Original', duration: 10000000, plan }, next, {
    [a.id]: a,
  })
  expect(result.plan.music).toEqual(plan.music)
  expect(result.plan.moments).toEqual(plan.moments)
  expect(result.plan.creative?.template?.slots.map((s) => s.duration)).toEqual(ref.lengths)
  expect(choices.templates).toHaveLength(0)
})

it('fits compatible music to the requested length only when cuts have a clear rhythm', () => {
  const t = { name: 'dance', lengths: [1e6, 1e6, 2e6, 1e6, 1e6, 2e6] }
  expect(compatibleTempo(t, 8, 108)).toBe(120)
  expect(compatibleTempo(t, 10, 108)).toBe(96)
  expect(compatibleTempo({ ...t, lengths: [1e6, 1e6] }, 10, 108)).toBeUndefined()
})
