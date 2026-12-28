import { afterEach, expect, it, vi } from 'vitest'
import { MediaFiles } from '../media/mediaFile.ts'
import { AudioEngine } from './engine.ts'

class Output {
  state = 'suspended'
  onstatechange: (() => void) | null = null
  currentTime = 0
  suspend = vi.fn<() => Promise<void>>(async () => {
    this.state = 'suspended'
  })
  resume = vi.fn<() => Promise<void>>(async () => {
    await Promise.resolve() // never within the call, as in browsers
    this.state = 'running'
  })
  close = vi.fn<() => Promise<void>>(async () => {
    this.state = 'closed'
  })
  createDynamicsCompressor() {
    return { threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} }
  }
  createGain() {
    return {
      gain: {
        value: 1,
        cancelScheduledValues() {},
        setValueAtTime() {},
        linearRampToValueAtTime() {},
      },
      connect() {
        return this
      },
      disconnect() {},
    }
  }
  createBuffer() {
    return {}
  }
  started: { when: number | undefined; offset: number | undefined }[] = []
  createBufferSource() {
    const { started } = this
    return {
      playbackRate: {},
      connect() {},
      disconnect() {},
      stop() {},
      start(when?: number, offset?: number) {
        started.push({ when, offset })
      },
    }
  }
}

function harness(over: Partial<ConstructorParameters<typeof AudioEngine>[0]> = {}) {
  vi.useFakeTimers()
  const ctx = new Output()
  const made = vi.fn<() => Output>(() => ctx)
  vi.stubGlobal('AudioContext', function () {
    return made()
  })
  const taps = new EventTarget()
  vi.stubGlobal('window', taps)
  const audio = new AudioEngine({
    files: new MediaFiles(),
    cacheBytes: 1024,
    urlOf: () => undefined,
    ...over,
  })
  const ready = vi.fn<() => void>()
  audio.onUnlock = ready
  return { ctx, audio, ready, made, taps }
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps a brief pause or seek warm and parks a longer pause', async () => {
  const { ctx, audio } = harness()
  audio.wake()
  await vi.advanceTimersByTimeAsync(0)
  ctx.resume.mockClear()
  audio.idle()
  await vi.advanceTimersByTimeAsync(750)
  audio.wake()
  audio.play(200000)
  audio.stop()
  await vi.advanceTimersByTimeAsync(1100)
  expect(ctx.suspend).not.toHaveBeenCalled()
  audio.idle()
  await vi.advanceTimersByTimeAsync(1100)
  expect(ctx.suspend).toHaveBeenCalledOnce()
  audio.wake()
  expect(ctx.resume).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(0)
  expect(audio.play(400000)).toBeDefined()
  expect(audio.anchor?.t).toBe(400000)
  audio.destroy()
})
it('a photo that comes in does not interrupt the song, a lighter version or another song does', async () => {
  let url = 'song/{n}'
  vi.stubGlobal('fetch', () => new Promise(() => undefined))
  const { audio, ctx } = harness({ urlOf: () => url })
  const song = {
    clipId: 'c', assetId: 'song', trackId: 't', start: 0, end: 5_000_000, in: 0, speed: 1,
    reverse: false, volume: 1, fadeIn: 0, fadeOut: 0, duck: false, dialogue: false,
    preservePitch: false, music: true,
  } // prettier-ignore
  audio.setVoices([song])
  audio.wake()
  await vi.advanceTimersByTimeAsync(0)
  audio.play(0)
  const { anchor } = audio
  expect(anchor).toBeDefined()
  ctx.currentTime = 2
  audio.setVoices([{ ...song }])
  expect(audio.anchor).toBe(anchor)
  url = 'song/light/{n}'
  audio.setVoices([{ ...song }])
  expect(audio.anchor).not.toBe(anchor)
  const second = audio.anchor
  audio.setVoices([{ ...song, volume: 0.5 }])
  expect(audio.anchor).not.toBe(second)
  audio.destroy()
})
it('waits for the piece of a song it needs, and says when it does not come', async () => {
  const asked = vi.fn<(url: string) => Promise<Response>>(() => new Promise(() => undefined))
  vi.stubGlobal('fetch', asked)
  const { audio } = harness({ urlOf: () => 'song/{n}' })
  const song = {
    clipId: 'c', assetId: 'song', trackId: 't', start: 0, end: 5_000_000, in: 61_000_000, speed: 1,
    reverse: false, volume: 1, fadeIn: 0, fadeOut: 0, duck: false, dialogue: false,
    preservePitch: false, music: true,
  } // prettier-ignore
  audio.setVoices([song])
  audio.prime()
  expect(audio.starting(0)).toBe('sound')
  expect(audio.songMissing(0)).toBe(true)
  expect(asked.mock.calls.map(([u]) => u)).toEqual(['song/6'])
  audio.destroy()

  // The next one is asked for with it, not when it is due; past the end of the clip there is none.
  const pieces = (clip: object) => {
    asked.mockClear()
    const { audio: a } = harness({ urlOf: () => 'song/{n}' })
    a.setVoices([{ ...song, ...clip }])
    a.prefetch(0)
    a.destroy()
    return asked.mock.calls.map(([u]) => u)
  }
  expect(pieces({ end: 30_000_000 })).toEqual(['song/6', 'song/7'])
  expect(pieces({ end: 5_000_000 })).toEqual(['song/6'])
  expect(pieces({ end: 30_000_000, in: 0, reverse: true })).toEqual(['song/2', 'song/1'])

  asked.mockRejectedValue(new Error('offline'))
  const { audio: cut } = harness({ urlOf: () => 'song/{n}' })
  cut.setVoices([song])
  cut.prime()
  for (let i = 0; i < 700 && !cut.lost(0); i++) {
    cut.prefetch(0)
    await vi.advanceTimersByTimeAsync(16)
  }
  // Given up, not on its way; the song is still missing: the reel must not run on without it.
  expect([cut.lost(0), cut.loading(0), cut.songMissing(0)]).toEqual([true, false, true])
  cut.destroy()
})

