import { useSyncExternalStore } from 'react'

/** Subscribes to a CSS media query without an extra render on mount. */
export const useMediaQuery = (query: string): boolean =>
  useSyncExternalStore(
    (cb) => {
      const mql = matchMedia(query)
      mql.addEventListener('change', cb)
      return () => mql.removeEventListener('change', cb)
    },
    () => matchMedia(query).matches,
    () => false,
  )

/** Desktop three-pane layout breakpoint (matches Tailwind `lg`). */
export const DESKTOP_QUERY = '(min-width: 1024px)'
/** Phones, both ways up: the bars carry less there. */
export const PHONE_QUERY = '(max-width: 767px), (max-height: 540px)'
export const useIsPhone = (): boolean => useMediaQuery(PHONE_QUERY)
export const useIsDesktop = (): boolean => useMediaQuery(DESKTOP_QUERY)
