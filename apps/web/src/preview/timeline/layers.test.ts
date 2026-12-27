import { EffectPreset, SHAKE_WAVES, type AnimationPreset, type Easing } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { applyEffect, createEffectState, evaluateEffects } from '../effects/effects.ts'
import { image, sticker, video } from '../test/model.ts'
import {
  AUTO_MOTION_ZOOM,
  computeLayer,
  createLayerState,
  displayToTexture,
  quadToCanvas,
  trueShape,
  type SourceInfo,
} from './layers.ts'

const S = 1_000_000
const portrait: SourceInfo = { width: 540, height: 960, rotation: 0 }
const landscape: SourceInfo = { width: 960, height: 540, rotation: 0 }
const kf = (t: number, value: number, easing: Easing = 'linear') => ({ t, value, easing })

const corners = (m: Float32Array) => ({
  tl: quadToCanvas(m, -0.5, -0.5),
  br: quadToCanvas(m, 0.5, 0.5),
})

const close = (a: readonly number[], b: readonly number[], eps = 1e-3) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, -Math.log10(eps)))

describe('computeLayer geometry', () => {
  it('cover of a 9:16 source fills the canvas exactly', () => {
    const L = computeLayer(video(), 0, portrait, {}, createLayerState())
    const { tl, br } = corners(L.m)
    close(tl, [0, 0])
    close(br, [1080, 1920])
    expect(L.opacity).toBe(1)
    expect(L.texelsPerPx).toBeCloseTo(0.5)
  })

  it('a photo gliding along its top edge leaves no line there, whatever its copy was rounded to', () => {
    // 71 × 130 is sent as 72 × 130, 1125 × 2436 as 998 × 2160.
    for (const [w, h, cw, ch] of [
      [71, 130, 72, 130],
      [1125, 2436, 998, 2160],
    ] as const) {
      const half = (1080 * h) / w / 2
      const still = { value: 0, keyframes: [] }
      const clip = image({
        fit: 'cover',
        transform: {
          x: { ...still, value: 540 },
          y: { value: 960, keyframes: [kf(0, half), kf(2 * S, half * 1.09)] },
          scale: { value: 1, keyframes: [kf(0, 1), kf(2 * S, 1.09)] },
          rotation: still,
          opacity: { ...still, value: 1 },
          flipH: false,
          flipV: false,
        },
      })
      const copy: SourceInfo = { width: cw, height: ch, rotation: 0 }
      for (const t of [0, S, 2 * S - 1]) {
        const info = trueShape(copy, { width: w, height: h })
        const { tl } = corners(computeLayer(clip, t, info, {}, createLayerState()).m)
        expect(tl[1]).toBeCloseTo(0, 1)
        expect(tl[0]).toBeLessThanOrEqual(0.01)
      }
    }
    // Another shape (held upright, or a size that was wrong): the picture itself counts.
    expect(trueShape(landscape, { width: 1080, height: 1920 })).toBe(landscape)
    expect(trueShape(portrait, undefined)).toBe(portrait)
  })

  it('cover vs contain vs fill for a 16:9 source', () => {
    const cover = computeLayer(video({ fit: 'cover' }), 0, landscape, {}, createLayerState())
    expect(cover.height).toBeCloseTo(1920)
    expect(cover.width).toBeCloseTo((1920 * 960) / 540)
    const contain = computeLayer(video({ fit: 'contain' }), 0, landscape, {}, createLayerState())
    expect(contain.width).toBeCloseTo(1080)
    expect(contain.height).toBeCloseTo(607.5)
    const { tl } = corners(contain.m)
    close(tl, [0, 960 - 607.5 / 2])
    const fill = computeLayer(video({ fit: 'fill' }), 0, landscape, {}, createLayerState())
    expect([fill.width, fill.height]).toEqual([1080, 1920])
  })

  it('crop narrows the UV rect and refits the cropped region', () => {
    const L = computeLayer(
      video({ fit: 'contain', crop: { left: 0.25, right: 0.25, top: 0, bottom: 0 } }),
      0,
      landscape,
      {},
      createLayerState(),
    )
    close([...L.uv], [0.25, 0, 0.75, 1])
    // cropped 480x540 contain-fitted into 1080x1920 → width-limited
    expect(L.width).toBeCloseTo(1080)
    expect(L.height).toBeCloseTo(1215)
  })

  it('applies keyframed transform (position, scale, rotation, opacity) at local time', () => {
    const clip = video({
      transform: {
        x: { value: 540, keyframes: [kf(0, 0), kf(S, 1080)] },
        y: { value: 960, keyframes: [] },
        scale: { value: 0.5, keyframes: [] },
        rotation: { value: 90, keyframes: [] },
        opacity: { value: 1, keyframes: [kf(0, 0), kf(S, 1)] },
        flipH: false,
        flipV: false,
      },
    })
    const L = computeLayer(clip, S / 2, portrait, {}, createLayerState())
    expect(L.opacity).toBeCloseTo(0.5)
    expect(L.width).toBeCloseTo(540)
    // rotated 90° clockwise: top-left of content lands at top-right of its box
    const tl = quadToCanvas(L.m, -0.5, -0.5)
    close(tl, [540 + 480, 960 - 270])
  })

  it('flipH mirrors in place', () => {
    const L = computeLayer(
      video({ transform: { flipH: true } }),
      0,
      portrait,
      {},
      createLayerState(),
    )
    close(quadToCanvas(L.m, -0.5, -0.5), [1080, 0])
    // mirroring flips the orientation (determinant sign) of the layer matrix
    const det = (m: Float32Array) => m[0]! * m[3]! - m[1]! * m[2]!
    const plain = computeLayer(video(), 0, portrait, {}, createLayerState())
    expect(Math.sign(det(L.m))).toBe(-Math.sign(det(plain.m)))
  })

  it('honours display rotation (portrait phone video stored landscape)', () => {
    const L = computeLayer(
      video(),
      0,
      { width: 960, height: 540, rotation: 90 },
      {},
      createLayerState(),
    )
    expect(L.rotation).toBe(90)
    close([L.width, L.height], [1080, 1920])
    expect(displayToTexture(0, 0, 90)).toEqual([0, 1])
    expect(displayToTexture(1, 0, 90)).toEqual([0, 0])
    expect(displayToTexture(0, 0, 180)).toEqual([1, 1])
    expect(displayToTexture(0, 0, 270)).toEqual([1, 0])
  })

  it('image auto motion zooms and pans without exposing borders', () => {
    const zin = image({ autoMotion: 'zoomIn', duration: 2 * S })
    expect(computeLayer(zin, 0, portrait, {}, createLayerState()).width).toBeCloseTo(1080)
    expect(computeLayer(zin, 2 * S, portrait, {}, createLayerState()).width).toBeCloseTo(
      1080 * AUTO_MOTION_ZOOM,
    )
    const pan = image({ autoMotion: 'panLeft', duration: 2 * S })
    for (const t of [0, S, 2 * S]) {
      const L = computeLayer(pan, t, portrait, {}, createLayerState())
      const { tl, br } = corners(L.m)
      expect(tl[0]).toBeLessThanOrEqual(1e-3)
      expect(br[0]).toBeGreaterThanOrEqual(1080 - 1e-3)
    }
    const start = corners(computeLayer(pan, 0, portrait, {}, createLayerState()).m).tl[0]
    const end = corners(computeLayer(pan, 2 * S, portrait, {}, createLayerState()).m).tl[0]
    expect(end).toBeLessThan(start) // moves left
  })

  it('stickers use natural size and pack animations', () => {
    const pop: AnimationPreset = {
      id: 'pop',
      name: 'Pop',
      trendScore: 50,
      tags: [],
      kind: 'in',
      perCharacter: false,
      tracks: {
        scale: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 1, value: 1, easing: 'linear' },
        ],
        opacity: [
          { t: 0, value: 0, easing: 'linear' },
          { t: 1, value: 1, easing: 'linear' },
        ],
      },
    }
    const s = sticker({ animationIn: { ref: 'builtin/pop', duration: 400_000 } })
    const ctx = { resolveAnimation: (r: string) => (r === 'builtin/pop' ? pop : undefined) }
    const src: SourceInfo = { width: 200, height: 100, rotation: 0 }
    const mid = computeLayer(s, 200_000, src, ctx, createLayerState())
    expect(mid.width).toBeCloseTo(100)
    expect(mid.opacity).toBeCloseTo(0.5)
    const after = computeLayer(s, 600_000, src, ctx, createLayerState())
    expect(after.width).toBeCloseTo(200)
    expect(after.opacity).toBe(1)
    const big = computeLayer(
      s,
      S,
      { width: 4000, height: 1000, rotation: 0 },
      {},
      createLayerState(),
    )
    expect(big.width).toBeCloseTo(1080)
  })

  it('does not allocate per call', () => {
    const L = createLayerState()
    const clip = video()
    const m = L.m
    for (let i = 0; i < 100; i++) computeLayer(clip, i * 1000, portrait, {}, L)
    expect(L.m).toBe(m)
  })
})

