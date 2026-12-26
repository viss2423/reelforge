import type { ServerEvent } from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventSocket, type SocketState } from '@/api/ws.ts'

/** Minimal controllable WebSocket double. */
class FakeWS {
  static instances: FakeWS[] = []
  readyState = 0
  sent: string[] = []
  closed: { code?: number; reason?: string } | null = null
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  readonly url: string

  constructor(url: string) {
    this.url = url
    FakeWS.instances.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason }
    this.readyState = 3
  }
  /* test drivers */
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  message(data: unknown) {
    this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) })
  }
  drop(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

const latest = () => FakeWS.instances.at(-1)!
const HEARTBEAT = 1000

let win: EventTarget
let doc: EventTarget & { visibilityState: DocumentVisibilityState }
let sock: EventSocket

const create = (validate = true, heartbeatMs: number | 'default' = HEARTBEAT) => {
  sock = new EventSocket({
    url: () => 'wss://host/api/events?token=t',
    WebSocketImpl: FakeWS as unknown as typeof WebSocket,
    ...(heartbeatMs === 'default' ? {} : { heartbeatMs }),
    backoffBaseMs: 500,
    backoffMaxMs: 4000,
    validate,
    win: win as unknown as Window,
    doc: doc as unknown as Document,
  })
  return sock
}

const job: ServerEvent = {
  type: 'job',
  job: { id: 'j1', kind: 'export', status: 'running', progress: 0.5, createdAt: '2026-01-01' },
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(1) // deterministic backoff: always the ceiling
  FakeWS.instances = []
  win = new EventTarget()
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
})

afterEach(() => {
  sock?.stop()
  vi.useRealTimers()
})

