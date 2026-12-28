/**
 * Lazily decoded audio segments with an LRU byte budget.
 *
 * MP4 proxies: the AAC samples of one {@link SEGMENT_US} window (plus a few frames of decoder
 * pre-roll) are fetched with coalesced Range requests — never the interleaved video bytes —
 * wrapped as ADTS and decoded with `decodeAudioData` (works on every browser, Safari
 * included, and decodes off the main thread). The result is trimmed to exactly
 * [seg·L, (seg+1)·L) so pieces from consecutive segments butt together sample-accurately.
 *
 * A long sound without a proxy comes from the host in pieces, each a small MP4 of its own with a
 * little of its surroundings (`{n}` in the URL is its number, server media/soundPiece.ts).
 *
 * Anything else (short MP3/WAV/OGG) is decoded whole, and only the pieces around the
 * one asked for are kept: a song of five minutes takes 110 MB, more than all the sound of a
 * reel may take on a phone, and it and the other sounds would push each other out for ever.
 */
import { LruCache } from '../lru.ts'
import { SOUND_LEAD, SOUND_PIECE } from '@reelforge/core'
import { coalesceRanges, MemoryByteSource, type ByteSource } from '../media/byteSource.ts'
import type { MediaFile, MediaFiles } from '../media/mediaFile.ts'
import { readMp4Info, type Mp4Track } from '../media/mp4.ts'
import { parseAsc, toAdts } from './adts.ts'

/** Segment length (us): ~3.8 MB of stereo float at 48 kHz, decoded in ~10–30 ms. */
export const SEGMENT_US = SOUND_PIECE
/** Where the number of a piece goes in the URL of a sound the host cuts. */
const PIECE_NUMBER = '{n}'
export const cutByHost = (url: string): boolean => url.includes(PIECE_NUMBER)
/** AAC frames decoded before the segment start to settle the decoder (MDCT overlap). */
const PREROLL_FRAMES = 3
/** Byte gap below which sample ranges are merged into one request. */
const COALESCE_GAP = 64 * 1024
/** Pieces kept after the one asked for when a file had to be decoded whole. */
const AHEAD = 5

interface AssetAudio {
  /** Segment length (us); undefined while probing. */
  seg: number | undefined
  track: Mp4Track | undefined
  file: MediaFile
  failed: boolean
  /** Failed on the way here, not in the decoder: worth asking for again. */
  lost: boolean
  tries: number
  /** The file being decoded whole; pieces asked for meanwhile are cut from the same one. */
  whole?: Promise<AudioBuffer> | undefined
  isWhole: boolean
  /** The host cuts the pieces. */
  inPieces: boolean
}

/** A sound that did not arrive is asked for this often, a little later each time. */
const MAX_TRIES = 4
const RETRY_MS = 400

/** The bytes are here, the browser cannot read them. */
class Undecodable extends Error {}

/** Index range [first, last] of samples whose presentation span intersects [t0, t1). */
export function sampleRange(
  cts: Float64Array,
  duration: Float64Array,
  count: number,
  t0: number,
  t1: number,
): [number, number] {
  // audio samples are in presentation order; binary search the first sample ending after t0
  let lo = 0
  let hi = count
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (cts[mid]! + duration[mid]! <= t0) lo = mid + 1
    else hi = mid
  }
  const first = lo
  let last = first - 1
  while (last + 1 < count && cts[last + 1]! < t1) last++
  return [first, last]
}

export class AudioSegments {
  readonly #decoder: () => BaseAudioContext
  readonly #files: MediaFiles
  readonly #assets = new Map<string, AssetAudio>()
  readonly #cache: LruCache<string, AudioBuffer>
  readonly #loading = new Set<string>()
  /** Index ready to request pieces, or a piece ready to play. */
  onReady: ((what: 'index' | 'segment') => void) | undefined

  /** `decoder` is asked for only when there is something to decode. */
  constructor(decoder: () => BaseAudioContext, files: MediaFiles, maxBytes: number) {
    this.#decoder = decoder
    this.#files = files
    this.#cache = new LruCache(maxBytes)
  }

  /** Segment length for `url` (us); undefined while the file is being probed. */
  segmentLength(url: string): number | undefined {
    return this.#asset(url).seg
  }

