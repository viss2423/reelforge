/**
 * What the launcher starts. Two things before the server itself is loaded:
 *
 * - The priority. Windows' task scheduler starts its programs below normal, and on a computer
 *   busy with other work loading the server then took a minute or more, with nobody answering
 *   the phone meanwhile. The same for the disk, which every save and first edit inherits.
 * - Whether this is the installed release (`<data>/app` leads here). Then a keeper runs the
 *   server, so that an update is ready before the version it replaces stops (keeper.ts).
 */
import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

try {
  // It answers taps: on a computer busy with other work it goes first. It uses little
  // itself; the heavy jobs (FFmpeg, speech) are their own processes at their own priority.
  os.setPriority(os.constants.priority.PRIORITY_ABOVE_NORMAL)
} catch {
  // Not permitted for this user: normal priority.
}
try {
  // The disk likewise, for itself and for every program it starts.
  const { normalDisk } = await import('./diskPriority.ts')
  normalDisk()
} catch (err) {
  console.error('disk priority stays as the launcher set it:', String(err))
}

const installed = (data: string | undefined): boolean => {
  if (!data) return false
  try {
    const release = realpathSync.native(path.join(data, 'app'))
    return release === realpathSync.native(path.join(import.meta.dirname, '..', '..', '..'))
  } catch {
    return false
  }
}

let keep: (() => Promise<void>) | undefined
if (!process.env.REELFORGE_KEPT && installed(process.env.REELFORGE_DATA))
  try {
    ;({ keep } = await import('./keeper.ts'))
  } catch (err) {
    // Better a server without a keeper than none until the updater goes back, minutes later.
    console.error('the keeper did not load; starting without it', err)
  }
if (keep) await keep()
else await import('./main.ts')
