/**
 * Applies a downloaded update without a tap, but only where that interrupts nothing: Home or
 * Settings, on screen, untouched for a few seconds, with no sheet, field, file picker, upload
 * or unsaved project open. Everywhere else the "Update available" notification stays.
 *
 * Event-driven: nothing runs until an update is waiting, and then only a timer after the
 * user's last touch.
 */
import { editorStore } from '@/state/editorStore.ts'
import { uploadsStore } from '@/state/uploads.ts'
import { updateHeld, type AutoStep } from './updates.ts'

/** How long the screen must be left alone first. */
export const QUIET_MS = 5_000
/** Build that already reloaded itself once: a reload that brought no new build must not loop. */
const TRIED_KEY = 'rf.autoUpdatedFrom'

const alreadyTried = (): boolean => {
  try {
    return sessionStorage.getItem(TRIED_KEY) === __APP_BUILD__
  } catch {
    return true
  }
}

/** Photos or videos on their way to the host. */
export const sending = (): boolean =>
  uploadsStore
    .getState()
    .tasks.some(
      (t) =>
        t.status === 'queued' || t.status === 'uploading' || (t.status === 'error' && t.retryable),
    )

/** Whether reloading right now would lose or interrupt nothing. */
export const canReloadNow = (doc: Document = document): boolean => {
  const { pathname, search } = doc.location
  if (doc.visibilityState !== 'visible' || updateHeld()) return false
  if (search || (pathname !== '/' && pathname !== '/settings')) return false
  if (doc.querySelector('[role="dialog"], dialog[open]')) return false
  if (doc.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return false
  // Still set while the last edits of a closed project are being sent.
  if (editorStore.getState().project) return false
  return !sending()
}

let step: AutoStep | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let listening = false

const attempt = () => {
  if (!step || !canReloadNow() || alreadyTried()) return
  const { run, reloads } = step
  step = undefined
  if (reloads) sessionStorage.setItem(TRIED_KEY, __APP_BUILD__)
  run()
}

const restart = () => {
  if (!step) return
  clearTimeout(timer)
  timer = setTimeout(attempt, QUIET_MS)
}

export const applyWhenIdle = (next: AutoStep): void => {
  step = next
  restart()
  if (listening) return
  listening = true
  for (const type of ['pointerdown', 'pointerup', 'keydown', 'scroll', 'change'])
    document.addEventListener(type, restart, { capture: true, passive: true })
  document.addEventListener('visibilitychange', restart)
  uploadsStore.subscribe(restart)
}