describe('effects', () => {
  const preset = (effect: EffectPreset['effect'], params: Record<string, number> = {}) =>
    EffectPreset.parse({ id: effect, name: effect, effect, params })

  const at = (p: EffectPreset, t: number, intensity = 1, len?: number) => {
    const s = createEffectState()
    applyEffect(p, t, intensity, s, len)
    return s
  }

  it('shake is bounded, starts and ends still, and hides its edges with zoom', () => {
    expect(at(preset('shake'), 0, 1, 2)).toMatchObject({ dx: 0, dy: 0, scale: 1 })
    let max = 0
    for (let t = 0; t < 2; t += 0.01) {
      const st = at(preset('shake', { amplitude: 10 }), t, 0.5, 2)
      max = Math.max(max, Math.abs(st.dx), Math.abs(st.dy))
      expect(540 * (st.scale - 1)).toBeGreaterThanOrEqual(Math.abs(st.dx) - 1e-9)
    }
    expect(max).toBeLessThanOrEqual(5 + 1e-9)
    expect(max).toBeGreaterThan(3)
  })

  it('shake is deterministic: the same time gives the same offset in any order', () => {
    const p = preset('shake')
    const times = [0.4, 0.73, 1, 1.37]
    const forward = times.map((t) => at(p, t, 1, 2))
    const back = times.toReversed().map((t) => at(p, t, 1, 2))
    expect(back.toReversed()).toEqual(forward)
    // At 1 s the start and end easing is over: 18 px at 14 Hz.
    const { x, y } = SHAKE_WAVES
    const wave = ([k1, p1, k2, p2]: readonly [number, number, number, number]) =>
      18 *
      (0.65 * Math.sin(2 * Math.PI * k1 * 14 + p1) + 0.35 * Math.sin(2 * Math.PI * k2 * 14 + p2))
    expect(forward[2]!.dx).toBeCloseTo(wave(x), 6)
    expect(forward[2]!.dy).toBeCloseTo(wave(y), 6)
  })

  it('flash fades out and strobe dims and comes back', () => {
    const f = preset('flash', { amount: 1, decay: 0.15 })
    const [start, later, gone] = [at(f, 0), at(f, 0.15), at(f, 1.5)]
    expect(start.gain).toBeCloseTo(1.6)
    expect(later.gain).toBeCloseTo(1 + 0.6 / Math.E)
    expect(later.lift).toBeCloseTo(start.lift / Math.E)
    expect(gone.gain).toBeCloseTo(1, 3)
    const st = preset('strobe', { amount: 1, frequency: 2 })
    expect(at(st, 0).gain).toBeCloseTo(1)
    expect(at(st, 0.25).gain).toBeCloseTo(0.5)
    expect(at(st, 0.5).gain).toBeCloseTo(1)
  })

  it('zooms peak on time and blurIn clears', () => {
    expect(at(preset('zoomPulse'), 0.25).scale).toBeCloseTo(1.08) // 2 Hz
    expect(at(preset('beatZoom', { bpm: 60 }), 1).scale).toBeCloseTo(1.12) // on the beat
    expect(at(preset('blurIn'), 0).blur).toBeCloseTo(30)
    expect(at(preset('blurIn'), 0.25).blur).toBeCloseTo(7.5)
    expect(at(preset('blurIn'), 0.5).blur).toBe(0)
  })

  it('flash and strobe never reach white or black, nor exceed three changes a second', () => {
    const f = at(preset('flash', { amount: 1 }), 0)
    expect(0.46 * f.gain + f.lift).toBeLessThan(0.95)
    for (const p of [preset('strobe', { frequency: 8 }), preset('flash', { frequency: 12 })]) {
      const gains = Array.from({ length: 121 }, (_, i) => at(p, i / 60).gain)
      expect(Math.min(...gains)).toBeGreaterThanOrEqual(0.45)
      let peaks = 0
      for (let i = 1; i < 120; i++)
        if (gains[i]! > gains[i - 1]! && gains[i]! >= gains[i + 1]!) peaks++
      expect(peaks / 2).toBeLessThanOrEqual(3)
    }
  })

  it('reads the names and units packs use', () => {
    expect(at(preset('zoomPulse', { scale: 1.06, period: 1_000_000 }), 0.5).scale).toBeCloseTo(1.06)
    const soft = at(preset('beatZoom', { scale: 1.06, decay: 180_000 }), 0.4)
    expect(soft.scale).toBeLessThan(1.01) // the punch lets go between beats
    expect(at(preset('filmGrain', { amount: 0.6 }), 0).grain).toBeGreaterThan(0.02)
    expect(at(preset('blurIn', { radius: 24, duration: 400_000 }), 0.4).blur).toBe(0)
  })

  it('evaluateEffects honours windows, intensity and unknown refs', () => {
    const presets: Record<string, EffectPreset> = {
      'p/split': preset('rgbSplit'),
      'p/grain': preset('filmGrain'),
    }
    const s = createEffectState()
    const effects = [
      { id: 'e1', ref: 'p/split', start: 0, duration: S, intensity: 0.5 },
      { id: 'e2', ref: 'p/grain', start: S, intensity: 1 },
      { id: 'e3', ref: 'p/missing', start: 0, intensity: 1 },
    ]
    evaluateEffects(effects, S / 2, 3 * S, (r) => presets[r], s)
    expect(s.rgbSplit).toBe(5)
    expect(s.grain).toBe(0)
    evaluateEffects(effects, 2 * S, 3 * S, (r) => presets[r], s)
    expect(s.rgbSplit).toBe(0)
    expect(s.grain).toBeCloseTo(18 / 438)
    evaluateEffects(effects, 2 * S, 3 * S, undefined, s)
    expect(s.grain).toBe(0)
  })
})
