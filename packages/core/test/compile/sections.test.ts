/** Reels made of many short layers (collages): put together stretch by stretch, what is hidden left out. */
import { describe, expect, it } from 'vitest'
import { compileRender, type CompileContext } from '../../src/compile/index.ts'
import { sections } from '../../src/compile/video.ts'
import type { Project } from '../../src/schema.ts'
import { asset, ctx, filtersNamed, main, parseGraph, project, validateGraph } from './helpers.ts'

const CUT = 500_000
const still = (id: string, over: object = {}) =>
  asset(id, { kind: 'image', mime: 'image/webp', width: 1080, height: 1920, ...over })
const N = 12
const assets = Object.fromEntries(
  [
    still('sheet', { paper: { as: 'sheet' } }),
    ...Array.from({ length: N }, (_, i) => still(`photo${i}`, { mime: 'image/jpeg' })),
    ...Array.from({ length: N }, (_, i) =>
      still(`piece${i}`, { width: 600, height: 800, paper: { as: 'torn', of: `photo${i}` } }),
    ),
  ].map((a) => [a.id, a]),
)
const c = (over: Partial<CompileContext> = {}): CompileContext => ctx({ assets, ...over })

const layer = (id: string, at: number, over: object = {}) => ({
  id: `${id}-${at}`,
  type: 'image',
  assetId: id,
  start: at * CUT,
  duration: CUT,
  fit: 'cover',
  ...over,
})
const photos = Array.from({ length: N }, (_, i) => ({
  type: 'image',
  assetId: `photo${i}`,
  duration: CUT,
  fit: 'cover',
}))
const each = (of: (i: number) => object) => Array.from({ length: N }, (_, i) => of(i))
/** Every photo on a sheet of paper that hides the photo itself. */
const collage = (
  sheet: object = {},
  pieces = each((i) => layer(`piece${i}`, i, { fit: 'contain' })),
) =>
  project([
    main(photos),
    { kind: 'overlay', clips: each((i) => layer('sheet', i, sheet)) },
    { kind: 'overlay', clips: pieces },
  ])
const graphOf = (p: Project, at = c()) => {
  const plan = compileRender(p, at)
  const inputs = plan.args.filter((_, i) => plan.args[i - 1] === '-i')
  const maps = plan.args.flatMap((a, i) => (plan.args[i - 1] === '-map' ? [a.slice(1, -1)] : []))
  validateGraph(plan.filterGraph, inputs.length, maps)
  return { graph: plan.filterGraph, inputs }
}
/** The most layers any picture goes through on its way to the end. */
const depth = (graph: string): number => {
  const at = new Map<string, number>()
  for (const chain of parseGraph(graph)) {
    const laid = chain.filters.some((f) => f.name === 'overlay') ? 1 : 0
    const n = laid + Math.max(0, ...chain.inputs.map((l) => at.get(l) ?? 0))
    for (const o of chain.outputs) at.set(o, n)
  }
  return Math.max(...at.values())
}

describe('many short layers', () => {
  it('lays each stretch only with its own layers', () => {
    const { graph } = graphOf(collage())
    expect(filtersNamed(graph, 'overlay')).toHaveLength(2 * N)
    expect(depth(graph)).toBe(2)
    // Every layer is there from the first frame of its stretch to the last.
    for (const o of filtersNamed(graph, 'overlay')) expect(o.options.enable).toBe('between(n,0,14)')
  })

  it('does not even read the photos a sheet of paper hides', () => {
    const read = (p: Project) => graphOf(p).inputs.filter((f) => f.includes('photo')).length
    expect(read(collage())).toBe(0)
    // Seen through it, beside it, or for a moment: they are needed.
    expect(read(collage({ transform: { opacity: { value: 0.9 } } }))).toBe(N)
    expect(read(collage({ transform: { scale: { value: 0.98 } } }))).toBe(N)
    expect(read(collage({ blendMode: 'multiply' }))).toBe(N)
    expect(read(collage({ duration: CUT - 100_000 }))).toBe(N)
  })

  it('does not read what lies under the coloured page of a small piece', () => {
    const page = { backdrop: '#d8d0c0', fit: 'contain', transform: { scale: { value: 0.5 } } }
    const read = (p: Project) => graphOf(p).inputs.filter((f) => f.includes('photo')).length
    expect(read(collage(page))).toBe(0)
    // The page is there as long as its piece.
    expect(read(collage({ ...page, duration: CUT - 100_000 }))).toBe(N)
    // A piece whose file is gone paints no page.
    const { sheet: _gone, ...rest } = assets
    const plan = compileRender(collage(page), c({ assets: rest }))
    expect(plan.args.filter((a) => a.includes('photo'))).toHaveLength(N)
  })

  it('leaves out layers below the paper, never those above it', () => {
    const p = collage()
    const [photo, sheet, pieces] = p.tracks
    const { graph, inputs } = graphOf({ ...p, tracks: [photo!, pieces!, sheet!] })
    expect(inputs.filter((f) => f.includes('piece'))).toHaveLength(0)
    expect(filtersNamed(graph, 'overlay')).toHaveLength(N)
  })

  it('keeps a layer that reaches over a cut whole', () => {
    const held = [
      layer('piece0', 0, { duration: 3 * CUT, fit: 'contain' }),
      ...each((i) => layer(`piece${i}`, i, { fit: 'contain' })).slice(3),
    ]
    const { graph } = graphOf(collage({}, held))
    const frames = filtersNamed(graph, 'overlay').map((o) => o.options.enable)
    expect(frames).toContain('between(n,0,44)')
    expect(frames.filter((e) => e === 'between(n,0,44)')).toHaveLength(1)
  })

  it('is as long as the reel, also for a part of it', () => {
    const range = { start: 2.5 * CUT, end: 7 * CUT }
    const { graph } = graphOf(collage(), c({ settings: { ...ctx().settings, range } }))
    // Two and a half cuts in: the rest of the third, then whole ones.
    const lengths = filtersNamed(graph, 'overlay').map((o) => o.options.enable)
    expect(new Set(lengths)).toEqual(new Set(['between(n,0,6)', 'between(n,0,14)']))
    expect(lengths).toHaveLength(2 * 5)
  })
})

