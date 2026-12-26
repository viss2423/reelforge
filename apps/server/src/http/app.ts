/**
 * Fastify application factory. `buildApp(deps)` wires plugins, the auth hook and all routes
 * without listening, so tests drive it with `app.inject()` / `app.injectWS()` and `index.ts`
 * passes TLS material to serve it over HTTPS.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { Http2SecureServer } from 'node:http2'
import type { Socket } from 'node:net'
import { constants as zlib } from 'node:zlib'
import compress from '@fastify/compress'
import websocket from '@fastify/websocket'
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify'
import { tokenFromRequest } from '../auth/index.ts'
import { clientAddress } from '../net/connection.ts'
import { HOST_HEADER, HOST_ORIGIN } from '../reels/maker.ts'
import type { AppDeps } from './deps.ts'
import { errorHandler } from './errors.ts'
import { adminRoutes } from './routes/admin.ts'
import { authRoutes } from './routes/auth.ts'
import { eventRoutes } from './routes/events.ts'
import { jobRoutes } from './routes/jobs.ts'
import { mediaRoutes } from './routes/media.ts'
import { musicRoutes } from './routes/music.ts'
import { packRoutes } from './routes/packs.ts'
import { assistRoutes } from './routes/assist.ts'
import { chatRoutes } from './routes/chat.ts'
import { diagnosticsRoutes } from './routes/diagnostics.ts'
import { projectRoutes } from './routes/projects.ts'
import { pushRoutes } from './routes/push.ts'
import { reelRoutes } from './routes/reels.ts'
import { remoteRoutes } from './routes/remote.ts'
import { systemRoutes } from './routes/system.ts'
import { trendRoutes } from './routes/trends.ts'
import { webRoutes } from './routes/web.ts'
import { securityHeaders } from './security.ts'

export type { AppDeps } from './deps.ts'

/** How long answers under way may take once the server is closing. */
const LAST_ANSWERS_MS = 1_000
/**
 * How much a phone may send ahead of our acknowledgement over HTTP/2. Node's 64 KB allows one
 * such window per round trip: at most 4 Mbit/s of upload over a relayed 120 ms link, however
 * fast the link is.
 */
const UPLOAD_WINDOW = 4 * 1024 * 1024

const EVENTS_ROUTE = '/api/events'

/** Request header carrying the web build the client runs (Settings → Devices shows it). */
export const BUILD_HEADER = 'x-reelforge-build'

const queryParam = (query: unknown, name: string): string | undefined => {
  if (typeof query !== 'object' || query === null) return undefined
  const value = (query as Record<string, unknown>)[name]
  return typeof value === 'string' ? value : undefined
}

const header = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value

const sameSecret = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** Compress text-like responses only; media is already compressed and served with ranges. */
const COMPRESSIBLE =
  /^(?:text\/|application\/(?:json|javascript|manifest\+json|xml)|image\/svg\+xml)/

