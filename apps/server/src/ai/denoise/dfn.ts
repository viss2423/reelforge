/**
 * DeepFilterNet3 (Schröter et al., 2023; code and weights MIT / Apache-2.0) signal
 * processing around the three official ONNX graphs (`enc`, `erb_dec`, `df_dec`), ported from
 * libDF (lib.rs) and `df/enhance.py` + `DfNet.forward`:
 *
 * - STFT: 48 kHz, 960-point FFT, 480 hop, Vorbis window, `wnorm` applied in analysis only.
 * - Features: 32 ERB band powers in dB, exponential mean norm (α 0.99, /40); the first 96
 *   complex bins with exponential unit norm. The network sees each feature 2 frames ahead
 *   (`conv_lookahead`).
 * - Output: ERB gains (interpolated to bins) for the upper spectrum; for the first 96 bins a
 *   5-tap complex "deep filter" over the noisy frames t−2 … t+2.
 * - Delay: like `enhance(pad=True)`, the input is padded with 960 zeros and the first 480
 *   synthesised samples are dropped, so output sample i lines up with input sample i.
 *
 * {@link DfnStream} runs this on a stream of PCM in blocks of {@link BLOCK} frames (the
 * graphs' recurrent state resets on every run, so each block re-reads {@link WARMUP} earlier
 * frames and discards their output). Verified against the reference (libdf + onnxruntime in
 * Python) in test/ai/denoise.test.ts.
 */
import { MixedFFT } from './fft.ts'

export const SR = 48_000
export const FFT = 960
export const HOP = 480
export const BINS = FFT / 2 + 1
export const NB_ERB = 32
export const NB_DF = 96
export const DF_ORDER = 5
/** Deep-filter taps reach this many frames into the future (and DF_ORDER − 1 − 2 back). */
export const DF_LOOKAHEAD = 2
export const CONV_LOOKAHEAD = 2
/** Feature normalisation decay (libDF rounds exp(−hop/sr/τ), τ = 1 s, to 0.99). */
export const ALPHA = 0.99
/** Network block length and recurrent warm-up (frames, 10 ms each). */
export const BLOCK = 3000
export const WARMUP = 300

const freq2erb = (f: number): number => 9.265 * Math.log1p(f / (24.7 * 9.265))
const erb2freq = (e: number): number => 24.7 * 9.265 * (Math.exp(e / 9.265) - 1)

/** Bins per ERB band (libDF `erb_fb`): [2, 2, … 56, 67] for 48 kHz / 960. */
export const erbWidths = (sr = SR, fft = FFT, bands = NB_ERB, minBins = 2): number[] => {
  const width = sr / fft
  const low = freq2erb(0)
  const step = (freq2erb(sr / 2) - low) / bands
  const out: number[] = []
  let prev = 0
  let over = 0
  for (let i = 1; i <= bands; i++) {
    const fb = Math.round(erb2freq(low + i * step) / width)
    let nb = fb - prev - over
    if (nb < minBins) {
      over = minBins - nb
      nb = minBins
    } else over = 0
    out.push(nb)
    prev = fb
  }
  out[bands - 1]! += 1
  const tooLarge = out.reduce((a, b) => a + b, 0) - (fft / 2 + 1)
  if (tooLarge > 0) out[bands - 1]! -= tooLarge
  return out
}

/** Vorbis window sin(π/2 · sin²(π(n+½)/N)). */
export const vorbisWindow = (n = FFT): Float64Array => {
  const w = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const s = Math.sin((0.5 * Math.PI * (i + 0.5)) / (n / 2))
    w[i] = Math.sin(0.5 * Math.PI * s * s)
  }
  return w
}

/** One analysed frame: spectrum (interleaved re/im, 481 bins) and the network features. */
export interface DfnFrame {
  spec: Float32Array
  erb: Float32Array
  /** First 96 bins, unit-normalised: re[96] then im[96]. */
  cplx: Float32Array
}

