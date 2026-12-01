/**
 * Mixed-radix complex FFT (radices 4, 2, 3, 5) for sizes like DeepFilterNet's 960 points,
 * which the power-of-two FFT in ../beats/fft.ts cannot do. Stockham autosort, decimation in
 * frequency: no bit reversal, twiddles precomputed per stage, two preallocated work buffers.
 */

export const factorize = (n: number): number[] => {
  const out: number[] = []
  let m = n
  for (const p of [4, 2, 3, 5]) {
    while (m % p === 0) {
      out.push(p)
      m /= p
    }
  }
  if (m !== 1) throw new RangeError(`FFT size ${n} has prime factors other than 2, 3 and 5`)
  return out
}

interface Stage {
  /** Radix. */
  p: number
  /** Sub-sequence length n (before this stage) and stride s. */
  n: number
  s: number
  /** Twiddles w^(j·q) for q < n/p, j < p, row-major [q][j]. */
  twRe: Float64Array
  twIm: Float64Array
}

export class MixedFFT {
  readonly size: number
  readonly #stages: Stage[] = []
  readonly #re: Float64Array
  readonly #im: Float64Array
  /** p-point DFT matrices (cos/sin of 2πjk/p) per radix. */
  readonly #dft = new Map<number, { c: Float64Array; s: Float64Array }>()

  constructor(size: number) {
    this.size = size
    this.#re = new Float64Array(size)
    this.#im = new Float64Array(size)
    let n = size
    let s = 1
    for (const p of factorize(size)) {
      const m = n / p
      const twRe = new Float64Array(m * p)
      const twIm = new Float64Array(m * p)
      for (let q = 0; q < m; q++)
        for (let j = 0; j < p; j++) {
          const a = (-2 * Math.PI * j * q) / n
          twRe[q * p + j] = Math.cos(a)
          twIm[q * p + j] = Math.sin(a)
        }
      this.#stages.push({ p, n, s, twRe, twIm })
      if (!this.#dft.has(p)) {
        const c = new Float64Array(p * p)
        const sn = new Float64Array(p * p)
        for (let j = 0; j < p; j++)
          for (let k = 0; k < p; k++) {
            const a = (-2 * Math.PI * j * k) / p
            c[j * p + k] = Math.cos(a)
            sn[j * p + k] = Math.sin(a)
          }
        this.#dft.set(p, { c, s: sn })
      }
      n = m
      s *= p
    }
  }

  /** Forward transform (e^{-2πikn/N}) in place. */
  forward(re: Float64Array, im: Float64Array): void {
    let xr = re
    let xi = im
    let yr = this.#re
    let yi = this.#im
    const ar = new Float64Array(5)
    const ai = new Float64Array(5)
    for (const st of this.#stages) {
      const { p, n, s, twRe, twIm } = st
      const m = n / p
      const { c, s: sn } = this.#dft.get(p)!
      if (p === 4) {
        for (let q = 0; q < m; q++) {
          const t = q * 4
          const w1r = twRe[t + 1]!,
            w1i = twIm[t + 1]!
          const w2r = twRe[t + 2]!,
            w2i = twIm[t + 2]!
          const w3r = twRe[t + 3]!,
            w3i = twIm[t + 3]!
          for (let r = 0; r < s; r++) {
            const i0 = r + s * q
            const i1 = i0 + s * m
            const i2 = i1 + s * m
            const i3 = i2 + s * m
            const a0r = xr[i0]!,
              a0i = xi[i0]!,
              a1r = xr[i1]!,
              a1i = xi[i1]!
            const a2r = xr[i2]!,
              a2i = xi[i2]!,
              a3r = xr[i3]!,
              a3i = xi[i3]!
            const s02r = a0r + a2r,
              s02i = a0i + a2i,
              d02r = a0r - a2r,
              d02i = a0i - a2i
            const s13r = a1r + a3r,
              s13i = a1i + a3i,
              d13r = a1r - a3r,
              d13i = a1i - a3i
            const o = r + s * t
            yr[o] = s02r + s13r
            yi[o] = s02i + s13i
            // j=1: d02 - i·d13 ; j=2: s02 - s13 ; j=3: d02 + i·d13
            let br = d02r + d13i,
              bi = d02i - d13r
            yr[o + s] = br * w1r - bi * w1i
            yi[o + s] = br * w1i + bi * w1r
            br = s02r - s13r
            bi = s02i - s13i
            yr[o + 2 * s] = br * w2r - bi * w2i
            yi[o + 2 * s] = br * w2i + bi * w2r
            br = d02r - d13i
            bi = d02i + d13r
            yr[o + 3 * s] = br * w3r - bi * w3i
            yi[o + 3 * s] = br * w3i + bi * w3r
          }
        }
      } else {
        for (let q = 0; q < m; q++) {
          for (let r = 0; r < s; r++) {
            for (let k = 0; k < p; k++) {
              const idx = r + s * (q + k * m)
              ar[k] = xr[idx]!
              ai[k] = xi[idx]!
            }
            for (let j = 0; j < p; j++) {
              let sr = 0
              let si = 0
              for (let k = 0; k < p; k++) {
                const cr = c[j * p + k]!
                const ci = sn[j * p + k]!
                sr += ar[k]! * cr - ai[k]! * ci
                si += ar[k]! * ci + ai[k]! * cr
              }
              const wr = twRe[q * p + j]!
              const wi = twIm[q * p + j]!
              const o = r + s * (q * p + j)
              yr[o] = sr * wr - si * wi
              yi[o] = sr * wi + si * wr
            }
          }
        }
      }
      ;[xr, yr] = [yr, xr]
      ;[xi, yi] = [yi, xi]
    }
    if (xr !== re) {
      re.set(xr)
      im.set(xi)
    }
  }

  /** Unnormalised inverse transform (e^{+2πikn/N}) in place: conj → forward → conj. */
  inverse(re: Float64Array, im: Float64Array): void {
    for (let i = 0; i < im.length; i++) im[i] = -im[i]!
    this.forward(re, im)
    for (let i = 0; i < im.length; i++) im[i] = -im[i]!
  }
}
