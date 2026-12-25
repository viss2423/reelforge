/// <reference lib="webworker" />
/**
 * ReelForge service worker (vite-plugin-pwa `injectManifest`).
 *
 * Caching policy — deliberately narrow:
 * - The app shell (hashed JS/CSS/HTML/icons) is precached, so the app opens instantly and
 *   offline; navigations fall back to the cached index.html.
 * - Pack files (`/api/packs/files/*`: LUTs, stickers, fonts, thumbs) are content-addressed
 *   and immutable → cache-first.
 * - Preview proxies (`/api/assets/:id/proxy`, small and immutable) are kept in a capped LRU
 *   cache filled by one background download per file (lib/proxyCache.ts), so reopening a
 *   project on mobile data — or offline — costs no proxy bytes.
 * - Photos as the preview shows them (`/api/assets/:id/photo`, some 300 KB) → cache-first.
 * - Everything else under `/api/*` (JSON, originals, exports, WebSocket) is NEVER cached:
 *   it is live editing state or multi-GB media that would blow the storage quota.
 *
 * Web Share Target: Android shares (`POST /share-target`, multipart) are intercepted here,
 * the files are parked in IndexedDB (no reading into memory: File objects are stored as
 * blobs) and the app is opened at `/share-target?id=…` to run the import flow.
 */
import { clientsClaim } from 'workbox-core'
import { CacheExpiration, ExpirationPlugin } from 'workbox-expiration'
import {
  addPlugins,
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { CacheFirst } from 'workbox-strategies'
import { foregroundIdle } from '@/app/background.ts'
import { openFromNotification, toNotification } from '@/lib/notification.ts'
import { isProxyUrl, PROXY_CACHE, ProxyCache } from '@/lib/proxyCache.ts'
import { putSharedBatch } from '@/lib/shareInbox.ts'

declare const self: ServiceWorkerGlobalScope

// One file at a time, and none while somebody waits for a screen to load.
addPlugins([
  {
    requestWillFetch: async ({ request }) => {
      await foregroundIdle()
      return request
    },
  },
])
precacheAndRoute(self.__WB_MANIFEST)
cleanupOutdatedCaches()

// SPA navigations → cached shell. /api and the share-target POST are never navigations we own.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [/^\/api\//, /^\/share-target/],
  }),
)

registerRoute(
  ({ url, request }) =>
    url.origin === self.location.origin &&
    request.method === 'GET' &&
    url.pathname.startsWith('/api/packs/files/'),
  new CacheFirst({
    cacheName: 'rf-pack-files',
    plugins: [new ExpirationPlugin({ maxEntries: 600, purgeOnQuotaError: true })],
  }),
)

const PHOTO_CACHE = 'rf-photos'
registerRoute(
  ({ url, request }) =>
    url.origin === self.location.origin &&
    request.method === 'GET' &&
    /^\/api\/assets\/[^/]+\/photo$/.test(url.pathname),
  new CacheFirst({
    cacheName: PHOTO_CACHE,
    plugins: [new ExpirationPlugin({ maxEntries: 300, purgeOnQuotaError: true })],
  }),
)

/** ~40 proxies (≈ 6.5 MB per minute each) and 30 days unused; quota errors purge the cache. */
const proxyExpiration = new CacheExpiration(PROXY_CACHE, {
  maxEntries: 40,
  maxAgeSeconds: 30 * 24 * 3600,
})
const proxies = new ProxyCache({
  cache: () => caches.open(PROXY_CACHE),
  fetch: (input, init) => fetch(input, init),
  touch: async (url) => {
    await proxyExpiration.updateTimestamp(url)
    await proxyExpiration.expireEntries()
  },
  saveData: () =>
    (self.navigator as WorkerNavigator & { connection?: { saveData?: boolean } }).connection
      ?.saveData === true,
})

const handleProxy = async (event: FetchEvent): Promise<Response> => {
  try {
    return await proxies.handle(event.request, (p) => event.waitUntil(p))
  } catch (err) {
    if (err instanceof DOMException && err.name === 'QuotaExceededError')
      await caches.delete(PROXY_CACHE)
    return fetch(event.request)
  }
}

/** Handles the Web Share Target POST and redirects into the app's import flow. */
const handleShare = async (request: Request): Promise<Response> => {
  try {
    const form = await request.formData()
    const files = form.getAll('media').filter((f): f is File => f instanceof File && f.size > 0)
    const title = form.get('title')
    const text = form.get('text')
    const id = await putSharedBatch({
      files,
      ...(typeof title === 'string' && title ? { title } : {}),
      ...(typeof text === 'string' && text ? { text } : {}),
    })
    return Response.redirect(`/share-target?id=${encodeURIComponent(id)}`, 303)
  } catch {
    return Response.redirect('/share-target?error=1', 303)
  }
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (
    event.request.method === 'POST' &&
    url.origin === self.location.origin &&
    url.pathname === '/share-target'
  ) {
    event.respondWith(handleShare(event.request))
  } else if (
    event.request.method === 'GET' &&
    url.origin === self.location.origin &&
    isProxyUrl(url)
  ) {
    event.respondWith(handleProxy(event))
  }
})

// The page shows an "Update available" toast and posts SKIP_WAITING when the user accepts.
self.addEventListener('message', (event) => {
  const type = (event.data as { type?: string } | null)?.type
  if (type === 'SKIP_WAITING') void self.skipWaiting()
  // The device was unpaired.
  if (type === 'FORGET') {
    proxies.stop()
    event.waitUntil(
      Promise.all([
        caches.delete(PROXY_CACHE),
        caches.delete(PHOTO_CACHE),
        self.registration.pushManager?.getSubscription().then((s) => s?.unsubscribe()),
      ]),
    )
  }
})

self.addEventListener('push', (event) => {
  const { title, options } = toNotification(event.data?.text(), self.location.origin)
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (event) => {
  const { path } = (event.notification.data ?? {}) as { path?: string }
  event.notification.close()
  event.waitUntil(openFromNotification(self.clients, path ?? '/'))
})

clientsClaim()
