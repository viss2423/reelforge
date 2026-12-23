/**
 * Persisted server state: a snapshot of the few queries Home and the editor open with
 * (projects, assets, packs, trends, system) is kept in IndexedDB, so a cold start — on a
 * slow mobile link or offline — renders the project list at once instead of after 2-3 round
 * trips. Restored entries are marked stale, so they are refetched as soon as they are used;
 * the live data then replaces them (and is written back, debounced).
 */
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { idbClear, idbGet, idbSet } from '@/lib/idb.ts'
import { qk } from './queries.ts'

const KEY = 'queries'
const VERSION = 1
/** Older snapshots are not shown (the host may have changed a lot). */
export const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 3600_000
const WRITE_DEBOUNCE_MS = 1_000

export const PERSISTED_KEYS: readonly QueryKey[] = [
  qk.projects,
  qk.assets,
  qk.packs,
  qk.trends,
  qk.system,
]

interface Entry {
  key: QueryKey
  data: unknown
  updatedAt: number
}

export interface Snapshot {
  v: number
  at: number
  /** Build that wrote it: a new app version may read data differently, so it is dropped. */
  build: string
  entries: Entry[]
}

export interface PersistStorage {
  get(): Promise<Snapshot | undefined>
  set(s: Snapshot): Promise<void>
  clear(): Promise<void>
}

export const idbPersistStorage: PersistStorage = {
  get: () => idbGet<Snapshot>('cache', KEY).catch(() => undefined),
  set: (s) => idbSet('cache', KEY, s).catch(() => undefined),
  // With the project copies (projectCopy.ts), which live in the same store.
  clear: () => idbClear('cache').catch(() => undefined),
}

const persisted = (key: QueryKey): boolean => {
  const k = JSON.stringify(key)
  return PERSISTED_KEYS.some((p) => JSON.stringify(p) === k)
}

let restoring: Promise<unknown> = Promise.resolve()
/** Settles when the snapshot of the last visit is in the cache (or there is none). */
export const cacheRestored = (): Promise<unknown> => restoring

/** Restores, then keeps the snapshot up to date. */
export const startPersistence = (qc: QueryClient): void => {
  restoring = restoreQueryCache(qc)
    .catch(() => 0)
    .finally(() => persistQueryCache(qc))
}

/** Put a stored snapshot into an (empty) cache. Never overwrites data fetched meanwhile. */
export async function restoreQueryCache(
  qc: QueryClient,
  storage: PersistStorage = idbPersistStorage,
  build: string = __APP_BUILD__,
  now: number = Date.now(),
): Promise<number> {
  const snap = await storage.get()
  if (!snap || snap.v !== VERSION || snap.build !== build || now - snap.at > SNAPSHOT_MAX_AGE_MS)
    return 0
  let n = 0
  for (const e of snap.entries) {
    if (!persisted(e.key) || qc.getQueryData(e.key) !== undefined) continue
    qc.setQueryData(e.key, e.data, { updatedAt: e.updatedAt })
    // shown at once, refetched as soon as anything uses it (even event-driven lists)
    void qc.invalidateQueries({ queryKey: e.key, exact: true, refetchType: 'none' })
    n++
  }
  return n
}

/** Write the snapshot whenever a persisted query gets new data. Returns an unsubscribe. */
export function persistQueryCache(
  qc: QueryClient,
  storage: PersistStorage = idbPersistStorage,
  build: string = __APP_BUILD__,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const write = (): void => {
    timer = undefined
    const entries: Entry[] = []
    for (const key of PERSISTED_KEYS) {
      const state = qc.getQueryState(key)
      if (state?.data !== undefined && state.status === 'success')
        entries.push({ key, data: state.data, updatedAt: state.dataUpdatedAt })
    }
    void storage.set({ v: VERSION, at: Date.now(), build, entries })
  }
  const unsubscribe = qc.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    if (!persisted(event.query.queryKey)) return
    clearTimeout(timer)
    timer = setTimeout(write, WRITE_DEBOUNCE_MS)
  })
  return () => {
    clearTimeout(timer)
    unsubscribe()
  }
}
