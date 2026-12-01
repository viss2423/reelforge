/**
 * Clean voice (DeepFilterNet3): FFT, ERB bands, STFT round trip and the block stream with a
 * fake network; then the real graphs against the Python reference (libdf + onnxruntime) and
 * the `denoise` job end to end. Real-model parts skip when the graphs are absent.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { cleanVoiceFile, denoiseJob, readyCleanVoice } from '../../src/ai/denoise/index.ts'
import {
  BINS,
  DF_ORDER,
  DfnAnalysis,
  DfnStream,
  DfnSynthesis,
  erbWidths,
  HOP,
  NB_DF,
  NB_ERB,
  type DfnInfer,
} from '../../src/ai/denoise/dfn.ts'
import { factorize, MixedFFT } from '../../src/ai/denoise/fft.ts'
import { findDfnModel, withDfn } from '../../src/ai/denoise/infer.ts'
import { releaseIdleSessions } from '../../src/ai/onnx.ts'
import { noisyVoice, siSdr } from './denoise-signal.ts'
import {
  addAssetFile,
  ffmpeg,
  makeAsset,
  makeContext,
  makePaths,
  makeTempDir,
  MemoryStore,
  NO_FFMPEG,
  rng,
  skipBecause,
} from './helpers.ts'

describe('MixedFFT', () => {
  it('factorises 960 into radices 4, 2, 3, 5 and rejects other primes', () => {
    expect(factorize(960).reduce((a, b) => a * b, 1)).toBe(960)
    expect(() => factorize(14)).toThrow(/prime/)
  })

  it.each([960, 60, 12, 45, 8])('matches a naive DFT (n = %i) and inverts', (n) => {
    const r = rng(n)
    const re = Float64Array.from({ length: n }, () => r() - 0.5)
    const im = Float64Array.from({ length: n }, () => r() - 0.5)
    const xr = re.slice()
    const xi = im.slice()
    new MixedFFT(n).forward(xr, xi)
    for (const k of [0, 1, Math.floor(n / 3), n - 1]) {
      let sr = 0
      let si = 0
      for (let t = 0; t < n; t++) {
        const a = (-2 * Math.PI * k * t) / n
        sr += re[t]! * Math.cos(a) - im[t]! * Math.sin(a)
        si += re[t]! * Math.sin(a) + im[t]! * Math.cos(a)
      }
      expect(xr[k]).toBeCloseTo(sr, 9)
      expect(xi[k]).toBeCloseTo(si, 9)
    }
    new MixedFFT(n).inverse(xr, xi)
    for (let t = 0; t < n; t++) expect(xr[t]! / n).toBeCloseTo(re[t]!, 9)
  })
})

describe('DeepFilterNet3 DSP', () => {
  it('reproduces libDF ERB band widths', () => {
    // From libdf (DeepFilterLib 0.5.6) DF(48000, 960, 480, 32, 2).erb_widths().
    expect(erbWidths()).toEqual([
      2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 5, 5, 7, 7, 8, 10, 12, 13, 15, 18, 20, 24, 28, 31, 37,
      42, 50, 56, 67,
    ])
    expect(erbWidths().reduce((a, b) => a + b, 0)).toBe(BINS)
  })

  it('STFT analysis → synthesis reconstructs the input (delayed by one hop)', () => {
    const { noisy } = noisyVoice(0.5)
    const a = new DfnAnalysis()
    const s = new DfnSynthesis()
    const out = new Float32Array(noisy.length)
    for (let i = 0; i + HOP <= noisy.length; i += HOP) s.frame(a.frame(noisy, i).spec, out, i)
    for (let i = 2 * HOP; i < noisy.length - HOP; i += 97)
      expect(out[i]).toBeCloseTo(noisy[i - HOP]!, 5)
  })

  /** Pass-through network: unit gains and a deep filter that keeps frame t. */
  const identity: DfnInfer = async (b) => {
    const coefs = new Float32Array(b.frames * NB_DF * DF_ORDER * 2)
    for (let t = 0; t < b.frames; t++)
      for (let f = 0; f < NB_DF; f++) coefs[((t * NB_DF + f) * DF_ORDER + 2) * 2] = 1
    return { gains: new Float32Array(b.frames * NB_ERB).fill(1), coefs }
  }

  it('the stream is length-preserving and delay-free (identity network, any chunking)', async () => {
    const { noisy } = noisyVoice(3.3)
    const stream = new DfnStream(identity, { block: 70, warmup: 20 })
    const parts: Float32Array[] = []
    for (let i = 0; i < noisy.length; i += 7777)
      parts.push(await stream.push(noisy.slice(i, i + 7777)))
    parts.push(await stream.finish())
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let o = 0
    for (const p of parts) {
      out.set(p, o)
      o += p.length
    }
    expect(out.length).toBe(noisy.length)
    let err = 0
    for (let i = 0; i < out.length; i++) err = Math.max(err, Math.abs(out[i]! - noisy[i]!))
    expect(err).toBeLessThan(1e-5)
  })

  it('an attenuation limit mixes the noisy signal back in', async () => {
    const { noisy } = noisyVoice(0.5)
    const silence: DfnInfer = async (b) => ({
      gains: new Float32Array(b.frames * NB_ERB),
      coefs: new Float32Array(b.frames * NB_DF * DF_ORDER * 2),
    })
    const stream = new DfnStream(silence, { attenLimitDb: 20 })
    const out = await stream.push(noisy).then(async (a) => [...a, ...(await stream.finish())])
    const rms = (x: ArrayLike<number>) =>
      Math.sqrt(Array.from(x).reduce((s, v) => s + v * v, 0) / x.length)
    expect(rms(out) / rms(noisy)).toBeCloseTo(0.1, 2)
  })
})

