import { Graph, joinTransition, TransitionType } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { HAS_FFMPEG, ffmpegRaw } from '../test/ffmpeg.ts'
import {
  TRANSITION_GLSL,
  TRANSITION_ID,
  hblurApprox,
  transitionRef,
  type TransitionInputs,
} from './transitions.ts'

const W = 64
const H = 48
const FPS = 10

const plane = (f: (x: number, y: number) => number): Uint8Array => {
  const p = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) p[y * W + x] = f(x, y)
  return p
}
const inputs = (a: Uint8Array, b: Uint8Array): TransitionInputs => ({
  w: W,
  h: H,
  max: 255,
  a: (x, y) => a[y * W + x]!,
  b: (x, y) => b[y * W + x]!,
})

/** Drawn with our own curves (core transitionparams.ts) instead of a plain xfade. */
const WHIP_WAYS = ['whip', 'whipright', 'whipup', 'whipdown'] as const
const OWN = [
  ...WHIP_WAYS,
  'flash',
  'fadewhite',
  'dissolve',
  'zoomin',
  'glitch',
  'spin',
] as const
const STANDARD = TransitionType.options.filter((t) => !(OWN as readonly string[]).includes(t))

describe('transition reference', () => {
  const A = plane((x, y) => (x * 7 + y * 3) % 256)
  const B = plane((x, y) => 255 - ((x * 5 + y * 11) % 256))
  const I = inputs(A, B)

  it('every type is pure A at progress 1 and pure B at progress 0 (where defined)', () => {
    for (const t of TransitionType.options) {
      if (t === 'squeezeh' || t === 'squeezev') continue // xfade divides by progress
      for (let y = 1; y < H; y += 7) {
        for (let x = 1; x < W; x += 5) {
          expect(transitionRef(t, I, x, y, 0, 1), `${t} A`).toBeCloseTo(A[y * W + x]!, 6)
          // xfade itself never fully reaches B for these at the last sample
          if (t === 'hblur' || t === 'pixelize' || t === 'radial') continue
          expect(transitionRef(t, I, x, y, 0, 0), `${t} B`).toBeCloseTo(B[y * W + x]!, 6)
        }
      }
    }
  })

  it('no transition blanks the picture to white', () => {
    // mid-grey clips: a frame near 255 would be a white flash
    const grey = inputs(
      plane(() => 118),
      plane(() => 118),
    )
    for (const t of TransitionType.options) {
      for (let k = 0; k <= 12; k++) {
        expect(transitionRef(t, grey, 20, 20, 0, 1 - k / 12), `${t} ${k}`).toBeLessThan(245)
      }
    }
  })

  it('spin never uncovers a corner', () => {
    // an edge sample would repeat the border: mark it
    const framed = inputs(
      plane((x, y) => (x === 0 || y === 0 || x === W - 1 || y === H - 1 ? 255 : 0)),
      plane((x, y) => (x === 0 || y === 0 || x === W - 1 || y === H - 1 ? 255 : 0)),
    )
    for (let k = 2; k < 11; k++) {
      let edge = 0
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++)
          if (transitionRef('spin', framed, x, y, 0, 1 - k / 12) > 128) edge++
      expect(edge, `frame ${k}`).toBeLessThan(2 * (W + H))
    }
  })

  it('GPU hblur approximation stays close to the exact running box', () => {
    const smooth = inputs(
      plane((x, y) => 128 + 100 * Math.sin(x / 6) * Math.cos(y / 9)),
      plane((x, y) => 128 + 90 * Math.cos(x / 5 + y / 13)),
    )
    let worst = 0
    for (const p of [0.9, 0.75, 0.5, 0.25]) {
      for (let y = 0; y < H; y += 3) {
        for (let x = 0; x < W; x++) {
          const d = Math.abs(
            hblurApprox(smooth, x, y, 0, p) - transitionRef('hblur', smooth, x, y, 0, p),
          )
          worst = Math.max(worst, d)
        }
      }
    }
    expect(worst).toBeLessThan(3)
  })

  it('GLSL has a case for every transition id', () => {
    for (const t of TransitionType.options) {
      expect(TRANSITION_GLSL, `GLSL case for ${t}`).toContain(`case ${TRANSITION_ID[t]}:`)
    }
  })
})