/** Streaming STFT analysis + features (libDF `frame_analysis`, `feat_erb`, `feat_cplx`). */
export class DfnAnalysis {
  readonly #fft = new MixedFFT(FFT)
  readonly #win = vorbisWindow()
  readonly #mem = new Float64Array(FFT - HOP)
  readonly #re = new Float64Array(FFT)
  readonly #im = new Float64Array(FFT)
  readonly #widths = erbWidths()
  readonly #meanState = new Float64Array(NB_ERB)
  readonly #unitState = new Float64Array(NB_DF)
  readonly #wnorm = 1 / ((FFT * FFT) / (2 * HOP))

  constructor() {
    for (let i = 0; i < NB_ERB; i++) this.#meanState[i] = -60 + (i * (-90 - -60)) / (NB_ERB - 1)
    for (let i = 0; i < NB_DF; i++)
      this.#unitState[i] = 0.001 + (i * (0.0001 - 0.001)) / (NB_DF - 1)
  }

  /** Analyses one hop (480 samples). */
  frame(input: Float32Array, offset = 0): DfnFrame {
    const re = this.#re
    const im = this.#im
    const w = this.#win
    const n = FFT - HOP
    for (let i = 0; i < n; i++) re[i] = this.#mem[i]! * w[i]!
    for (let i = 0; i < HOP; i++) re[n + i] = (input[offset + i] ?? 0) * w[n + i]!
    for (let i = 0; i < HOP; i++) this.#mem[i] = input[offset + i] ?? 0
    im.fill(0)
    this.#fft.forward(re, im)
    const spec = new Float32Array(BINS * 2)
    for (let k = 0; k < BINS; k++) {
      spec[2 * k] = re[k]! * this.#wnorm
      spec[2 * k + 1] = im[k]! * this.#wnorm
    }
    // ERB band powers → dB → exponential mean normalisation.
    const erb = new Float32Array(NB_ERB)
    let bin = 0
    for (let b = 0; b < NB_ERB; b++) {
      const width = this.#widths[b]!
      let sum = 0
      for (let j = 0; j < width; j++, bin++) {
        const r = spec[2 * bin]!
        const i = spec[2 * bin + 1]!
        sum += r * r + i * i
      }
      const db = 10 * Math.log10(sum / width + 1e-10)
      const st = db * (1 - ALPHA) + this.#meanState[b]! * ALPHA
      this.#meanState[b] = st
      erb[b] = (db - st) / 40
    }
    // Complex features: exponential unit normalisation of the first 96 bins.
    const cplx = new Float32Array(NB_DF * 2)
    for (let k = 0; k < NB_DF; k++) {
      const r = spec[2 * k]!
      const i = spec[2 * k + 1]!
      const st = Math.hypot(r, i) * (1 - ALPHA) + this.#unitState[k]! * ALPHA
      this.#unitState[k] = st
      const s = Math.sqrt(st)
      cplx[k] = r / s
      cplx[NB_DF + k] = i / s
    }
    return { spec, erb, cplx }
  }
}

/** Streaming inverse STFT with overlap-add (libDF `frame_synthesis`). */
export class DfnSynthesis {
  readonly #fft = new MixedFFT(FFT)
  readonly #win = vorbisWindow()
  readonly #mem = new Float64Array(FFT - HOP)
  readonly #re = new Float64Array(FFT)
  readonly #im = new Float64Array(FFT)

  /** Synthesises one frame (interleaved 481-bin spectrum) into `HOP` samples. */
  frame(spec: Float32Array, out: Float32Array, offset = 0): void {
    const re = this.#re
    const im = this.#im
    // Hermitian extension for the real inverse transform.
    for (let k = 0; k < BINS; k++) {
      re[k] = spec[2 * k]!
      im[k] = spec[2 * k + 1]!
    }
    // realfft ignores the imaginary parts of DC and Nyquist.
    im[0] = 0
    im[BINS - 1] = 0
    for (let k = BINS; k < FFT; k++) {
      re[k] = re[FFT - k]!
      im[k] = -im[FFT - k]!
    }
    this.#fft.inverse(re, im)
    const w = this.#win
    for (let i = 0; i < HOP; i++) out[offset + i] = re[i]! * w[i]! + this.#mem[i]!
    for (let i = 0; i < FFT - HOP; i++) this.#mem[i] = re[HOP + i]! * w[HOP + i]!
  }
}

