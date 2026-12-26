/** Run the real clock, source pool and transition gating with no GPU or decoder. */
import type { Asset } from '@reelforge/core'
import { afterEach, expect, it, vi } from 'vitest'
import { createPreviewEngine } from './engine.ts'
import { createMediaStats } from './media/source.ts'
import { asset, image, mainTrack, project, track, video } from './test/model.ts'

const fake = vi.hoisted(() => ({
  play: vi.fn<(t: number) => void>(),
  anchor: undefined as { t: number; ctxTime: number } | undefined,
  stop: vi.fn<() => void>(),
  closed: vi.fn<() => void>(),
  idle: vi.fn<(immediate?: boolean) => void>(),
  wake: vi.fn<() => void>(),
  prime: vi.fn<() => void>(),
  starting: undefined as 'device' | 'sound' | undefined,
  lost: false,
  /** The music is here up to this time of the reel. */
  dry: Number.POSITIVE_INFINITY,
  retried: vi.fn<() => void>(),
  device: { running: true, ticking: true, currentTime: 0 },
  prefetch: vi.fn<(t: number) => void>(),
  layer: vi.fn<(target: string, d: { image: unknown }) => void>(),
  prepare: vi.fn<(image: unknown) => boolean>(() => false),
  opened: vi.fn<(url: string) => void>(),
  /** Pictures that are not here yet. */
  missing: new Set<string>(),
  present: vi.fn<() => void>(),
  lag: 0,
  broken: false,
  sound: undefined as { urlOf(id: string): string | undefined } | undefined,
}))
vi.mock('./gl/compositor.ts', async (orig) => ({
  ...(await orig<typeof import('./gl/compositor.ts')>()),
  Compositor: class {
    stats = { uploads: 0, draws: 0 }
    begin() {}
    clear() {}
    layer = fake.layer
    prepare = fake.prepare
    sweep() {}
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
    constructor(opts: NonNullable<typeof fake.sound>) {
      fake.sound = opts
    }
    get ctx() {
      return { currentTime: fake.device.currentTime }
    }
    get running() {
      return fake.device.running
    }
    get ticking() {
      return fake.device.ticking
    }
    idle = fake.idle
    wake = fake.wake
    setVoices() {}
    prefetch = fake.prefetch
    prime = fake.prime
    starting = () => fake.starting
    songMissing = (t: number) => t >= fake.dry
    lost = () => fake.lost
    retryLost = fake.retried
    holds = () => false
    play = fake.play
    get anchor() {
      return fake.anchor
    }
    stop = fake.stop
    schedule() {}
    destroy() {}
  },
}))
class Source {
  kind = 'element'
  constructor(readonly url: string) {
    fake.opened(url)
  }
  get info() {
    if (fake.missing.has(this.url)) return undefined
    return { width: 720, height: 1280, rotation: 0, duration: 10000000 }
  }
  want() {}
  get error() {
    return fake.broken ? new Error('no connection') : undefined
  }
  frame(t: number) {
    if (fake.broken) return null
    const lag = this.url === 'b' ? fake.lag : 0
    return { image: this.url, exact: lag === 0, timestamp: t + lag, version: 0 }
  }
  close = fake.closed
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
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn<typeof requestAnimationFrame>((cb) => {
      tick = cb
      return 1
    }),
  )
  vi.stubGlobal('cancelAnimationFrame', vi.fn<typeof cancelAnimationFrame>())
  vi.stubGlobal('AudioContext', function FakeContext() {})
  const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: new EventTarget() })
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: doc,
    style: {},
    getContext: () => ({}),
  })
  const engine = createPreviewEngine(canvas as unknown as HTMLCanvasElement, {
    mediaUrl: (id, version) => (version === 'original' ? `${id}/original` : id),
    soundUrl: (id) => `${id}/{n}`,
    photoUrl: (id, side) => `${id}@${side}`,
    posterUrl: (id) => 'poster/' + id,
    assUrl: () => '',
    packFileUrl: () => '',
    fonts: [],
    decoder: 'element',
  })
  return { engine, doc, frame: (time = performance.now()) => tick(time) }
}
afterEach(() => {
  fake.lag = 0
  fake.broken = false
  fake.starting = undefined
  fake.lost = false
  fake.anchor = undefined
  fake.missing.clear()
  fake.dry = Number.POSITIVE_INFINITY
  fake.device = { running: true, ticking: true, currentTime: 0 }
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

it('shows a picture that was lost with the connection once the computer is back', () => {
  const { engine, frame } = harness()
  try {
    fake.broken = true
    engine.setProject(project([mainTrack([video()])]), { a1: asset() })
    frame()
    frame()
    expect(engine.pictureUnavailable).toBe(true)
    fake.broken = false
    engine.resize()
    frame()
    expect(engine.pictureUnavailable).toBe(true)
    engine.retryLost!()
    frame()
    expect(engine.pictureUnavailable).toBe(false)
    expect(fake.retried).toHaveBeenCalledOnce()
  } finally {
    engine.destroy()
  }
})

it('asks again by itself for pictures that failed, less and less often, and then stops', () => {
  vi.useFakeTimers()
  const { engine, frame } = harness()
  try {
    fake.broken = true
    engine.setProject(project([mainTrack([video()])]), { a1: asset() })
    const asked: number[] = []
    let before = 0
    for (let s = 0; s < 300; s++) {
      frame()
      frame()
      if (fake.opened.mock.calls.length > before) asked.push(s)
      before = fake.opened.mock.calls.length
      vi.advanceTimersByTime(1000)
    }
    expect(asked.length).toBe(7)
    const gaps = asked.slice(1).map((s, i) => s - asked[i]!)
    expect(gaps).toEqual(gaps.toSorted((a, b) => a - b))
    // Back again: Play asks at once.
    fake.broken = false
    engine.play()
    frame()
    expect(engine.pictureUnavailable).toBe(false)
  } finally {
    engine.destroy()
    vi.useRealTimers()
  }
})

it('plays a song in pieces while it has no light version, never the original of a long one', () => {
  const { engine } = harness()
  try {
    const p = project([mainTrack([video()])])
    const song = (proxy: Asset['proxy'], duration = 200_000_000) => {
      engine.setProject(p, { a1: asset(), s: asset({ id: 's', kind: 'audio', proxy, duration }) })
      return fake.sound!.urlOf('s')
    }
    expect(song('pending')).toBe('s/{n}')
    expect(song('processing')).toBe('s/{n}')
    expect(song('ready')).toBe('s')
    // It could not be made.
    expect(song('not-needed')).toBe('s/{n}')
    // As small as its light version would be.
    expect(song('not-needed', 2_000_000)).toBe('s/original')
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

it.each([24, 25, 30, 50, 60] as const)(
  'limits a 120 Hz touch display to the %i fps project rate without throttling seeks',
  (fps) => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const { engine, frame } = harness()
    try {
      engine.setProject(
        project([mainTrack([video({ duration: 5_000_000 })])], { settings: { fps } }),
        { a1: asset() },
      )
      engine.play()
      const t = performance.now()
      for (let i = 0; i < 120; i++) frame(t + (i * 1000) / 120)
      expect(fake.present).toHaveBeenCalledTimes(fps)
      expect(engine.stats?.qualityLevel).toBe(0)
      engine.seek(2_000_000)
      frame(t + 995)
      expect(fake.present).toHaveBeenCalledTimes(fps + 1)
      expect(engine.time).toBe(2_000_000)
    } finally {
      engine.destroy()
    }
  },
)

it('pauses a hidden touch preview, cancels redraws, and resumes only on explicit play', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const { engine, doc, frame } = harness()
  try {
    engine.setProject(project([mainTrack([video()])]), { a1: asset() })
    engine.play()
    frame()
    expect(fake.wake).toHaveBeenCalledOnce()
    doc.hidden = true
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(engine.playing).toBe(false)
    expect(fake.idle).toHaveBeenLastCalledWith(true)
    expect(fake.closed).toHaveBeenCalledOnce()
    expect(cancelAnimationFrame).toHaveBeenCalled()
    const calls = vi.mocked(requestAnimationFrame).mock.calls.length
    engine.resize()
    engine.play()
    expect(engine.playing).toBe(false)
    expect(requestAnimationFrame).toHaveBeenCalledTimes(calls)
    doc.hidden = false
    doc.dispatchEvent(new Event('visibilitychange'))
    frame()
    expect(engine.playing).toBe(false)
    engine.play()
    frame()
    expect(fake.wake).toHaveBeenCalledTimes(2)
    doc.defaultView.dispatchEvent(new Event('pagehide'))
    expect(engine.playing).toBe(false)
    doc.defaultView.dispatchEvent(new Event('pageshow'))
    expect(engine.playing).toBe(false)
  } finally {
    engine.destroy()
  }
  fake.idle.mockClear()
  doc.defaultView.dispatchEvent(new Event('pagehide'))
  expect(fake.idle).not.toHaveBeenCalled()
})

const pictures = () => fake.layer.mock.calls.map(([, d]) => d.image)

it('stands in the poster while the first video loads, and never again after that', () => {
  const { engine, frame } = harness()
  try {
    const p = project([mainTrack([video({ assetId: 'b' }), video({ assetId: 'c' })])])
    const assets = {
      b: asset({ id: 'b', thumbnails: 'ready' }),
      c: asset({ id: 'c', thumbnails: 'ready' }),
    }
    fake.lag = 4_000_000
    engine.setProject(p, assets)
    frame()
    expect(pictures()).toEqual(['poster/b'])
    expect(engine.stats?.frameExact).toBe(false)
    // Play waits for the video: a song over a still picture is not the reel.
    engine.play()
    frame()
    expect(engine.stats?.waiting).toBe(true)
    expect(fake.play).not.toHaveBeenCalled()
    fake.lag = 0
    engine.resize()
    frame()
    expect(pictures().at(-1)).toBe('b')
    expect(engine.stats?.frameExact).toBe(true)
    expect(fake.play).toHaveBeenCalledOnce()
    // From here a frame that is late keeps the picture before it.
    engine.pause()
    fake.lag = 4_000_000
    fake.layer.mockClear()
    engine.seek(500_000)
    frame()
    expect(pictures()).toEqual([])
    // Another reel starts over.
    engine.setProject({ ...p, id: 'other' }, assets)
    frame()
    expect(pictures()).toEqual(['poster/b'])
  } finally {
    engine.destroy()
  }
})

it('shows photos as large as the reel leaves room for, never the thumbnail', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const { engine, frame } = harness()
  try {
    const photos = (n: number) => {
      const ids = Array.from({ length: n }, (_, i) => `p${i}`)
      const clips = ids.map((assetId) => ({ ...video({ assetId }), type: 'image' as const }))
      const of = ids.map((id) => {
        const size = { width: 5712, height: 4284, size: 5_000_000, mime: 'image/jpeg' }
        return [id, asset({ id, kind: 'image', thumbnails: 'ready', ...size })] as const
      })
      engine.setProject(project([mainTrack(clips)]), Object.fromEntries(of))
      fake.layer.mockClear()
      frame()
      return pictures()
    }
    expect(photos(3)).toEqual(['p0@2160'])
    expect(photos(21)).toEqual(['p0@1440'])
    expect(photos(3)).toEqual(['p0@2160'])
  } finally {
    engine.destroy()
  }
})

it('leaves the picture empty when a video has no poster yet', () => {
  const { engine, frame } = harness()
  try {
    fake.lag = 4_000_000
    engine.setProject(project([mainTrack([video({ assetId: 'b' })])]), {
      b: asset({ id: 'b', thumbnails: 'pending' }),
    })
    frame()
    expect(fake.present).not.toHaveBeenCalled()
  } finally {
    engine.destroy()
  }
})

it('starts the first Play with its sound, but never holds the picture long for it', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  const { engine, frame } = harness()
  try {
    engine.setProject(project([mainTrack([video()])]), { a1: asset() })
    engine.seek(0)
    expect(fake.prefetch).not.toHaveBeenCalled() // the picture's bytes go first
    frame()
    expect(fake.prefetch).toHaveBeenCalledExactlyOnceWith(0)
    fake.starting = 'device'
    engine.play()
    expect(fake.prime).toHaveBeenCalledOnce()
    frame()
    now.mockReturnValue(1300)
    frame()
    expect(fake.play).not.toHaveBeenCalled()
    fake.starting = undefined
    frame()
    expect(fake.play).toHaveBeenCalledExactlyOnceWith(0)
    engine.pause()
    fake.starting = 'device'
    engine.play()
    frame()
    expect(fake.play).toHaveBeenCalledOnce()
    now.mockReturnValue(3350)
    frame()
    expect(fake.play).toHaveBeenCalledTimes(2)
  } finally {
    now.mockRestore()
    engine.destroy()
  }
})

it('goes ahead without a device that takes too long, and lets the sound join in step', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  const { engine, frame } = harness()
  try {
    engine.setProject(project([mainTrack([video()])]), { a1: asset() })
    frame()
    fake.starting = 'device'
    fake.device.ticking = false
    engine.play()
    frame(1000)
    now.mockReturnValue(1500)
    frame(1500)
    expect(engine.stats!.waiting).toBe(false)
    for (const ms of [2000, 2300]) {
      now.mockReturnValue(ms)
      frame(ms)
    }
    // Nothing moves: said, not left to be guessed.
    expect(engine.stats!.waiting).toBe(true)
    now.mockReturnValue(3000)
    frame(3000)
    frame(3200)
    expect(engine.time).toBe(200_000)
    expect(fake.play).not.toHaveBeenCalled()
    fake.device = { running: true, ticking: true, currentTime: 0.02 }
    now.mockReturnValue(3300)
    frame(3300)
    expect(fake.play).toHaveBeenCalledExactlyOnceWith(200_000)
  } finally {
    now.mockRestore()
    engine.destroy()
  }
})

