/** Run the real clock, source pool and transition gating with no GPU or decoder. */
import { afterEach, expect, it, vi } from 'vitest'
import { createPreviewEngine } from './engine.ts'
import { createMediaStats } from './media/source.ts'
import { asset, mainTrack, project, video } from './test/model.ts'

const fake = vi.hoisted(() => ({
  play: vi.fn<(t: number) => void>(),
  stop: vi.fn<() => void>(),
  present: vi.fn<() => void>(),
  lag: 0,
}))
vi.mock('./gl/compositor.ts', async (orig) => ({
  ...(await orig<typeof import('./gl/compositor.ts')>()),
  Compositor: class {
    stats = { uploads: 0, draws: 0 }
    begin() {}
    clear() {}
    layer() {}
    transition() {}
    present = fake.present
    dispose() {}
  },
}))
vi.mock('./gl/lut.ts', () => ({
  LutStore: class {
    clear() {}
  },
}))
vi.mock('./audio/engine.ts', () => ({
  AudioEngine: class {
    ctx = { currentTime: 0 }
    unlock() {}
    setVoices() {}
    prefetch() {}
    play = fake.play
    stop = fake.stop
    schedule() {}
    destroy() {}
  },
}))
class Source {
  info = { width: 720, height: 1280, rotation: 0, duration: 10000000 }
  kind = 'element'
  constructor(readonly url: string) {}
  want() {}
  frame(t: number) {
    const lag = this.url === 'b' ? fake.lag : 0
    return { image: {}, exact: lag === 0, timestamp: t + lag, version: 0 }
  }
  close() {}
}
vi.mock('./media/element.ts', () => ({
  get ElementSource() {
    return Source
  },
}))
vi.mock('./media/image.ts', async (orig) => ({
  ...(await orig<typeof import('./media/image.ts')>()),
  get ImageSource() {
    return class extends Source {
      override kind = 'image'
    }
  },
}))

function noFrame() {
  throw new Error('no frame queued')
}
function harness() {
  let tick: FrameRequestCallback = noFrame
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    tick = cb
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn<typeof cancelAnimationFrame>())
  vi.stubGlobal('AudioContext', function FakeContext() {})
  const canvas = Object.assign(new EventTarget(), { style: {}, getContext: () => ({}) })
  const engine = createPreviewEngine(canvas as unknown as HTMLCanvasElement, {
    mediaUrl: (id) => id,
    posterUrl: (id) => 'poster/' + id,
    assUrl: () => '',
    packFileUrl: () => '',
    fonts: [],
    decoder: 'element',
  })
  return { engine, frame: () => tick(performance.now()) }
}
afterEach(() => {
  fake.lag = 0
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('holds both sides of a dissolve and its sound until the incoming frame belongs to the new cut', () => {
  const { engine, frame } = harness()
  try {
    engine.setProject(
      project([
        mainTrack([
          video(),
          video({ assetId: 'b', transitionIn: { type: 'fade', duration: 400000 } }),
        ]),
      ]),
      { a1: asset(), b: asset({ id: 'b' }) },
    )
    engine.play()
    frame()
    expect(fake.play).toHaveBeenCalledOnce()
    fake.lag = 4_000_000
    engine.seek(800000)
    frame()
    expect(engine.stats?.waiting).toBe(true)
    expect(fake.present).toHaveBeenCalledOnce()
    expect(fake.play).toHaveBeenCalledOnce()
    fake.lag = 0
    engine.resize()
    frame()
    expect(engine.stats?.waiting).toBe(false)
    expect(fake.play).toHaveBeenLastCalledWith(800000)
    expect(fake.present).toHaveBeenCalledTimes(2)
  } finally {
    engine.destroy()
  }
})

it('shows a fresh video poster but waits for moving pictures before starting music', () => {
  const { engine, frame } = harness()
  try {
    const p = project([mainTrack([video()])])
    engine.setProject(p, { a1: asset({ proxy: 'pending', thumbnails: 'ready' }) })
    engine.play()
    frame()
    expect(fake.present).toHaveBeenCalledOnce()
    expect(fake.play).not.toHaveBeenCalled()
    expect(engine.stats?.waiting).toBe(true)
    engine.setProject(p, { a1: asset() })
    frame()
    expect(fake.play).toHaveBeenCalledOnce()
    expect(engine.stats?.waiting).toBe(false)
  } finally {
    engine.destroy()
  }
})

it('does not upload old pixels or restart an in-flight element seek', async () => {
  const { ElementSource } =
    await vi.importActual<typeof import('./media/element.ts')>('./media/element.ts')
  const el = Object.assign(new EventTarget(), {
    readyState: 2,
    paused: false,
    currentTime: 0,
    seeking: true,
  })
  vi.stubGlobal('document', { createElement: () => el })
  const src = new ElementSource('/clip', createMediaStats())
  src.want(4_000_000, true, 1)
  expect(el.currentTime).toBe(0)
  expect(src.frame(0)).toBeNull()
  el.seeking = false
  src.want(4_000_000, true, 1)
  expect(el.currentTime).toBe(4)
  expect(src.frame(4_000_000)?.exact).toBe(true)
})
