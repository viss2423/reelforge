/** Deterministic "voice in noise" test signal for the Clean voice tests (48 kHz mono). */
import { rng } from './helpers.ts'

/**
 * A voiced, vowel-like harmonic tone (pitch glide 140→180 Hz, syllable-rate amplitude
 * envelope with pauses) plus white noise and 50 Hz hum at ≈ 3 dB SNR.
 */
export const noisyVoice = (
  seconds: number,
  seed = 7,
): { clean: Float32Array; noise: Float32Array; noisy: Float32Array } => {
  const sr = 48_000
  const n = Math.round(seconds * sr)
  const clean = new Float32Array(n)
  const noise = new Float32Array(n)
  const noisy = new Float32Array(n)
  const rand = rng(seed)
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / sr
    const f0 = 140 + 40 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.7 * t))
    phase += (2 * Math.PI * f0) / sr
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 2.5 * t)) ** 0.6
    let v = 0
    for (let h = 1; h <= 20; h++) {
      // Formant-ish spectral envelope peaks around 700 Hz and 1.2 kHz.
      const f = f0 * h
      const g =
        Math.exp(-(((f - 700) / 300) ** 2)) + 0.6 * Math.exp(-(((f - 1200) / 400) ** 2)) + 0.05
      v += (g / h ** 0.3) * Math.sin(h * phase)
    }
    clean[i] = 0.08 * syllable * v
    noise[i] = 0.06 * (rand() * 2 - 1) + 0.03 * Math.sin(2 * Math.PI * 50 * t)
    noisy[i] = clean[i]! + noise[i]!
  }
  return { clean, noise, noisy }
}

/** Scale-invariant SDR of `est` against `ref` (dB). */
export const siSdr = (est: Float32Array, ref: Float32Array): number => {
  let st = 0
  let tt = 0
  for (let i = 0; i < ref.length; i++) {
    st += est[i]! * ref[i]!
    tt += ref[i]! * ref[i]!
  }
  const a = st / tt
  let p = 0
  let q = 0
  for (let i = 0; i < ref.length; i++) {
    const u = a * ref[i]!
    p += u * u
    q += (est[i]! - u) ** 2
  }
  return 10 * Math.log10(p / q)
}
