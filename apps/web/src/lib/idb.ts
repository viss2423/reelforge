/**
 * Minimal promise wrapper over IndexedDB, shared by the app and the service worker.
 * One database, a few key/value object stores. Values must be structured-cloneable
 * (Files and Blobs are, so shared media can be parked here without reading it).
 */
export type IdbStore = 'uploads' | 'shared' | 'drafts' | 'cache'

const DB_NAME = 'reelforge'
/** 2: + `cache` (persisted server-state snapshot). Upgrades only add missing stores. */
const DB_VERSION = 2
const STORES: readonly IdbStore[] = ['uploads', 'shared', 'drafts', 'cache']

let dbPromise: Promise<IDBDatabase> | undefined

const open = (): Promise<IDBDatabase> => {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      for (const s of STORES)
        if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s)
    }
    req.onsuccess = () => {
      const db = req.result
      // Another tab upgrading the schema: close so it isn't blocked; reopen lazily.
      db.onversionchange = () => {
        db.close()
        dbPromise = undefined
      }
      // An iPhone drops the connection of an app that was in the background for a while.
      db.onclose = () => {
        dbPromise = undefined
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'))
  }).catch((err: unknown) => {
    dbPromise = undefined
    throw err
  })
  return dbPromise
}

/** Storage that does not answer is storage that is not there. */
const ANSWER_MS = 4_000
const inTime = async <T>(p: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          dbPromise = undefined
          reject(new Error('IndexedDB does not answer'))
        }, ANSWER_MS)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

const run = async <T>(
  store: IdbStore,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> => {
  let db = await inTime(open())
  let tx: IDBTransaction
  try {
    tx = db.transaction(store, mode)
  } catch {
    // Dropped without a word: a new connection works.
    dbPromise = undefined
    db = await inTime(open())
    tx = db.transaction(store, mode)
  }
  const done = new Promise<T>((resolve, reject) => {
    const req = fn(tx.objectStore(store))
    tx.oncomplete = () => resolve(req.result)
    tx.onerror = () => reject(tx.error ?? req.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
  // A write may be a large file; a read that hangs would keep the reel from opening.
  return mode === 'readonly' ? inTime(done) : done
}

export const idbGet = <T>(store: IdbStore, key: string): Promise<T | undefined> =>
  run(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>)

export const idbSet = async (store: IdbStore, key: string, value: unknown): Promise<void> => {
  await run(store, 'readwrite', (s) => s.put(value, key))
}

export const idbDelete = async (store: IdbStore, key: string): Promise<void> => {
  await run(store, 'readwrite', (s) => s.delete(key))
}

export const idbClear = async (store: IdbStore): Promise<void> => {
  await run(store, 'readwrite', (s) => s.clear())
}

export const idbKeys = async (store: IdbStore): Promise<string[]> =>
  (await run(store, 'readonly', (s) => s.getAllKeys())).map(String)

/** Test hook: forget the cached connection (e.g. after replacing the global indexedDB). */
export const resetIdbForTests = (): void => {
  dbPromise = undefined
}