it('lets the sound join from a new device, whose clock starts at zero', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  const { engine, frame } = harness()
  try {
    engine.setProject(project([mainTrack([video({ duration: 9_000_000 })])]), { a1: asset() })
    frame()
    // It says it runs and stands still.
    fake.device = { running: true, ticking: true, currentTime: 40 }
    fake.anchor = { t: 0, ctxTime: 40.05 }
    engine.play()
    for (const ms of [1000, 1300, 1600, 1900, 2200, 2500]) {
      now.mockReturnValue(ms)
      frame(ms)
    }
    fake.play.mockClear()
    fake.anchor = undefined
    fake.device = { running: true, ticking: false, currentTime: 0 }
    now.mockReturnValue(4000)
    frame(4000)
    expect(fake.play).not.toHaveBeenCalled()
    fake.device = { running: true, ticking: true, currentTime: 0.1 }
    const before = engine.time
    now.mockReturnValue(4100)
    frame(4100)
    expect(fake.play).toHaveBeenCalledExactlyOnceWith(before)
  } finally {
    now.mockRestore()
    engine.destroy()
  }
})

/** A clip with its picture ready, whose song is what the test is about. */
const songReel = () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  const h = harness()
  h.engine.setProject(project([mainTrack([video()])]), { a1: asset() })
  h.frame()
  // Only frames the player asked for: one it forgot to ask for is a reel that hangs.
  const asked = vi.mocked(requestAnimationFrame).mock.calls
  let run = asked.length
  const at = (ms: number) => {
    now.mockReturnValue(ms)
    if (asked.length === run) return
    run = asked.length
    h.frame(ms)
  }
  const end = () => {
    now.mockRestore()
    h.engine.destroy()
  }
  return { ...h, at, end }
}

