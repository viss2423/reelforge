import { describe, expect, it } from 'vitest'
import { constant, fromKeyframes } from '../../src/compile/signal.ts'
import {
  motionParts,
  regionCropFilter,
  snapSpan,
  warpReach,
  type ClipMotion,
} from '../../src/compile/visual.ts'
import type { MediaClip } from '../../src/schema.ts'
import { compileRender } from '../../src/compile/index.ts'
import { ctx, evalExpr, filtersNamed, main, project } from './helpers.ts'

/** A parsed main-track clip with the given overrides. */
const clipWith = (spec: Record<string, unknown>): MediaClip => {
  const p = project([main([{ duration: 1_000_000, ...spec }])])
  const c = p.tracks[0]!.clips[0]
  if (c?.type !== 'video' && c?.type !== 'image') throw new Error('expected a media clip')
  return c
}

describe('regionCropFilter', () => {
  it('is a no-op for the full, uncropped frame', () => {
    expect(regionCropFilter(clipWith({}), { x0: 0, y0: 0, x1: 1, y1: 1 })).toBeUndefined()
  })

  it('keeps the clip crop alone for the full region', () => {
    expect(
      regionCropFilter(clipWith({ crop: { left: 0.1, right: 0.1 } }), {
        x0: 0,
        y0: 0,
        x1: 1,
        y1: 1,
      }),
    ).toBe('crop=w=iw*0.8:h=ih*1:x=iw*0.1:y=ih*0')
  })

  it('folds the region into the clip crop', () => {
    const c = clipWith({ crop: { left: 0.2, top: 0.5 } })
    // left half of the cropped frame: x ∈ [0.2, 0.6] of the source, y ∈ [0.5, 1].
    expect(regionCropFilter(c, { x0: 0, y0: 0, x1: 0.5, y1: 1 })).toBe(
      'crop=w=iw*0.4:h=ih*0.5:x=iw*0.2:y=ih*0.5',
    )
  })

  it('mirrors the region for flips (the crop runs before hflip/vflip)', () => {
    const c = clipWith({ crop: { left: 0.2 }, transform: { flipH: true, flipV: true } })
    // left half AFTER the flip is the right half of the source crop: x ∈ [0.6, 1].
    expect(regionCropFilter(c, { x0: 0, y0: 0, x1: 0.5, y1: 0.25 })).toBe(
      'crop=w=iw*0.4:h=ih*0.25:x=iw*0.6:y=ih*0.75',
    )
  })
})

describe('motionParts', () => {
  const ramp = (from: number, to: number) =>
    fromKeyframes(
      [
        { t: 0, value: from, easing: 'linear' },
        { t: 1_000_000, value: from, easing: 'linear' },
        { t: 2_000_000, value: to, easing: 'linear' },
      ],
      from,
    )
  const base = { w: 1080, h: 1920 }
  const win = { start: 30, frames: 60, head: 0 }
  const moving = (x = constant(540)): ClipMotion => ({
    cx: x,
    cy: constant(960),
    z: ramp(0.2, 1),
    rot: constant(0),
    opacity: constant(1),
  })

  it('covers the whole time once, without a warp where it stands still', () => {
    const parts = motionParts(moving(), base, win, 30)!
    let at = win.start
    for (const p of parts) {
      expect(p.win.start).toBe(at)
      expect(p.win.head).toBe(at - win.start)
      at += p.win.frames
    }
    expect(at).toBe(win.start + win.frames)
    expect(parts[0]!.motion.z.constant).toBe(0.2)
    expect(parts.length).toBeGreaterThan(2)
  })

  it('leaves out the time off the canvas, and what it cannot split', () => {
    const gone = motionParts(moving(ramp(540, 9000)), base, win, 30)!
    expect(gone.reduce((n, p) => n + p.win.frames, 0)).toBeLessThan(win.frames)
    expect(motionParts({ ...moving(), z: constant(1) }, base, win, 30)).toBeUndefined()
    expect(motionParts({ ...moving(), rot: constant(0.1) }, base, win, 30)).toBeUndefined()
  })
})

describe('snapSpan', () => {
  it('covers the fraction with an even whole-pixel span', () => {
    const [o, n] = snapSpan(0.1, 0.6, 1000)
    expect([o, n]).toEqual([100, 500])
    const [o2, n2] = snapSpan(0.1005, 0.6005, 1000)
    expect(o2).toBeLessThanOrEqual(100.5)
    expect(o2 + n2).toBeGreaterThanOrEqual(600.5)
    expect(n2 % 2).toBe(0)
  })

  it('stays inside the axis when rounding up to even', () => {
    // [0, 1] of a 1001.4 px axis: 1001 px is odd and cannot grow → shrinks to 1000.
    expect(snapSpan(0, 1, 1001.4)).toEqual([0, 1000])
    // ending at the edge with an odd size: grows backwards instead.
    expect(snapSpan(0.5, 1, 1001)).toEqual([499, 502])
    expect(snapSpan(0.5, 1, 1001)[0] + snapSpan(0.5, 1, 1001)[1]).toBeLessThanOrEqual(1001)
  })

  it('never returns less than 2 px', () => {
    expect(snapSpan(0.5, 0.5, 100)[1]).toBe(2)
  })
})

