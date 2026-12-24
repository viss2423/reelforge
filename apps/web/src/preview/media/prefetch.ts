/**
 * Sample bytes for a decoder, fetched in time-sized windows with read-ahead.
 *
 * Over a slow, high-latency link (a phone on mobile data reaching the laptop through
 * Tailscale) fetching only when the decoder runs out stalls playback at every window
 * boundary. So:
 * - a window covers a span of media TIME (not a fixed sample count), so low-bitrate proxies
 *   get few, larger requests and a 4K original is capped by {@link MAX_WINDOW_BYTES};
 * - once decoding passes the middle of the current window the next one is requested, so it
 *   is normally there before it is needed;
 * - the window length adapts to the measured link: when a window took a large share of its
 *   own play time to arrive the next one is longer (fewer round trips, more lead), when the
 *   link is fast it shrinks back so seeks stay cheap;
 * - a miss (seek) cancels the read-ahead and fetches a short window at the new position.
 */
import type { ByteSource } from './byteSource.ts'
import type { SampleTable } from './mp4.ts'

/** Shortest window (us): also what a paused seek fetches. */
export const MIN_WINDOW_US = 1_000_000
/** Longest window (us). */
export const MAX_WINDOW_US = 8_000_000
/** Starting window (us) before anything is measured. */
export const START_WINDOW_US = 2_000_000
/** Byte cap of one window (bounds memory and latency for high-bitrate originals). */
export const MAX_WINDOW_BYTES = 4 * 1024 * 1024
/** Fraction of the current window decoded before the next one is requested. */
export const PREFETCH_AT = 0.5
/** A window that took more than this share of its duration to arrive grows the next one. */
const SLOW_SHARE = 0.35
/** …and one that took less than this shrinks it. */
const FAST_SHARE = 0.1

export interface Window {
  /** File offset of data[0]. */
  start: number
  data: Uint8Array
  /** Decode-index range covered (inclusive). */
  first: number
  last: number
}

interface Pending {
  first: number
  last: number
  ctl: AbortController
  promise: Promise<Window | undefined>
}

export interface FetchStats {
  bytesFetched: number
  /** Range requests issued (windows, including read-ahead). */
  requests?: number
}

/** Decode indices [i, last] spanning at most `us` of decode time and `maxBytes` bytes. */
export function windowEnd(s: SampleTable, i: number, us: number, maxBytes: number): number {
  const t0 = s.dts[i]!
  let bytes = s.size[i]!
  let k = i
  while (k + 1 < s.count) {
    const next = k + 1
    if (s.dts[next]! + s.duration[next]! - t0 > us) break
    if (bytes + s.size[next]! > maxBytes) break
    bytes += s.size[next]!
    k = next
  }
  return k
}

export class SampleFetcher {
  readonly #s: SampleTable
  readonly #src: ByteSource
  readonly #stats: FetchStats
  readonly #now: () => number
  #cur: Window | undefined
  #next: Pending | undefined
  #reading: Pending | undefined
  #windowUs = START_WINDOW_US
  #closed = false

  constructor(
    samples: SampleTable,
    source: ByteSource,
    stats: FetchStats,
    now: () => number = () => performance.now(),
  ) {
    this.#s = samples
    this.#src = source
    this.#stats = stats
    this.#now = now
  }

  /** Current adaptive window length (us), for stats and tests. */
  get windowUs(): number {
    return this.#windowUs
  }

  /** Abandon only a foreground read that cannot help decode the new seek. */
  supersede(first: number, target: number): void {
    const current = this.#reading
    if (current && (current.first > target || current.last < first)) current.ctl.abort()
  }

  async #read(pending: Pending): Promise<Window | undefined> {
    this.#reading = pending
    try {
      const w = await pending.promise
      // A promoted prefetch suppresses errors for retry. An obsolete one should
      // instead return control to the decoder so it plans the latest seek.
      pending.ctl.signal.throwIfAborted()
      return w
    } finally {
      if (this.#reading === pending) this.#reading = undefined
    }
  }

  /** Bytes of decode-index `i`. `playing` enables read-ahead of the following window. */
  async bytes(i: number, playing: boolean): Promise<Uint8Array> {
    if (this.#closed) throw new DOMException('closed', 'AbortError')
    const s = this.#s
    let w = this.#cur
    if (!w || i < w.first || i > w.last) {
      const n = this.#next
      if (n && i >= n.first && i <= n.last) {
        this.#next = undefined
        w = await this.#read(n)
      } else {
        w = undefined
      }
      if (!w) {
        // a seek (or a failed read-ahead): drop the read-ahead, fetch from i
        this.#cancelNext()
        const us = playing ? this.#windowUs : MIN_WINDOW_US
        const last = windowEnd(s, i, us, MAX_WINDOW_BYTES)
        const ctl = new AbortController()
        w = await this.#read({ first: i, last, ctl, promise: this.#fetch(i, last, ctl.signal) })
        if (!w) throw new DOMException('closed', 'AbortError')
      }
      this.#cur = w
    }
    if (playing && !this.#next && w.last + 1 < s.count) {
      if (i - w.first >= (w.last - w.first) * PREFETCH_AT) this.#prefetch(w.last + 1)
    }
    const off = s.offset[i]! - w.start
    return w.data.subarray(off, off + s.size[i]!)
  }

  /** Ask for the window from `i` before the decoder does; {@link bytes} picks it up. */
  warm(i: number): void {
    if (!this.#closed && !this.#cur && !this.#next) this.#prefetch(i, MIN_WINDOW_US)
  }

  #prefetch(first: number, us = this.#windowUs): void {
    const last = windowEnd(this.#s, first, us, MAX_WINDOW_BYTES)
    const ctl = new AbortController()
    const promise = this.#fetch(first, last, ctl.signal).catch(() => undefined)
    this.#next = { first, last, ctl, promise }
  }

  #cancelNext(): void {
    this.#next?.ctl.abort()
    this.#next = undefined
  }

  async #fetch(first: number, last: number, signal: AbortSignal): Promise<Window> {
    const s = this.#s
    let start = Number.POSITIVE_INFINITY
    let end = 0
    for (let k = first; k <= last; k++) {
      const o = s.offset[k]!
      if (o < start) start = o
      const e = o + s.size[k]!
      if (e > end) end = e
    }
    const t0 = this.#now()
    const data = await this.#src.read(start, end - start, signal)
    if (this.#closed) throw new DOMException('closed', 'AbortError')
    signal.throwIfAborted()
    this.#stats.bytesFetched += data.byteLength
    this.#stats.requests = (this.#stats.requests ?? 0) + 1
    this.#adapt(this.#now() - t0, s.dts[last]! + s.duration[last]! - s.dts[first]!)
    return { start, data, first, last }
  }

  /** Grow the window on a slow link, shrink it on a fast one. */
  #adapt(ms: number, spanUs: number): void {
    if (spanUs <= 0) return
    const share = (ms * 1000) / spanUs
    if (share > SLOW_SHARE) this.#windowUs = Math.min(MAX_WINDOW_US, this.#windowUs * 1.5)
    else if (share < FAST_SHARE) this.#windowUs = Math.max(MIN_WINDOW_US, this.#windowUs / 1.25)
  }

  close(): void {
    this.#closed = true
    this.#reading?.ctl.abort()
    this.#cancelNext()
    this.#cur = undefined
  }
}
