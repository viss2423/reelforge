/**
 * Outcome of the service worker registration (main.tsx records it). A failed registration
 * is the clearest sign from inside the page that the browser does not trust the host's
 * certificate: Chrome lets a user click through "Your connection is not private" for the
 * page, but refuses the worker ("An SSL certificate error occurred when fetching the
 * script"). The Connection check and the pairing screen read it.
 */
import { useSyncExternalStore } from 'react'

let error: string | undefined
const listeners = new Set<() => void>()

export const recordServiceWorkerError = (err: unknown): void => {
  error = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  for (const l of listeners) l()
}

/** The registration error, if registering failed in this page load. */
export const serviceWorkerError = (): string | undefined => error

/** Whether a registration error means the certificate is not trusted. */
export const isCertificateError = (message: string | undefined): boolean =>
  !!message && /\bSSL\b|certificate/i.test(message)

export const useServiceWorkerError = (): string | undefined =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => error,
    () => undefined,
  )

/** Test hook. */
export const resetServiceWorkerErrorForTests = (): void => {
  error = undefined
}