  #asset(url: string): AssetAudio {
    let a = this.#assets.get(url)
    if (!a) {
      const entry: AssetAudio = {
        seg: undefined,
        track: undefined,
        file: this.#files.open(url),
        failed: false,
        lost: false,
        tries: 0,
        isWhole: false,
        inPieces: cutByHost(url),
      }
      a = entry
      this.#assets.set(url, entry)
      if (entry.inPieces) {
        entry.seg = SEGMENT_US
        return entry
      }
      const whole = () => {
        entry.seg = SEGMENT_US
        entry.isWhole = true
      }
      entry.file.info().then(
        (info) => {
          const t = info.audio
          if (t && t.format === 'mp4a' && t.description) {
            entry.track = t
            entry.seg = SEGMENT_US
          } else if (t) {
            whole() // e.g. Opus/ALAC in MP4: let the browser decode the whole file
          } else {
            entry.failed = true
          }
          this.onReady?.('index')
        },
        () => {
          whole() // not MP4 at all
          this.onReady?.('index')
        },
      )
    }
    return a
  }

  /** Decoded segment (optionally time-reversed), or undefined (load started). */
  get(url: string, seg: number, reversed: boolean): AudioBuffer | undefined {
    const key = `${url}|${seg}|${reversed ? 'r' : 'f'}`
    const hit = this.#cache.get(key)
    if (hit) return hit
    if (reversed) {
      const fwd = this.get(url, seg, false)
      if (!fwd) return undefined
      const rev = reverseBuffer(this.#decoder(), fwd)
      this.#cache.set(key, rev, bufferBytes(rev))
      return rev
    }
    const a = this.#asset(url)
    if (a.seg === undefined || a.failed || this.#loading.has(key)) return undefined
    this.#loading.add(key)
    const job = a.inPieces
      ? this.#piece(url, seg)
      : a.isWhole
        ? this.#pieceOfWhole(a, url, seg)
        : this.#tenSeconds(a.file.source, a.track!, seg * SEGMENT_US)
    job
      .then((buf) => {
        a.tries = 0
        this.#cache.set(key, buf, bufferBytes(buf))
        this.#loading.delete(key)
        this.onReady?.('segment')
      })
      .catch((err: unknown) => {
        if (!(err instanceof Undecodable) && ++a.tries < MAX_TRIES) {
          setTimeout(() => this.#loading.delete(key), RETRY_MS * 2 ** a.tries)
          return
        }
        // a corrupt / unsupported stream: stay silent rather than retrying every frame
        a.failed = true
        a.lost = !(err instanceof Undecodable)
        this.#loading.delete(key)
      })
    return undefined
  }

  /** The file has no sound that can be decoded. */
  failed(url: string): boolean {
    return this.#asset(url).failed
  }

  /** The sound did not get here (a dropped connection): `retryLost` asks again. */
  lost(url: string): boolean {
    return this.#asset(url).lost
  }

  retryLost(): void {
    for (const a of this.#assets.values())
      if (a.lost) Object.assign(a, { failed: false, lost: false, tries: 0 })
  }

  /** Whether pieces of this file are here already. */
  has(url: string): boolean {
    return this.#cache.some((key) => key.startsWith(`${url}|`))
  }

  /** True while the segment is on its way: neither decoded nor given up. */
  pending(url: string, seg: number, reversed: boolean): boolean {
    return this.get(url, seg, reversed) === undefined && !this.failed(url)
  }

  async #pieceOfWhole(a: AssetAudio, url: string, seg: number): Promise<AudioBuffer> {
    const mine = (a.whole ??= this.#decodeWhole(a))
    let whole: AudioBuffer
    try {
      whole = await mine
    } finally {
      // Not held on to: the pieces are.
      if (a.whole === mine) a.whole = undefined
    }
    const ctx = this.#decoder()
    const cut = (i: number) =>
      trimBuffer(ctx, whole, (i * SEGMENT_US) / 1e6, Math.min(SEGMENT_US / 1e6, whole.duration))
    // What comes next is needed soon, and decoding it all again would be a waste.
    for (let i = seg + 1; i <= seg + AHEAD && i * SEGMENT_US < whole.duration * 1e6; i++) {
      const key = `${url}|${i}|f`
      if (this.#cache.has(key)) continue
      const b = cut(i)
      this.#cache.set(key, b, bufferBytes(b))
    }
    return cut(seg)
  }

  async #decodeWhole(a: AssetAudio): Promise<AudioBuffer> {
    const res = await fetch(a.file.url, { credentials: 'include' })
    if (!res.ok) throw new Error(`GET ${a.file.url} → HTTP ${res.status}`)
    return this.#decode(await res.arrayBuffer())
  }

  async #piece(url: string, seg: number): Promise<AudioBuffer> {
    const at = url.replace(PIECE_NUMBER, String(seg))
    const res = await fetch(at, { credentials: 'include' })
    if (!res.ok) throw new Error(`GET ${at} → HTTP ${res.status}`)
    const source = new MemoryByteSource(new Uint8Array(await res.arrayBuffer()))
    const { audio } = await readMp4Info(source)
    if (!audio?.description) throw new Undecodable('no sound in the piece')
    return this.#tenSeconds(source, audio, seg > 0 ? SOUND_LEAD : 0)
  }

  /** The ten seconds from `t0` (µs) of a track, to the sample. */
  async #tenSeconds(source: ByteSource, t: Mp4Track, t0: number): Promise<AudioBuffer> {
    const s = t.samples
    const t1 = t0 + SEGMENT_US
    const ctx = this.#decoder()
    const [hitFirst, last] = sampleRange(s.cts, s.duration, s.count, t0, t1)
    const first = Math.max(0, hitFirst - PREROLL_FRAMES)
    if (last < first) return ctx.createBuffer(Math.max(1, t.channels), 1, ctx.sampleRate)
    const ranges = []
    for (let i = first; i <= last; i++)
      ranges.push({ start: s.offset[i]!, end: s.offset[i]! + s.size[i]! })
    const merged = coalesceRanges(ranges, COALESCE_GAP)
    const chunks = await Promise.all(merged.map((r) => source.read(r.start, r.end - r.start)))
    const frames: Uint8Array[] = []
    let ri = 0
    for (let i = first; i <= last; i++) {
      const off = s.offset[i]!
      while (off >= merged[ri]!.end) ri++
      const base = merged[ri]!.start
      frames.push(chunks[ri]!.subarray(off - base, off - base + s.size[i]!))
    }
    const adts = toAdts(parseAsc(t.description!), frames)
    const decoded = await this.#decode(adts.buffer as ArrayBuffer)
    // decoded sample 0 corresponds to the cts of the first fed frame
    return trimBuffer(ctx, decoded, (t0 - s.cts[first]!) / 1e6, SEGMENT_US / 1e6)
  }

  #decode(data: ArrayBuffer): Promise<AudioBuffer> {
    return this.#decoder()
      .decodeAudioData(data)
      .catch((err: unknown) => {
        throw new Undecodable(String(err))
      })
  }

  /** Bytes held by decoded segments. */
  get bytes(): number {
    return this.#cache.size
  }

  /** Forget assets whose URL is no longer used. */
  retain(urls: ReadonlySet<string>): void {
    for (const url of this.#assets.keys()) if (!urls.has(url)) this.#assets.delete(url)
  }

  clear(): void {
    this.#cache.clear()
  }
}

const bufferBytes = (b: AudioBuffer): number => b.length * b.numberOfChannels * 4

/** Copy [start, start + length) seconds of `src` into a new buffer (zero-padded at the ends). */
export function trimBuffer(
  ctx: BaseAudioContext,
  src: AudioBuffer,
  start: number,
  length: number,
): AudioBuffer {
  const sr = src.sampleRate
  const n = Math.max(1, Math.round(length * sr))
  const from = Math.round(start * sr)
  const out = ctx.createBuffer(src.numberOfChannels, n, sr)
  for (let c = 0; c < src.numberOfChannels; c++) {
    const data = src.getChannelData(c)
    const s0 = Math.max(0, from)
    const s1 = Math.min(data.length, from + n)
    if (s1 > s0) out.copyToChannel(data.subarray(s0, s1), c, s0 - from)
  }
  return out
}

/** Time-reversed copy of a buffer (reverse playback; WebAudio cannot play backwards). */
export function reverseBuffer(ctx: BaseAudioContext, src: AudioBuffer): AudioBuffer {
  const out = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate)
  for (let c = 0; c < src.numberOfChannels; c++) {
    const a = src.getChannelData(c)
    const b = out.getChannelData(c)
    for (let i = 0, j = a.length - 1; j >= 0; i++, j--) b[i] = a[j]!
  }
  return out
}
