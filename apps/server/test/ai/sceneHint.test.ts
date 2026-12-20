import { expect, it } from 'vitest'
import type { Asset } from '@reelforge/core'
import { scenePixels, sceneVote } from '../../src/ai/sceneHint.ts'
import { backfillSubjects } from '../../src/media/jobs.ts'

it('groups related prompts and abstains when competing interpretations are close', () => {
  const logits = new Float32Array(18).fill(-10)
  expect(sceneVote(logits)).toBe('other')
  logits[1] = 1
  logits[2] = 1
  logits[7] = 1
  expect(sceneVote(logits)).toBe('landscape')
  logits[6] = 1
  expect(sceneVote(logits)).toBe('other')
  expect(sceneVote([Number.NaN])).toBe('other')
})
it('crops the centre square and normalises RGB channels separately', () => {
  const data = Uint8Array.from([0, 255, 0, 255, 0, 0, 0, 0, 255])
  const px = scenePixels({ index: 0, width: 3, height: 1, data })
  expect(px[0]).toBeCloseTo((1 - 0.48145466) / 0.26862954)
  expect(px[224 * 224]).toBeCloseTo(-0.4578275 / 0.26130258)
  expect(px.at(-1)).toBeCloseTo(-0.40821073 / 0.27577711)
})
it('uses a poster-only pass on older video without regenerating thumbnails or retrying unknowns', () => {
  const rows = [
    { id: 'first', kind: 'video', thumbnails: 'ready' },
    { id: 'second', kind: 'video', thumbnails: 'ready', sceneHint: 'other' },
    { id: 'third', kind: 'audio', thumbnails: 'ready' },
  ] as Asset[]
  const calls: unknown[] = []
  const push = (_: string, p: unknown) => calls.push(p)
  expect(backfillSubjects(rows, push, false, false)).toBe(0)
  expect(backfillSubjects(rows, push, false, true)).toBe(1)
  expect(calls).toEqual([{ assetId: 'first', sceneOnly: true }])
})
