import { describe, expect, it } from 'vitest'
import type { ByteSource } from './byteSource.ts'
import type { SampleTable } from './mp4.ts'
import {
  MAX_WINDOW_BYTES,
  MAX_WINDOW_US,
  MIN_WINDOW_US,
  SampleFetcher,
  START_WINDOW_US,
  windowEnd,
} from './prefetch.ts'

const FRAME_US = 33_333

/** n samples of `size` bytes each, back to back, at 30 fps. */
function table(n: number, size = 1000): SampleTable {
  const offset = new Float64Array(n)
  const sizes = new Uint32Array(n)
  const dts = new Float64Array(n)
  const duration = new Float64Array(n)
  const key = new Uint8Array(n)
  const presentation = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    offset[i] = 100 + i * size
    sizes[i] = size
    dts[i] = i * FRAME_US
    duration[i] = FRAME_US
    key[i] = i % 30 === 0 ? 1 : 0
    presentation[i] = i
  }
  return {
    count: n,
    offset,
    size: sizes,
    dts,
    cts: dts,
    duration,
    key,
    presentation,
    rank: presentation,
  }
}

/** Records reads; each read "takes" `latencyMs` on the fake clock; bytes encode offsets. */
class FakeSource implements ByteSource {
  reads: Array<{ offset: number; length: number; aborted: () => boolean }> = []
  latencyMs = 10
  /** Transfer time per byte (a link slower than the media bitrate). */
  msPerByte = 0
  clock = 0
  readonly size = undefined
  read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    this.reads.push({ offset, length, aborted: () => signal?.aborted === true })
    this.clock += this.latencyMs + length * this.msPerByte
    const out = new Uint8Array(length)
    for (let i = 0; i < length; i++) out[i] = (offset + i) & 0xff
    return Promise.resolve(out)
  }
}

const setup = (n = 900, size = 1000) => {
  const s = table(n, size)
  const src = new FakeSource()
  const stats = { bytesFetched: 0 }
  const f = new SampleFetcher(s, src, stats, () => src.clock)
  return { s, src, stats, f }
}

describe('windowEnd', () => {
  it('spans a time window', () => {
    const s = table(300)
    // 1 s at 30 fps = 30 samples (0..29)
    expect(windowEnd(s, 0, 1_000_000, MAX_WINDOW_BYTES)).toBe(29)
    expect(windowEnd(s, 290, 1_000_000, MAX_WINDOW_BYTES)).toBe(299)
  })
  it('is capped by bytes (high-bitrate originals)', () => {
    const s = table(300, 1_000_000)
    expect(windowEnd(s, 0, 8_000_000, 4_000_000)).toBe(3)
    expect(windowEnd(s, 0, 8_000_000, 10)).toBe(0) // always at least the wanted sample
  })
})

