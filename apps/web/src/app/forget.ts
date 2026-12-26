import type { QueryClient } from '@tanstack/react-query'
import { devicePersistStorage } from '@/api/persist.ts'
import { PROXY_CACHE } from '@/lib/proxyCache.ts'
import { setWantsPush } from './pushFlag.ts'

/**
 * Clears what this device kept of the host's projects and media: lists and project copies,
 * preview videos (the browser's own cache of pictures is cleared by the host's answer). Edits
 * the host never received stay, for when the device is paired again.
 */
export const forgetHost = async (qc: QueryClient): Promise<void> => {
  qc.clear()
  setWantsPush(false)
  if (typeof navigator !== 'undefined')
    navigator.serviceWorker?.controller?.postMessage({ type: 'FORGET' })
  await Promise.all([
    devicePersistStorage.clear(),
    typeof caches === 'undefined' ? undefined : caches.delete(PROXY_CACHE).catch(() => false),
  ])
}
