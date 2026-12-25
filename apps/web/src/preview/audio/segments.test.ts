/** Sound that has to be decoded whole, on a phone that cannot keep all of it. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MediaFiles } from '../media/mediaFile.ts'
import { AudioSegments, SEGMENT_US } from './segments.ts'

const RATE = 100 // samples a second: enough to count with
class Buf {
  readonly #data: Float32Array[]
  readonly numberOfChannels: number
  readonly length: number
  readonly sampleRate = RATE
  constructor(channels: number, length: number) {
    this.numberOfChannels = channels
    this.length = length
    this.#data = Array.from({ length: channels }, () => new Float32Array(length))
  }
  get duration() {
    return this.length / RATE
  }
  getChannelData = (c: number) => this.#data[c]!
  copyToChannel(from: Float32Array, c: number, at = 0) {
    this.#data[c]!.set(from, at)
  }
}
/** Bytes of one piece of ten seconds in stereo. */
const PIECE = (SEGMENT_US / 1e6) * RATE * 2 * 4

const seconds: Record<string, number> = { 'song.mp3': 280, 'hit.wav': 0.5 }
const load = vi.fn<(url: string) => Promise<Response>>()
const decode = vi.fn<(d: ArrayBuffer) => Promise<Buf>>()
beforeEach(() => {
  vi.useFakeTimers()
  load.mockReset().mockImplementation(async (url) => {
    const n = new TextEncoder().encode(url)
    return { ok: true, arrayBuffer: async () => n.buffer } as Response
  })
  decode.mockReset().mockImplementation(async (d) => {
    const b = new Buf(2, Math.round(seconds[new TextDecoder().decode(d)]! * RATE))
    // Every sample says when it is, so that a wrong cut is heard here.
    for (let i = 0; i < b.length; i++) b.getChannelData(0)[i] = i
    return b
  })
  vi.stubGlobal('fetch', load)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const make = (budget: number) => {
  const ctx = {
    sampleRate: RATE,
    decodeAudioData: decode,
    createBuffer: (c: number, n: number) => new Buf(c, n),
  } as unknown as BaseAudioContext
  const files = {
    open: (url: string) => ({ url, info: () => Promise.reject(new Error('not an MP4')) }),
  } as unknown as MediaFiles
  return new AudioSegments(() => ctx, files, budget)
}
/** Asks for the sound frame by frame, as the player does while it waits or plays. */
const frames = async (n: number, ask: () => void) => {
  for (let i = 0; i < n; i++) {
    ask()
    await vi.advanceTimersByTimeAsync(16)
  }
}

it('keeps a long song and the sounds over it, and fetches each of them once', async () => {
  // Less than the whole song, as on a phone.
  const s = make(PIECE * 8)
  await frames(60, () => {
    s.get('song.mp3', 0, false)
    s.get('hit.wav', 0, false)
  })
  expect(s.pending('song.mp3', 0, false)).toBe(false)
  expect(s.pending('hit.wav', 0, false)).toBe(false)
  expect(load.mock.calls.map(([u]) => u).toSorted()).toEqual(['hit.wav', 'song.mp3'])
  expect(s.bytes).toBeLessThanOrEqual(PIECE * 8)
})

it('cuts the pieces to the sample, and has the next ones ready', async () => {
  const s = make(PIECE * 8)
  // A reel uses the best part of a song, minutes in.
  await frames(5, () => s.get('song.mp3', 23, false))
  const [a, b] = [s.get('song.mp3', 23, false)!, s.get('song.mp3', 24, false)!]
  expect(a.getChannelData(0)[0]).toBe(230 * RATE)
  expect(b.getChannelData(0)[0]).toBe(a.getChannelData(0)[a.length - 1]! + 1)
  // The end of the song: silence after it.
  expect(s.get('song.mp3', 27, false)!.getChannelData(0)[0]).toBe(270 * RATE)
  expect(load).toHaveBeenCalledOnce()
})

it('asks again after a dropped connection, gives up in the end, and tries once more on Play', async () => {
  const s = make(PIECE * 8)
  load.mockRejectedValueOnce(new Error('offline'))
  await frames(120, () => s.get('song.mp3', 0, false))
  expect(s.pending('song.mp3', 0, false)).toBe(false)
  expect(load).toHaveBeenCalledTimes(2)

  const t = make(PIECE * 8)
  load.mockRejectedValue(new Error('offline'))
  await frames(700, () => t.get('song.mp3', 0, false))
  expect(t.lost('song.mp3')).toBe(true)
  expect(t.pending('song.mp3', 0, false)).toBe(false)
  load
    .mockReset()
    .mockImplementation(
      async (url) =>
        ({ ok: true, arrayBuffer: async () => new TextEncoder().encode(url).buffer }) as Response,
    )
  t.retryLost()
  await frames(10, () => t.get('song.mp3', 0, false))
  expect(t.get('song.mp3', 0, false)).toBeDefined()
})

it('does not ask again for a sound the browser cannot read', async () => {
  const s = make(PIECE * 8)
  decode.mockRejectedValue(new Error('EncodingError'))
  await frames(100, () => s.get('song.mp3', 0, false))
  expect(load).toHaveBeenCalledOnce()
  expect(s.failed('song.mp3')).toBe(true)
  expect(s.lost('song.mp3')).toBe(false)
})