function delayedSong() {
  // A non-MP4 file. The probe resolves asynchronously and the decoder then needs the whole file.
  const asked = vi.fn<() => Promise<Response>>(async () => new Response(new Uint8Array(8)))
  vi.stubGlobal('fetch', asked)
  const decoded = {
    duration: 5,
    length: 5,
    sampleRate: 1,
    numberOfChannels: 1,
    getChannelData: () => new Float32Array(5),
  }
  const decode = vi.fn<() => Promise<typeof decoded>>(async () => decoded)
  vi.stubGlobal('OfflineAudioContext', function () {
    const piece = { ...decoded, copyToChannel() {} }
    return { decodeAudioData: decode, createBuffer: () => piece }
  })
  const { audio, made } = harness({ urlOf: () => 'song.mp3', cacheBytes: 1 << 20 })
  audio.setVoices([
    {
      clipId: 'c', assetId: 'song', trackId: 't', start: 0, end: 5_000_000, in: 0, speed: 1,
      reverse: false, volume: 1, fadeIn: 0, fadeOut: 0, duck: false, dialogue: false,
      preservePitch: false, music: true,
    },
  ]) // prettier-ignore
  audio.prefetch(0)
  const finishProbe = () => vi.advanceTimersByTimeAsync(5000)
  return { audio, asked, made, decode, finishProbe }
}

it('decodes the song once before Play, even if the file type was unknown at first', async () => {
  const { audio, made, decode, finishProbe } = delayedSong()
  await finishProbe()
  expect(decode).toHaveBeenCalledOnce()
  expect(audio.songMissing(0)).toBe(false)
  expect(made).not.toHaveBeenCalled()
  audio.destroy()
})
it.each([
  ['closing', (audio: AudioEngine) => audio.destroy()],
  ['hiding the editor', (audio: AudioEngine) => audio.idle(true)],
  ['seeking past the song', (audio: AudioEngine) => audio.prefetch(6_000_000)],
  ['changing the mix', (audio: AudioEngine) => audio.setVoices([])],
] as const)('ignores a late song probe after %s', async (_, change) => {
  const { audio, asked, decode, finishProbe } = delayedSong()
  change(audio)
  await finishProbe()
  expect(asked).toHaveBeenCalledOnce()
  expect(decode).not.toHaveBeenCalled()
  audio.destroy()
})

