import https from 'node:https'
import http from 'node:http'
import http2 from 'node:http2'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Job } from '@reelforge/core'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { Uploads } from '../src/media/uploads.ts'
import { musicServiceFor } from '../src/music/index.ts'
import { startServer, type ServerHandle } from '../src/server.ts'
import { log, realToolchain, tempDir } from './helpers.ts'

const tools = await realToolchain()
if (!tools) console.warn('[boot.test] FFmpeg not found on PATH — skipping boot smoke test')

const get = (
  url: string,
  opts: https.RequestOptions = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
  new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http
    const req = mod.get(url, opts, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', reject)
  })

describe.skipIf(!tools)('boot smoke test', () => {
  let server: ServerHandle
  let cleanup: () => Promise<void>
  let data: string

  beforeAll(async () => {
    const tmp = await tempDir('rf-boot-')
    cleanup = tmp.cleanup
    data = tmp.dir
    // Left by a start that did not get this far.
    mkdirSync(path.join(data, 'backups'))
    writeFileSync(path.join(data, 'backups', 'before-migration.sqlite'), '')
    const config = loadConfig({
      REELFORGE_DATA: tmp.dir,
      HTTP_PORT: '0',
      HTTPS_PORT: '0',
      SKIP_ENCODER_PROBE: '1',
      PACKS_URL: 'http://127.0.0.1:9/packs',
      FFMPEG_PATH: tools!.ffmpeg,
      LOG_PRETTY: '0',
      REELFORGE_MUSIC_ONLINE: '0',
      PATH: process.env.PATH,
    })
    const t0 = performance.now()
    server = await startServer(config, { log, syncPacks: false })
    console.info(`[boot.test] cold boot in ${Math.round(performance.now() - t0)} ms`)
  })

  afterAll(async () => {
    await server?.close()
    await cleanup?.()
  })

  it('is up: the copy from before a migration is no way back any more', () => {
    expect(readdirSync(path.join(data, 'backups'))).toEqual(['last-migration.sqlite'])
  })

  it('is alone with its library: a second start leaves it untouched', async () => {
    const now = new Date().toISOString()
    // The second one would take it for a job its last run was interrupted in, and do it again.
    const job = { id: 'mine', kind: 'export', status: 'running', progress: 0.5, createdAt: now }
    server.store.putJob(job as Job)
    await expect(
      startServer(server.config, { log, syncPacks: false, libraryWaitMs: 200 }),
    ).rejects.toThrow('another ReelForge is running')
    expect(server.store.getJob('mine')).toMatchObject({ status: 'running', progress: 0.5 })
  })

  it('serves /api/health over HTTPS trusted only via the generated CA', async () => {
    const agent = new https.Agent({ ca: server.caPem })
    const res = await get(`https://localhost:${server.httpsPort}/api/health`, { agent })
    expect(res.status).toBe(200)
    // `web` (the served web build) is there only when apps/web/dist has been built.
    const { web, ...health } = JSON.parse(res.body) as { web?: unknown }
    expect(health).toEqual({
      ok: true,
      version: server.config.version,
      build: server.build,
      // The plain-HTTP pairing page, for phones that don't trust the certificate yet.
      httpPort: server.httpPort,
    })
    expect(web === undefined || typeof (web as { sha?: unknown }).sha === 'string').toBe(true)
    expect(server.build.sha).toMatch(/^([0-9a-f]{12}|dev)$/)
    expect(res.headers['strict-transport-security']).toContain('max-age')
    await expect(
      get(`https://localhost:${server.httpsPort}/api/health`, { agent: new https.Agent() }),
    ).rejects.toThrow(/self[- ]signed|unable to verify|certificate/i)
    agent.destroy()
  })

  it('fetches no songs ahead while photos are being uploaded', async () => {
    const said = vi.spyOn(log, 'info')
    const jobs = vi.spyOn(server.queue, 'busyJobs').mockReturnValue([])
    const uploading = vi.spyOn(Uploads.prototype, 'activeCount').mockReturnValue(1)
    try {
      expect(await musicServiceFor(server.paths, server.tools).stock()).toBe(0)
      expect(said).toHaveBeenCalledWith(
        { why: 'the host has work to do' },
        'no songs fetched ahead for now',
      )
    } finally {
      uploading.mockRestore()
      jobs.mockRestore()
      said.mockRestore()
    }
  })

  // The default host is dual stack: `localhost` may resolve to ::1 first.
  const hasIpv6 = Object.values(os.networkInterfaces()).some((list) =>
    list?.some((a) => a.family === 'IPv6' && a.internal),
  )
  it.each([['127.0.0.1'], ...(hasIpv6 ? [['[::1]']] : [])])(
    'answers on %s (IPv4 and IPv6 loopback)',
    async (host) => {
      const agent = new https.Agent({ rejectUnauthorized: false })
      const res = await get(`https://${host}:${server.httpsPort}/api/health`, { agent })
      expect(res.status).toBe(200)
      agent.destroy()
    },
  )

  it('rejects unauthenticated API calls and lets loopback pair', async () => {
    const agent = new https.Agent({ ca: server.caPem })
    expect(
      (await get(`https://localhost:${server.httpsPort}/api/projects`, { agent })).status,
    ).toBe(401)
    const token = server.auth.issue('boot-test').token
    const ok = await get(`https://localhost:${server.httpsPort}/api/projects`, {
      agent,
      headers: { authorization: `Bearer ${token}` },
    })
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body)).toEqual([])
    agent.destroy()
  })

  it('negotiates HTTP/2 (ALPN h2) and still upgrades the event socket over HTTP/1.1', async () => {
    const token = server.auth.issue('h2-test').token
    const session = http2.connect(`https://localhost:${server.httpsPort}`, { ca: server.caPem })
    try {
      const { status, body, encoding } = await new Promise<{
        status: number
        body: string
        encoding: string | undefined
      }>((resolve, reject) => {
        const req = session.request({
          ':path': '/api/projects',
          authorization: `Bearer ${token}`,
        })
        let status = 0
        let encoding: string | undefined
        let body = ''
        req.on('response', (h) => {
          status = Number(h[':status'])
          encoding = h['content-encoding'] as string | undefined
        })
        req.setEncoding('utf8')
        req.on('data', (c: string) => (body += c))
        req.on('end', () => resolve({ status, body, encoding }))
        req.on('error', reject)
        req.end()
      })
      expect(session.alpnProtocol).toBe('h2')
      expect(status).toBe(200)
      expect(encoding).toBeUndefined()
      expect(JSON.parse(body)).toEqual([])
    } finally {
      session.close()
    }
    // a raw HTTP/1.1 upgrade (what browsers do for WebSockets) on the same TLS port
    const hello = await new Promise<{ type: string; build?: string }>((resolve, reject) => {
      const req = https.request({
        host: 'localhost',
        port: server.httpsPort,
        path: `/api/events?token=${encodeURIComponent(token)}`,
        ca: server.caPem,
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        },
      })
      req.on('upgrade', (res, socket, head) => {
        expect(res.statusCode).toBe(101)
        let buf = head
        const tryParse = (): void => {
          // first server frame: unmasked text, 7-bit or 16-bit length
          if (buf.length < 2) return
          let len = buf[1]! & 0x7f
          let off = 2
          if (len === 126) {
            if (buf.length < 4) return
            len = buf.readUInt16BE(2)
            off = 4
          }
          if (buf.length < off + len) return
          socket.destroy()
          resolve(JSON.parse(buf.subarray(off, off + len).toString('utf8')))
        }
        socket.on('data', (d: Buffer) => {
          buf = Buffer.concat([buf, d])
          tryParse()
        })
        tryParse()
      })
      req.on('response', (res) => reject(new Error(`no upgrade: ${res.statusCode}`)))
      req.on('error', reject)
      req.end()
    })
    expect(hello.type).toBe('hello')
    expect(hello.build).toBe(server.build.sha)
  })

  it('keeps an idle HTTP/1.1 keep-alive connection open past the 5 s Node default', async () => {
    const agent = new https.Agent({ ca: server.caPem, keepAlive: true, maxSockets: 1 })
    const reqOnce = (): Promise<{ status: number; reused: boolean }> =>
      new Promise((resolve, reject) => {
        const req = https.get(
          `https://localhost:${server.httpsPort}/api/health`,
          { agent, ALPNProtocols: ['http/1.1'] } as https.RequestOptions,
          (res) => {
            res.resume()
            res.on('end', () => resolve({ status: res.statusCode ?? 0, reused: req.reusedSocket }))
          },
        )
        req.on('error', reject)
      })
    try {
      expect((await reqOnce()).status).toBe(200)
      await new Promise((r) => setTimeout(r, 6_000))
      expect(await reqOnce()).toEqual({ status: 200, reused: true })
    } finally {
      agent.destroy()
    }
  }, 20_000)

  it('serves the landing page, CA and redirects on plain HTTP', async () => {
    const base = `http://127.0.0.1:${server.httpPort}`
    const page = await get(`${base}/`)
    expect(page.status).toBe(200)
    expect(page.body).toContain('Download certificate')
    const ca = await get(`${base}/ca.crt`)
    expect(ca.status).toBe(200)
    expect(ca.headers['content-type']).toBe('application/x-x509-ca-cert')
    const redirect = await get(`${base}/editor/abc?x=1`)
    expect(redirect.status).toBe(308)
    expect(redirect.headers.location).toBe(`https://127.0.0.1:${server.httpsPort}/editor/abc?x=1`)
  })
})
