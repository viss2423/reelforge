import type { Asset, MediaClip } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { asset, image, mainTrack, project, sticker, track, video } from '../test/model.ts'
import { CoverIndex, coversEverything } from './covered.ts'

const sheet = (o: Partial<Asset> = {}): Asset =>
  asset({
    id: 'paper',
    kind: 'image',
    mime: 'image/webp',
    width: 1080,
    height: 1920,
    paper: { as: 'sheet' },
    ...o,
  })
const still = (value: number, ...to: number[]) => ({
  value,
  keyframes: to.map((v, i) => ({ t: i * 500_000, value: v })),
})
const laid = (o: Parameters<typeof image>[0] = {}): MediaClip => image({ assetId: 'paper', ...o })
const covers = (clip: MediaClip, a = sheet()): boolean => coversEverything(clip, a, 30)

describe('coversEverything', () => {
  it('is a sheet of paper, or a photo, that fills the canvas in every frame', () => {
    expect(covers(laid())).toBe(true)
    expect(covers(laid({ transform: { scale: still(1.02) } }))).toBe(true)
    expect(covers(laid({ transform: { scale: still(1, 1, 1.2) } }))).toBe(true)
    const jpeg = sheet({ paper: undefined, mime: 'image/jpeg', width: 4000, height: 3000 })
    expect(covers(laid(), jpeg)).toBe(true)
  })

  it.each<[string, Parameters<typeof image>[0]]>([
    ['one that is smaller', { transform: { scale: still(0.98) } }],
    ['one that stands off', { transform: { x: still(560) } }],
    ['one that is turned', { transform: { rotation: still(3) } }],
    ['one that comes in from the side', { transform: { x: still(1600, 1600, 540) } }],
    ['one that fades', { transform: { opacity: still(1, 1, 0.5) } }],
    ['one that lets some through', { transform: { opacity: still(0.9) } }],
    ['one that is blended', { blendMode: 'multiply' }],
    ['one that is cut out', { background: { mode: 'remove' } }],
    ['one with effects', { effects: [{ id: 'fx', ref: 'pack/shake' }] }],
  ])('is not %s', (_, o) => {
    expect(covers(laid(o))).toBe(false)
  })

  it('is no picture that can have clear spots, and no video', () => {
    expect(covers(laid(), sheet({ paper: { as: 'torn' } }))).toBe(false)
    expect(covers(laid(), sheet({ paper: undefined, mime: 'image/png' }))).toBe(false)
    expect(covers(video(), asset())).toBe(false)
    expect(coversEverything(sticker(), sheet(), 30)).toBe(false)
    const wide = sheet({ paper: undefined, mime: 'image/jpeg', width: 4000, height: 3000 })
    expect(covers(laid({ fit: 'contain' }), wide)).toBe(false)
  })
})

describe('CoverIndex', () => {
  const S = 1_000_000
  const index = (...sheets: [number, number][]) => {
    const p = project([
      mainTrack([image({ duration: 4 * S })]),
      track('overlay', [image({ start: 0, duration: 4 * S })]),
      track(
        'overlay',
        sheets.map(([start, end]) => laid({ start, duration: end - start })),
      ),
      track('overlay', [image({ start: 0, duration: 4 * S })]),
    ])
    return new CoverIndex(p, { paper: sheet() })
  }

  it('says when what lies below comes out', () => {
    const c = index([S, 2 * S], [2 * S + 1, 3 * S])
    // The main track, and an overlay under the sheets.
    for (const below of [0, 1]) {
      expect(c.seenFrom(below, 0, 4 * S)).toBe(0)
      expect(c.seenFrom(below, S, 4 * S)).toBe(3 * S)
      expect(c.seenFrom(below, S, 3 * S)).toBe(Number.POSITIVE_INFINITY)
    }
    expect(c.seenFrom(3, S, 3 * S)).toBe(S)
  })

  it('takes nothing for covered between two sheets that do not meet', () => {
    const c = index([S, 2 * S], [2 * S + 40_000, 3 * S])
    expect(c.seenFrom(0, S, 3 * S)).toBe(2 * S)
  })

  it('has nothing without paper', () => {
    expect(index().any).toBe(false)
    expect(index().seenFrom(0, S, 2 * S)).toBe(S)
  })
})
