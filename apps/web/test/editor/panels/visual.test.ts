import { expect, it } from 'vitest'
import { TemplatePreset } from '@reelforge/core'
import { describeFrame, sequence } from '@/editor/panels/ai/autoedit/visual.ts'
import { chooseCut } from '@/editor/panels/ai/autoedit/creative.ts'
import { packsFixture } from './helpers.ts'
import { makeAsset } from '../../fixtures.ts'

const frame = (red: number, green: number, pattern = false) =>
  describeFrame(
    Uint8ClampedArray.from({ length: 576 }, (_, i) =>
      i % 4 === 3 ? 255 : pattern && Math.floor(i / 4) % 2 ? 255 : i % 4 === 0 ? red : green,
    ),
    0,
  )
it('keeps a related closing colour and reserves the high detail shot for the drop', () => {
  const moments = ['black', 'blue', 'peach', 'hero', 'grey'].map((assetId) => ({
    assetId,
    start: 0,
    end: 1e6,
  }))
  const frames = {
    black: [frame(0, 0)],
    blue: [frame(0, 170)],
    peach: [frame(230, 140)],
    hero: [frame(200, 42, true)],
    grey: [frame(80, 80)],
  }
  const loop = sequence(moments, frames, {}, false)
  expect(loop[0]?.assetId).toBe('hero')
  expect(loop.at(-1)?.assetId).toBe('peach')
  const drop = sequence(moments, frames, {}, true)
  expect(drop[2]?.assetId).toBe('hero')
  expect(drop.map((m) => m.assetId).toSorted()).toEqual(moments.map((m) => m.assetId).toSorted())
})
it('keeps seasonal recipe noise out of unrelated footage but honors explicit selections', () => {
  const packs = packsFixture()
  const m = packs.manifests[0]!
  m.id = 'trending-live'
  m.templates = ['HolidayRecipe', 'Weekend recap'].map((name, i) =>
    TemplatePreset.parse({
      name,
      id: 't' + i,
      trendScore: i ? 10 : 99,
      slots: [{ duration: 1e6 }, { duration: 2e6 }],
    }),
  )
  const media = [makeAsset({ kind: 'image' }), makeAsset({ kind: 'image' })]
  const opts = {
    packs,
    topic: 'the coast',
    language: 'auto',
    llm: false,
    vibe: 'natural',
    target: 10,
  }
  expect(chooseCut(opts, media, 1, 100).templateRef).toBe('trending-live/t1')
  expect(chooseCut({ ...opts, templateRef: 'trending-live/t0' }, media, 1, 100).templateRef).toBe(
    'trending-live/t0',
  )
})
