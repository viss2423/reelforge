/**
 * The on-screen keyboard, the same on every phone. Android resizes the page for it (the app
 * asks for `interactive-widget=resizes-content`). iOS does not: it lays the keyboard over the
 * page and pans the whole app to reveal the field. There only the visual viewport shrinks, so
 * the app is sized to that instead: `--rf-app-h` / `--rf-app-top` hold the part above the
 * keyboard, and the preview and the composer both stay in view.
 *
 * Applied only while a text field has focus, and dropped the moment it loses it: iOS can
 * report a stale visual viewport after the keyboard has gone.
 */
import { useSyncExternalStore } from 'react'

/** Fields that bring up the keyboard (not checkboxes, files or pickers). */
const EDITABLE =
  'textarea, [contenteditable="true"], input:not([type=checkbox], [type=radio], [type=file], [type=range], [type=color], [type=button])'
/** Browser bars collapse by less than this; no keyboard is shorter. */
const MIN_KEYBOARD_PX = 120

export interface KeyboardState {
  open: boolean
  /** Height the app can use, in CSS px. */
  height: number
}

let state: KeyboardState = { open: false, height: 0 }
let started = false
let tallest = 0
let width = 0
const listeners = new Set<() => void>()

const typing = (): boolean => document.activeElement?.matches(EDITABLE) ?? false

const check = (): void => {
  const inner = window.innerHeight
  if (window.innerWidth !== width) {
    // Rotation or a new window size: start over.
    width = window.innerWidth
    tallest = inner
  }
  tallest = Math.max(tallest, inner)
  const vv = window.visualViewport
  const field = typing()
  const covered = !!vv && field && vv.scale < 1.01 && inner - vv.height > MIN_KEYBOARD_PX
  const next: KeyboardState = {
    // Focus alone is not enough: Android's back gesture hides the keyboard but leaves the
    // field focused.
    open: covered || (field && inner < tallest * 0.8),
    height: covered ? Math.round(vv.height) : inner,
  }
  const root = document.documentElement
  const was = root.hasAttribute('data-keyboard')
  if (covered) {
    root.setAttribute('data-keyboard', '')
    root.style.setProperty('--rf-app-h', `${next.height}px`)
    // Undo the pan: the field is in view without it now.
    if (window.scrollY > 0) window.scrollTo(0, 0)
    root.style.setProperty('--rf-app-top', `${Math.max(0, Math.round(vv.offsetTop))}px`)
  } else if (was) {
    root.removeAttribute('data-keyboard')
    root.style.removeProperty('--rf-app-h')
    root.style.removeProperty('--rf-app-top')
    if (window.scrollY > 0) window.scrollTo(0, 0)
  }
  if (next.open !== state.open || next.height !== state.height) {
    state = next
    for (const l of listeners) l()
  }
  // The smaller layout may have scrolled the field out of its own list or sheet.
  if (covered && !was)
    requestAnimationFrame(() => {
      if (typing()) document.activeElement?.scrollIntoView({ block: 'nearest' })
    })
}

const start = (): void => {
  if (started || typeof window === 'undefined') return
  started = true
  window.addEventListener('resize', check)
  window.visualViewport?.addEventListener('resize', check)
  window.visualViewport?.addEventListener('scroll', check)
  document.addEventListener('focusin', check)
  // Moving between two fields blurs first; look once the new one has focus.
  document.addEventListener('focusout', () => queueMicrotask(check))
  check()
}

const subscribe = (cb: () => void): (() => void) => {
  start()
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** True while the on-screen keyboard is up (phones). */
export const useKeyboardOpen = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => state.open,
    () => false,
  )

/** Height available to the app: the window, or the part above the keyboard. */
export const useAppHeight = (): number =>
  useSyncExternalStore(
    subscribe,
    () => (document.documentElement.hasAttribute('data-keyboard') ? state.height : innerHeight),
    () => 800,
  )
