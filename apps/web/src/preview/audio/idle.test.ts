import { afterEach, expect, it, vi } from 'vitest'
import { MediaFiles } from '../media/mediaFile.ts'
import { AudioEngine } from './engine.ts'

class Output {
  state = 'running'
  onstatechange: (() => void) | null = null
  currentTime = 0
  suspend = vi.fn<() => Promise<void>>(async () => {
    this.state = 'suspended'
  })
  resume = vi.fn<() => Promise<void>>(async () => {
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
      gain: { cancelScheduledValues() {}, setValueAtTime() {} },
      connect() {
        return this
      },
    }
  }
  createBuffer() {
    return {}
  }
  createBufferSource() {
    return { connect() {}, start() {} }
  }
}

function harness() {
  vi.useFakeTimers()
  const ctx = new Output()
  vi.stubGlobal('AudioContext', function () {
    return ctx
  })
  const audio = new AudioEngine({
    files: new MediaFiles(),
    cacheBytes: 1024,
    urlOf: () => undefined,
  })
  const ready = vi.fn<() => void>()
  audio.onUnlock = ready
  return { ctx, audio, ready }
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps a brief pause or seek warm and parks a longer pause', async () => {
  const { ctx, audio } = harness()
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
  expect(audio.play(400000)).toBeDefined()
  expect(audio.anchor?.t).toBe(400000)
  audio.destroy()
})
it('returns a gesture-unlocked context to sleep if play was never requested', async () => {
  const { ctx, audio, ready } = harness()
  ctx.state = 'suspended'
  const target = new EventTarget()
  audio.unlock(target)
  audio.idle()
  target.dispatchEvent(new Event('click'))
  await vi.advanceTimersByTimeAsync(1500)
  expect(ctx.suspend).toHaveBeenCalledOnce()
  expect(ready).not.toHaveBeenCalled()
  audio.destroy()
})
it('requests a fresh timeline anchor after asynchronous resume, only while playing', async () => {
  const { ctx, audio, ready } = harness()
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
