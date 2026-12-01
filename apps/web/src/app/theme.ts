/**
 * Theme preference: follow the OS ('system', the default until the user picks), dark or light. The resolved theme is written to
 * `<html data-theme>`; index.html applies the stored preference before first paint so
 * there is no flash.
 */
import { useSyncExternalStore } from 'react'

export type ThemePref = 'dark' | 'light' | 'system'

const KEY = 'rf.theme'
const LIGHT_QUERY = '(prefers-color-scheme: light)'
const listeners = new Set<() => void>()

const readPref = (): ThemePref => {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : 'system'
  } catch {
    return 'system'
  }
}

let pref: ThemePref = typeof localStorage === 'undefined' ? 'system' : readPref()

const resolve = (p: ThemePref): 'dark' | 'light' =>
  p !== 'system'
    ? p
    : typeof matchMedia === 'function' && matchMedia(LIGHT_QUERY).matches
      ? 'light'
      : 'dark'

/** Applies the current preference to the document (and the browser chrome colour). */
export const applyTheme = (): void => {
  const t = resolve(pref)
  document.documentElement.dataset.theme = t
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', t === 'light' ? '#f7f7f8' : '#0e0e10')
}

export const setThemePref = (next: ThemePref): void => {
  pref = next
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // Non-essential.
  }
  applyTheme()
  for (const l of listeners) l()
}

/** Keeps a `system` preference in sync with OS changes. Call once at startup. */
export const watchSystemTheme = (): (() => void) => {
  const mql = matchMedia(LIGHT_QUERY)
  const onChange = () => {
    if (pref === 'system') applyTheme()
  }
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

export const useThemePref = (): ThemePref =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => pref,
    () => 'system',
  )
