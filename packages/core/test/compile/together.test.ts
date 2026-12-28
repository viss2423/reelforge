/** Pictures under one camera are laid on each other once and warped once (compile/together.ts). */
import { describe, expect, it } from 'vitest'
import { compileRender } from '../../src/index.ts'
import { asset, ctx, filtersNamed, main, project } from './helpers.ts'

const LONG = 1_000_000
const PATH = [
  { t: 0, x: 300, y: 500, k: 2.2 },
  { t: LONG, x: 0, y: 0, k: 1 },
]
type At = { x: number; y: number; w: number }
const layer = (id: string, at: At, more: Record<string, unknown> = {}, off = 0) => {
  const of = (get: (p: (typeof PATH)[number]) => number) => ({
    value: get(PATH[0]!),
    keyframes: PATH.map((p) => ({ t: p.t, value: get(p), easing: 'linear' })),
  })
  return {
    id,
    type: 'image',
    assetId: id,
    start: 0,
    duration: LONG,
    fit: 'contain',
    transform: {
      x: of((p) => 540 + (at.x - p.x) * p.k + (p.t ? off : 0)),
      y: of((p) => 960 + (at.y - p.y) * p.k),
      scale: of((p) => (at.w * p.k) / 1080),
    },
    ...more,
  }
}
const under: At = { x: 0, y: 0, w: 2600 }
const photo: At = { x: 0, y: 0, w: 1000 }
const print: At = { x: 260, y: 420, w: 400 }

const photos = Object.fromEntries(
  ['a', 'b', 'c'].map((id) => [
    id,
    asset(id, { kind: 'image', mime: 'image/jpeg', width: 3000, height: 4000, hasAudio: false }),
  ]),
)
const save = (...layers: Record<string, unknown>[]) => {
  const p = project([
    main([{ type: 'image', assetId: 'a', duration: LONG }]),
    ...layers.map((c) => ({ kind: 'overlay', clips: [c] })),
  ])
  const { filterGraph } = compileRender(p, ctx({ assets: photos }), 'picture')
  const chains = filterGraph.split(';\n')
  return { graph: filterGraph, chains, warps: filtersNamed(filterGraph, 'perspective').length }
}

describe('Under one camera', () => {
  it('three photos are warped as one, and nothing is laid on the canvas in every frame', () => {
    const { chains, warps } = save(layer('a', under), layer('b', photo), layer('c', print))
    // The last few frames are too short for a third layout and join the second.
    expect(warps).toBe(2)
    const overlays = chains.filter((c) => c.includes('overlay='))
    expect(overlays.length).toBeGreaterThan(0)
    for (const c of overlays) expect(c).toContain('eval=init')
    // Held after they are laid on each other, not before.
    expect(chains.filter((c) => c.includes('loop=loop='))).toHaveLength(warps)
  })

  it('one that goes its own way is drawn by itself', () => {
    const three = save(layer('a', under), layer('b', photo), layer('c', print, {}, 200))
    expect(three.graph).toContain('eval=frame')
    expect(three.warps).toBeGreaterThan(save(layer('a', under), layer('b', photo)).warps)
  })

  it.each([
    [
      'see-through',
      { transform: { ...layer('a', under).transform, opacity: { value: 0.5, keyframes: [] } } },
    ],
    ['blended', { blendMode: 'screen' }],
    ['there for half the time', { duration: LONG / 2 }],
  ])('not when the lowest is %s', (_, more) => {
    const one = save(layer('a', under, more), layer('b', photo))
    // The independent warp can itself use fixed-position overlays on a frame range.
    expect(one.graph).toMatch(/overlay=.*enable='between\(n,|blend=/)
  })

  it('not when some of the canvas is left free: the picture below is seen there', () => {
    const { graph } = save(layer('b', photo), layer('c', print))
    expect(graph).toContain('eval=frame')
  })
})