it('does not play before the song is there, however slowly it comes, and says what it waits for', () => {
  const { engine, at, end } = songReel()
  const waiting = vi.fn<() => void>()
  engine.on('waiting', waiting)
  try {
    fake.starting = 'sound'
    engine.play()
    at(1100)
    expect(waiting).not.toHaveBeenCalled() // too short to be worth saying
    for (const ms of [1500, 4000, 12_000]) at(ms)
    expect(fake.play).not.toHaveBeenCalled()
    expect(engine.time).toBe(0)
    expect(waiting).toHaveBeenCalledOnce()
    expect(engine.waitingFor).toBe('sound')
    fake.starting = undefined
    at(12_100)
    expect(fake.play).toHaveBeenCalledExactlyOnceWith(0)
    expect(engine.soundUnavailable).toBe(false)
  } finally {
    end()
  }
})

it('stops and says so when the song cannot be fetched, asks again on Play, then goes on without', () => {
  const { engine, at, end } = songReel()
  const status = vi.fn<() => void>()
  engine.on('sound-status', status)
  try {
    fake.lost = true
    engine.play()
    at(1100)
    expect(engine.playing).toBe(false)
    expect(engine.soundUnavailable).toBe(true)
    expect(status).toHaveBeenCalledOnce()

    // Arrived this time.
    fake.lost = false
    fake.retried.mockClear()
    engine.play()
    expect(fake.retried).toHaveBeenCalledOnce()
    at(1200)
    expect(engine.playing).toBe(true)
    expect(engine.soundUnavailable).toBe(false)

    // Never there: the second Play is not refused.
    engine.pause()
    fake.lost = true
    engine.play()
    at(1300)
    expect(engine.playing).toBe(false)
    engine.play()
    at(1400)
    at(1500)
    expect(engine.playing).toBe(true)
  } finally {
    end()
  }
})

