/**
 * Realtime event socket (`/api/events`).
 *
 * - Reconnects with exponential backoff + jitter; resets after a healthy connection.
 * - Heartbeat: sends `{"type":"ping"}` every `heartbeatMs`; any inbound message counts as
 *   liveness. A socket that stays silent for 2 heartbeats is considered dead (common after
 *   a phone sleeps or switches network) and is recycled.
 * - Waking (page shown again, back online) asks the socket for a sign of life and replaces it
 *   within seconds when there is none; a connect that gets no answer is given up and retried.
 * - Hidden pages stop client heartbeats and retries. An existing socket can still
 *   deliver job and project events. On return, probe it or reconnect immediately.
 * - Dispatches typed `ServerEvent`s; payloads are zod-validated in development.
 * - A host that installs an update says so when it closes the socket (`updating`): it is back in
 *   seconds, so the retries come quickly and requests can wait for it (`back`).
 * - `onWake` fires when the page is shown again and its socket is gone, or probably is: a list
 *   can be asked for at once instead of after the probe and the new socket's four round trips.
 * - `onReconnect` fires after a dropped connection is restored so callers can refetch
 *   whatever they might have missed.
 */
import { ServerEvent } from '@reelforge/core'
import { backoffDelay } from '@/lib/backoff.ts'

/** A socket asked for a sign of life on waking has this long to answer (peak round trip × 6). */
const PROBE_MS = 1_500
/** Four round trips on a slow relay are about a second; without an answer it is a dead route. */
const CONNECT_MS = 8_000
/** Hidden for longer than this, a phone has usually lost its connections without a word. */
const DOZE_MS = 10_000
/** A connect older than this when the network changes belongs to the old network. */
const STALE_CONNECT_MS = 1_500
/** What the host closes the socket with when its next version takes over (WS_CLOSE_UPDATE). */
const CLOSE_UPDATE = 1012
/** An update that takes longer than this is a host that is gone. */
const UPDATE_MS = 60_000
const UPDATE_RETRY = { base: 250, max: 1_000 }

export type SocketState = 'idle' | 'connecting' | 'open' | 'closed'
type EventOf<K extends ServerEvent['type']> = Extract<ServerEvent, { type: K }>

export interface EventSocketOptions {
  url: () => string
  WebSocketImpl?: typeof WebSocket
  heartbeatMs?: number
  backoffBaseMs?: number
  backoffMaxMs?: number
  /** Validate inbound events with zod (default: development builds; never in production). */
  validate?: boolean
  /** Environment hooks (overridable for tests). */
  win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | undefined
  doc?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'> | undefined
}

export class EventSocket {
  private readonly opts: Required<Omit<EventSocketOptions, 'win' | 'doc'>> &
    Pick<EventSocketOptions, 'win' | 'doc'>
  private ws: WebSocket | undefined
  private attempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined
  private probeTimer: ReturnType<typeof setTimeout> | undefined
  private connectTimer: ReturnType<typeof setTimeout> | undefined
  private connectingSince = 0
  private lastMessageAt = 0
  private hiddenAt: number | undefined
  private needsCatchUp = false
  private running = false
  private readonly listeners = new Map<string, Set<(e: ServerEvent) => void>>()
  private readonly anyListeners = new Set<(e: ServerEvent) => void>()
  private readonly stateListeners = new Set<(s: SocketState) => void>()
  /** The socket before this one went silent instead of closing: its network is gone. */
  private wentSilent = false
  private readonly reconnectListeners = new Set<(silent: boolean) => void>()
  private readonly wakeListeners = new Set<() => void>()
  private _state: SocketState = 'idle'
  private updatingUntil = 0

  constructor(opts: EventSocketOptions) {
    this.opts = {
      WebSocketImpl: globalThis.WebSocket,
      heartbeatMs: 25_000,
      backoffBaseMs: 500,
      backoffMaxMs: 15_000,
      validate: import.meta.env.DEV,
      win: typeof window === 'undefined' ? undefined : window,
      doc: typeof document === 'undefined' ? undefined : document,
      ...opts,
    }
  }

  get state(): SocketState {
    return this._state
  }

  /** The host said it is installing an update, and is not back yet. */
  get updating(): boolean {
    return this._state !== 'open' && Date.now() < this.updatingUntil
  }

