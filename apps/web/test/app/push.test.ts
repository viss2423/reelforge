/** Turning notifications on: after a tap, for this host's key, and kept alive afterwards. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { keepPush, pushState, turnPushOff, turnPushOn } from '@/app/push.ts'
import { setWantsPush } from '@/app/pushFlag.ts'

const KEY =
  'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'
const raw = (s: string) => Uint8Array.from(Buffer.from(s, 'base64url')).buffer

interface Sub {
  options: { applicationServerKey: ArrayBuffer }
  unsubscribe: () => Promise<boolean>
  toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } }
}
let sub: Sub | null
const made = (key: ArrayBuffer): Sub => ({
  options: { applicationServerKey: key },
  unsubscribe: () => {
    sub = null
    return Promise.resolve(true)
  },
  toJSON: () => ({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } }),
})
const subscribe = vi.fn<(o: { applicationServerKey: Uint8Array<ArrayBuffer> }) => Promise<Sub>>(
  (o) => Promise.resolve((sub = made(o.applicationServerKey.buffer))),
)
const requestPermission = vi.fn<() => Promise<string>>()
let onHost = false
const host = {
  push: vi.fn<typeof api.push>(),
  pushOn: vi.fn<typeof api.pushOn>(),
  pushOff: vi.fn<typeof api.pushOff>(),
}

beforeEach(() => {
  sub = null
  onHost = false
  subscribe.mockClear()
  const registration = {
    pushManager: { getSubscription: () => Promise.resolve(sub), subscribe },
  }
  vi.stubGlobal('navigator', {
    userAgent: 'x',
    maxTouchPoints: 0,
    serviceWorker: {
      ready: Promise.resolve(registration),
      getRegistration: () => Promise.resolve(registration),
    },
  })
  vi.stubGlobal('Notification', {
    permission: 'default',
    requestPermission: requestPermission.mockImplementation(() => {
      ;(Notification as { permission: string }).permission = 'granted'
      return Promise.resolve('granted')
    }),
  })
  vi.stubGlobal('window', Object.assign(globalThis, { PushManager: class {} }))
  vi.stubGlobal('location', { origin: 'https://studio.example' })
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => kept.set(k, v),
    removeItem: (k: string) => kept.delete(k),
  })
  host.push.mockReset().mockImplementation(() => Promise.resolve({ key: KEY, on: onHost }))
  host.pushOn.mockReset().mockImplementation(() => {
    onHost = true
    return Promise.resolve()
  })
  host.pushOff.mockReset().mockResolvedValue()
  Object.assign(api, host)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('notifications on this device', () => {
  it('asks, subscribes with the key of the host and tells it where to send', async () => {
    expect(pushState()).toBe('off')
    const on = turnPushOn()
    // In the tap itself, or Safari refuses.
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(await on).toBe(true)
    expect(subscribe.mock.calls[0]![0]).toMatchObject({ userVisibleOnly: true })
    expect(subscribe.mock.calls[0]![0].applicationServerKey).toEqual(new Uint8Array(raw(KEY)))
    expect(host.pushOn).toHaveBeenCalledWith({
      endpoint: 'https://web.push.apple.com/x',
      keys: { p256dh: 'p', auth: 'a' },
      origin: 'https://studio.example',
    })
    expect(pushState()).toBe('on')
  })

  it('refused is refused: nothing is sent, and the app does not ask again', async () => {
    requestPermission.mockImplementation(() => {
      ;(Notification as { permission: string }).permission = 'denied'
      return Promise.resolve('denied')
    })
    expect(await turnPushOn()).toBe(false)
    expect(host.pushOn).not.toHaveBeenCalled()
    expect(pushState()).toBe('blocked')
  })

  it('a start of the app repairs what was lost, and leaves alone what works', async () => {
    await keepPush()
    expect(host.push).not.toHaveBeenCalled()
    await turnPushOn()
    await keepPush()
    expect(host.pushOn).toHaveBeenCalledTimes(1)
    // The host forgot it.
    onHost = false
    await keepPush()
    expect(host.pushOn).toHaveBeenCalledTimes(2)
    expect(subscribe).toHaveBeenCalledTimes(1)
    // The browser did.
    sub = null
    await keepPush()
    expect(subscribe).toHaveBeenCalledTimes(2)
    // Made for another host.
    sub = made(new Uint8Array([4, 1, 2]).buffer)
    await keepPush()
    expect(subscribe).toHaveBeenCalledTimes(3)
    expect(host.pushOn).toHaveBeenCalledTimes(4)
  })

  it('off is off here and on the host', async () => {
    await turnPushOn()
    await turnPushOff()
    expect([pushState(), sub]).toEqual(['off', null])
    expect(host.pushOff).toHaveBeenCalled()
  })

  it('off right after a start of the app stays off', async () => {
    await turnPushOn()
    onHost = false
    let answer = () => {}
    host.push.mockImplementation(
      () => new Promise((r) => (answer = () => r({ key: KEY, on: false }))),
    )
    host.pushOff.mockImplementation(() => {
      onHost = false
      return Promise.resolve()
    })
    const start = keepPush()
    await vi.waitFor(() => expect(host.push).toHaveBeenCalledTimes(2))
    const off = turnPushOff()
    await new Promise((r) => setTimeout(r, 10))
    answer()
    await Promise.all([start, off])
    expect([pushState(), sub, onHost]).toEqual(['off', null, false])
  })

  it('on an iPhone the app has to be on the Home Screen', () => {
    vi.stubGlobal('navigator', { userAgent: 'iPhone', maxTouchPoints: 5 })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    setWantsPush(true)
    expect(pushState()).toBe('install')
  })
})