it('gives up on a song that takes for ever, and can be paused while it waits', () => {
  const { engine, at, end } = songReel()
  try {
    fake.starting = 'sound'
    engine.play()
    at(1100)
    engine.pause()
    at(1200)
    expect(engine.playing).toBe(false)
    expect(engine.soundUnavailable).toBe(false)
    engine.play()
    at(1300)
    // The page stood still for half a minute: the song had no time to come.
    at(31_300)
    expect(engine.playing).toBe(true)
    fake.present.mockClear()
    for (let ms = 31_400; ms <= 50_000; ms += 100) at(ms)
    expect(engine.playing).toBe(true)
    // The picture is there already: drawing it again would only slow the song down.
    expect(fake.present).not.toHaveBeenCalled()
    for (let ms = 50_100; ms <= 51_500; ms += 100) at(ms)
    expect(engine.playing).toBe(false)
    expect(engine.soundUnavailable).toBe(true)
  } finally {
    end()
  }
})

it('holds the picture when the song runs dry in the middle', () => {
  const { engine, at, end } = songReel()
  try {
    engine.play()
    let ms = 1100
    const run = (n: number) => {
      for (let i = 0; i < n; i++) {
        ms += 16
        fake.device.currentTime = ms / 1000
        at(ms)
      }
    }
    run(5)
    fake.dry = engine.time + 200_000
    run(30)
    const held = engine.time
    expect(engine.waitingFor).toBe('sound')
    // It stopped before the sound did, and goes on from there: no silence, nothing left out.
    expect(held).toBeLessThan(fake.dry)
    expect(held).toBeGreaterThan(fake.dry - 100_000)
    run(10)
    expect(engine.time).toBe(held)
    fake.dry = Number.POSITIVE_INFINITY
    run(1)
    expect(fake.play).toHaveBeenLastCalledWith(held)
    run(5)
    expect(engine.playing).toBe(true)
    expect(engine.time).toBeGreaterThan(held)
  } finally {
    end()
  }
})

