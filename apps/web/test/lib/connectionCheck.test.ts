import { describe, expect, it, vi } from 'vitest'
import type { Diagnostics } from '@/api/host.ts'
import {
  blockingProblems,
  certificateFix,
  formatReport,
  pairPageUrl,
  platformOf,
  runConnectionCheck,
  type CheckEnv,
  type CheckResult,
} from '@/lib/connectionCheck.ts'

const ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36'
const TS_URL = 'https://laptop.tail1234.ts.net:8443'

const diag = (over: Partial<Diagnostics> = {}): Diagnostics => ({
  device: { id: 'd_1', name: 'Android · Chrome' },
  connection: { kind: 'lan', address: '192.168.1.40' },
  url: TS_URL,
  urls: [TS_URL, 'https://192.168.1.10:8443'],
  server: { version: '0.1.0', build: null, webBuild: { sha: 'abc123456789', date: '' } },
  time: '2026-12-07T00:00:00Z',
  ...over,
})

class HttpErr extends Error {
  constructor(readonly status: number) {
    super(`status ${status}`)
  }
}

/** A healthy phone on the canonical address; every step overridable. */
const env = (over: Partial<CheckEnv> = {}): CheckEnv & { remembered: string[] } => {
  let t = 0
  const remembered: string[] = []
  return {
    origin: TS_URL,
    hostname: 'laptop.tail1234.ts.net',
    secure: true,
    userAgent: ANDROID,
    appBuild: 'abc123456789',
    serviceWorker: async () => ({ supported: true, registered: true, controlling: true }),
    health: async () => {
      t += 40
      return { httpPort: 8080 }
    },
    diagnostics: async () => diag(),
    socket: async () => {
      t += 60
    },
    upload: async (bytes) => ({ bytes, ms: (bytes * 8) / 20_000 + 40 }), // 20 Mb/s + RTT
    download: async (bytes) => ({ bytes, ms: (bytes * 8) / 50_000 + 40 }), // 50 Mb/s + RTT
    knownUrl: () => null,
    rememberUrl: (u) => remembered.push(u),
    now: () => t,
    remembered,
    ...over,
  }
}

const byId = (results: readonly CheckResult[]) => new Map(results.map((r) => [r.id, r]))

