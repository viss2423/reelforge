/**
 * Clip effect parameters and curves, shared by the browser preview and the FFmpeg compiler so
 * both draw the same picture. Packs spell some parameters differently (`scale` 1.06 or `amount`
 * 0.06, `period` or `frequency`, times in us or seconds); {@link effectParams} reads them all.
 */
import type { EffectPreset } from './packs.ts'

/** Bright/dark changes stay at or below 3 a second (photosensitive seizure guidance). */
export const MAX_FLASH_HZ = 3

/** Exposure of a flash at full strength: colour × (1 + GAIN), then + LIFT. Never full white. */
export const FLASH_GAIN = 0.6
export const FLASH_LIFT = 0.06

/** Darkest point of a full-strength strobe: colour × (1 − STROBE_DEPTH). */
export const STROBE_DEPTH = 0.5

/** Noise strength (8-bit code values) of a `filmGrain` amount of 1. */
export const GRAIN_CODES = 32

export interface EffectParams {
  /** shake: canvas px. */
  amplitude: number
  /** Cycles a second (shake, zoomPulse, strobe; flash: 0 = once). */
  frequency: number
  /** zoomPulse, beatZoom: extra scale. flash, strobe, vhs, glow: strength 0..1. */
  amount: number
  bpm: number
  /** Seconds: beatZoom and flash fall-off, blurIn length. */
  decay: number
  /** Colour fringe in canvas px (rgbSplit, vhs). */
  offset: number
  /** Gaussian sigma in canvas px (blurIn, glow). */
  sigma: number
  /** glow: luma below this does not glow. */
  threshold: number
  /** Luma noise strength in 8-bit code values, peak to peak (filmGrain, vhs). */
  grain: number
  /** vhs: colour saturation multiplier. */
  saturation: number
}

/** Seconds from a value in seconds or us. */
const secondsOf = (v: number): number => (v > 60 ? v / 1e6 : v)

/** Parameters of `preset` at `intensity` 0..1, with every pack spelling resolved. */
export function effectParams(preset: EffectPreset, intensity: number): EffectParams {
  const get = (...names: string[]): number | undefined => {
    for (const n of names) {
      const v = preset.params[n]
      if (typeof v === 'number' && Number.isFinite(v)) return v
    }
    return undefined
  }
  const I = Math.max(0, Math.min(1, intensity))
  const scale = get('scale')
  const zoom = get('amount') ?? (scale === undefined ? undefined : scale - 1)
  const period = get('period')
  const frequency = get('frequency') ?? (period ? 1 / secondsOf(period) : undefined)
  const out: EffectParams = {
    amplitude: 0,
    frequency: 0,
    amount: 0,
    bpm: Math.max(1, get('bpm') ?? 120),
    decay: 0.12,
    offset: 0,
    sigma: 0,
    threshold: 0,
    grain: 0,
    saturation: 1,
  }
  switch (preset.effect) {
    case 'shake':
      out.amplitude = (get('amplitude') ?? 18) * I
      out.frequency = frequency ?? 14
      break
    case 'zoomPulse':
      out.amount = (zoom ?? 0.08) * I
      out.frequency = frequency ?? 2
      break
    case 'beatZoom':
      out.amount = (zoom ?? 0.12) * I
      out.decay = Math.max(0.01, secondsOf(get('decay') ?? 0.12))
      break
    case 'rgbSplit':
      out.offset = (get('offset', 'amount') ?? 10) * I
      break
    case 'flash':
      out.amount = Math.min(1, get('amount', 'brightness') ?? 0.8) * I
      out.decay = Math.max(0.03, secondsOf(get('decay', 'duration') ?? 0.25))
      out.frequency = Math.min(MAX_FLASH_HZ, frequency ?? 0)
      break
    case 'strobe':
      out.amount = Math.min(1, get('amount', 'dim') ?? 0.6) * I
      out.frequency = Math.min(MAX_FLASH_HZ, Math.max(0.1, frequency ?? MAX_FLASH_HZ))
      break
    case 'blurIn':
      out.sigma = (get('amount', 'radius') ?? 30) * I
      out.decay = Math.max(0.05, secondsOf(get('duration') ?? 0.5))
      break
    case 'vhs': {
      const k = Math.min(1, get('amount') ?? 1) * I
      out.amount = k
      out.offset = (get('chroma') ?? 3) * 2 * k
      out.grain = (get('noise') ?? 0.4) * GRAIN_CODES * k
      out.saturation = 1 - 0.18 * k
      break
    }
    case 'glow':
      out.amount = Math.min(1, get('amount', 'strength') ?? 0.6) * I
      out.sigma = get('radius') ?? 24
      out.threshold = Math.max(0, Math.min(0.9, (get('threshold') ?? 0.6) / 2))
      break
    case 'filmGrain': {
      const a = get('amount') ?? 18
      out.grain = (a <= 1 ? a * GRAIN_CODES : a) * I
      break
    }
  }
  return out
}

/** 0..1 envelope of a flash `t` seconds after its window started. */
export function flashLevel(p: EffectParams, t: number): number {
  const phase = p.frequency > 0 ? t % (1 / p.frequency) : t
  return p.amount * Math.exp(-phase / p.decay)
}

/** Exposure multiplier of a strobe `t` seconds after its window started (starts at 1). */
export const strobeGain = (p: EffectParams, t: number): number =>
  1 - STROBE_DEPTH * p.amount * (0.5 - 0.5 * Math.cos(2 * Math.PI * p.frequency * t))

/** blurIn sigma (canvas px) `t` seconds after its window started. */
export const blurInSigma = (p: EffectParams, t: number): number =>
  t >= p.decay ? 0 : p.sigma * (1 - t / p.decay) ** 2

/** 100 ms attack/release of a shake (seconds; `len` = window length), so it never pops in. */
export const shakeEnvelope = (t: number, len: number): number =>
  Math.max(0, Math.min(1, t / 0.1, (len - t) / 0.1))

/** The two sines of each shake axis: frequency multiplier and phase. */
export const SHAKE_WAVES = {
  x: [1, 0, 1.73, 1.3],
  y: [1.21, 0.7, 2.03, 2.1],
} as const satisfies Record<'x' | 'y', readonly [number, number, number, number]>

/** Zoom that hides the frame edge while shaking by `amplitude` canvas px. */
export const shakeZoom = (amplitude: number): number => (2.2 * amplitude) / 1080

/**
 * `eq` filter values for RGB × `gain` + `lift` (0..1) on BT.709 limited-range video: the same
 * result as doing the arithmetic on RGB, without leaving YUV.
 */
export const EQ_BLACK = 16 / 255
export const EQ_RANGE = 219 / 255
export function exposureEq(gain: string, lift: string): Record<string, string> {
  return {
    contrast: gain,
    brightness: `(${gain}-1)*${(0.5 - EQ_BLACK).toFixed(6)}+${EQ_RANGE.toFixed(6)}*(${lift})`,
    saturation: gain,
    // Anything but exactly 1 keeps eq off its fast path, which rounds brightness to 1 %.
    gamma: '1.0001',
    eval: 'frame',
  }
}
