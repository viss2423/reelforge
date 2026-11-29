import { afterEach, describe, expect, it } from 'vitest'
import { canonicalUrl } from '../../src/http/routes/remote.ts'
import { makeApp, type Harness } from './harness.ts'

let h: Harness | undefined
afterEach(async () => {
  await h?.cleanup()
  h = undefined
})

const TS_URLS = ['https://laptop.tail01946f.ts.net:8443', 'https://192.168.1.10:8443']

describe('remote access', () => {
  it('picks the MagicDNS name as the canonical address', () => {
    expect(canonicalUrl(['https://192.168.1.10:8443', ...TS_URLS])).toBe(TS_URLS[0])
    expect(canonicalUrl(['https://192.168.1.10:8443'])).toBe('https://192.168.1.10:8443')
    expect(canonicalUrl([])).toBeUndefined()
  })

  it('serves the canonical URL with a QR code, and a pairing QR to paired devices only', async () => {
    h = await makeApp({
      deps: {
        urls: () => TS_URLS,
        tailscale: async () => ({
          installed: true,
          running: true,
          dnsName: 'laptop.tail01946f.ts.net',
          ips: ['100.104.125.57'],
        }),
      },
    })
    expect((await h.app.inject({ url: '/api/remote' })).statusCode).toBe(401)
    const res = (await h.app.inject({ url: '/api/remote', headers: h.headers })).json()
    expect(res).toMatchObject({
      url: TS_URLS[0],
      remote: true,
      tailscale: { running: true, dnsName: 'laptop.tail01946f.ts.net', ip: '100.104.125.57' },
    })
    expect(res.qrSvg).toContain('<svg')
    expect((await h.app.inject({ method: 'POST', url: '/api/remote/pair' })).statusCode).toBe(401)
    const pair = (
      await h.app.inject({ method: 'POST', url: '/api/remote/pair', headers: h.headers })
    ).json()
    expect(pair.code).toMatch(/^\d{6}$/)
    expect(pair.url).toBe(`${TS_URLS[0]}/pair?code=${pair.code}`)
    expect(pair.qrSvg).toContain('<svg')
  })
})