describe('warpReach', () => {
  const still = (z: number): ClipMotion => ({
    cx: constant(540),
    cy: constant(960),
    z: constant(z),
    rot: constant(0),
    opacity: constant(1),
  })
  const o = { W: 1080, H: 1920, S: 1, PW: 1296, PH: 2304, q: 1.2 }

  it('is the centred canvas window of a static zoom, padded by 2 px', () => {
    const r = warpReach(still(1.2), { start: 0, frames: 10, head: 0 }, 30, o)
    expect(r.x0).toBeCloseTo((108 - 2) / 1296, 9)
    expect(r.x1).toBeCloseTo((1188 + 2) / 1296, 9)
    expect(r.y0).toBeCloseTo((192 - 2) / 2304, 9)
    expect(r.y1).toBeCloseTo((2112 + 2) / 2304, 9)
  })

  it('unions every frame of a zoom-in (the widest frame wins) and clamps to the frame', () => {
    const m = {
      ...still(1),
      z: fromKeyframes(
        [
          { t: 0, value: 1, easing: 'linear' },
          { t: 1_000_000, value: 1.2, easing: 'linear' },
        ],
        1.2,
      ),
    }
    const r = warpReach(m, { start: 0, frames: 30, head: 0 }, 30, o)
    expect(r).toEqual({ x0: 0, y0: 0, x1: 1, y1: 1 })
    // a window starting late in the zoom only reaches the tighter crop.
    const late = warpReach(m, { start: 0, frames: 3, head: 27 }, 30, o)
    expect(late.x0).toBeGreaterThan(0.05)
    expect(late.x1).toBeLessThan(0.95)
  })
})

describe('a piece that glides and then rests', () => {
  const way = (from: number, to: number) => ({
    value: from,
    keyframes: [
      { t: 0, value: from, easing: 'linear' },
      { t: 500_000, value: to, easing: 'linear' },
    ],
  })
  const [from, to] = [500.3, 537.6]
  const layer = (over: object) => {
    const clips = [
      {
        id: 'glide',
        type: 'image',
        assetId: 'img',
        start: 500_000,
        duration: 1_000_000,
        fit: 'contain',
        transform: { x: way(from, to), scale: { value: 0.5 }, ...over },
      },
    ]
    const p = project([main([{ duration: 2_000_000 }]), { id: 'o', kind: 'overlay', clips }])
    return compileRender(p, ctx()).filterGraph
  }
  /** Shift to the right of a 3×3 kernel. */
  const shiftOf = (kernel: string): number => {
    const k = kernel.split('|').map(Number)
    expect(k.reduce((a, b) => a + b)).toBe(4096)
    return [0, 3, 6].reduce((sum, row) => sum + k[row]! - k[row + 2]!, 0) / 4096
  }

  it('is placed by fractions on the way, and on whole pixels where it rests', () => {
    const graph = layer({})
    const [moved] = filtersNamed(graph, 'convolution')
    const [lay] = filtersNamed(graph, 'overlay')
    const [cmds] = filtersNamed(graph, 'sendcmd')
    const pad = filtersNamed(graph, 'pad')[0]!
    const half = Number(pad.positional[0]) / 2
    const fps = 30
    const at = Array.from({ length: 30 }, (_, k) => {
      const sent = cmds!.options
        .c!.split(';')
        .map((c) => c.split(' '))
        .filter(([t, , plane]) => plane === '0m' && Number(t) <= k / fps)
      const by = shiftOf(sent.at(-1)?.[3] ?? moved!.options['0m']!)
      const x = evalExpr(lay!.options.x!, { t: 0.5 + k / fps })
      expect(x % 2).toBe(0)
      return { by, centre: x + by + half }
    })
    // The whole way is moved by less than a pixel, so that it ends on an even one.
    const off = at[29]!.centre - to
    expect(Math.abs(off)).toBeLessThanOrEqual(1)
    expect(at.slice(15).every(({ by }) => by === 0)).toBe(true)
    at.forEach(({ centre }, k) => {
      const want = from + (to - from) * Math.min(1, k / 15) + off
      expect(Math.abs(centre - want)).toBeLessThan(0.02)
    })
  })

  it('keeps the graph short for ten pieces that glide for a minute', () => {
    const long = 60_000_000
    const lanes = Array.from({ length: 10 }, (_, i) => ({
      id: `o${i}`,
      kind: 'overlay',
      clips: [
        {
          id: `g${i}`,
          type: 'image',
          assetId: 'img',
          start: 0,
          duration: long,
          fit: 'contain',
          transform: {
            x: {
              value: from,
              keyframes: [
                { t: 0, value: from },
                { t: long, value: 900 + i },
              ],
            },
            scale: { value: 0.2 },
          },
        },
      ],
    }))
    const p = project([main([{ duration: long }]), ...lanes])
    const c = ctx()
    const graph = compileRender(p, { ...c, settings: { ...c.settings, fps: 60 } }).filterGraph
    expect(graph.length).toBeLessThan(50_000)
    expect(filtersNamed(graph, 'perspective')).toHaveLength(10)
  })

  it('leaves a piece that never moves as it was', () => {
    const graph = layer({ x: { value: from } })
    expect(filtersNamed(graph, 'convolution')).toEqual([])
    expect(filtersNamed(graph, 'overlay')[0]!.options.x).toBe(`${from}*1-overlay_w/2`)
  })
})