describe('sections', () => {
  const spans = (...at: number[]) => at.slice(1).map((end, i) => ({ start: at[i]!, end }))
  const whole = { start: 0, end: 40 }

  it('are divided at cuts that nothing reaches over', () => {
    expect(sections(spans(0, 10, 20, 30, 40), [], whole)).toEqual(spans(0, 10, 20, 30, 40))
    expect(sections(spans(0, 10, 20, 30, 40), [{ start: 5, end: 25 }], whole)).toEqual(
      spans(0, 30, 40),
    )
  })

  it('are not divided in a transition', () => {
    const main = [
      { start: 0, end: 12 },
      { start: 10, end: 20 },
      { start: 20, end: 40 },
    ]
    expect(sections(main, [], whole)).toEqual(spans(0, 20, 40))
  })
})

describe('pieces that move in steps', () => {
  const hold = (values: number[]) => ({
    value: values[0],
    keyframes: values.map((value, i) => ({ t: i * 100_000, value, easing: 'hold' })),
  })
  const piece = (transform: object) =>
    graphOf(
      project([
        main([{ duration: CUT }]),
        { kind: 'overlay', clips: [layer('piece0', 0, { fit: 'contain', transform })] },
      ]),
      c({ assets: { ...ctx().assets, ...assets } }),
    ).graph
  /** How often the warp runs: as often as the still is repeated before it. */
  const warps = (graph: string): number => {
    const chains = parseGraph(graph)
    const of = (label: string) => chains.find((ch) => ch.outputs.includes(label))
    let at = chains.find((ch) => ch.filters.some((f) => f.name === 'perspective'))
    while (at && !at.filters.some((f) => f.name === 'trim')) at = of(at.inputs[0]!)
    return Number(at!.filters.find((f) => f.name === 'trim')!.options.end_frame)
  }

  it('are turned once when they lie still, then held', () => {
    const tilted = { rotation: { value: 5 } }
    const at = (graph: string, name: string) => graph.indexOf(name)
    const still = piece(tilted)
    expect(filtersNamed(still, 'rotate')).toHaveLength(1)
    expect(at(still, 'rotate=')).toBeLessThan(at(still, 'loop=loop=14'))
    // One that fades is held first: each frame has its own strength.
    const fade = [0, 0.5, 1].map((value, i) => ({ t: i * 100_000, value }))
    const fading = piece({ ...tilted, opacity: { value: 0, keyframes: fade } })
    expect(at(fading, 'rotate=')).toBeLessThan(at(fading, 'loop=loop=14'))
    expect(at(fading, 'loop=loop=14')).toBeLessThan(at(fading, 'sendcmd'))
  })

  it('are turned once a step, and held until the next', () => {
    const graph = piece({ rotation: hold([0, 4, -3, 2, 2]) })
    const line = graph.split('\n').find((l) => l.includes('perspective'))!
    expect(line).toContain("setpts='if(lt(N,2),if(lt(N,1),0,3),if(lt(N,3),6,9))'")
    expect(line).toContain('tpad=stop_mode=clone:stop=6,fps=30,trim=end_frame=15')
  })

  it('are turned in every frame when they never stand still', () => {
    const glide = {
      value: 0,
      keyframes: [
        { t: 0, value: 0 },
        { t: CUT, value: 20 },
      ],
    }
    expect(warps(piece({ rotation: glide }))).toBe(15)
  })
})