describe('EventSocket', () => {
  it('connects and reports state changes', () => {
    const states: SocketState[] = []
    create().onState((s) => states.push(s))
    sock.start()
    sock.start() // idempotent
    expect(FakeWS.instances).toHaveLength(1)
    expect(latest().url).toBe('wss://host/api/events?token=t')
    latest().open()
    expect(sock.state).toBe('open')
    expect(states).toEqual(['connecting', 'open'])
  })

  it('knows an update from a lost host: quick retries, and requests can wait for the end', async () => {
    vi.useFakeTimers()
    create().start()
    latest().open()
    expect(sock.updating).toBe(false)
    latest().drop(1012)
    expect(sock.updating).toBe(true)
    const back = vi.fn<() => void>()
    void sock.back(15_000).then(back)
    // Not back yet: tried again about every second, however often it failed.
    for (let i = 0; i < 12; i++) {
      const n = FakeWS.instances.length
      await vi.advanceTimersByTimeAsync(1_000)
      expect(FakeWS.instances.length).toBeGreaterThan(n)
      latest().drop()
    }
    expect(back).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    latest().open()
    await vi.advanceTimersByTimeAsync(0)
    expect(back).toHaveBeenCalledOnce()
    expect(sock.updating).toBe(false)

    // An ordinary loss keeps nobody waiting.
    latest().drop()
    expect(sock.updating).toBe(false)
    await sock.back(15_000)
  })

  it('an update that does not end is a lost host', async () => {
    vi.useFakeTimers()
    create().start()
    latest().open()
    latest().drop(1012)
    const back = vi.fn<() => void>()
    void sock.back(15_000).then(back)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(back).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(46_000)
    expect(sock.updating).toBe(false)
  })

  it('dispatches typed events to type listeners and onAny', () => {
    create().start()
    latest().open()
    const jobs: unknown[] = []
    const any: unknown[] = []
    const projects: unknown[] = []
    sock.on('job', (e) => jobs.push(e.job.id))
    sock.on('project', (e) => projects.push(e))
    const off = sock.onAny((e) => any.push(e.type))
    latest().message(job)
    latest().message({ type: 'packs', version: '3' })
    off()
    latest().message(job)
    expect(jobs).toEqual(['j1', 'j1'])
    expect(any).toEqual(['job', 'packs'])
    expect(projects).toEqual([])
  })

  it('drops pongs, non-JSON, untyped and (when validating) malformed events', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    create().start()
    latest().open()
    const any = vi.fn<(e: ServerEvent) => void>()
    sock.onAny(any)
    latest().message({ type: 'pong' })
    latest().message('not json')
    latest().message({ hello: 1 })
    latest().message({ type: 'job', job: { id: 'x' } })
    expect(any).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('passes events through unvalidated when validation is off', () => {
    create(false).start()
    latest().open()
    const any = vi.fn<(e: ServerEvent) => void>()
    sock.onAny(any)
    latest().message({ type: 'job', job: { id: 'x' } })
    expect(any).toHaveBeenCalledOnce()
  })

  it('reconnects with exponential backoff and resets after a healthy connection', async () => {
    create().start()
    latest().drop() // never opened
    await vi.advanceTimersByTimeAsync(499)
    expect(FakeWS.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeWS.instances).toHaveLength(2)
    latest().drop()
    await vi.advanceTimersByTimeAsync(999)
    expect(FakeWS.instances).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(FakeWS.instances).toHaveLength(3)
    latest().drop()
    await vi.advanceTimersByTimeAsync(2000)
    expect(FakeWS.instances).toHaveLength(4)
    latest().drop()
    await vi.advanceTimersByTimeAsync(4000) // capped at backoffMaxMs
    expect(FakeWS.instances).toHaveLength(5)
    latest().open()
    latest().drop()
    await vi.advanceTimersByTimeAsync(500) // reset to base after success
    expect(FakeWS.instances).toHaveLength(6)
  })

  it('fires onReconnect only after a restored connection', async () => {
    const onReconnect = vi.fn<() => void>()
    create().onReconnect(onReconnect)
    sock.start()
    latest().open()
    expect(onReconnect).not.toHaveBeenCalled()
    latest().drop()
    await vi.advanceTimersByTimeAsync(500)
    latest().open()
    expect(onReconnect).toHaveBeenCalledOnce()
  })

  it('sends heartbeats and recycles a silent socket', async () => {
    create().start()
    const first = latest()
    first.open()
    await vi.advanceTimersByTimeAsync(HEARTBEAT)
    expect(first.sent).toEqual(['{"type":"ping"}'])
    first.message({ type: 'pong' }) // liveness
    await vi.advanceTimersByTimeAsync(HEARTBEAT * 2)
    expect(first.sent).toHaveLength(3)
    expect(first.closed).toBeNull()
    // Silence for > 2 heartbeats: considered dead, closed and replaced.
    await vi.advanceTimersByTimeAsync(HEARTBEAT)
    expect(first.closed).toMatchObject({ code: 4000 })
    expect(sock.state).toBe('closed')
    await vi.advanceTimersByTimeAsync(500)
    expect(FakeWS.instances).toHaveLength(2)
  })

  it('reconnects immediately when the browser comes online', async () => {
    create().start()
    latest().drop()
    win.dispatchEvent(new Event('online'))
    expect(FakeWS.instances).toHaveLength(2)
    // The pending backoff timer (at most 4 s) was cleared.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(FakeWS.instances).toHaveLength(2)
  })

  it('probes an open socket when the tab becomes visible, ignores hidden', () => {
    create().start()
    latest().open()
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(latest().sent).toEqual([])
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(latest().sent).toEqual(['{"type":"ping"}'])
  })

  it('suspends app pings while hidden, still delivers jobs and probes once on return', async () => {
    create().start()
    const ws = latest()
    ws.open()
    const receive = vi.fn<() => void>()
    sock.on('job', receive)
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(60_000)
    ws.message(job)
    expect(receive).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ws.sent).toHaveLength(0)
    expect(ws.closed).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(ws.sent).toEqual(['{"type":"ping"}'])
    ws.message({ type: 'pong' })
    await vi.advanceTimersByTimeAsync(HEARTBEAT)
    expect(ws.sent).toHaveLength(2)
    expect(FakeWS.instances).toHaveLength(1)
  })

  it('defers a pending retry and online events until foreground, then syncs once', async () => {
    const restored = vi.fn<() => void>()
    create().onReconnect(restored)
    sock.start()
    latest().open()
    latest().drop()
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    win.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeWS.instances).toHaveLength(1)
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    latest().open()
    expect(FakeWS.instances).toHaveLength(2)
    expect(restored).toHaveBeenCalledOnce()
  })

  it('stays quiet when a handshake finishes and fails in the background', async () => {
    create().start()
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    latest().open()
    await vi.advanceTimersByTimeAsync(HEARTBEAT * 2)
    expect(latest().sent).toHaveLength(0)
    latest().drop()
    expect(vi.getTimerCount()).toBe(0)
    sock.stop()
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(FakeWS.instances).toHaveLength(1)
  })

  it('replaces a socket which no longer responds when the screen wakes', async () => {
    create().start()
    const first = latest()
    first.open()
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(60_000)
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(first.closed).toBeNull()
    await vi.advanceTimersByTimeAsync(3500)
    expect(first.closed).toMatchObject({ code: 4000 })
    expect(FakeWS.instances).toHaveLength(2)
  })

  it('replaces a socket of the old network at once, however recent its last message', async () => {
    create(true, 'default').start()
    const first = latest()
    first.open()
    first.message(job)
    win.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(1_400)
    expect(FakeWS.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(first.closed).toMatchObject({ code: 4000 })
    expect(FakeWS.instances).toHaveLength(2)
  })

  it('keeps a socket that answers when the page comes back', async () => {
    create(true, 'default').start()
    latest().open()
    win.dispatchEvent(new Event('pageshow'))
    expect(latest().sent).toEqual(['{"type":"ping"}'])
    latest().message({ type: 'pong' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(FakeWS.instances).toHaveLength(1)
  })

  it('gives up a connect without an answer, and catches up once connected', async () => {
    const restored = vi.fn<(silent: boolean) => void>()
    create().onReconnect(restored)
    sock.start()
    await vi.advanceTimersByTimeAsync(8_000)
    expect(latest().closed).not.toBeNull()
    await vi.advanceTimersByTimeAsync(500)
    expect(FakeWS.instances).toHaveLength(2)
    // Back online while that one hangs as well: a new one right away.
    await vi.advanceTimersByTimeAsync(2_000)
    win.dispatchEvent(new Event('online'))
    expect(FakeWS.instances).toHaveLength(3)
    latest().open()
    expect(restored).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('says at once that lists may be old when the page is back, not after the new socket', () => {
    const woke = vi.fn<() => void>()
    create().start()
    sock.onWake(woke)
    latest().open()
    const away = (ms: number, gone: boolean) => {
      doc.visibilityState = 'hidden'
      doc.dispatchEvent(new Event('visibilitychange'))
      if (gone) latest().drop()
      vi.advanceTimersByTime(ms)
      woke.mockClear()
      doc.visibilityState = 'visible'
      doc.dispatchEvent(new Event('visibilitychange'))
      win.dispatchEvent(new Event('pageshow'))
      return woke.mock.calls.length
    }
    // Another app for a moment: the socket has told everything.
    expect(away(2_000, false)).toBe(0)
    // Long enough for it to be dead without a word.
    expect(away(60_000, false)).toBe(1)
    expect(away(2_000, true)).toBe(1)
  })

  it('does not connect a hidden launch until first visible', () => {
    doc.visibilityState = 'hidden'
    const catchUp = vi.fn<() => void>()
    create().onReconnect(catchUp)
    sock.start()
    expect(FakeWS.instances).toHaveLength(0)
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(FakeWS.instances).toHaveLength(1)
    latest().open()
    expect(catchUp).toHaveBeenCalledOnce()
  })

  it('eliminates the default 144 application ping requests per simulated hidden hour', () => {
    create(true, 'default').start()
    const ws = latest()
    ws.open()
    const send = ws.send.bind(ws)
    ws.send = (data) => {
      send(data)
      ws.message({ type: 'pong' })
    }
    vi.advanceTimersByTime(3_600_000)
    expect(ws.sent).toHaveLength(144)
    ws.sent.length = 0
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(3_600_000)
    expect(ws.sent).toHaveLength(0)
  })

  it('stop closes the socket and prevents reconnects', async () => {
    create().start()
    const ws = latest()
    ws.open()
    sock.stop()
    expect(ws.closed).toMatchObject({ code: 1000 })
    expect(sock.state).toBe('closed')
    ws.drop()
    win.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeWS.instances).toHaveLength(1)
  })

  it('retries when the WebSocket constructor throws', async () => {
    let fail = true
    sock = new EventSocket({
      url: () => 'wss://x',
      WebSocketImpl: function Throwing(this: unknown, url: string) {
        if (fail) {
          fail = false
          throw new Error('bad url')
        }
        return new FakeWS(url)
      } as unknown as typeof WebSocket,
      backoffBaseMs: 100,
      win: undefined,
      doc: undefined,
    })
    sock.start()
    expect(FakeWS.instances).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(FakeWS.instances).toHaveLength(1)
  })
})