it('stops and says so when the next part of the song cannot be fetched', () => {
  const { engine, at, end } = songReel()
  try {
    engine.play()
    let ms = 1100
    const run = (n: number) => {
      for (let i = 0; i < n; i++) {
        ms += 16
        fake.device.currentTime = ms / 1000
        at(ms)
      }
    }
    run(5)
    fake.dry = engine.time + 200_000
    fake.lost = true
    run(30)
    expect(engine.playing).toBe(false)
    expect(engine.soundUnavailable).toBe(true)
    expect(engine.time).toBeLessThan(fake.dry)
  } finally {
    end()
  }
})

/** Photos of a second each under sheets of paper; the last one is seen by itself. */
function paperReel() {
  const S = 1_000_000
  const h = harness()
  fake.opened.mockClear()
  fake.prepare.mockClear()
  const photo = (id: string) => asset({ id, kind: 'image', mime: 'image/jpeg', duration: 0 })
  const paper = (id: string, as: 'sheet' | 'torn') =>
    asset({ id, kind: 'image', mime: 'image/webp', duration: 0, paper: { as } })
  const ids = ['p0', 'p1', 'p2']
  h.engine.setProject(
    project([
      mainTrack(ids.map((assetId) => image({ assetId, duration: S }))),
      track('overlay', [image({ assetId: 'sheet', start: 0, duration: 2 * S })]),
      track(
        'overlay',
        [0, 1].map((i) =>
          image({
            assetId: `t${i}`,
            start: i * S,
            duration: S,
            transform: { scale: { value: 0.6 } },
          }),
        ),
      ),
    ]),
    Object.fromEntries(
      [...ids.map(photo), paper('sheet', 'sheet'), paper('t0', 'torn'), paper('t1', 'torn')].map(
        (a) => [a.id, a],
      ),
    ),
  )
  const drawn = () => {
    fake.layer.mockClear()
    h.frame()
    return fake.layer.mock.calls.map(([, d]) => d.image)
  }
  const opened = () => fake.opened.mock.calls.map(([url]) => url)
  return { ...h, S, drawn, opened }
}

