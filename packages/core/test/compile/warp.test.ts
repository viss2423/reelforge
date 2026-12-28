/** Photos moved by the graphics chip: from the same places as `perspective` takes them. */
import { describe, expect, it } from 'vitest'
import { compileRender, Warps, type Affine } from '../../src/compile/index.ts'
import {
  argAfter,
  asset,
  ctx,
  evalExpr,
  filtersNamed,
  main,
  parseGraph,
  project,
} from './helpers.ts'

const assets = Object.fromEntries(
  [
    asset('photo', { kind: 'image', mime: 'image/jpeg', width: 3024, height: 4032 }),
    asset('wide', { kind: 'image', mime: 'image/jpeg', width: 4032, height: 3024 }),
    asset('film', { width: 1080, height: 1920, fps: 60, duration: 9_000_000 }),
  ].map((a) => [a.id, a]),
)
const D = 1_500_000
const from = (a: number, b: number) => ({
  value: a,
  keyframes: [
    { t: 0, value: a, easing: 'linear' },
    { t: D, value: b, easing: 'easeInOut' },
  ],
})
const onMain = (clip: object) =>
  project([main([{ duration: D, type: 'image', assetId: 'photo', fit: 'cover', ...clip }])])
const onTop = (clip: object) =>
  project([
    main([{ duration: D, type: 'image', assetId: 'photo', fit: 'cover' }]),
    {
      kind: 'overlay',
      clips: [
        {
          id: 'top',
          type: 'image',
          assetId: 'wide',
          start: 0,
          duration: D,
          fit: 'contain',
          ...clip,
        },
      ],
    },
  ])
const KINDS = {
  'a photo that grows': onMain({ autoMotion: 'zoomIn' }),
  'a photo that glides': onMain({ autoMotion: 'panLeft' }),
  'a film that shakes in place': onMain({
    type: 'video',
    assetId: 'film',
    transform: { scale: from(1.1, 1.3), rotation: from(0, 2) },
  }),
  'a piece that glides and turns': onTop({
    transform: {
      x: from(300, 700),
      y: from(600, 1300),
      rotation: from(-8, 12),
      scale: from(0.9, 1.2),
    },
  }),
  'a piece far larger than the canvas': onTop({
    transform: { scale: from(6, 9), x: from(200, 900), rotation: from(0, 5) },
  }),
}

const settings = { ...ctx().settings, fps: 60 as const }
const both = (p: ReturnType<typeof project>) => {
  const own = compileRender(p, ctx({ assets, settings }))
  const chip = compileRender(
    p,
    ctx({ assets, settings, warps: { device: '0.1', path: (n) => `C:/a b/warp-${n}.cl` } }),
  )
  return { own, chip }
}
/** The rows of a kernel, as pixels. */
const rows = (text: string, kernel: string): number[][] => {
  const all = new RegExp(`int m${kernel.slice(1)}\\[\\] = \\{([^}]*)\\}`).exec(text)![1]!
  const n = all.split(',').map(Number)
  return Array.from({ length: n.length / 6 }, (_, i) =>
    n.slice(i * 6, i * 6 + 6).map((v, k) => v / (k % 3 === 2 ? 2 ** 16 : 2 ** 24)),
  )
}

