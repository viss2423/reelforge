/**
 * "Your reel is ready" with the app closed. The browser asks for permission once and only
 * after a tap; on an iPhone only when the app is on the Home Screen (iOS 16.4).
 */
import { useSyncExternalStore } from 'react'
import { api } from '@/api/index.ts'
import { isIos, isStandalone } from './install.ts'
import { setWantsPush, wantsPush } from './pushFlag.ts'

export type PushState =
  /** Not with this browser. */
  | 'unsupported'
  /** On an iPhone, once the app is on the Home Screen. */
  | 'install'
  /** Refused: only the phone's own settings change that. */
  | 'blocked'
  | 'off'
  | 'on'

/** Without a worker (certificate not trusted) `ready` never comes. */
const WORKER_MS = 8_000

const listeners = new Set<() => void>()
const changed = () => {
  for (const l of listeners) l()
}

export const pushState = (): PushState => {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return isIos() && !isStandalone() ? 'install' : 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  return wantsPush() && Notification.permission === 'granted' ? 'on' : 'off'
}

export const usePushState = (): PushState =>
  useSyncExternalStore((cb) => {
    listeners.add(cb)
    // Allowed or refused in the phone's settings meanwhile.
    document.addEventListener('visibilitychange', cb)
    return () => {
      listeners.delete(cb)
      document.removeEventListener('visibilitychange', cb)
    }
  }, pushState)

const worker = (): Promise<ServiceWorkerRegistration> =>
  Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('The app is not installed completely yet')), WORKER_MS),
    ),
  ])

const bytes = (key: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

const same = (a: ArrayBuffer | null, b: Uint8Array): boolean => {
  const x = a && new Uint8Array(a)
  return !!x && x.length === b.length && x.every((v, i) => v === b[i])
}

const subscribe = async (): Promise<void> => {
  const [{ pushManager }, { key, on }] = await Promise.all([worker(), api.push()])
  const applicationServerKey = bytes(key)
  let sub = await pushManager.getSubscription()
  // Made for a host that has another key now: it would never arrive.
  if (sub && !same(sub.options.applicationServerKey, applicationServerKey)) {
    await sub.unsubscribe()
    sub = null
  }
  if (sub && on) return
  sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
  const { endpoint, keys } = sub.toJSON()
  await api.pushOn({ endpoint, keys, origin: location.origin })
}

let last: Promise<unknown> = Promise.resolve()
/** One after the other: off is not undone by a start of the app that is still at it. */
const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const next = last.catch(() => undefined).then(work)
  last = next
  return next
}

/** From a tap: the browser asks, and the host is told where to send. False: refused. */
export const turnPushOn = async (): Promise<boolean> => {
  try {
    if ((await Notification.requestPermission()) !== 'granted') return false
    await inTurn(subscribe)
    setWantsPush(true)
    return true
  } finally {
    changed()
  }
}

export const turnPushOff = async (): Promise<void> => {
  setWantsPush(false)
  changed()
  await inTurn(async () => {
    const reg = await navigator.serviceWorker.getRegistration()
    const sub = await reg?.pushManager.getSubscription()
    await Promise.all([sub?.unsubscribe(), api.pushOff()])
  })
}

/** At a start of the app: browsers drop subscriptions without a word. */
export const keepPush = (): Promise<void> =>
  inTurn(async () => {
    if (pushState() === 'on') await subscribe()
  })
