/** The browser side of the Connection check (lib/connectionCheck.ts): real requests, real socket. */
import { api } from '@/api/index.ts'
import type { CheckEnv, ServiceWorkerState } from '@/lib/connectionCheck.ts'
import { recordUplink } from '@/lib/uplink.ts'
import { serviceWorkerError } from './serviceWorker.ts'

const HOST_URL_KEY = 'rf.hostUrl'

/** The address the host last named as "works everywhere" (kept for when it can't be reached). */
export const knownHostUrl = (): string | null => {
  try {
    return localStorage.getItem(HOST_URL_KEY)
  } catch {
    return null
  }
}

export const rememberHostUrl = (url: string): void => {
  try {
    localStorage.setItem(HOST_URL_KEY, url)
  } catch {
    // Storage disabled: nothing to remember.
  }
}

const serviceWorkerState = async (): Promise<ServiceWorkerState> => {
  const container = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker
  if (!container || !import.meta.env.PROD)
    return { supported: false, registered: false, controlling: false }
  const error = serviceWorkerError()
  let reg = await container.getRegistration().catch(() => undefined)
  if (!reg && !error)
    reg = await Promise.race([
      container.ready,
      new Promise<undefined>((r) => setTimeout(() => r(undefined), 3_000)),
    ])
  return {
    supported: true,
    registered: !!reg,
    controlling: !!container.controller,
    error: error ?? serviceWorkerError(),
  }
}

/** Opens a separate event socket and resolves on the host's `hello`. */
const probeSocket = (timeoutMs: number): Promise<void> =>
  new Promise((resolve, reject) => {
    let ws: WebSocket
    try {
      ws = new WebSocket(api.eventsUrl())
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
      return
    }
    const done = (err?: Error) => {
      clearTimeout(timer)
      ws.onmessage = ws.onclose = ws.onerror = null
      try {
        ws.close(1000, 'connection check')
      } catch {
        // already closed
      }
      if (err) reject(err)
      else resolve()
    }
    const timer = setTimeout(() => done(new Error('timed out')), timeoutMs)
    ws.onmessage = (m: MessageEvent) => {
      if (typeof m.data === 'string' && m.data.includes('"hello"')) done()
    }
    ws.onclose = () => done(new Error('closed'))
    ws.onerror = () => done(new Error('failed'))
  })

export const browserCheckEnv = (): CheckEnv => ({
  origin: location.origin,
  hostname: location.hostname,
  secure: window.isSecureContext && location.protocol === 'https:',
  userAgent: navigator.userAgent,
  appBuild: __APP_BUILD__,
  serviceWorker: serviceWorkerState,
  health: () => api.health(),
  diagnostics: () => api.diagnostics(),
  socket: probeSocket,
  upload: async (bytes) => {
    const t = await api.probeUpload(bytes)
    // Teaches the uploader this link's speed before the first real upload.
    recordUplink(t.bytes, t.ms)
    return t
  },
  download: (bytes) => api.probeDownload(bytes),
  knownUrl: knownHostUrl,
  rememberUrl: rememberHostUrl,
  now: () => performance.now(),
})