it('returns a context to sleep when the tap that opened it never led to Play', async () => {
  const { ctx, audio, ready } = harness()
  audio.idle()
  audio.prime()
  expect(ctx.resume).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1500)
  expect(ctx.suspend).toHaveBeenCalledOnce()
  expect(ready).not.toHaveBeenCalled()
  audio.destroy()
})
it('requests a fresh timeline anchor after asynchronous resume, only while playing', async () => {
  const { ctx, audio, ready } = harness()
  audio.prime()
  await vi.advanceTimersByTimeAsync(0)
  audio.idle(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(ctx.state).toBe('suspended')
  ctx.resume.mockImplementation(async () => {
    await Promise.resolve()
    ctx.state = 'running'
  })
  audio.wake()
  expect(audio.play(500000)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(0)
  expect(ready).toHaveBeenCalledOnce()
  audio.stop()
  audio.idle(true)
  await vi.advanceTimersByTimeAsync(0)
  audio.wake()
  audio.play(700000)
  audio.stop()
  audio.idle(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(ready).toHaveBeenCalledOnce()
  expect(ctx.state).toBe('suspended')
  audio.destroy()
})
it('handles Play arriving before suspension finishes and cleans up idle work', async () => {
  const { ctx, audio, ready } = harness()
  audio.prime()
  await vi.advanceTimersByTimeAsync(0)
  let finish!: () => void
  ctx.suspend.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        finish = () => {
          ctx.state = 'suspended'
          done()
        }
      }),
  )
  audio.idle(true)
  audio.wake()
  audio.play(300000)
  await vi.advanceTimersByTimeAsync(0)
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(ctx.state).toBe('running')
  expect(ready).toHaveBeenCalledOnce()
  audio.stop()
  audio.idle()
  audio.destroy()
  await vi.advanceTimersByTimeAsync(1200)
  expect(ctx.suspend).toHaveBeenCalledOnce()
  expect(ctx.close).toHaveBeenCalledOnce()
})

it('reports a call or Siri once while playing, and rests again when WebKit restarts it', async () => {
  const { ctx, audio } = harness()
  const interrupted = vi.fn<() => void>(() => {
    audio.stop()
    audio.idle()
  })
  audio.onInterrupted = interrupted
  audio.wake()
  await vi.advanceTimersByTimeAsync(0)
  audio.play(0)
  ctx.state = 'interrupted'
  ctx.onstatechange?.()
  expect(interrupted).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1100)
  ctx.suspend.mockClear()
  ctx.state = 'running'
  ctx.onstatechange?.()
  await vi.advanceTimersByTimeAsync(1100)
  expect(ctx.suspend).toHaveBeenCalledOnce()
  expect(ctx.state).toBe('suspended')
  audio.destroy()
})
it('claims the playback audio session only while sound can play', async () => {
  const session = { type: 'auto' }
  vi.stubGlobal('navigator', { audioSession: session })
  const { audio } = harness()
  expect(session.type).toBe('auto')
  audio.wake()
  audio.play(0)
  expect(session.type).toBe('playback')
  audio.stop()
  audio.idle()
  await vi.advanceTimersByTimeAsync(1100)
  expect(session.type).toBe('auto')
  audio.destroy()
})

