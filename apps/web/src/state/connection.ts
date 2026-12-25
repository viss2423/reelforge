/** Whether the computer is out of reach: no signal, or no answer from it for some seconds. */
import { events } from '@/api/index.ts'

/** A phone that wakes up is without its connection for a moment: not worth a word. */
const CALM_MS = 3_000

let silent = false
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
const tell = () => {
  for (const l of listeners) l()
}

events.onState((s) => {
  if (s === 'closed') {
    timer ??= setTimeout(() => {
      silent = true
      tell()
    }, CALM_MS)
  } else if (s !== 'connecting') {
    clearTimeout(timer)
    timer = undefined
    silent = false
    tell()
  }
})

export const outOfReach = (): boolean =>
  silent || (typeof navigator !== 'undefined' && navigator.onLine === false)

export const onConnection = (cb: () => void): (() => void) => {
  listeners.add(cb)
  window.addEventListener('online', cb)
  window.addEventListener('offline', cb)
  return () => {
    listeners.delete(cb)
    window.removeEventListener('online', cb)
    window.removeEventListener('offline', cb)
  }
}