const tmp = makeTempDir('denoise')
const paths = makePaths(tmp.dir)
const model = findDfnModel(paths)
afterAll(() => {
  releaseIdleSessions()
  tmp.cleanup()
})

describe.skipIf(skipBecause(!model && 'DeepFilterNet3 missing (run `pnpm bootstrap`)'))(
  'DeepFilterNet3 (real model)',
  () => {
    it('matches the Python reference (libdf + onnxruntime) and improves SI-SDR', async () => {
      const ref = JSON.parse(
        readFileSync(
          path.join(import.meta.dirname, 'fixtures', 'deepfilternet3-reference.json'),
          'utf8',
        ),
      ) as { length: number; rms: number; samples: Array<[number, number]> }
      const { clean, noisy } = noisyVoice(2)
      const out = await withDfn(model!, 2, async (infer) => {
        const s = new DfnStream(infer)
        const a = await s.push(noisy)
        const b = await s.finish()
        const y = new Float32Array(a.length + b.length)
        y.set(a)
        y.set(b, a.length)
        return y
      })
      expect(out.length).toBe(ref.length)
      for (const [i, v] of ref.samples) expect(Math.abs(out[i]! - v)).toBeLessThan(2e-4)
      const rms = Math.sqrt(out.reduce((s, v) => s + v * v, 0) / out.length)
      expect(rms).toBeCloseTo(ref.rms, 4)
      expect(siSdr(out, clean)).toBeGreaterThan(siSdr(noisy, clean) + 5)
    })

    it.skipIf(skipBecause(NO_FFMPEG))(
      'denoises across blocks, serves concurrent jobs from cache and resolves the compiler path',
      async () => {
        const { noisy } = noisyVoice(32)
        const raw = path.join(tmp.dir, 'in.f32')
        const { writeFileSync } = await import('node:fs')
        writeFileSync(raw, Buffer.from(noisy.buffer))
        const wav = path.join(tmp.dir, 'voice.wav')
        ffmpeg(['-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', raw, '-ac', '2', wav])
        const store = new MemoryStore()
        const asset = makeAsset('a1', 'voice.wav', {
          kind: 'audio',
          hasAudio: true,
          duration: 32e6,
        })
        addAssetFile(paths, store, asset, wav)
        const ctx = makeContext('denoise', { assetId: 'a1' }, paths, store)
        const [r, again] = (await Promise.all([
          denoiseJob.handler(ctx),
          denoiseJob.handler(makeContext('denoise', { assetId: 'a1' }, paths, store)),
        ])) as { cached: boolean; seconds: number }[]
        expect(r?.cached).toBe(false)
        expect(r?.seconds).toBeCloseTo(32, 1)
        const a = store.getAsset('a1')!
        expect(a.cleanVoice).toMatchObject({ status: 'ready', model: 'deepfilternet3', version: 1 })
        expect(readyCleanVoice(paths, a)).toBe(cleanVoiceFile(paths, 'a1'))
        expect(again?.cached).toBe(true)
        await expect(
          denoiseJob.handler(makeContext('denoise', { assetId: 'nope' }, paths, store)),
        ).rejects.toThrow(/not found/)
      },
    )
  },
)