it('neither loads nor draws what lies under a sheet of paper, until the sheet is gone', () => {
  const { engine, S, drawn, opened } = paperReel()
  try {
    expect(drawn()).toEqual(['sheet', 't0'])
    expect(opened()).not.toContain('p0@2160')
    engine.seek(1.5 * S)
    expect(drawn()).toEqual(['sheet', 't1'])
    expect(opened().filter((u) => u.startsWith('p'))).toEqual([])
    // Shortly before it comes out it is there.
    engine.seek(1.8 * S)
    drawn()
    expect(opened()).toContain('p2@2160')
    engine.seek(2.5 * S)
    expect(drawn()).toEqual(['p2@2160'])
  } finally {
    engine.destroy()
  }
})

it('keeps the picture that was there while the paper is still to come', () => {
  const { engine, S, drawn } = paperReel()
  try {
    engine.seek(2.5 * S)
    drawn()
    fake.missing.add('sheet')
    engine.seek(0)
    expect(drawn()).toEqual([])
    fake.missing.clear()
    engine.seek(1)
    expect(drawn()).toEqual(['sheet', 't0'])
  } finally {
    engine.destroy()
  }
})

it('hands the pictures of the next cut over before it, one a frame', () => {
  const { engine, S, drawn } = paperReel()
  try {
    engine.seek(0.8 * S)
    fake.prepare.mockImplementation((im) => im === 't1')
    drawn()
    expect(fake.prepare.mock.calls.map(([im]) => im)).toContain('t1')
    expect(fake.prepare.mock.calls.map(([im]) => im)).not.toContain('p1@2160')
  } finally {
    fake.prepare.mockImplementation(() => false)
    engine.destroy()
  }
})