  /** Settles when the host is back from its update, or after `limitMs`. */
  back(limitMs: number): Promise<void> {
    if (!this.updating) return Promise.resolve()
    return new Promise((resolve) => {
      const end = (): void => {
        clearTimeout(timer)
        off()
        resolve()
      }
      const timer = setTimeout(end, limitMs)
      const off = this.onState((s) => s === 'open' && end())
    })
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.opts.win?.addEventListener('online', this.wake)
    this.opts.win?.addEventListener('pageshow', this.wake)
    this.opts.doc?.addEventListener('visibilitychange', this.wake)
    this.connect()
  }

  stop(): void {
    this.running = false
    this.opts.win?.removeEventListener('online', this.wake)
    this.opts.win?.removeEventListener('pageshow', this.wake)
    this.opts.doc?.removeEventListener('visibilitychange', this.wake)
    clearTimeout(this.reconnectTimer)
    clearTimeout(this.connectTimer)
    this.stopHeartbeat()
    const ws = this.ws
    this.ws = undefined
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      ws.close(1000, 'client stop')
    }
    this.needsCatchUp = false
    this.setState('closed')
  }

  /** Subscribe to one event type. Returns an unsubscribe function. */
  on<K extends ServerEvent['type']>(type: K, cb: (e: EventOf<K>) => void): () => void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    const fn = cb as (e: ServerEvent) => void
    set.add(fn)
    return () => set.delete(fn)
  }

  /** Subscribe to every event. */
  onAny(cb: (e: ServerEvent) => void): () => void {
    this.anyListeners.add(cb)
    return () => this.anyListeners.delete(cb)
  }

  onState(cb: (s: SocketState) => void): () => void {
    this.stateListeners.add(cb)
    return () => this.stateListeners.delete(cb)
  }

  onReconnect(cb: (silent: boolean) => void): () => void {
    this.reconnectListeners.add(cb)
    return () => this.reconnectListeners.delete(cb)
  }

  onWake(cb: () => void): () => void {
    this.wakeListeners.add(cb)
    return () => this.wakeListeners.delete(cb)
  }

  private readonly wake = (): void => {
    if (!this.running) return
    if (this.opts.doc?.visibilityState === 'hidden') {
      this.hiddenAt ??= Date.now()
      clearTimeout(this.reconnectTimer)
      clearTimeout(this.connectTimer)
      this.stopHeartbeat()
      return
    }
    const dozed = this.hiddenAt !== undefined && Date.now() - this.hiddenAt > DOZE_MS
    this.hiddenAt = undefined
    if (this._state === 'open') {
      this.startHeartbeat()
      this.ping(true)
      if (dozed) for (const l of this.wakeListeners) l()
      return
    }
    if (this._state === 'connecting' && this.ws) {
      if (Date.now() - this.connectingSince > STALE_CONNECT_MS) this.replace(this.ws)
      else this.limitConnect(this.ws)
      return
    }
    clearTimeout(this.reconnectTimer)
    this.attempt = 0
    this.connect()
    for (const l of this.wakeListeners) l()
  }

  private setState(s: SocketState): void {
    if (s === this._state) return
    this._state = s
    for (const l of this.stateListeners) l(s)
  }

  private connect(): void {
    if (!this.running) return
    if (this.opts.doc?.visibilityState === 'hidden') {
      // The first visible connection also needs to catch up on changes.
      this.needsCatchUp = true
      return
    }
    this.setState('connecting')
    let ws: WebSocket
    try {
      ws = new this.opts.WebSocketImpl(this.opts.url())
    } catch {
      this.setState('closed')
      this.scheduleReconnect()
      return
    }
    this.ws = ws
    this.connectingSince = Date.now()
    this.limitConnect(ws)
    ws.onopen = () => {
      clearTimeout(this.connectTimer)
      const reconnected = this.needsCatchUp
      this.needsCatchUp = true
      this.attempt = 0
      this.updatingUntil = 0
      this.lastMessageAt = Date.now()
      this.setState('open')
      this.startHeartbeat()
      const silent = this.wentSilent
      this.wentSilent = false
      if (reconnected) for (const l of this.reconnectListeners) l(silent)
    }
    ws.onmessage = (msg: MessageEvent) => {
      clearTimeout(this.probeTimer)
      this.lastMessageAt = Date.now()
      if (typeof msg.data === 'string') this.handle(msg.data)
    }
    ws.onclose = (e) => {
      if (this.ws !== ws) return
      if (e.code === CLOSE_UPDATE) this.updatingUntil = Date.now() + UPDATE_MS
      this.ws = undefined
      // Never opened: what changed meanwhile was missed as well.
      this.needsCatchUp = true
      clearTimeout(this.connectTimer)
      this.stopHeartbeat()
      this.setState('closed')
      this.scheduleReconnect()
    }
    // onerror is always followed by onclose; nothing to do here.
    ws.onerror = null
  }

  private handle(raw: string): void {
    let data: unknown
    try {
      data = JSON.parse(raw)
    } catch {
      return
    }
    if (!data || typeof data !== 'object' || !('type' in data) || typeof data.type !== 'string')
      return
    if (data.type === 'pong') return
    let event: ServerEvent
    // The DEV guard is static, so production bundles drop the schemas (and zod) entirely.
    if (import.meta.env.DEV && this.opts.validate) {
      const parsed = ServerEvent.safeParse(data)
      if (!parsed.success) {
        console.warn('[ws] dropping malformed event', parsed.error)
        return
      }
      event = parsed.data
    } else {
      event = data as ServerEvent
    }
    for (const l of this.anyListeners) l(event)
    const set = this.listeners.get(event.type)
    if (set) for (const l of set) l(event)
  }

  /** A word to the host, if it can be reached right now. */
  say(message: { type: string } & Record<string, string>): void {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message))
  }

  private scheduleReconnect(): void {
    if (!this.running || this.opts.doc?.visibilityState === 'hidden') return
    clearTimeout(this.reconnectTimer)
    const delay = backoffDelay(this.attempt++, {
      base: this.opts.backoffBaseMs,
      max: this.opts.backoffMaxMs,
      ...(this.updating ? UPDATE_RETRY : {}),
    })
    this.reconnectTimer = setTimeout(() => this.connect(), delay)
  }

  private ping(waking = false): void {
    const ws = this.ws
    if (!ws || ws.readyState !== 1 || this.opts.doc?.visibilityState === 'hidden') return
    if (waking) {
      // However recent the last message: the phone may be on another network now. A long sleep
      // is normal silence, so a healthy socket gets the chance to answer first.
      clearTimeout(this.probeTimer)
      this.probeTimer = setTimeout(() => this.replace(ws), PROBE_MS)
    } else if (Date.now() - this.lastMessageAt > this.opts.heartbeatMs * 2) {
      this.recycle(ws)
      return
    }
    try {
      ws.send('{"type":"ping"}')
    } catch {
      this.recycle(ws)
    }
  }

  /** Gives up a connect that gets no answer, which a dead route otherwise takes minutes to do. */
  private limitConnect(ws: WebSocket): void {
    clearTimeout(this.connectTimer)
    this.connectTimer = setTimeout(() => {
      if (this.ws !== ws || this._state !== 'connecting') return
      this.needsCatchUp = true
      this.recycle(ws)
    }, CONNECT_MS)
  }

  /** The user is looking and the socket is dead: a new one now, not after a backoff. */
  private replace(ws: WebSocket): void {
    if (this.ws !== ws) return
    this.needsCatchUp = true
    this.recycle(ws)
    clearTimeout(this.reconnectTimer)
    this.attempt = 0
    this.connect()
  }

  /**
   * Abandons a dead socket and schedules the next one. We don't wait for `onclose`: on a
   * half-open TCP connection the close handshake can hang for minutes.
   */
  private recycle(ws: WebSocket): void {
    this.wentSilent = true
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
    try {
      ws.close(4000, 'heartbeat timeout')
    } catch {
      // Already closing.
    }
    if (this.ws === ws) this.ws = undefined
    clearTimeout(this.connectTimer)
    this.stopHeartbeat()
    this.setState('closed')
    this.scheduleReconnect()
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    if (this.opts.doc?.visibilityState === 'hidden') return
    this.heartbeatTimer = setInterval(() => this.ping(), this.opts.heartbeatMs)
  }

  private stopHeartbeat(): void {
    clearTimeout(this.probeTimer)
    clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = undefined
  }
}
