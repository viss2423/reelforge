/**
 * App updates. The service worker is registered with `registerType: 'prompt'`: a new deploy
 * waits until the user taps Reload in the notification or Settings, so an edit session is
 * never reloaded under their fingers. Updates are looked for
 * - when the page loads (the browser does that itself),
 * - every 30 minutes and whenever the app comes back to the foreground,
 * - at once when the server says (WebSocket hello) it serves a different web build than
 *   this one — i.e. right after the host deployed.
 */
import { useSyncExternalStore } from 'react'
import { toast } from '@/components/Toast.tsx'

/** Periodic check while the app stays open. */
export const UPDATE_CHECK_MS = 30 * 60_000

type Checker = () => Promise<'installing' | void>
let checkFn: Checker | undefined
let reload: (() => void) | undefined
const listeners = new Set<() => void>()

/** Keep the action in Settings, even if the toast is dismissed or displaced. */
export function offerUpdate(action: () => void) {
  const first = !reload
  reload = action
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
    offerUpdate(() => location.reload())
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
