/**
 * What this device keeps of the host's lists, so that a start shows them at once instead of
 * after 2-3 round trips on a slow mobile link, or offline. Whatever is brought back is marked
 * stale: the host is asked as soon as it is used, and its answer replaces it.
 *
 * In three parts, because the first screen should not wait for the largest:
 * - `home`    the projects: a few KB in localStorage, there before the first frame is drawn;
 * - `rest`    packs, trends and system, from IndexedDB right after;
 * - `library` the media (megabytes after a year), read when something asks for it
 *   (`restoreLibrary`) and written only once it has not changed for a while: its cursor
 *   (library.ts) makes good whatever a late write misses.
 * All as JSON text, which IndexedDB stores and reads many times faster than objects.
 */
import type { Asset } from '@reelforge/core'
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { idbClear, idbGet, idbSet } from '@/lib/idb.ts'
import { cursorOf, withCursor } from './library.ts'
import { qk } from './keys.ts'

const VERSION = 2
/** Older ones are not shown (the host may have changed a lot). */
export const SNAPSHOT_MAX_AGE_MS = 30 * 24 * 3600_000

export type PartName = 'home' | 'rest' | 'library'

interface Part {
  keys: readonly QueryKey[]
  /** Written when nothing changed for this long. */
  settleMs: number
  /**
   * Made by the app out of the host's answer: a new version may do that differently. (The
   * others are the host's own words, which it repeats to every version.)
   */
  ofBuild?: boolean
}

export const PARTS: Readonly<Record<PartName, Part>> = {
  home: { keys: [qk.projects], settleMs: 300 },
  rest: { keys: [qk.packs, qk.trends, qk.system], settleMs: 1_000, ofBuild: true },
  library: { keys: [qk.assets], settleMs: 15_000 },
}
const NAMES = Object.keys(PARTS) as PartName[]

interface Entry {
  key: QueryKey
  data: unknown
  updatedAt: number
  cursor?: string
}

export interface Snapshot {
  v: number
  at: number
  /** Build that wrote it. */
  build: string
  entries: Entry[]
}

export interface PersistStorage {
  /** `home` answers at once, so that the first frame has it. */
  get(part: PartName): string | undefined | Promise<string | undefined>
  set(part: PartName, text: string): unknown
  clear(): Promise<void>
}

const HOME_KEY = 'rf.home'
export const devicePersistStorage: PersistStorage = {
  get: (part) => {
    if (part !== 'home') return idbGet<string>('cache', part).catch(() => undefined)
    try {
      return localStorage.getItem(HOME_KEY) ?? undefined
    } catch {
      return undefined
    }
  },
  set: (part, text) => {
    if (part !== 'home') return idbSet('cache', part, text).catch(() => undefined)
    try {
      localStorage.setItem(HOME_KEY, text)
    } catch {
      // Storage is off or full: the next start waits for the host.
    }
    return undefined
  },
  // With the project copies (projectCopy.ts), which live in the same store.
  clear: () => {
    try {
      localStorage.removeItem(HOME_KEY)
    } catch {
      // Nothing was kept either.
    }
    return idbClear('cache').catch(() => undefined)
  },
}

/** Lists as they are on this device: writing them again would change nothing. */
const kept = new WeakSet<object>()

const parse = (text: string | undefined, ofBuild: string | undefined, now: number): Entry[] => {
  if (typeof text !== 'string') return []
  try {
    const snap = JSON.parse(text) as Snapshot
    if (snap.v !== VERSION || now - snap.at > SNAPSHOT_MAX_AGE_MS) return []
    return ofBuild !== undefined && snap.build !== ofBuild ? [] : snap.entries
  } catch {
    return []
  }
}

