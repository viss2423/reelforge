/**
 * Screen wake lock for work that stops when the phone sleeps (an upload, fetching a finished
 * video) or that the user is watching (an export).
 *
 * Each holder renews its lease as it makes progress. A lease that is not renewed runs out, so
 * a stalled upload or an unreachable host never keeps the screen on.
 */
export const LEASE_MS = 90_000

const leases = new Map<string, ReturnType<typeof setTimeout>>()
let lock: WakeLockSentinel | undefined
let asking = false

const sync = async (): Promise<void> => {
  if (typeof document === 'undefined' || !navigator.wakeLock) return
  if (leases.size === 0) {
    const held = lock
    lock = undefined
    await held?.release().catch(() => undefined)
    return
  }
  if (lock || asking || document.hidden) return
  asking = true
  try {
    const got = await navigator.wakeLock.request('screen')
    lock = got
    // The system drops it when the app is hidden or the battery is low.
    got.addEventListener('release', () => {
      if (lock === got) lock = undefined
    })
  } catch {
    // Low Power Mode or no permission: the screen sleeps as usual.
  } finally {
    asking = false
  }
  // Released, or finished while the request was pending.
  if (leases.size === 0) await sync()
}

const onVisible = () => {
  if (!document.hidden) void sync()
}

/** Keeps the screen on for `key`, for at most {@link LEASE_MS} from the latest call. */
export const keepAwake = (key: string): void => {
  const had = leases.get(key)
  clearTimeout(had)
  if (leases.size === 0 && typeof document !== 'undefined')
    document.addEventListener('visibilitychange', onVisible)
  leases.set(
    key,
    setTimeout(() => letSleep(key), LEASE_MS),
  )
  if (had === undefined) void sync()
}

/** Gives up `key`'s hold; the screen may sleep once nobody holds it. */
export const letSleep = (key: string): void => {
  const t = leases.get(key)
  if (t === undefined) return
  clearTimeout(t)
  leases.delete(key)
  if (leases.size > 0) return
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
  void sync()
}