describe('warps of the graphics chip', () => {
  it.each(Object.entries(KINDS))('%s: every frame from the same place', (_, p) => {
    const { own, chip } = both(p)
    const warps = filtersNamed(own.filterGraph, 'perspective')
    const programs = filtersNamed(chip.filterGraph, 'program_opencl')
    expect(warps.length).toBeGreaterThan(0)
    expect(filtersNamed(chip.filterGraph, 'perspective')).toHaveLength(0)
    expect(programs).toHaveLength(warps.length)
    warps.forEach((w, i) => {
      const { kernel, source } = programs[i]!.options
      const table = rows(chip.programs.find((f) => f.path === source)!.text, kernel!)
      expect(table.length).toBeGreaterThan(1)
      const sizes: number[][] = []
      for (let k = 0; k < table.length; k += 7) {
        const [a, b, c, d, e, f] = table[k]!
        const at = (name: string) => evalExpr(w.options[name]!, { in: k + 1 })
        // Corner 0 is pixel (0, 0).
        expect(at('x0')).toBeCloseTo(c!, 2)
        expect(at('y0')).toBeCloseTo(f!, 2)
        // One pixel on: a and d. The corners are a whole frame apart, which is always as large.
        const [along, down] = [Math.hypot(a!, d!), Math.hypot(b!, e!)]
        const [wx, wy] = [at('x1') - at('x0'), at('y1') - at('y0')]
        const [hx, hy] = [at('x2') - at('x0'), at('y2') - at('y0')]
        const [w1, h1] = [Math.hypot(wx, wy) / along, Math.hypot(hx, hy) / down]
        sizes.push([w1, h1])
        for (const [is, should] of [
          [wx, a],
          [wy, d],
        ])
          expect(is! / w1).toBeCloseTo(should!, 4)
        for (const [is, should] of [
          [hx, b],
          [hy, e],
        ])
          expect(is! / h1).toBeCloseTo(should!, 4)
      }
      for (const [w1, h1] of sizes) {
        expect(w1).toBeCloseTo(Math.round(sizes[0]![0]!), 1)
        expect(h1).toBeCloseTo(Math.round(sizes[0]![1]!), 1)
      }
    })
  })

  it('a photo is sent to the chip once and has all its frames', () => {
    const { chip } = both(KINDS['a photo that grows'])
    const chain = parseGraph(chip.filterGraph).find((c) =>
      c.filters.some((f) => f.name === 'program_opencl'),
    )!
    const names = chain.filters.map((f) => f.name)
    expect(names.indexOf('hwupload')).toBeLessThan(names.indexOf('loop'))
    expect(chain.filters.find((f) => f.name === 'loop')!.options.loop).toBe('89')
    const [program] = filtersNamed(chip.filterGraph, 'program_opencl')
    expect(program!.options.size).toBe('1080x1920')
    expect(rows(chip.programs[0]!.text, program!.options.kernel!)).toHaveLength(90)
    expect(argAfter(chip.args, '-init_hw_device')).toBe('opencl=warp:0.1')
    expect(chip.args.indexOf('-init_hw_device')).toBeLessThan(chip.args.indexOf('-i'))
  })

  it('nothing is asked of the chip for a reel that stands still', () => {
    const { own, chip } = both(onMain({}))
    expect(chip.args).toEqual(own.args)
    expect(chip.programs).toEqual([])
  })
})

describe('programs', () => {
  const frames = (n: number, row: Affine = [1, 0, 0, 0, 1, 0]) =>
    Array.from({ length: n }, () => row)
  it('hold no more constants than a driver takes', () => {
    const w = new Warps((n) => `${n}.cl`)
    const used = Array.from({ length: 9 }, () => w.add(1080, frames(900))!)
    expect(new Set(used.map((u) => u.kernel)).size).toBe(9)
    for (const { text, path } of w.programs()) {
      const own = used.filter((u) => u.path === path)
      expect(own.length * 900 * 24).toBeLessThan(65_536)
      for (const u of own) expect(text).toContain(`__kernel void ${u.kernel}(`)
    }
  })
  it('refuse what they cannot hold', () => {
    const w = new Warps((n) => `${n}.cl`)
    expect(w.add(1080, frames(4000))).toBeUndefined()
    expect(w.add(1080, frames(2, [200, 0, 0, 0, 200, 0]))).toBeUndefined()
    expect(w.add(1080, frames(2, [1, 0, 40_000, 0, 1, 0]))).toBeUndefined()
    expect(w.programs()).toEqual([])
  })
})
