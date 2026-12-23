/**
 * App updates. The service worker is registered with `registerType: 'prompt'`: a new deploy
 * applies by itself on Home and Settings once nothing is going on there (autoUpdate.ts), and
 * otherwise waits for Reload in the notification or Settings, so an edit session is never
 * reloaded under the user's fingers. Updates are looked for
 * - when the page loads (the browser does that itself),
 * - every 30 minutes and whenever the app comes back to the foreground,
 * - at once when the server says (WebSocket hello) it serves a different web build than
 *   this one — i.e. right after the host deployed.
 */
import { useSyncExternalStore } from 'react'
import { toast } from '@/components/Toast.tsx'

/** Periodic check while the app stays open. */
export const UPDATE_CHECK_MS = 30 * 60_000

/** `reloads`: the step itself reloads the page (the other one activates the new worker). */
export interface AutoStep {
  run: () => void
  reloads: boolean
}

type Checker = () => Promise<'installing' | void>
let checkFn: Checker | undefined
let reload: (() => void) | undefined
const listeners = new Set<() => void>()

let holds = 0
/** Keeps an update from applying itself until the returned function is called. */
export const holdUpdate = (): (() => void) => {
  let held = true
  holds++
  return () => {
    if (held) holds--
    held = false
  }
}
export const updateHeld = (): boolean => holds > 0

/**
 * The system photo picker leaves the page visible and idle behind it: a reload then would
 * lose what the user is choosing. Held from the tap until the picker reports back.
 */
export const watchFilePickers = (doc: Document = document): (() => void) => {
  let release: (() => void) | undefined
  const isPicker = (e: Event) => e.target instanceof HTMLInputElement && e.target.type === 'file'
  const open = (e: Event) => {
    if (isPicker(e)) release ??= holdUpdate()
  }
  const close = (e: Event) => {
    if (!isPicker(e)) return
    release?.()
    release = undefined
  }
  doc.addEventListener('click', open, true)
  doc.addEventListener('change', close, true)
  doc.addEventListener('cancel', close, true)
  return () => {
    doc.removeEventListener('click', open, true)
    doc.removeEventListener('change', close, true)
    doc.removeEventListener('cancel', close, true)
    release?.()
  }
}

/**
 * Keep the action in Settings, even if the toast is dismissed or displaced. `auto` is what
 * may run without a tap (see autoUpdate.ts).
 */
export function offerUpdate(action: () => void, auto?: AutoStep) {
  const first = !reload
  reload = action
  if (auto) void import('./autoUpdate.ts').then((m) => m.applyWhenIdle(auto)).catch(() => undefined)
  for (const listener of listeners) listener()
  if (first)
    toast('Update available', {
      duration: 0,
      action: { label: 'Reload', onClick: () => reload?.() },
    })
}

export const useUpdateAction = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => reload,
  )

/** A manual check must not treat a failed or missing version lookup as success. */
export async function checkDeviceUpdate(
  served: string | undefined,
): Promise<'unknown' | 'current' | 'installing' | 'reload'> {
  if (!served || served === 'dev' || __APP_BUILD__ === 'dev') return 'unknown'
  if (served === __APP_BUILD__) return 'current'
  if ((await checkFn?.()) === 'installing') return 'installing'
  // Plain HTTP, or another tab already activated the replacement worker.
  return 'reload'
}

/** Registered by main.tsx once the service worker is (the workbox registration's update). */
export const setUpdateChecker = (fn: Checker | undefined): void => {
  checkFn = fn
}

/** Ask the service worker to look for a new build now (no-op without one). */
export const checkForUpdate = async (): Promise<void> => {
  try {
    await checkFn?.()
  } catch {
    // offline / server restarting: the next trigger tries again
  }
}

/** Whether a build id reported by the server differs from the one running here. */
export const isNewerBuild = (served: string | undefined, mine: string = __APP_BUILD__): boolean =>
  !!served && served !== 'dev' && mine !== 'dev' && served !== mine

/**
 * The server announced the web build it serves. Different from ours → look for the update;
 * without a service worker (plain-HTTP LAN, dev) offer a reload directly.
 */
export const onServedBuild = (served: string | undefined, mine: string = __APP_BUILD__): void => {
  if (!isNewerBuild(served, mine)) return
  if (checkFn) {
    void checkForUpdate()
    return
  }
  if (!reload && import.meta.env.PROD && !navigator.serviceWorker?.controller)
    offerUpdate(() => location.reload(), { run: () => location.reload(), reloads: true })
}

/** "build 1a2b3c4 (28 Nov 2026)" — or "dev build". */
export const buildLabel = (sha: string, date: string): string => {
  if (sha === 'dev' || !sha) return 'dev build'
  const d = date ? new Date(date) : undefined
  const when =
    d && !Number.isNaN(d.getTime())
      ? ` (${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })})`
      : ''
  return `build ${sha.slice(0, 7)}${when}`
}
