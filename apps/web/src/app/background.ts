/**
 * Keeps the service worker's downloads (the whole app, for offline use) out of the way of what
 * someone is waiting for. While the page loads a screen it holds a lock; the worker fetches a
 * file only when the lock is free (sw.ts). Locks go when their page does, so nothing is left
 * waiting, and there is no timer once the screen is there.
 */
export const FOREGROUND_LOCK = 'rf-foreground'
/** The screen is there when nothing finished loading for this long… */
const QUIET_MS = 1_500
/** …and at the latest after this (a video keeps loading while it plays). */
const MAX_MS = 15_000

const quiet = (): Promise<void> =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      clearTimeout(limit)
      seen?.disconnect()
      resolve()
    }
    let timer = setTimeout(done, QUIET_MS)
    const limit = setTimeout(done, MAX_MS)
    const seen =
      typeof PerformanceObserver === 'undefined'
        ? undefined
        : new PerformanceObserver(() => {
            clearTimeout(timer)
            timer = setTimeout(done, QUIET_MS)
          })
    seen?.observe({ type: 'resource' })
  })

/** A screen starts loading: background downloads wait until it is there. */
export const yieldBackground = (): void => {
  if (typeof navigator === 'undefined' || !navigator.locks) return
  void navigator.locks.request(FOREGROUND_LOCK, { mode: 'shared' }, quiet).catch(() => undefined)
}

/** (Service worker) Resolves when no page is loading a screen. */
export const foregroundIdle = async (): Promise<void> => {
  if (!navigator.locks) return
  await navigator.locks
    .request(FOREGROUND_LOCK, { signal: AbortSignal.timeout(2 * MAX_MS) }, () => undefined)
    .catch(() => undefined)
}