describe.skipIf(!HAS_FFMPEG)('transition reference vs FFmpeg xfade', () => {
  const src = (expr: string) => `nullsrc=s=${W}x${H}:r=${FPS}:d=2,format=gray,geq=lum='${expr}'`
  const aExpr = 'mod(X*7+Y*3\\,256)'
  const bExpr = '128+100*sin(X/5)*cos(Y/7)'

  /** Run xfade (1 s at offset 1 s) and return all output frames as gray planes. */
  const run = (t: TransitionType): Uint8Array[] => {
    const raw = ffmpegRaw([
      '-f',
      'lavfi',
      '-i',
      src(aExpr),
      '-f',
      'lavfi',
      '-i',
      src(bExpr),
      '-filter_complex',
      `[0][1]xfade=transition=${t}:duration=1:offset=1,format=gray`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ])
    const frames: Uint8Array[] = []
    for (let o = 0; o + W * H <= raw.byteLength; o += W * H) {
      frames.push(new Uint8Array(raw.buffer, raw.byteOffset + o, W * H))
    }
    return frames
  }

  it.each(STANDARD)('%s matches xfade within 1 LSB', (t) => {
    const frames = run(t)
    expect(frames.length).toBe(3 * FPS)
    const I = inputs(frames[0]!, frames[frames.length - 1]!)
    let bad = 0
    let total = 0
    for (const k of [1, 3, 5, 7, 9]) {
      // xfade computes progress in float32: 1.f - (float)k / n
      const progress = Math.fround(1 - Math.fround(k / FPS))
      const out = frames[FPS + k]!
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const ref = Math.trunc(Math.min(255, Math.max(0, transitionRef(t, I, x, y, 0, progress))))
          if (Math.abs(ref - out[y * W + x]!) > 1) bad++
          total++
        }
      }
    }
    expect(bad / total).toBeLessThanOrEqual(0.001)
  })

  /** The compiler's own graph for `t`, in 4:2:0 like an export; luma planes of the overlap. */
  const exported = (t: TransitionType, n: number): Uint8Array[] => {
    const g = new Graph()
    const smooth = (e: string) =>
      `nullsrc=s=${W}x${H}:r=30:d=1,format=gray,geq=lum='${e}',format=yuv420p,settb=1/30`
    const a = g.source([smooth('128+90*sin(X/7+Y/11)')])
    const b = g.source([smooth('120+80*cos(X/9-Y/8)')])
    const out = joinTransition(g, a, b, t, { offset: 30 - n, frames: n, w: W, h: H, fps: 30 })
    const raw = ffmpegRaw([
      '-filter_complex',
      g.toString(),
      '-map',
      `[${out}]`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'yuv420p',
      'pipe:1',
    ])
    const size = (W * H * 3) / 2
    expect(raw.byteLength / size, 'output frames').toBe(60 - n)
    return Array.from(
      { length: 60 - n },
      (_, i) => new Uint8Array(raw.buffer, raw.byteOffset + i * size, W * H),
    )
  }

  it.each(OWN)('%s: the export draws what the preview draws', (t) => {
    for (const n of [12, 7, 1]) {
      const frames = exported(t, n)
      const full = (f: Uint8Array) => (x: number, y: number) => ((f[y * W + x]! - 16) * 255) / 219
      const I: TransitionInputs = {
        w: W,
        h: H,
        max: 255,
        a: full(frames[0]!),
        b: full(frames.at(-1)!),
      }
      for (let k = 0; k < n; k++) {
        const out = full(frames[30 - n + k]!)
        let sum = 0
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const ref = Math.min(255, Math.max(0, transitionRef(t, I, x, y, 0, 1 - k / n)))
            sum += Math.abs(ref - Math.min(255, Math.max(0, out(x, y))))
          }
        }
        // the whip's blur is a sampled Gaussian here and a recursive one in FFmpeg
        expect(sum / (W * H), `${t} frame ${k}/${n}`).toBeLessThan(
          (WHIP_WAYS as readonly string[]).includes(t) ? 6 : 2,
        )
      }
    }
  })
})
