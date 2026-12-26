/**
 * The sound effects of Auto edit: a handful of short sounds made here, in one small file, so
 * that a reel needs a single extra download. Made by calculation, hence free of anybody's
 * rights. A changed kit gets another id: reels made with the old one keep sounding the same.
 */
import { seededRng } from '../ops/seed.ts'
import type { Asset, Us } from '../schema.ts'

export const SOUND_KIT_ID = 'sounds-1'
export const SOUND_KIT_RATE = 48_000

export type SoundName =
  'slide' | 'slideBack' | 'paper' | 'paperLow' | 'shutter' | 'whoosh' | 'rise' | 'land'

export interface KitSound {
  /** Where it is in the file. */
  in: Us
  duration: Us
  /** Its attack, from its start: when it is at full loudness. This is what falls on the cut. */
  hit: Us
}

const ms = (v: number): Us => v * 1000
const GAP = ms(100)
const LENGTHS: ReadonlyArray<readonly [SoundName, Us, Us]> = [
  ['slide', ms(260), ms(150)],
  ['slideBack', ms(260), ms(150)],
  ['paper', ms(140), ms(6)],
  ['paperLow', ms(160), ms(6)],
  ['shutter', ms(160), ms(6)],
  ['whoosh', ms(520), ms(250)],
  ['rise', ms(1100), ms(1060)],
  ['land', ms(1000), ms(8)],
]

let end: Us = GAP
export const SOUND_KIT: Readonly<Record<SoundName, KitSound>> = Object.fromEntries(
  LENGTHS.map(([name, duration, hit]) => {
    const at = end
    end += duration + GAP
    return [name, { in: at, duration, hit }]
  }),
) as Record<SoundName, KitSound>
export const SOUND_KIT_DURATION: Us = end

/** The kit is part of the app, not something the creator added: lists of media leave it out. */
export const isSoundKit = (a: Pick<Asset, 'id'>): boolean => /^sounds-\d+$/.test(a.id)

/** Noise through a band that moves: `centre` in Hz and `width` (1/Q) by progress 0..1. */
const sweep = (
  n: number,
  seed: number,
  centre: (x: number) => number,
  width: number,
  level: (x: number) => number,
): Float32Array => {
  const rng = seededRng(seed)
  const out = new Float32Array(n)
  let low = 0
  let band = 0
  for (let i = 0; i < n; i++) {
    const x = i / n
    // State variable filter, twice per sample to stay stable up high.
    const f = Math.sin((Math.PI * Math.min(9000, centre(x))) / (2 * SOUND_KIT_RATE)) * 2
    const v = rng.next() * 2 - 1
    for (let k = 0; k < 2; k++) {
      low += f * band
      band += f * (v - low - width * band)
    }
    out[i] = band * level(x)
  }
  return out
}

const add = (to: Float32Array, from: Float32Array, at = 0, gain = 1): void => {
  for (let i = 0; i < from.length && at + i < to.length; i++) to[at + i]! += from[i]! * gain
}

/** A swell that peaks at `peak` of its length. */
const swell =
  (peak: number, sharp = 2) =>
  (x: number): number =>
    x < peak
      ? Math.sin(((x / peak) * Math.PI) / 2) ** sharp
      : Math.cos((((x - peak) / (1 - peak)) * Math.PI) / 2) ** sharp

const fall =
  (seconds: number, of: number) =>
  (x: number): number =>
    Math.min(1, x * of * 1000) * Math.exp((-x * of) / seconds)

const tone = (n: number, hz: (t: number) => number, level: (t: number) => number): Float32Array => {
  const out = new Float32Array(n)
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / SOUND_KIT_RATE
    phase += (2 * Math.PI * hz(t)) / SOUND_KIT_RATE
    out[i] = Math.sin(phase) * level(t)
  }
  return out
}

const make = (name: SoundName, n: number): Float32Array => {
  const long = n / SOUND_KIT_RATE
  const out = new Float32Array(n)
  switch (name) {
    case 'slide':
      add(
        out,
        sweep(n, 11, (x) => 700 + 2600 * x, 0.7, swell(0.58)),
      )
      break
    case 'slideBack':
      add(
        out,
        sweep(n, 12, (x) => 2700 - 1900 * x, 0.7, swell(0.58)),
      )
      break
    case 'paper':
    case 'paperLow': {
      const k = name === 'paper' ? 1 : 0.72
      add(
        out,
        sweep(n, 21, () => 3200 * k, 1, fall(0.014, long)),
      )
      add(
        out,
        sweep(n, 22, () => 900 * k, 0.8, fall(0.03, long)),
        0,
        0.8,
      )
      add(
        out,
        tone(
          n,
          () => 170 * k,
          (t) => Math.min(1, t * 700) * Math.exp(-t / 0.028),
        ),
        0,
        0.5,
      )
      break
    }
    case 'shutter': {
      const click = sweep(n, 31, () => 3800, 0.6, fall(0.007, long))
      add(out, click)
      add(out, click, Math.round(0.062 * SOUND_KIT_RATE), 0.7)
      break
    }
    case 'whoosh':
      add(
        out,
        sweep(n, 41, (x) => 350 + 2100 * Math.sin(Math.PI * x) ** 2, 0.6, swell(0.54, 3)),
      )
      break
    case 'rise':
      add(
        out,
        sweep(
          n,
          51,
          (x) => 400 + 4200 * x * x,
          0.5,
          (x) => x ** 2.4 * Math.min(1, (1 - x) * 60),
        ),
      )
      break
    case 'land':
      add(
        out,
        tone(
          n,
          (t) => 44 + 62 * Math.exp(-t / 0.05),
          (t) => Math.min(1, t * 400) * Math.exp(-t / 0.24),
        ),
      )
      // Heard on a phone, which has no bass, by its attack.
      add(
        out,
        sweep(n, 61, (x) => 1100 - 700 * x, 0.8, fall(0.06, long)),
        0,
        0.55,
      )
      break
  }
  // Nothing begins or ends with a click of its own; every sound is as strong as the others.
  const edge = Math.round(0.004 * SOUND_KIT_RATE)
  for (let i = 0; i < edge; i++) out[n - 1 - i]! *= i / edge
  let peak = 0
  for (const v of out) peak = Math.max(peak, Math.abs(v))
  return out.map((v) => (v / (peak || 1)) * 0.7)
}

/** The kit as a 16 bit mono WAV file. */
export const soundKitWav = (): Uint8Array => {
  const at = (t: Us): number => Math.round((t / 1_000_000) * SOUND_KIT_RATE)
  const all = new Float32Array(at(SOUND_KIT_DURATION))
  for (const [name] of LENGTHS) {
    const s = SOUND_KIT[name]
    add(all, make(name, at(s.duration)), at(s.in))
  }
  const file = new Uint8Array(44 + all.length * 2)
  const v = new DataView(file.buffer)
  const text = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i))
  }
  text(0, 'RIFF')
  v.setUint32(4, file.length - 8, true)
  text(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, SOUND_KIT_RATE, true)
  v.setUint32(28, SOUND_KIT_RATE * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  text(36, 'data')
  v.setUint32(40, all.length * 2, true)
  all.forEach((x, i) => v.setInt16(44 + i * 2, Math.round(x * 32767), true))
  return file
}
