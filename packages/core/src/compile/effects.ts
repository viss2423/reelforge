/**
 * Clip effects (EffectPreset.effect) → FFmpeg.
 *
 * Effects split into two families:
 * - MOTION effects (shake, zoomPulse, beatZoom) contribute offset/zoom signals to the clip's
 *   geometry stage, so they cost one warp no matter how many are stacked and never reveal
 *   borders (shake adds just enough zoom to hide them);
 * - PIXEL effects are filters on the clip stream with an `enable='between(t,a,b)'` window
 *   (t = clip-local time), bypassed outside their window.
 *
 * Parameters, defaults and curves live in ../effectparams.ts, which the browser preview reads
 * too. Sizes are canvas pixels at 1080 width × export scale.
 *
 * | effect                     | implementation                                             |
 * | -------------------------- | ---------------------------------------------------------- |
 * | shake, zoomPulse, beatZoom | geometry offset / zoom                                     |
 * | rgbSplit                   | chromashift (colour fringes, brightness stays sharp)       |
 * | flash, strobe              | eq as an exposure change; never white, at most 3 a second  |
 * | blurIn                     | gblur, sigma eased out via sendcmd                         |
 * | vhs                        | chromashift + noise + eq saturation                        |
 * | glow                       | ¼-res blurred highlights, screen-blended (luma)            |
 * | filmGrain                  | temporal luma noise                                        |
 */
import type { EffectRef } from '../schema.ts'
import type { EffectPreset } from '../packs.ts'
import {
  blurInSigma,
  effectParams,
  exposureEq,
  FLASH_GAIN,
  FLASH_LIFT,
  SHAKE_WAVES,
  shakeEnvelope,
  shakeZoom,
  STROBE_DEPTH,
} from '../effectparams.ts'
import { sampledCommands, sendcmdFilter } from './cmd.ts'
import { num } from './expr.ts'
import { filter } from './escape.ts'
import type { Graph } from './graph.ts'
import { constant, mul, add, type Signal } from './signal.ts'

/** Effect + its resolved preset and absolute (clip-relative) window. */
export interface ResolvedEffect {
  ref: EffectRef
  preset: EffectPreset
  /** Clip-relative window in us. */
  start: number
  end: number
}

/** Resolve a clip's effect refs, dropping unknown refs and empty windows. */
export function resolveEffects(
  effects: readonly EffectRef[],
  clipDuration: number,
  resolve: (ref: string) => EffectPreset | undefined,
): ResolvedEffect[] {
  const out: ResolvedEffect[] = []
  for (const ref of effects) {
    const preset = resolve(ref.ref)
    if (!preset || ref.intensity <= 0) continue
    const start = Math.min(ref.start, clipDuration)
    const end = Math.min(clipDuration, start + (ref.duration ?? clipDuration))
    if (end <= start) continue
    out.push({ ref, preset, start, end })
  }
  return out
}

/** Motion contributions in canvas px (1080 space) and zoom multipliers. */
export interface Motion {
  dx: Signal
  dy: Signal
  zoom: Signal
}

const envelopeExpr = (local: string, len: number): string =>
  `max(0,min(min(1,${local}/0.1),(${num(len / 1e6)}-${local})/0.1))`

/** Windowed signal helper: `inner(localSeconds)` inside [start,end], `outside` elsewhere. */
function inWindow(
  e: ResolvedEffect,
  outside: number,
  exprFn: (local: string) => string,
  atFn: (localUs: number) => number,
): Signal {
  const a = num(e.start / 1e6)
  const b = num(e.end / 1e6)
  return {
    constant: undefined,
    expr: (t) => `if(between(${t},${a},${b}),${exprFn(`(${t}-${a})`)},${num(outside)})`,
    at: (us) => (us >= e.start && us <= e.end ? atFn(us - e.start) : outside),
  }
}

const TAU = 2 * Math.PI

/** Combined geometry motion of the clip's motion effects. */
export function effectMotion(effects: readonly ResolvedEffect[]): Motion {
  const dx: Signal[] = []
  const dy: Signal[] = []
  const zoom: Signal[] = []
  for (const e of effects) {
    const P = effectParams(e.preset, e.ref.intensity)
    const len = e.end - e.start
    switch (e.preset.effect) {
      case 'shake': {
        const A = P.amplitude
        const f = P.frequency
        const wave = ([k1, p1, k2, p2]: readonly [number, number, number, number]) => ({
          expr: (l: string) =>
            `${num(A)}*${envelopeExpr(l, len)}*(0.65*sin(${num(TAU * f * k1)}*${l}+${num(p1)})+0.35*sin(${num(TAU * f * k2)}*${l}+${num(p2)}))`,
          at: (us: number) =>
            A *
            shakeEnvelope(us / 1e6, len / 1e6) *
            (0.65 * Math.sin(TAU * f * k1 * (us / 1e6) + p1) +
              0.35 * Math.sin(TAU * f * k2 * (us / 1e6) + p2)),
        })
        const wx = wave(SHAKE_WAVES.x)
        const wy = wave(SHAKE_WAVES.y)
        dx.push(inWindow(e, 0, wx.expr, wx.at))
        dy.push(inWindow(e, 0, wy.expr, wy.at))
        // Enough extra zoom that a 1080-wide cover frame never shows an edge.
        const z = shakeZoom(A)
        zoom.push(
          inWindow(
            e,
            1,
            (l) => `(1+${num(z)}*${envelopeExpr(l, len)})`,
            (us) => 1 + z * shakeEnvelope(us / 1e6, len / 1e6),
          ),
        )
        break
      }
      case 'zoomPulse': {
        const a = P.amount
        const w = TAU * P.frequency
        zoom.push(
          inWindow(
            e,
            1,
            (l) => `(1+${num(a / 2)}*(1-cos(${num(w)}*${l})))`,
            (us) => 1 + (a / 2) * (1 - Math.cos((w * us) / 1e6)),
          ),
        )
        break
      }
      case 'beatZoom': {
        const a = P.amount
        const period = 60 / P.bpm
        const decay = P.decay
        zoom.push(
          inWindow(
            e,
            1,
            (l) => `(1+${num(a)}*exp(-mod(${l},${num(period)})/${num(decay)}))`,
            (us) => 1 + a * Math.exp(-((us / 1e6) % period) / decay),
          ),
        )
        break
      }
      default:
        break
    }
  }
  return { dx: add(...dx), dy: add(...dy), zoom: zoom.length ? mul(...zoom) : constant(1) }
}

