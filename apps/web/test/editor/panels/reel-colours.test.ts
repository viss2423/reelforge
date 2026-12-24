import type { Asset, Project } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { reelColours } from '@/editor/panels/model/reelColours.ts'

const project = (...ids: string[]) =>
  ({
    tracks: [{ kind: 'main', clips: ids.map((assetId) => ({ type: 'image', assetId })) }],
  }) as unknown as Project
const palette = (...of: Array<[string, number]>) =>
  ({ read: { palette: of.map(([hex, share]) => ({ hex, share })) } }) as unknown as Asset

describe('reelColours', () => {
  it('offers the colours of the pictures after black and white, the strong ones first', () => {
    const c = reelColours(project('a'), { a: palette(['#808080', 0.7], ['#c02020', 0.2]) })
    expect(c.slice(0, 4)).toEqual(['#FFFFFF', '#000000', '#C02020', '#808080'])
  })

  it('leaves out near doubles and pictures that are not in the reel', () => {
    const c = reelColours(project('a', 'b'), {
      a: palette(['#c02020', 0.5]),
      b: palette(['#c42424', 0.5], ['#050505', 0.5]),
      other: palette(['#2040c0', 1]),
    })
    expect(c.filter((x) => x.startsWith('#C'))).toHaveLength(1)
    expect(c).not.toContain('#050505')
    expect(c).not.toContain('#2040C0')
  })

  it('still offers colours when nothing is known of the pictures', () => {
    expect(reelColours(project('a'), {}).length).toBeGreaterThan(4)
    expect(reelColours(null, {}).length).toBeGreaterThan(4)
  })
})