it('opens no audio device until something is to be heard, then in the tap itself', async () => {
  const { ctx, audio, ready, made } = harness()
  audio.idle(false)
  audio.setVoices([])
  audio.prefetch(0)
  audio.setOverlay({ duration: 30 } as AudioBuffer)
  audio.stop()
  audio.idle(true)
  await vi.advanceTimersByTimeAsync(5000)
  expect(made).not.toHaveBeenCalled()
  expect(audio.starting(0)).toBeUndefined()

  audio.wake() // no await: iPhones allow this only before the tap's handler returns
  expect(made).toHaveBeenCalledOnce()
  expect(ctx.resume).toHaveBeenCalledOnce()
  expect(ctx.started).toHaveLength(1)
  expect(audio.starting(0)).toBe('device')
  await vi.advanceTimersByTimeAsync(0)
  expect(audio.starting(0)).toBe('device') // "running", but nothing has come out yet
  ctx.currentTime = 0.01
  expect(audio.starting(0)).toBeUndefined()
  expect(ready).not.toHaveBeenCalled() // Play has not started the sound yet

  // The song asked for before there was a device plays in step with the picture.
  ctx.currentTime = 4
  const at = audio.play(2_500_000)
  expect(at).toBeCloseTo(4.05)
  expect(ctx.started.at(-1)).toEqual({ when: at, offset: 2.5 })
  audio.stop()
  audio.play(3_000_000)
  expect(ctx.started.at(-1)?.offset).toBe(3)
  expect(made).toHaveBeenCalledOnce()
  audio.destroy()
})
it('plays again after the app was in the background, on the same device', async () => {
  const { ctx, audio, made } = harness()
  audio.wake()
  await vi.advanceTimersByTimeAsync(0)
  audio.play(0)
  audio.stop()
  audio.idle(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(ctx.state).toBe('suspended')
  audio.wake()
  expect(audio.starting(0)).toBe('device')
  await vi.advanceTimersByTimeAsync(0)
  ctx.currentTime = 9
  expect(audio.play(1_000_000)).toBeCloseTo(9.05)
  expect(made).toHaveBeenCalledOnce()
  audio.destroy()
})
it.each(['never finishes resuming', 'says it runs and stands still'])(
  'opens a new device when the old one %s after the background',
  async (how) => {
    const { ctx, audio, ready, made, taps } = harness()
    audio.wake()
    await vi.advanceTimersByTimeAsync(0)
    ctx.currentTime = 40
    audio.idle(true)
    await vi.advanceTimersByTimeAsync(0)
    if (how === 'never finishes resuming') ctx.resume.mockReturnValue(new Promise<void>(() => {}))
    // The new one starts only in a tap, as on iPhones.
    const fresh = new Output()
    fresh.resume.mockReturnValueOnce(new Promise<void>(() => {}))
    made.mockReturnValue(fresh)
    audio.wake()
    audio.play(1_000_000)
    // Slow is not dead: a healthy one took 3.6 s.
    await vi.advanceTimersByTimeAsync(4500)
    expect(made).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1000)
    expect(ctx.state).toBe('closed')
    expect(made).toHaveBeenCalledTimes(2)
    ready.mockClear()
    taps.dispatchEvent(new Event('pointerdown'))
    await vi.advanceTimersByTimeAsync(0)
    expect(ready).toHaveBeenCalledOnce()
    fresh.currentTime = 1
    expect(audio.play(2_000_000)).toBeCloseTo(1.05)
    // One that plays is kept.
    audio.wake()
    fresh.currentTime = 4
    await vi.advanceTimersByTimeAsync(6000)
    expect(made).toHaveBeenCalledTimes(2)
    audio.destroy()
  },
)
it('starts with the next tap when Play came from code and the browser refused', async () => {
  const { ctx, audio, ready, taps } = harness()
  ctx.resume.mockImplementationOnce(() => new Promise<void>(() => {}))
  expect(audio.play(500_000)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(100)
  expect(ready).not.toHaveBeenCalled()
  taps.dispatchEvent(new Event('pointerdown'))
  await vi.advanceTimersByTimeAsync(0)
  expect(ready).toHaveBeenCalledOnce()
  taps.dispatchEvent(new Event('pointerdown'))
  expect(ctx.resume).toHaveBeenCalledTimes(2)
  audio.destroy()
})
it('closes quietly when nothing was ever played', () => {
  const { ctx, audio, made } = harness()
  audio.destroy()
  audio.wake()
  audio.prime()
  expect(made).not.toHaveBeenCalled()
  expect(ctx.close).not.toHaveBeenCalled()
})
it('plays without sound when the browser gives no audio device, and asks again next time', () => {
  const { audio, made } = harness()
  made.mockImplementationOnce(() => {
    throw new DOMException('no more', 'NotSupportedError')
  })
  audio.prime()
  made.mockImplementationOnce(() => {
    throw new DOMException('no more', 'NotSupportedError')
  })
  expect(audio.play(0)).toBeUndefined()
  expect(audio.starting(0)).toBeUndefined()
  audio.stop()
  audio.wake()
  expect(made).toHaveBeenCalledTimes(3)
  audio.destroy()
})