describe('connection check', () => {
  it('passes everything on a healthy connection and remembers the canonical address', async () => {
    const e = env()
    const updates = vi.fn<(results: CheckResult[]) => void>()
    const report = await runConnectionCheck(e, { speed: true, onUpdate: updates })
    const r = byId(report.results)
    expect(report.results.filter((x) => x.status !== 'ok')).toEqual([])
    expect([...r.keys()]).toEqual([
      'secure',
      'api',
      'paired',
      'certificate',
      'offline',
      'live',
      'address',
      'version',
      'path',
      'upload',
      'download',
    ])
    expect(r.get('api')?.summary).toContain('40 ms')
    expect(report.latencyMs).toBe(40)
    expect(r.get('upload')?.summary).toMatch(/^20 Mb\/s/)
    expect(r.get('download')?.summary).toMatch(/^50 Mb\/s/)
    expect(e.remembered).toEqual([TS_URL])
    expect(updates).toHaveBeenCalledTimes(report.results.length)
  })

  it('names the untrusted certificate (clicked-through warning) with the Android steps', async () => {
    const report = await runConnectionCheck(
      env({
        serviceWorker: async () => ({
          supported: true,
          registered: false,
          controlling: false,
          error:
            'SecurityError: Failed to register a ServiceWorker: An SSL certificate error occurred when fetching the script.',
        }),
      }),
    )
    const r = byId(report.results)
    expect(r.get('certificate')).toMatchObject({ status: 'fail' })
    expect(r.get('certificate')?.fix?.steps.join(' ')).toContain('CA certificate')
    expect(r.get('certificate')?.fix?.link?.href).toBe('http://laptop.tail1234.ts.net:8080/')
    expect(r.get('offline')).toMatchObject({ status: 'fail' })
    expect(blockingProblems(report.results).map((p) => p.id)).toEqual(['certificate', 'offline'])
  })

  it('says of an offline app that failed what to do, not what the browser said', async () => {
    const { results } = await runConnectionCheck(
      env({
        serviceWorker: async () => ({
          supported: true,
          registered: false,
          controlling: false,
          error: "TypeError: undefined is not an object (evaluating 'r.fn')",
        }),
      }),
    )
    const offline = byId(results).get('offline')
    expect(offline?.summary).toBe('It could not be set up on this device.')
    expect(offline?.fix?.steps[0]).toBe('Reload the app.')
  })

  it('explains an unreachable host and points to the last known address', async () => {
    const e = env({
      origin: 'https://192.168.1.10:8443',
      hostname: '192.168.1.10',
      health: async () => {
        throw new HttpErr(0)
      },
      socket: async () => {
        throw new Error('failed')
      },
      knownUrl: () => TS_URL,
    })
    const report = await runConnectionCheck(e, { speed: true })
    const r = byId(report.results)
    expect(r.get('api')).toMatchObject({
      status: 'fail',
      summary: 'No answer from https://192.168.1.10:8443.',
    })
    expect(r.get('certificate')).toMatchObject({ status: 'warn' })
    expect(r.get('live')).toMatchObject({ status: 'fail' })
    expect(r.get('address')).toMatchObject({ status: 'fail' })
    expect(r.get('address')?.fix?.link?.href).toBe(TS_URL)
    // No host, no speed test, no host-side rows.
    expect(r.has('upload')).toBe(false)
    expect(r.has('paired')).toBe(false)
    expect(r.has('path')).toBe(false)
  })

  it('suggests reinstalling from the address that works everywhere', async () => {
    const report = await runConnectionCheck(
      env({ origin: 'https://192.168.1.10:8443', hostname: '192.168.1.10' }),
    )
    const address = byId(report.results).get('address')
    expect(address).toMatchObject({ status: 'warn' })
    expect(address?.summary).toContain(TS_URL)
    expect(address?.fix?.link?.href).toBe(TS_URL)
  })

  it('reports a relayed Tailscale path, slow latency and slow speeds as warnings', async () => {
    let t = 0
    const report = await runConnectionCheck(
      env({
        now: () => t,
        health: async () => {
          t += 280
          return {}
        },
        diagnostics: async () =>
          diag({
            connection: {
              kind: 'tailscale',
              address: '100.88.7.6',
              tailscale: { state: 'relayed', via: 'fra' },
            },
          }),
        upload: async (bytes) => ({ bytes, ms: (bytes * 8) / 1_000 + 280 }), // 1 Mb/s
        download: async (bytes) => ({ bytes, ms: (bytes * 8) / 2_000 + 280 }), // 2 Mb/s
      }),
      { speed: true },
    )
    const r = byId(report.results)
    expect(r.get('api')).toMatchObject({ status: 'warn' })
    expect(r.get('api')?.summary).toContain('280 ms')
    expect(r.get('path')).toMatchObject({ status: 'warn' })
    expect(r.get('path')?.summary).toContain('relayed through fra')
    expect(r.get('upload')).toMatchObject({ status: 'warn' })
    expect(r.get('upload')?.summary).toMatch(/^1 Mb\/s: .* about 60 min/)
    expect(r.get('download')).toMatchObject({ status: 'warn' })
    // Slow is not broken: nothing worth interrupting the user for.
    expect(blockingProblems(report.results)).toEqual([])
  })

  it('never claims direct or relayed when the host cannot tell', async () => {
    const report = await runConnectionCheck(
      env({
        diagnostics: async () =>
          diag({
            connection: { kind: 'tailscale', address: '100.88.7.6', tailscale: { state: 'idle' } },
          }),
      }),
    )
    const path = byId(report.results).get('path')
    expect(path).toMatchObject({ status: 'ok' })
    expect(path?.summary).toContain('did not report')
  })

  it('flags an unpaired device and a stale app build', async () => {
    const unpaired = await runConnectionCheck(
      env({
        diagnostics: async () => {
          throw new HttpErr(401)
        },
      }),
      { speed: true },
    )
    const r = byId(unpaired.results)
    expect(r.get('paired')).toMatchObject({ status: 'fail' })
    expect(r.get('paired')?.fix?.link?.href).toBe('/pair')
    expect(r.get('live')).toMatchObject({ status: 'skip' })
    expect(r.has('upload')).toBe(false)

    const stale = await runConnectionCheck(env({ appBuild: 'old000000000' }))
    expect(byId(stale.results).get('version')).toMatchObject({ status: 'warn' })
  })

  it('fails plain http with the certificate steps and skips what needs https', async () => {
    const report = await runConnectionCheck(
      env({ secure: false, origin: 'http://192.168.1.10:8443', hostname: '192.168.1.10' }),
    )
    const r = byId(report.results)
    expect(r.get('secure')).toMatchObject({ status: 'fail' })
    expect(r.get('secure')?.fix?.link?.href).toBe('http://192.168.1.10:8080/')
    expect(r.get('certificate')).toMatchObject({ status: 'skip' })
    expect(r.get('offline')).toMatchObject({ status: 'skip' })
  })

  it('formats a plain-text report with the fixes of failed checks', async () => {
    const report = await runConnectionCheck(
      env({
        socket: async () => {
          throw new Error('x')
        },
      }),
    )
    const text = formatReport(report)
    expect(text).toContain('ReelForge connection check')
    expect(text).toContain(`App address: ${TS_URL}`)
    expect(text).toContain('[OK] Secure connection: Opened over https.')
    expect(text).toMatch(/\[FAIL\] Live updates: .*\n {4}1\. Reload the app\./)
  })

  it('picks platform-specific certificate steps and pairing page URLs', () => {
    expect(platformOf(ANDROID)).toBe('android')
    expect(platformOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios')
    expect(platformOf('Mozilla/5.0 (Windows NT 10.0)')).toBe('desktop')
    expect(pairPageUrl('192.168.1.10')).toBe('http://192.168.1.10:8080/')
    expect(pairPageUrl('box', 80)).toBe('http://box/')
    expect(certificateFix('ios', 'http://x:8080/').steps.join(' ')).toContain(
      'Certificate Trust Settings',
    )
  })
})