describe('SampleFetcher', () => {
  it('keeps useful in-flight bytes but cancels a request on a distant seek', async () => {
    const { s, src, f } = setup()
    const pending = f.bytes(0, false)
    f.supersede(0, 14)
    expect(src.reads[0]!.aborted()).toBe(false)
    f.supersede(120, 130)
    expect(src.reads[0]!.aborted()).toBe(true)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect((await f.bytes(120, false))[0]).toBe(s.offset[120]! & 0xff)
  })

  it('does not retry a promoted read-ahead after a distant seek', async () => {
    const { src, f } = setup()
    await f.bytes(0, true)
    await f.bytes(40, true)
    const pending = f.bytes(60, true)
    f.supersede(600, 601)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(src.reads).toHaveLength(2)
    expect(src.reads[1]!.aborted()).toBe(true)
  })

  it('cancels a foreground read on close', async () => {
    const { src, f } = setup()
    const pending = f.bytes(0, false)
    f.close()
    expect(src.reads[0]!.aborted()).toBe(true)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('returns the exact bytes of each sample', async () => {
    const { s, f } = setup()
    for (const i of [0, 5, 61, 400]) {
      const b = await f.bytes(i, false)
      expect(b.byteLength).toBe(s.size[i])
      expect(b[0]).toBe(s.offset[i]! & 0xff)
    }
  })

  it('a paused seek fetches a short window', async () => {
    const { src, f } = setup()
    await f.bytes(100, false)
    expect(src.reads).toHaveLength(1)
    expect(src.reads[0]!.length).toBe(30 * 1000) // 1 s
    await f.bytes(110, false) // inside: no request, and no read-ahead while paused
    expect(src.reads).toHaveLength(1)
  })

  it('has the first window under way before the decoder asks, and reads it once', async () => {
    const src = new FakeSource()
    const f = new SampleFetcher(table(300), src, { bytesFetched: 0 })
    f.warm(30)
    expect(src.reads).toHaveLength(1)
    await f.bytes(30, false)
    await f.bytes(31, false)
    expect(src.reads).toHaveLength(1)
    // Somewhere else by now: that one is dropped and the right one read.
    const g = new SampleFetcher(table(300), src, { bytesFetched: 0 })
    g.warm(30)
    await g.bytes(200, false)
    expect(src.reads[1]!.aborted()).toBe(true)
    expect(src.reads).toHaveLength(3)
  })

  it('reads the next window ahead once half the current one is decoded', async () => {
    const { src, f } = setup()
    src.latencyMs = 400 // 0.4 s per 2 s window: between the fast and slow thresholds
    await f.bytes(0, true)
    const first = src.reads[0]!
    expect(first.length).toBe((START_WINDOW_US / 1e6) * 30 * 1000)
    const perWindow = first.length / 1000
    for (let i = 1; i < perWindow / 2; i++) await f.bytes(i, true)
    expect(src.reads).toHaveLength(1)
    await f.bytes(perWindow / 2, true)
    expect(src.reads).toHaveLength(2)
    expect(src.reads[1]!.offset).toBe(first.offset + first.length) // contiguous
    // playing through the whole window never issues a demand read
    for (let i = perWindow / 2; i < perWindow * 2; i++) await f.bytes(i, true)
    expect(src.reads.every((r) => !r.aborted())).toBe(true)
    expect(src.reads).toHaveLength(3)
    expect(src.reads[2]!.offset).toBe(first.offset + 2 * first.length)
  })

  it('grows the window on a slow link and shrinks it on a fast one', async () => {
    const { f, src } = setup(3000)
    src.latencyMs = 0
    src.msPerByte = 0.025 // 2 s of media (60 KB) takes 1.5 s to arrive: slow
    await f.bytes(0, true)
    expect(f.windowUs).toBeGreaterThan(START_WINDOW_US)
    for (let k = 0; k < 10; k++) await f.bytes(k * 300 + 1, true)
    expect(f.windowUs).toBe(MAX_WINDOW_US)
    src.msPerByte = 0
    src.latencyMs = 1
    for (let k = 0; k < 30; k++) await f.bytes(k * 90 + 5, false)
    expect(f.windowUs).toBe(MIN_WINDOW_US)
  })

  it('a seek cancels the read-ahead', async () => {
    const { src, f } = setup()
    src.latencyMs = 400
    await f.bytes(0, true)
    await f.bytes(40, true) // past half: read-ahead of the next window starts
    expect(src.reads).toHaveLength(2)
    await f.bytes(600, true)
    expect(src.reads[1]!.aborted()).toBe(true)
    expect(src.reads[2]!.offset).toBe(100 + 600 * 1000)
  })

  it('counts fetched bytes', async () => {
    const { stats, f } = setup()
    await f.bytes(0, false)
    expect(stats.bytesFetched).toBe(30_000)
  })

  it('rejects with AbortError after close', async () => {
    const { f } = setup()
    f.close()
    await expect(f.bytes(0, false)).rejects.toMatchObject({ name: 'AbortError' })
  })
})
