/**
 * What the launcher starts. Two things before the server itself is loaded:
 *
 * - The priority. Windows' task scheduler starts its programs below normal, and on a computer
 *   busy with other work loading the server then took a minute or more, with nobody answering
 *   the phone meanwhile. Its disk and memory priority are low as well (priority.ts).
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
const refused = (await import('./priority.ts')).askForUsualPriority()
if (refused) console.error('disk and memory priority stay as they were:', refused)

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
