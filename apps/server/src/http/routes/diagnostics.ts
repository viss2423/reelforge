/**
 * Connection diagnostics: what the host sees of each device (Settings → Devices) and the
 * endpoints the app's Connection check measures against.
 *
 * - `GET /api/diagnostics`: how this request reached the host (LAN / Tailscale, and the
 *   current Tailscale path when the daemon knows it), the canonical address, server builds.
 * - `POST /api/diagnostics/upload`, `GET /api/diagnostics/download`: small timed transfers
 *   for a throughput estimate (bodies are discarded / random, never stored).
 * - `GET /api/cert-check`: public, CORS-enabled 204 the plain-HTTP pairing page fetches to
 *   tell whether this phone already trusts the certificate.
 */
import { randomBytes } from 'node:crypto'
import type { Readable } from 'node:stream'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Presence } from '../../auth/index.ts'
import type { DeviceRecord } from '../../db/store.ts'
import {
  classifyAddress,
  clientAddress,
  tailscalePath,
  type ConnectionKind,
  type TailscalePath,
} from '../../net/connection.ts'
import type { TailscaleStatus } from '../../net/tailscale.ts'
import { type AppDeps, deviceOf, parse } from '../deps.ts'
import { HttpError } from '../errors.ts'
import { canonicalUrl } from './remote.ts'

/** Largest diagnostic transfer either way. */
export const PROBE_MAX_BYTES = 4 * 1024 * 1024

export interface DeviceConnection {
  kind: ConnectionKind
  address: string
  /** Came through a proxy on the host (e.g. `tailscale serve`). */
  proxied?: true
  /** Only for Tailscale addresses, and only what `tailscale status` reports. */
  tailscale?: TailscalePath
}

export const deviceConnection = (
  address: string,
  proxied: boolean,
  ts: TailscaleStatus | undefined,
): DeviceConnection => {
  const kind = classifyAddress(address)
  const path = kind === 'tailscale' ? tailscalePath(ts, address) : undefined
  return {
    kind,
    address,
    ...(proxied ? { proxied: true } : {}),
    ...(path ? { tailscale: path } : {}),
  }
}

/** A device as Settings → Devices shows it. Pure. */
export const deviceView = (
  d: DeviceRecord,
  presence: Presence | undefined,
  ts: TailscaleStatus | undefined,
) => {
  const { lastAddress, clientBuild, ...rest } = d
  const stored = Date.parse(d.lastSeenAt)
  const lastSeenAt =
    presence && (Number.isNaN(stored) || presence.seenAt > stored)
      ? new Date(presence.seenAt).toISOString()
      : d.lastSeenAt
  const address = presence?.address ?? lastAddress
  const build = presence?.build ?? clientBuild
  return {
    ...rest,
    lastSeenAt,
    online: (presence?.sockets ?? 0) > 0,
    ...(build ? { clientBuild: build } : {}),
    ...(address ? { connection: deviceConnection(address, presence?.proxied ?? false, ts) } : {}),
  }
}

const needsTailscale = (addresses: Array<string | undefined>): boolean =>
  addresses.some((a) => classifyAddress(a) === 'tailscale')

const tailscaleOf = async (deps: AppDeps): Promise<TailscaleStatus | undefined> => {
  try {
    return await deps.tailscale?.()
  } catch {
    return undefined
  }
}

const DownloadQuery = z.object({
  bytes: z.coerce
    .number()
    .int()
    .min(1)
    .max(PROBE_MAX_BYTES)
    .default(256 * 1024),
})

/** Counts and discards a request body, failing past `max` bytes. */
const drain = async (body: Readable, max: number): Promise<number> => {
  let bytes = 0
  for await (const chunk of body as AsyncIterable<Buffer>) {
    bytes += chunk.length
    if (bytes > max) {
      body.destroy()
      throw new HttpError(413, 'too_large', `diagnostic uploads are limited to ${max} bytes`)
    }
  }
  return bytes
}

export const diagnosticsRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  app.get('/api/devices', async (req) => {
    const me = deviceOf(req)
    const devices = deps.auth.listDevices()
    const ts = needsTailscale(
      devices.map((d) => deps.auth.presence(d.id)?.address ?? d.lastAddress),
    )
      ? await tailscaleOf(deps)
      : undefined
    return devices.map((d) => ({
      ...deviceView(d, deps.auth.presence(d.id), ts),
      current: d.id === me.id,
    }))
  })

  app.get('/api/diagnostics', async (req: FastifyRequest, reply) => {
    const me = deviceOf(req)
    const { address, proxied } = clientAddress(req.socket.remoteAddress, req.headers)
    const ts = needsTailscale([address]) ? await tailscaleOf(deps) : undefined
    const urls = deps.urls()
    const web = deps.webBuild?.()
    void reply.header('cache-control', 'no-store')
    return {
      device: { id: me.id, name: me.name },
      connection: address ? deviceConnection(address, proxied, ts) : null,
      url: canonicalUrl(urls) ?? null,
      urls,
      server: {
        version: deps.version,
        build: deps.build ?? null,
        webBuild: web ?? null,
      },
      time: new Date().toISOString(),
    }
  })

  // Never compressed: the point is to time raw bytes over the link.
  app.get('/api/diagnostics/download', { compress: false }, async (req, reply) => {
    const { bytes } = parse(DownloadQuery, req.query)
    return reply
      .type('application/octet-stream')
      .header('cache-control', 'no-store')
      .send(randomBytes(bytes))
  })

  // Raw bodies of any type, streamed and counted (never buffered or stored).
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', (_req, payload, done) => done(null, payload))
    scope.post('/api/diagnostics/upload', async (req, reply) => {
      const declared = Number(req.headers['content-length'] ?? 0)
      if (declared > PROBE_MAX_BYTES)
        throw new HttpError(
          413,
          'too_large',
          `diagnostic uploads are limited to ${PROBE_MAX_BYTES} bytes`,
        )
      const started = performance.now()
      const bytes = await drain((req.body ?? req.raw) as Readable, PROBE_MAX_BYTES)
      void reply.header('cache-control', 'no-store')
      return { bytes, ms: Math.round(performance.now() - started) }
    })
  })

  app.get('/api/cert-check', { config: { public: true } }, async (_req, reply) =>
    reply
      .code(204)
      .header('access-control-allow-origin', '*')
      .header('cross-origin-resource-policy', 'cross-origin')
      .header('cache-control', 'no-store')
      .send(),
  )
}