export const buildApp = async (deps: AppDeps): Promise<FastifyInstance> => {
  const options: FastifyServerOptions & {
    https?: import('node:http2').SecureServerOptions
    http2?: boolean
  } = {
    loggerInstance: deps.log,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1024 * 1024,
    // Phones on flaky Wi-Fi: keep idle connections a while so chunk uploads reuse them.
    keepAliveTimeout: 65_000,
    requestTimeout: 0,
    return503OnClosing: true,
    routerOptions: { ignoreTrailingSlash: true, maxParamLength: 512 },
    // HTTP/2 over TLS (ALPN h2) with HTTP/1.1 fallback: one connection per phone instead of
    // six, header compression, and a single TLS handshake to redo after a mobile radio drop.
    // WebSocket upgrades (and old clients) use HTTP/1.1 on the same port.
    ...(deps.https
      ? {
          https: {
            ...deps.https,
            minVersion: 'TLSv1.2',
            allowHTTP1: true,
            settings: { initialWindowSize: UPLOAD_WINDOW },
          },
          ...(deps.http2 === false ? {} : { http2: true }),
        }
      : {}),
  }
  // The HTTP/2 server type differs from the HTTP/1 one only in raw request/reply classes, which
  // the routes do not touch beyond what both share.
  const app = Fastify(options as FastifyServerOptions) as unknown as FastifyInstance
  // Fastify applies keepAliveTimeout/requestTimeout only to HTTP/1 servers. On the HTTP/2
  // server the HTTP/1.1 fallback (WebSockets, older clients, API tools) would otherwise get
  // Node's defaults: idle keep-alive sockets closed after 5 s (clients reusing one then hit
  // ECONNRESET) and requests cut off after 5 min (slow uploads on mobile data).
  const raw = app.server as unknown as { keepAliveTimeout?: number; requestTimeout?: number }
  if (options.http2) {
    raw.keepAliveTimeout = options.keepAliveTimeout!
    raw.requestTimeout = 0
    ;(app.server as unknown as Http2SecureServer).on('session', (session) =>
      session.setLocalWindowSize(UPLOAD_WINDOW),
    )
  }
  const sockets = new Set<Socket>()
  app.server.on(deps.https ? 'secureConnection' : 'connection', (socket: Socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  app.addHook('preClose', async () => {
    // Nobody new is let in from here on, so a video on its way to a phone must not hold up the
    // next version: the phone gets the rest from that.
    setTimeout(() => {
      for (const socket of sockets) socket.destroy()
    }, LAST_ANSWERS_MS).unref()
  })
  app.decorateRequest('device', null)
  app.setErrorHandler(errorHandler)

  const headers = Object.entries(securityHeaders(Boolean(deps.https)))
  const { writes } = deps
  if (writes)
    app.addHook('onRequest', async (req, reply) => {
      // (Not the updater's own question whether anything is running.)
      if (/^(GET|HEAD|OPTIONS)$/.test(req.method) || req.url.startsWith('/api/admin/')) return
      writes.open++
      // Answered, or its phone is gone.
      reply.raw.once('close', () => writes.open--)
    })

  app.addHook('onRequest', async (req, reply) => {
    for (const [k, v] of headers) reply.header(k, v)
    // Decide on the matched route pattern, not the raw URL: the router decodes and
    // normalises paths, so `/%61pi/projects` reaches `/api/projects` too.
    const route = req.routeOptions.url
    if (route === undefined || !route.startsWith('/api/') || req.routeOptions.config.public) return
    // The host asking itself, in this process (an edit it makes).
    const own = header(req.headers[HOST_HEADER])
    if (own !== undefined && deps.reels && sameSecret(own, deps.reels.token)) {
      req.device = { id: HOST_ORIGIN, name: 'This computer', createdAt: '', lastSeenAt: '' }
      return
    }
    // Browsers cannot set headers on a WebSocket, so the event socket also takes ?token=.
    // Only there: tokens in other URLs would end up in history and proxy logs.
    const events = route === EVENTS_ROUTE
    const token =
      tokenFromRequest(req.headers) ?? (events ? queryParam(req.query, 'token') : undefined)
    const device = deps.auth.authenticate(token, {
      // (No socket on injected WebSocket upgrades in tests.)
      ...clientAddress((req.socket as typeof req.socket | undefined)?.remoteAddress, req.headers),
      build:
        header(req.headers[BUILD_HEADER]) ?? (events ? queryParam(req.query, 'build') : undefined),
    })
    if (!device) {
      // A device that was unpaired: the pictures it kept go too (its own code clears the rest).
      if (token) reply.header('clear-site-data', '"cache"')
      return reply
        .code(401)
        .header('cache-control', 'no-store')
        .send({ error: { code: 'unauthorized', message: 'pair this device first' } })
    }
    req.device = device
  })

  // Lists the app refreshes on every start (projects, assets, trends…) mostly have not changed:
  // the browser then revalidates its copy and the answer is a header, not the list again.
  // Registered before compression, so the tag is of the JSON itself.
  app.addHook('onSend', async (req, reply, payload) => {
    if (
      req.method !== 'GET' ||
      reply.statusCode !== 200 ||
      typeof payload !== 'string' ||
      payload.length < 512 ||
      !req.routeOptions.url?.startsWith('/api/') ||
      reply.hasHeader('etag') ||
      reply.hasHeader('cache-control')
    )
      return payload
    const etag = `W/"${createHash('sha1').update(payload).digest('base64url')}"`
    reply.header('etag', etag).header('cache-control', 'private, no-cache')
    if (req.headers['if-none-match'] !== etag) return payload
    reply.code(304).removeHeader('content-length')
    return null
  })

  await app.register(compress, {
    global: true,
    threshold: 1024,
    encodings: ['br', 'gzip'],
    customTypes: COMPRESSIBLE,
    globalDecompression: false,
    // Brotli's default (11) costs ~100x more CPU than level 5 for a few % smaller JSON.
    brotliOptions: { params: { [zlib.BROTLI_PARAM_QUALITY]: 5 } },
  })
  await app.register(websocket, {
    options: { maxPayload: 64 * 1024 },
    // 1001 "going away" (instead of the plugin's code-less close) tells the PWA the server is
    // restarting, so it reconnects with backoff rather than treating it as an error. Not
    // waiting for close handshakes keeps shutdown fast when phones are unreachable.
    preClose(done) {
      for (const client of this.websocketServer.clients) client.close(1001, 'server shutting down')
      this.websocketServer.close()
      done()
    },
  })

  authRoutes(app, deps)
  adminRoutes(app, deps)
  remoteRoutes(app, deps)
  diagnosticsRoutes(app, deps)
  systemRoutes(app, deps)
  projectRoutes(app, deps)
  chatRoutes(app, deps)
  assistRoutes(app, deps)
  mediaRoutes(app, deps)
  reelRoutes(app, deps)
  pushRoutes(app, deps)
  jobRoutes(app, deps)
  packRoutes(app, deps)
  musicRoutes(app, deps)
  trendRoutes(app, deps)
  // WebSocket routes must be registered after @fastify/websocket is ready.
  await app.register(async (scope) => eventRoutes(scope, deps))
  webRoutes(app, deps)
  return app
}
