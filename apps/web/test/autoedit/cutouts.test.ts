import type { Asset } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { worthCutting } from '@/editor/panels/ai/autoedit/cutouts.ts'

const photo = (id: string, over: Partial<NonNullable<Asset['subject']>> = {}): Asset =>
  ({
    id,
    kind: 'image',
    subject: {
      x: 0.3,
      y: 0.3,
      w: 0.4,
      h: 0.6,
      fx: 0.5,
      fy: 0.4,
      source: 'face',
      faces: 1,
      confidence: 0.8,
      ...over,
    },
  }) as unknown as Asset

describe('worthCutting', () => {
  it('asks for two at most, the opening photo first', () => {
    const list = [
      photo('a', { confidence: 0.6 }),
      photo('b', { confidence: 0.7 }),
      photo('c', { confidence: 0.95 }),
      photo('d', { confidence: 0.9 }),
    ]
    expect(worthCutting(list)).toEqual(['a', 'c'])
  })

  it('leaves out scenes, groups, specks and footage', () => {
    const none = { source: 'saliency' as const, labels: [] }
    expect(
      worthCutting([
        photo('scene', none),
        photo('group', { faces: 5 }),
        photo('speck', { w: 0.1, h: 0.1 }),
        photo('all', { w: 1, h: 0.95 }),
        { ...photo('film'), kind: 'video' } as Asset,
        { ...photo('unread'), subject: undefined } as unknown as Asset,
      ]),
    ).toEqual([])
  })

  it('does not ask again for one that is there, failed or on its way, nor for others instead', () => {
    const has = (id: string, status: string) =>
      ({ ...photo(id), matte: { status, version: 1 } }) as unknown as Asset
    expect(worthCutting([has('a', 'ready'), has('b', 'failed'), photo('c')])).toEqual([])
    expect(worthCutting([has('a', 'ready'), photo('c')])).toEqual(['c'])
  })
})
