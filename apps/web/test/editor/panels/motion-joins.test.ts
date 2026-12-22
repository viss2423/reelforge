import { expect, it } from 'vitest'
import { describeFrame, drift, type Frame } from '@/editor/panels/ai/autoedit/visual.ts'
import { shapeVariant } from '@/editor/panels/ai/autoedit/creative.ts'
import { makeAsset } from '../../fixtures.ts'

// Pan a small high-detail texture behind a fixed window in filmstrip time.
function tile(at: number, dx = 0, dy = 0, seed = 65, pattern?: 'flat' | 'stripes') {
  const noise = Array.from({ length: 16 * 16 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 24
  })
  const rgba = new Uint8ClampedArray(12 * 12 * 4)
  for (let i = 0; i < 144; i++) {
    const x = (i % 12) + 2 - dx,
      y = Math.floor(i / 12) + 2 - dy
    const light =
      pattern === 'flat' ? 82 : pattern === 'stripes' ? 190 * (x % 2) : noise[y * 16 + x]!
    rgba.set([light, light, light, 255], i * 4)
  }
  return describeFrame(rgba, at)
}

it('finds signed screen direction in the existing filmstrip', () => {
  expect(drift(tile(0), tile(500000, 1))).toMatchObject({ x: 1, y: 0 })
  expect(drift(tile(0), tile(500000, 0, -2))).toMatchObject({ x: 0, y: -1 })
})
it('rejects spurious movement from texture loss, ambiguous stripes, cuts, stills and sparse frames', () => {
  for (const kind of ['flat', 'stripes'] as const)
    expect(drift(tile(0, 0, 0, 65, kind), tile(500000, 1, 0, 65, kind))).toBeUndefined()
  expect(drift(tile(0), tile(500000))).toBeUndefined()
  expect(drift(tile(0), tile(500000, 1, 0, 12))).toBeUndefined()
  expect(drift(tile(0), tile(1500000, 1))).toBeUndefined()
  expect(drift(tile(500000), tile(0, 1))).toBeUndefined()
})

// Hold all other visual measurements fixed to isolate direction in a close
// colour match. The strongest moment must stay on the hook or the reveal.
const pan = (light: number, dx: number): Frame[] =>
  [tile(0), tile(500000, dx)].map((f) => ({
    ...f,
    light,
    palette: Array<number>(12).fill(light),
    detail: 0.7,
    x: 0.5,
    y: 0.5,
  }))
function shape(ideaId: string, cut = false, far = false) {
  const ids = ['hero', 'opener', 'reverse', 'continue']
  const moments = ids.map((assetId, i) => ({
    assetId,
    start: 0,
    end: 1_000_000,
    score: 1 - i * 0.2,
  }))
  const frames = {
    hero: pan(0.35, 1),
    opener: pan(0.35, 1),
    reverse: pan(0.4, -1),
    continue: pan(far ? 0.85 : 0.47, 1),
  }
  const assets = Object.fromEntries(
    ids.map((id) => [id, makeAsset({ id, scenes: cut ? [250000] : [] })]),
  )
  const plan = { moments, creative: { style: 'natural' as const, seed: 1 } }
  return shapeVariant(
    { id: 'story', label: 'test', duration: 4_000_000, plan },
    {
      ideas: [],
      templates: [],
      templateRef: 'none',
      ideaId,
      frames,
      sourceOrder: ids,
      preserveOrder: ideaId === 'story',
    },
    assets,
  ).plan.moments.map((m) => m.assetId)
}

it('prefers aligned movement for the return without changing the hook or beat reveal', () => {
  const loop = shape('loop')
  expect(loop[0]).toBe('hero')
  expect(loop.at(-1)).toBe('continue')
  const reveal = shape('drop')
  expect(reveal[2]).toBe('hero')
  expect(reveal.at(-1)).toBe('continue')
  expect(reveal.toSorted()).toEqual(loop.toSorted())
})
it('leaves the colour match alone across a known scene break or a large colour mismatch', () => {
  expect(shape('loop', true).at(-1)).toBe('reverse')
  expect(shape('loop', false, true).at(-1)).toBe('reverse')
})
it('keeps the creator’s order in a chronological story', () => {
  expect(shape('story')).toEqual(['hero', 'opener', 'reverse', 'continue'])
})
