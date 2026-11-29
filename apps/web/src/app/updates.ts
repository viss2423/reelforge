/**
 * App updates. The service worker is registered with `registerType: 'prompt'`: a new deploy
 * waits until the user taps "Reload" on the "Update available" toast, so an edit session is
 * never reloaded under their fingers. Updates are looked for
 * - when the page loads (the browser does that itself),
 * - every 30 minutes and whenever the app comes back to the foreground,
 * - at once when the server says (WebSocket hello) it serves a different web build than
 *   this one — i.e. right after the host deployed.
 */
import { toast } from '@/components/Toast.tsx'

/** Periodic check while the app stays open. */
export const UPDATE_CHECK_MS = 30 * 60_000

let checkFn: (() => Promise<void>) | undefined
let prompted = false

/** Registered by main.tsx once the service worker is (the workbox registration's update). */
export const setUpdateChecker = (fn: (() => Promise<void>) | undefined): void => {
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
  if (prompted || !import.meta.env.PROD) return
  prompted = true
  toast('Update available', {
    duration: 0,
    action: { label: 'Reload', onClick: () => location.reload() },
  })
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