/** Network input for a run of frames (already shifted by the conv lookahead). */
export interface DfnBatch {
  frames: number
  /** [1, 1, T, 32] */
  erb: Float32Array
  /** [1, 2, T, 96]: all real parts, then all imaginary parts. */
  cplx: Float32Array
}

/** Network output for the same frames. */
export interface DfnOutput {
  /** ERB gains [T, 32]. */
  gains: Float32Array
  /** Deep-filter coefficients [T, 96, 5, 2]. */
  coefs: Float32Array
}

export type DfnInfer = (batch: DfnBatch) => Promise<DfnOutput>

/**
 * Enhanced spectrum of frame `t`: ERB gains above bin 96, the deep filter below (on the
 * noisy frames t−2 … t+2), optionally mixed with the noisy spectrum (attenuation limit).
 */
export const enhanceFrame = (
  spec: (t: number) => Float32Array | undefined,
  t: number,
  gains: Float32Array,
  gOff: number,
  coefs: Float32Array,
  cOff: number,
  widths: readonly number[],
  lim = 0,
): Float32Array => {
  const x = spec(t)!
  const out = new Float32Array(BINS * 2)
  let bin = 0
  for (let b = 0; b < NB_ERB; b++) {
    const g = gains[gOff + b]!
    for (let j = 0; j < widths[b]!; j++, bin++) {
      out[2 * bin] = x[2 * bin]! * g
      out[2 * bin + 1] = x[2 * bin + 1]! * g
    }
  }
  for (let f = 0; f < NB_DF; f++) {
    let r = 0
    let i = 0
    for (let n = 0; n < DF_ORDER; n++) {
      const s = spec(t - (DF_ORDER - 1 - DF_LOOKAHEAD) + n)
      if (!s) continue
      const cr = coefs[cOff + (f * DF_ORDER + n) * 2]!
      const ci = coefs[cOff + (f * DF_ORDER + n) * 2 + 1]!
      const sr = s[2 * f]!
      const si = s[2 * f + 1]!
      r += sr * cr - si * ci
      i += sr * ci + si * cr
    }
    out[2 * f] = r
    out[2 * f + 1] = i
  }
  if (lim > 0) for (let k = 0; k < out.length; k++) out[k] = x[k]! * lim + out[k]! * (1 - lim)
  return out
}

export interface DfnStreamOptions {
  /** Keep this much noise: maximum attenuation in dB (default: unlimited). */
  attenLimitDb?: number
  block?: number
  warmup?: number
}

/**
 * Whole-pipeline stream: `push` 48 kHz mono PCM, get enhanced PCM back (same length in
 * total, delayed by up to a block). Network blocks run one at a time through `infer`.
 */
export class DfnStream {
  readonly #infer: DfnInfer
  readonly #ana = new DfnAnalysis()
  readonly #syn = new DfnSynthesis()
  readonly #widths = erbWidths()
  readonly #block: number
  readonly #warmup: number
  readonly #lim: number
  /** Analysed frames from global index `#base` on. */
  #frames: DfnFrame[] = []
  #base = 0
  /** Next frame to enhance. */
  #next = 0
  #carry = new Float32Array(0)
  #inSamples = 0
  /** Synthesised samples still to drop (STFT delay) and still to emit (input length). */
  #skip = FFT - HOP
  #emitted = 0
  #ended = false

  constructor(infer: DfnInfer, o: DfnStreamOptions = {}) {
    this.#infer = infer
    this.#block = o.block ?? BLOCK
    this.#warmup = o.warmup ?? WARMUP
    this.#lim =
      o.attenLimitDb !== undefined && Math.abs(o.attenLimitDb) > 0 && Math.abs(o.attenLimitDb) < 100
        ? 10 ** (-Math.abs(o.attenLimitDb) / 20)
        : 0
  }