/** True when any effect contributes motion. */
export const hasMotion = (effects: readonly ResolvedEffect[]): boolean =>
  effects.some((e) => ['shake', 'zoomPulse', 'beatZoom'].includes(e.preset.effect))

/**
 * Apply pixel effects to `label` (clip-local time). `scale` = export px per canvas px.
 * `size` is the stream's pixel size when known (needed for glow's blend).
 */
export function applyPixelEffects(
  g: Graph,
  label: string,
  effects: readonly ResolvedEffect[],
  o: { fps: number; scale: number; size?: { w: number; h: number } },
): string {
  let cur = label
  for (const e of effects) {
    const P = effectParams(e.preset, e.ref.intensity)
    const S = o.scale
    const a = e.start / 1e6
    const b = e.end / 1e6
    const enable = `between(t,${num(a)},${num(b)})`
    const local = `(t-${num(a)})`
    // chromashift moves the half-size chroma planes: 1 step = 2 luma px.
    const fringe = (): string => {
      const d = Math.max(1, Math.round((P.offset * S) / 2))
      return filter('chromashift', { cbh: -d, crh: d, enable })
    }
    const grain = (): string =>
      filter('noise', { c0s: Math.max(1, Math.round(P.grain)), c0f: 't+u', enable })
    switch (e.preset.effect) {
      case 'rgbSplit':
        cur = g.chain(cur, [fringe()])
        break
      case 'flash': {
        const phase = P.frequency > 0 ? `mod(${local},${num(1 / P.frequency)})` : local
        const level = `${num(P.amount)}*exp(-${phase}/${num(P.decay)})`
        cur = g.chain(cur, [
          filter('eq', {
            ...exposureEq(`(1+${num(FLASH_GAIN)}*${level})`, `${num(FLASH_LIFT)}*${level}`),
            enable,
          }),
        ])
        break
      }
      case 'blurIn': {
        const id = `gblur@${g.label('fx')}`
        const len = Math.min(e.end - e.start, P.decay * 1e6)
        // gblur keeps the vertical sigma it started with unless it is told as well.
        const cmds = ['sigma', 'sigmaV'].flatMap((command) =>
          sampledCommands({
            target: id,
            command,
            signal: {
              constant: undefined,
              expr: () => '0',
              at: (us) => Math.max(0.01, S * blurInSigma(P, us / 1e6)),
            },
            fromUs: 0,
            toUs: len,
            fps: o.fps,
            offsetUs: e.start,
            format: (v) => num(v, 2),
          }),
        )
        cur = g.chain(cur, [
          sendcmdFilter(cmds),
          filter(id, {
            sigma: Math.max(0.01, P.sigma * S),
            steps: 2,
            enable: `between(t,${num(a)},${num(a + len / 1e6)})`,
          }),
        ])
        break
      }
      case 'vhs':
        cur = g.chain(cur, [
          fringe(),
          grain(),
          filter('eq', { saturation: num(P.saturation), enable }),
        ])
        break
      case 'glow': {
        if (!o.size || P.amount <= 0) break
        const r = Math.max(1, (P.sigma * S) / 4)
        const [main, src] = g.pair(cur)
        const floor = num(16 + 219 * P.threshold)
        // Blur a quarter-resolution copy: 16× fewer pixels, visually identical for a glow.
        const blurred = g.chain(src, [
          `scale=${Math.max(2, Math.round(o.size.w / 8) * 2)}:${Math.max(2, Math.round(o.size.h / 8) * 2)}:flags=fast_bilinear`,
          filter('gblur', { sigma: r, steps: 2 }),
          // Only the lights glow, so the shadows keep their depth.
          filter('lutyuv', { y: `clip((val-${floor})/${num(1 - P.threshold)},0,255)` }),
          `scale=${o.size.w}:${o.size.h}:flags=bilinear`,
        ])
        cur = g.add(
          [main, blurred],
          [filter('blend', { c0_mode: 'screen', c0_opacity: P.amount, enable })],
        )[0]!
        break
      }
      case 'strobe':
        cur = g.chain(cur, [
          filter('eq', {
            ...exposureEq(
              `(1-${num(STROBE_DEPTH * P.amount)}*(0.5-0.5*cos(${num(TAU * P.frequency)}*${local})))`,
              '0',
            ),
            enable,
          }),
        ])
        break
      case 'filmGrain':
        if (P.grain > 0) cur = g.chain(cur, [grain()])
        break
      default:
        break
    }
  }
  return cur
}
