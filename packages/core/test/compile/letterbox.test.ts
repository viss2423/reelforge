/** Cinematic bars (`settings.letterbox`) in the export graph. */
import { describe, expect, it } from 'vitest'
import { compileRender } from '../../src/compile/index.ts'
import { ctx, filtersNamed, main, project, validateGraph } from './helpers.ts'

const graphOf = (letterbox: number | undefined, resolution?: '720p' | '1080p') => {
  const p = project([main([{ duration: 1_000_000 }])])
  if (letterbox !== undefined) p.settings.letterbox = letterbox
  const base = ctx()
  const c = resolution ? ctx({ settings: { ...base.settings, resolution } }) : base
  const plan = compileRender(p, c)
  const inputs = plan.args.filter((a) => a === '-i').length
  const maps = plan.args.flatMap((a, i) => (plan.args[i - 1] === '-map' ? [a.slice(1, -1)] : []))
  validateGraph(plan.filterGraph, inputs, maps)
  return plan.filterGraph
}

describe('letterbox', () => {
  it('draws no bars by default', () => {
    expect(filtersNamed(graphOf(undefined), 'drawbox')).toHaveLength(0)
  })

  it('draws two black bars sized for the band ratio', () => {
    const boxes = filtersNamed(graphOf(1.9), 'drawbox')
    expect(boxes).toHaveLength(2)
    const opts = boxes.map((b) => b.options)
    expect(opts[0]).toMatchObject({ x: '0', y: '0', w: 'iw', h: '675', color: 'black', t: 'fill' })
    expect(opts[1]).toMatchObject({ y: 'ih-675', h: '675' })
  })

  it('scales the bars to the export size', () => {
    const boxes = filtersNamed(graphOf(1.9, '720p'), 'drawbox')
    expect(boxes[0]!.options.h).toBe('450')
  })
})
