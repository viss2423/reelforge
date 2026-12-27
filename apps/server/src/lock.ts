/**
 * A lock that ends with its process, however that ends (crash, power cut): SQLite takes it from the
 * operating system. Only Node's own modules, the keeper uses it too.
 */
import { DatabaseSync } from 'node:sqlite'

/** Those this process has. Node closes a database nobody refers to any more, and its lock is gone. */
const held = new Set<DatabaseSync>()

/** Returns how to let go, or undefined while another process has it. */
export const takeLock = (file: string): (() => void) | undefined => {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
  } catch (err) {
    db.close()
    // SQLITE_BUSY
    if ((err as { errcode?: number }).errcode === 5) return undefined
    throw err
  }
  held.add(db)
  return () => {
    if (held.delete(db)) db.close()
  }
}

/** Tries for `ms`; `onWait` once, when it has to. */
export const waitForLock = async (
  file: string,
  ms: number,
  onWait: () => void = () => undefined,
): Promise<(() => void) | undefined> => {
  const until = Date.now() + ms
  for (let first = true; ; first = false) {
    const release = takeLock(file)
    if (release || Date.now() >= until) return release
    if (first) onWait()
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, ms)))
  }
}