const sameKey = (a: QueryKey, b: QueryKey): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Puts one part into the cache. Never overwrites data fetched meanwhile. */
const fill = (
  qc: QueryClient,
  part: PartName,
  text: string | undefined,
  build: string,
  now: number,
): number => {
  let n = 0
  for (const e of parse(text, PARTS[part].ofBuild ? build : undefined, now)) {
    if (!PARTS[part].keys.some((k) => sameKey(k, e.key))) continue
    if (qc.getQueryData(e.key) !== undefined) continue
    if (sameKey(e.key, qk.assets)) withCursor(e.data as Asset[], e.cursor)
    if (e.data && typeof e.data === 'object') kept.add(e.data)
    qc.setQueryData(e.key, e.data, { updatedAt: e.updatedAt })
    // shown at once, refetched as soon as anything uses it (even event-driven lists)
    void qc.invalidateQueries({ queryKey: e.key, exact: true, refetchType: 'none' })
    n++
  }
  return n
}

export interface PersistOptions {
  storage?: PersistStorage
  build?: string
  now?: number
}

/** Brings a part back; `home` before this returns. */
export const restorePart = (
  qc: QueryClient,
  part: PartName,
  { storage = devicePersistStorage, build = __APP_BUILD__, now = Date.now() }: PersistOptions = {},
): number | Promise<number> => {
  const text = storage.get(part)
  return typeof text === 'object'
    ? text.then((t) => fill(qc, part, t, build, now))
    : fill(qc, part, text, build, now)
}

const libraries = new WeakMap<QueryClient, Promise<unknown>>()
/** Settles when the media list of the last visit is in the cache (or there is none). */
export const restoreLibrary = (qc: QueryClient, opts?: PersistOptions): Promise<unknown> => {
  const known = libraries.get(qc)
  if (known) return known
  const reading = Promise.resolve(restorePart(qc, 'library', opts)).catch(() => 0)
  libraries.set(qc, reading)
  return reading
}

/** Restores what the first screen shows, then keeps every part up to date. */
export const startPersistence = (qc: QueryClient, opts: PersistOptions = {}): (() => void) => {
  void restorePart(qc, 'home', opts)
  void Promise.resolve(restorePart(qc, 'rest', opts)).catch(() => 0)
  return persistQueryCache(qc, opts)
}

/** Writes a part whenever one of its queries has new data. Returns an unsubscribe. */
export function persistQueryCache(
  qc: QueryClient,
  { storage = devicePersistStorage, build = __APP_BUILD__ }: PersistOptions = {},
): () => void {
  const timers = new Map<PartName, ReturnType<typeof setTimeout>>()
  const write = (part: PartName): void => {
    clearTimeout(timers.get(part))
    timers.delete(part)
    const entries: Entry[] = []
    for (const key of PARTS[part].keys) {
      const state = qc.getQueryState(key)
      if (state?.data === undefined || state.status !== 'success') continue
      const cursor = sameKey(key, qk.assets) ? cursorOf(state.data as Asset[]) : undefined
      entries.push({
        key,
        data: state.data,
        updatedAt: state.dataUpdatedAt,
        ...(cursor ? { cursor } : {}),
      })
      if (state.data && typeof state.data === 'object') kept.add(state.data)
    }
    // Unpaired meanwhile: nothing of the host stays behind.
    if (!entries.length) return
    void storage.set(part, JSON.stringify({ v: VERSION, at: Date.now(), build, entries }))
  }
  const unsubscribe = qc.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    const { queryKey, state } = event.query
    const part = NAMES.find((n) => PARTS[n].keys.some((k) => sameKey(k, queryKey)))
    if (!part || (state.data && typeof state.data === 'object' && kept.has(state.data))) return
    clearTimeout(timers.get(part))
    timers.set(
      part,
      setTimeout(() => write(part), PARTS[part].settleMs),
    )
  })
  // The app is put away, perhaps for good.
  const onHide = (): void => {
    if (document.visibilityState === 'hidden') for (const part of timers.keys()) write(part)
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onHide)
  return () => {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onHide)
    for (const timer of timers.values()) clearTimeout(timer)
    unsubscribe()
  }
}
