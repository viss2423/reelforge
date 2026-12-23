/**
 * Clip effects (pack `EffectPreset`s) evaluated on the CPU once per layer per frame.
 *
 * Parameters and curves come from core's effectparams.ts, which the render compiler uses too.
 *
 * Output is written into a caller-owned {@link EffectState} so the per-frame path never
 * allocates.
 */
import {
  blurInSigma,
  effectParams,
  FLASH_GAIN,
  FLASH_LIFT,
  flashLevel,
  SHAKE_WAVES,
  shakeEnvelope,
  shakeZoom,
  strobeGain,
  type EffectParams,
  type EffectPreset,
  type EffectRef,
} from '@reelforge/core'

export type EffectKind = EffectPreset['effect']

/** Accumulated effect outputs for one layer at one instant. */
export interface EffectState {
  /** Canvas-px translation. */
  dx: number
  dy: number
  /** Multiplicative scale. */
  scale: number
  /** Horizontal RGB split in canvas px (red right, blue left). */
  rgbSplit: number
  /** Exposure: colour × gain + lift (flash, strobe). */
  gain: number
  lift: number
  /** Gaussian sigma in canvas px (blurIn). */
  blur: number
  /** Glow: sigma (canvas px), strength, and the luma below which nothing glows. */
  glowSigma: number
  glowStrength: number
  glowThreshold: number
  /** Colour removed 0..1 (vhs). */
  desaturate: number
  /** Noise amplitude 0..1 either side (film grain, vhs; added to the adjustment grain). */
  grain: number
}

export function createEffectState(): EffectState {
  return {
    dx: 0,
    dy: 0,
    scale: 1,
    rgbSplit: 0,
    gain: 1,
    lift: 0,
    blur: 0,
    glowSigma: 0,
    glowStrength: 0,
    glowThreshold: 0,
    desaturate: 0,
    grain: 0,
  }
}

export function resetEffectState(s: EffectState): EffectState {
  s.dx = 0
  s.dy = 0
  s.scale = 1
  s.rgbSplit = 0
  s.gain = 1
  s.lift = 0
  s.blur = 0
  s.glowSigma = 0
  s.glowStrength = 0
  s.glowThreshold = 0
  s.desaturate = 0
  s.grain = 0
  return s
}

const TAU = Math.PI * 2

/** Resolved parameters, so the per-frame path does not read the pack again. */
const cache = new WeakMap<EffectPreset, { intensity: number; params: EffectParams }>()
function paramsOf(preset: EffectPreset, intensity: number): EffectParams {
  const hit = cache.get(preset)
  if (hit?.intensity === intensity) return hit.params
  const params = effectParams(preset, intensity)
  cache.set(preset, { intensity, params })
  return params
}

/**
 * Add one effect's contribution at `t` seconds after the effect window start, with
 * `intensity` 0..1, into `s`; `len` = window length in seconds. Effects compose:
 * translations add, scales and exposures multiply.
 */
export function applyEffect(
  preset: EffectPreset,
  t: number,
  intensity: number,
  s: EffectState,
  len = Infinity,
): void {
  if (intensity <= 0) return
  const P = paramsOf(preset, intensity)
  switch (preset.effect) {
    case 'shake': {
      const env = shakeEnvelope(t, len)
      const A = P.amplitude * env
      const w = TAU * P.frequency * t
      const [kx1, px1, kx2, px2] = SHAKE_WAVES.x
      const [ky1, py1, ky2, py2] = SHAKE_WAVES.y
      s.dx += A * (0.65 * Math.sin(w * kx1 + px1) + 0.35 * Math.sin(w * kx2 + px2))
      s.dy += A * (0.65 * Math.sin(w * ky1 + py1) + 0.35 * Math.sin(w * ky2 + py2))
      s.scale *= 1 + shakeZoom(P.amplitude) * env
      break
    }
    case 'zoomPulse':
      s.scale *= 1 + P.amount * (0.5 - 0.5 * Math.cos(TAU * P.frequency * t))
      break
    case 'beatZoom':
      s.scale *= 1 + P.amount * Math.exp(-(t % (60 / P.bpm)) / P.decay)
      break
    case 'rgbSplit':
      s.rgbSplit += P.offset
      break
    case 'flash': {
      const k = flashLevel(P, t)
      s.gain *= 1 + FLASH_GAIN * k
      s.lift += FLASH_LIFT * k
      break
    }
    case 'strobe':
      s.gain *= strobeGain(P, t)
      break
    case 'blurIn':
      s.blur = Math.max(s.blur, blurInSigma(P, t))
      break
    case 'vhs':
      s.rgbSplit += P.offset
      s.desaturate = Math.max(s.desaturate, 1 - P.saturation)
      s.grain += P.grain / (2 * 219)
      break
    case 'glow':
      s.glowSigma = Math.max(s.glowSigma, P.sigma)
      s.glowStrength = Math.min(1, s.glowStrength + P.amount)
      s.glowThreshold = P.threshold
      break
    case 'filmGrain':
      s.grain += P.grain / (2 * 219)
      break
  }
}

/**
 * Evaluate all of a clip's effects at clip-local time `local` (us) into `s` (reset first).
 * Effects outside their window contribute nothing. Unknown refs are skipped.
 */
export function evaluateEffects(
  effects: readonly EffectRef[],
  local: number,
  clipDuration: number,
  resolve: ((ref: string) => EffectPreset | undefined) | undefined,
  s: EffectState,
): EffectState {
  resetEffectState(s)
  if (!resolve) return s
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i]!
    const end = e.duration === undefined ? clipDuration : e.start + e.duration
    if (local < e.start || local >= end) continue
    const preset = resolve(e.ref)
    if (!preset) continue
    const len = (Math.min(end, clipDuration) - e.start) / 1e6
    applyEffect(preset, (local - e.start) / 1e6, e.intensity, s, len)
  }
  return s
}