  get #total(): number {
    return this.#base + this.#frames.length
  }

  #frame = (t: number): DfnFrame | undefined =>
    t >= this.#base && t < this.#total ? this.#frames[t - this.#base] : undefined

  #analyse(samples: Float32Array): void {
    const all = new Float32Array(this.#carry.length + samples.length)
    all.set(this.#carry)
    all.set(samples, this.#carry.length)
    let pos = 0
    for (; pos + HOP <= all.length; pos += HOP) this.#frames.push(this.#ana.frame(all, pos))
    this.#carry = all.slice(pos)
  }

  /** Runs the network for frames [a, b) and synthesises them. */
  async #run(a: number, b: number): Promise<Float32Array> {
    const from = Math.max(0, a - this.#warmup)
    const T = b - from
    const erb = new Float32Array(T * NB_ERB)
    const cplx = new Float32Array(2 * T * NB_DF)
    for (let k = 0; k < T; k++) {
      const f = this.#frame(from + k + CONV_LOOKAHEAD)
      if (!f) continue
      erb.set(f.erb, k * NB_ERB)
      cplx.set(f.cplx.subarray(0, NB_DF), k * NB_DF)
      cplx.set(f.cplx.subarray(NB_DF), (T + k) * NB_DF)
    }
    const out = await this.#infer({ frames: T, erb, cplx })
    const pcm = new Float32Array((b - a) * HOP)
    const spec = (t: number): Float32Array | undefined => this.#frame(t)?.spec
    for (let t = a; t < b; t++) {
      const k = t - from
      const e = enhanceFrame(
        spec,
        t,
        out.gains,
        k * NB_ERB,
        out.coefs,
        k * NB_DF * DF_ORDER * 2,
        this.#widths,
        this.#lim,
      )
      this.#syn.frame(e, pcm, (t - a) * HOP)
    }
    // Keep what later blocks still read: warm-up features and the filter's past taps.
    const keep = Math.max(0, Math.min(b - this.#warmup, b - (DF_ORDER - 1 - DF_LOOKAHEAD)))
    if (keep > this.#base) {
      this.#frames = this.#frames.slice(keep - this.#base)
      this.#base = keep
    }
    return this.#trim(pcm)
  }

  /** Drops the STFT delay at the start and anything past the input length. */
  #trim(pcm: Float32Array): Float32Array {
    let out = pcm
    if (this.#skip > 0) {
      const d = Math.min(this.#skip, out.length)
      out = out.subarray(d)
      this.#skip -= d
    }
    const room = this.#inSamples - this.#emitted
    if (this.#ended && out.length > room) out = out.subarray(0, Math.max(0, room))
    this.#emitted += out.length
    return out.slice()
  }

  /** Adds PCM; resolves with whatever enhanced PCM is ready (possibly empty). */
  async push(samples: Float32Array): Promise<Float32Array> {
    if (this.#ended) throw new Error('stream already finished')
    this.#inSamples += samples.length
    this.#analyse(samples)
    const parts: Float32Array[] = []
    // A block is ready once the frames its last output needs (lookahead) are analysed.
    while (this.#total >= this.#next + this.#block + Math.max(CONV_LOOKAHEAD, DF_LOOKAHEAD)) {
      parts.push(await this.#run(this.#next, this.#next + this.#block))
      this.#next += this.#block
    }
    return concat(parts)
  }

  /** Flushes the tail (zero padding like `enhance(pad=True)`); returns the rest of the PCM. */
  async finish(): Promise<Float32Array> {
    this.#ended = true
    this.#analyse(new Float32Array(FFT + ((HOP - (this.#carry.length % HOP)) % HOP)))
    const parts: Float32Array[] = []
    while (this.#next < this.#total) {
      const b = Math.min(this.#total, this.#next + this.#block)
      parts.push(await this.#run(this.#next, b))
      this.#next = b
    }
    return concat(parts)
  }
}

const concat = (parts: readonly Float32Array[]): Float32Array => {
  if (parts.length === 1) return parts[0]!
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
