/**
 * What the launcher starts. Windows' task scheduler starts its programs below normal priority, and
 * on a computer busy with other work loading the server then took a minute or more, with nobody
 * answering the phone meanwhile. So the priority comes first, the server after it.
 */
import os from 'node:os'

try {
  // It answers taps: on a computer busy with other work it goes first. It uses little
  // itself; the heavy jobs (FFmpeg, speech) are their own processes at their own priority.
  os.setPriority(os.constants.priority.PRIORITY_ABOVE_NORMAL)
} catch {
  // Not permitted for this user: normal priority.
}
await import('./main.ts')
