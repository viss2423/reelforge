/**
 * Settings → "Remote access": the one canonical address to use from anywhere (the Tailscale
 * MagicDNS name — the certificate already covers it, and at home Tailscale routes it over the
 * LAN directly), with a QR code, and a pairing QR for adding another device from a device
 * that is already paired (`/api/pair/info` is loopback-only).
 *
 * Installing the PWA from a single origin matters: every origin is a separate install,
 * token, service worker and draft store.
 */
import type { FastifyInstance } from 'fastify'
import QRCode from 'qrcode'
import type { AppDeps } from '../deps.ts'
import { pairUrl } from './auth.ts'

const qr = (text: string): Promise<string> =>
  QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })

/** The address phones should install from: MagicDNS first, then the first other URL. */
export const canonicalUrl = (urls: readonly string[]): string | undefined =>
  urls.find((u) => /\.ts\.net(?::\d+)?$/i.test(u)) ?? urls[0]

export const remoteRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  app.get('/api/remote', async (_req, reply) => {
    const urls = deps.urls()
    const ts = (await deps.tailscale?.()) ?? null
    const url = canonicalUrl(urls)
    void reply.header('cache-control', 'no-store')
    return {
      url: url ?? null,
      /** True when `url` works away from home (a Tailscale name). */
      remote: !!url && /\.ts\.net(?::\d+)?$/i.test(url),
      qrSvg: url ? await qr(url) : '',
      urls,
      tailscale: ts
        ? {
            installed: ts.installed,
            running: ts.running,
            dnsName: ts.dnsName ?? null,
            ip: ts.ips[0] ?? null,
          }
        : null,
    }
  })

  // POST: it reveals the live pairing code (to an already-paired device only).
  app.post('/api/remote/pair', async (_req, reply) => {
    const url = canonicalUrl(deps.urls())
    const { code, expiresAt } = deps.auth.pairing.current()
    const target = url ? pairUrl(url, code) : ''
    void reply.header('cache-control', 'no-store')
    return {
      code,
      expiresAt: new Date(expiresAt).toISOString(),
      url: target,
      qrSvg: target ? await qr(target) : '',
    }
  })
}
