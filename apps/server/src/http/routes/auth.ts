/** Health, pairing and device management routes. */
import type { FastifyInstance, FastifyRequest } from 'fastify'
import QRCode from 'qrcode'
import { z } from 'zod'
import { clearTokenCookie, isLoopbackRequest, tokenCookie } from '../../auth/index.ts'
import { classifyAddress, clientAddress } from '../../net/connection.ts'
import { type AppDeps, deviceOf, parse } from '../deps.ts'
import { HttpError, notFound } from '../errors.ts'

const PairBody = z.object({
  code: z.string().regex(/^\d{6}$/, 'code must be 6 digits'),
  deviceName: z.string().trim().min(1).max(100),
})
const LocalPairBody = z
  .object({ deviceName: z.string().trim().min(1).max(100).optional() })
  .optional()
const IdParams = z.object({ id: z.string().min(1).max(64) })

const requireLoopback = (req: FastifyRequest): void => {
  if (!isLoopbackRequest(req.socket.remoteAddress, req.headers))
    throw new HttpError(403, 'loopback_only', 'only available on the host machine')
}

/** Pairing URL for a base URL + code (opened by the phone camera from the QR code). */
export const pairUrl = (base: string, code: string): string => `${base}/pair?code=${code}`

export const authRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const pub = { config: { public: true } }

  app.get('/api/health', pub, async (_req, reply) => {
    void reply.header('cache-control', 'no-store')
    return {
      ok: true,
      version: deps.version,
      ...(deps.build ? { build: deps.build } : {}),
      ...(deps.webBuild?.() ? { web: deps.webBuild() } : {}),
      // The plain-HTTP pairing page (certificate download) for phones that don't trust us yet.
      ...(deps.httpPort?.() ? { httpPort: deps.httpPort() } : {}),
    }
  })

  app.get('/api/pair/info', pub, async (req, reply) => {
    requireLoopback(req)
    const { code, expiresAt } = deps.auth.pairing.offer()
    const urls = deps.urls().map((u) => pairUrl(u, code))
    const qrSvg = urls[0]
      ? await QRCode.toString(urls[0], { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
      : ''
    void reply.header('cache-control', 'no-store')
    return { code, expiresAt: new Date(expiresAt).toISOString(), urls, qrSvg }
  })

  app.post('/api/pair', pub, async (req, reply) => {
    const body = parse(PairBody, req.body)
    // Through Tailscale Funnel every visitor connects from this machine: tell them apart.
    const { address, proxied } = clientAddress(req.socket.remoteAddress, req.headers)
    const network = address ? classifyAddress(address) : 'internet'
    const internet = network === 'internet' || (proxied && network !== 'tailscale')
    const issued = deps.auth.pair(
      body.code,
      body.deviceName,
      address ?? req.ip,
      req.headers['user-agent'],
      internet,
    )
    if (!issued) throw new HttpError(401, 'invalid_code', 'pairing code is wrong or expired')
    req.log.info({ deviceId: issued.deviceId, name: issued.device.name }, 'device paired')
    void reply.header('set-cookie', tokenCookie(issued.token)).header('cache-control', 'no-store')
    return { token: issued.token, deviceId: issued.deviceId }
  })

  app.post('/api/pair/local', pub, async (req, reply) => {
    requireLoopback(req)
    const body = parse(LocalPairBody, req.body)
    const issued = deps.auth.issue(body?.deviceName ?? 'This computer', req.headers['user-agent'])
    void reply.header('set-cookie', tokenCookie(issued.token)).header('cache-control', 'no-store')
    return { token: issued.token, deviceId: issued.deviceId }
  })

  // GET /api/devices (with presence and connection details) lives in diagnostics.ts.

  app.delete('/api/devices/:id', async (req, reply) => {
    const { id } = parse(IdParams, req.params)
    const me = deviceOf(req)
    if (!deps.auth.revoke(id)) throw notFound('device')
    if (id === me.id)
      void reply.header('set-cookie', clearTokenCookie()).header('clear-site-data', '"cache"')
    return reply.code(204).send()
  })
}
