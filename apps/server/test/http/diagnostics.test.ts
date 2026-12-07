/** Device presence in Settings → Devices, and the Connection check's endpoints. */
import { afterEach, describe, expect, it } from 'vitest'
import type { TailscaleStatus } from '../../src/net/tailscale.ts'
import { PROBE_MAX_BYTES } from '../../src/http/routes/diagnostics.ts'
import { makeApp, REMOTE, type Harness } from './harness.ts'

let h: Harness | undefined
afterEach(async () => {
  await h?.cleanup()
  h = undefined
})

const PHONE_TS = '100.88.7.6'
const tailscale = async (): Promise<TailscaleStatus> => ({
  installed: true,
  running: true,
  dnsName: 'laptop.tail01946f.ts.net',
  ips: ['100.104.125.57'],
  peers: [
    { hostName: 'pixel', ips: [PHONE_TS], online: true, active: true, relay: 'fra' },
    {
      hostName: 'tablet',
      ips: ['100.88.7.7'],
      online: true,
      active: true,
      curAddr: '1.2.3.4:41641',
    },
  ],
})

describe('device presence', () => {
  it('lists last seen, client build, connection and the Tailscale path per device', async () => {
    h = await makeApp({ deps: { tailscale } })
    const phone = h.auth.issue('Android · Chrome')
    const never = h.auth.issue('Old phone')
    // The phone keeps an event socket open (injectWS connects from loopback) and then uses
    // the app over Tailscale (relayed): the latest address wins.
    const ws = await h.app.injectWS(`/api/events?token=${phone.token}&build=abc1234`)
    const res = await h.app.inject({
      url: '/api/projects',
      remoteAddress: PHONE_TS,
      headers: { authorization: `Bearer ${phone.token}`, 'x-reelforge-build': 'abc1234' },
    })
    expect(res.statusCode).toBe(200)
    try {
      const list = (
        await h.app.inject({ url: '/api/devices', headers: h.headers, remoteAddress: REMOTE })
      ).json() as Array<Record<string, unknown>>
      const p = list.find((d) => d.id === phone.deviceId)!
      expect(p).toMatchObject({
        current: false,
        online: true,
        clientBuild: 'abc1234',
        connection: {
          kind: 'tailscale',
          address: PHONE_TS,
          tailscale: { state: 'relayed', via: 'fra', peer: 'pixel' },
        },
      })
      expect(p).not.toHaveProperty('lastAddress')
      expect(list.find((d) => d.id === h!.deviceId)).toMatchObject({
        current: true,
        connection: { kind: 'lan', address: REMOTE },
      })
      // Paired, never came back: no presence, no address.
      const n = list.find((d) => d.id === never.deviceId)!
      expect(n).toMatchObject({ online: false })
      expect(n.connection).toBeUndefined()
      expect(n.lastSeenAt).toBe(n.createdAt)
    } finally {
      ws.terminate()
    }
  })

  it('reports how this request arrived, the canonical URL and the builds', async () => {
    h = await makeApp({
      deps: {
        tailscale,
        urls: () => ['https://192.168.1.10:8443', 'https://laptop.tail01946f.ts.net:8443'],
        build: { sha: 'feedbee', date: '2026-12-01T00:00:00Z' },
      },
    })
    expect((await h.app.inject({ url: '/api/diagnostics' })).statusCode).toBe(401)
    const res = await h.app.inject({
      url: '/api/diagnostics',
      headers: h.headers,
      remoteAddress: '100.88.7.7',
    })
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.json()).toMatchObject({
      device: { id: h.deviceId, name: 'Test phone' },
      connection: { kind: 'tailscale', tailscale: { state: 'direct', peer: 'tablet' } },
      url: 'https://laptop.tail01946f.ts.net:8443',
      server: { version: '0.1.0', build: { sha: 'feedbee' } },
    })
    // Through `tailscale serve` (loopback + X-Forwarded-For): the forwarded client counts.
    const proxied = await h.app.inject({
      url: '/api/diagnostics',
      headers: { ...h.headers, 'x-forwarded-for': `${PHONE_TS}, 127.0.0.1` },
      remoteAddress: '127.0.0.1',
    })
    expect(proxied.json().connection).toMatchObject({
      kind: 'tailscale',
      address: PHONE_TS,
      proxied: true,
    })
  })

  it('times uploads and serves incompressible downloads, both bounded', async () => {
    h = await makeApp()
    const body = Buffer.alloc(300_000, 7)
    const up = await h.app.inject({
      method: 'POST',
      url: '/api/diagnostics/upload',
      headers: { ...h.headers, 'content-type': 'application/octet-stream' },
      payload: body,
    })
    expect(up.statusCode).toBe(200)
    expect(up.json()).toMatchObject({ bytes: 300_000 })
    const big = await h.app.inject({
      method: 'POST',
      url: '/api/diagnostics/upload',
      headers: { ...h.headers, 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(PROBE_MAX_BYTES + 1),
    })
    expect(big.statusCode).toBe(413)
    const down = await h.app.inject({
      url: '/api/diagnostics/download?bytes=65536',
      headers: { ...h.headers, 'accept-encoding': 'br, gzip' },
    })
    expect(down.statusCode).toBe(200)
    expect(down.headers['content-encoding']).toBeUndefined()
    expect(down.rawPayload.length).toBe(65_536)
    const tooMuch = await h.app.inject({
      url: `/api/diagnostics/download?bytes=${PROBE_MAX_BYTES + 1}`,
      headers: h.headers,
    })
    expect(tooMuch.statusCode).toBe(400)
    expect(
      (await h.app.inject({ method: 'POST', url: '/api/diagnostics/upload', payload: 'x' }))
        .statusCode,
    ).toBe(401)
  })

  it('answers the pairing page trust check cross-origin, without a token', async () => {
    h = await makeApp()
    const res = await h.app.inject({ url: '/api/cert-check', remoteAddress: REMOTE })
    expect(res.statusCode).toBe(204)
    expect(res.headers['access-control-allow-origin']).toBe('*')
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin')
  })

  it('exposes the pairing page port in /api/health when known', async () => {
    h = await makeApp({ deps: { httpPort: () => 8080 } })
    const res = await h.app.inject({ url: '/api/health', remoteAddress: REMOTE })
    expect(res.json()).toMatchObject({ ok: true, httpPort: 8080 })
  })
})
