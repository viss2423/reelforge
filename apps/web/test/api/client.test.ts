import { describe, expect, it, vi } from 'vitest'
import { ApiClient, ApiError, RevisionConflict } from '@/api/client.ts'
import { makeAsset, makeProject } from '../fixtures.ts'

const json = (status: number, body: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

/** Parses a captured request body (the client always sends JSON strings). */
const bodyOf = (init: RequestInit | undefined): unknown =>
  JSON.parse(typeof init?.body === 'string' ? init.body : 'null')

const setup = (
  respond: (url: string, init: RequestInit) => Response | Promise<Response>,
  token: string | null = 'tok',
) => {
  const fetchMock = vi.fn<typeof fetch>(async (url, init) => respond(urlOf(url), init ?? {}))
  const onUnauthorized = vi.fn<() => void>()
  const client = new ApiClient({
    baseUrl: 'https://host:8443',
    fetch: fetchMock,
    getToken: () => token,
    onUnauthorized,
  })
  return { client, fetchMock, onUnauthorized }
}

describe('ApiClient.request', () => {
  it('sends JSON with bearer auth and cookies, and parses the response', async () => {
    const project = makeProject()
    const { client, fetchMock } = setup(() => json(200, project))
    const res = await client.createProject({ name: 'New' })
    expect(res.id).toBe(project.id)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://host:8443/api/projects')
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('include')
    expect(init?.body).toBe(JSON.stringify({ name: 'New' }))
    expect(init?.headers).toMatchObject({
      authorization: 'Bearer tok',
      'content-type': 'application/json',
      accept: 'application/json',
      'x-reelforge-build': 'test00000000',
    })
  })

  it('reports every request to onNetwork: false without an answer, true with any', async () => {
    let fail = true
    const { client } = setup(() => {
      if (fail) throw new TypeError('Failed to fetch')
      return json(500, { message: 'boom' })
    })
    const seen: boolean[] = []
    client.onNetwork = (ok) => seen.push(ok)
    await expect(client.health()).rejects.toMatchObject({ status: 0 })
    fail = false
    await expect(client.health()).rejects.toMatchObject({ status: 500 })
    expect(seen).toEqual([false, true])
  })

  it('waits for a host that installs an update instead of failing', async () => {
    const { client, fetchMock } = setup(() => json(200, makeProject()))
    let back!: () => void
    const update = new Promise<void>((resolve) => (back = resolve))
    client.whileUpdating = () => update
    const saved = client.createProject({ name: 'New' })
    const ctl = new AbortController()
    const dropped = client.projects(ctl.signal)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fetchMock).not.toHaveBeenCalled()
    ctl.abort()
    back()
    await expect(dropped).rejects.toMatchObject({ name: 'AbortError' })
    await saved
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('omits the Authorization header without a token', async () => {
    const { client, fetchMock } = setup(() => json(200, { ok: true, version: '1' }), null)
    await client.health()
    expect(fetchMock.mock.calls[0]?.[1]?.headers).not.toHaveProperty('authorization')
  })

  it('maps HTTP errors to ApiError with the server message', async () => {
    const { client } = setup(() => json(422, { message: 'name too long' }))
    const err = await client.createProject({ name: 'x' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 422, message: 'name too long', retryable: false })
  })

  it('falls back to a generic message for non-JSON errors', async () => {
    const { client } = setup(() => new Response('<html>oops</html>', { status: 502 }))
    const err = (await client.projects().catch((e: unknown) => e)) as ApiError
    expect(err.message).toBe('GET /api/projects failed (502)')
    expect(err.body).toBe('<html>oops</html>')
    expect(err.retryable).toBe(true)
  })

  it('maps network failures to status 0 (retryable) and keeps AbortError', async () => {
    const { client } = setup(() => {
      throw new TypeError('Failed to fetch')
    })
    await expect(client.projects()).rejects.toMatchObject({ status: 0, retryable: true })
    const aborting = setup(() => {
      throw new DOMException('aborted', 'AbortError')
    })
    await expect(aborting.client.projects()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('calls onUnauthorized on 401', async () => {
    const { client, onUnauthorized } = setup(() => json(401, { message: 'unpaired' }))
    await expect(client.projects()).rejects.toBeInstanceOf(ApiError)
    expect(onUnauthorized).toHaveBeenCalledOnce()
  })

  it('validates responses against the schema in development', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { client } = setup(() => json(200, { nope: true }))
    await expect(client.project('p1')).rejects.toThrow('Unexpected response from /api/projects/p1')
    expect(errSpy).toHaveBeenCalled()
  })

  it('handles 204 No Content', async () => {
    const { client } = setup(() => new Response(null, { status: 204 }))
    await expect(client.deleteProject('p1')).resolves.toBeUndefined()
  })

  it('url-encodes path segments', async () => {
    const { client, fetchMock } = setup(() => new Response(null, { status: 204 }))
    await client.revokeDevice('a/b c')
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://host:8443/api/devices/a%2Fb%20c')
  })
})

describe('saveProject', () => {
  it('PUTs project + expectedRevision + deviceId and returns the new revision', async () => {
    const p = makeProject({ revision: 3 })
    const { client, fetchMock } = setup(() => json(200, { revision: 4 }))
    await expect(client.saveProject(p, 3, 'dev')).resolves.toBe(4)
    const init = fetchMock.mock.calls[0]?.[1]
    expect(init?.method).toBe('PUT')
    expect(bodyOf(init)).toEqual({ project: p, expectedRevision: 3, deviceId: 'dev' })
  })

  it('throws RevisionConflict with the server project on 409', async () => {
    const server = makeProject({ revision: 9, name: 'server' })
    const { client } = setup(() => json(409, { project: server }))
    const err = await client.saveProject(makeProject(), 1, 'dev').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RevisionConflict)
    expect((err as RevisionConflict).project).toMatchObject({ name: 'server', revision: 9 })
  })

  it('rethrows a 409 without a usable project as ApiError', async () => {
    const { client } = setup(() => json(409, { message: 'locked' }))
    await expect(client.saveProject(makeProject(), 1, 'dev')).rejects.toBeInstanceOf(ApiError)
  })
})

describe('endpoints', () => {
  it('builds job filters as query params', async () => {
    const { client, fetchMock } = setup(() => json(200, []))
    await client.jobs({ active: true, projectId: 'p 1' })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://host:8443/api/jobs?active=1&projectId=p+1')
    await client.jobs()
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://host:8443/api/jobs')
  })

  it('exportProject posts an export job and validates settings', async () => {
    const job = { id: 'j1', kind: 'export', status: 'queued', createdAt: '2026-01-01T00:00:00Z' }
    const { client, fetchMock } = setup(() => json(200, job))
    const settings = {
      resolution: '1080p',
      codec: 'h264',
      encoder: 'auto',
      quality: 'high',
      loudnessTarget: -14,
      normalizeLoudness: true,
    } as const
    await client.exportProject('p1', settings)
    expect(bodyOf(fetchMock.mock.calls[0]?.[1])).toEqual({
      kind: 'export',
      payload: { projectId: 'p1', settings },
      projectId: 'p1',
    })
    expect(() => client.exportProject('p1', { ...settings, quality: 'ultra' as 'high' })).toThrow(
      /quality/,
    )
  })

  it('startExport asks again after a lost reply, with the same request id', async () => {
    const job = { id: 'j1', kind: 'export', status: 'queued', createdAt: '2026-01-01T00:00:00Z' }
    let calls = 0
    const { client, fetchMock } = setup(() => {
      if (++calls === 1) throw new TypeError('Load failed')
      return json(201, job)
    })
    const settings = {
      resolution: '1080p',
      codec: 'h264',
      encoder: 'auto',
      quality: 'high',
      loudnessTarget: -14,
      normalizeLoudness: true,
    } as const
    expect((await client.startExport('p1', settings, 1)).id).toBe('j1')
    const ids = fetchMock.mock.calls.map(
      (c) => (bodyOf(c[1]) as { requestId?: string } | undefined)?.requestId,
    )
    expect(ids).toHaveLength(2)
    expect(ids[0]).toMatch(/.{8,}/)
    expect(ids[1]).toBe(ids[0])
  })

  it('completeUpload returns the asset', async () => {
    const asset = makeAsset({ id: 'a9' })
    const { client } = setup(() => json(200, asset))
    await expect(client.completeUpload('u1')).resolves.toMatchObject({ id: 'a9' })
  })

  it('normalises packs manifests sent keyed by pack id', async () => {
    const index = { version: '7', updatedAt: '2026-01-01', packs: [], fonts: [] }
    const manifest = { id: 'core', version: '1', name: 'Core', curatedAt: '2026-01-01' }
    const { client } = setup(() => json(200, { index, manifests: { core: manifest } }))
    const packs = await client.packs()
    expect(packs.index.version).toBe('7')
    expect(packs.manifests.map((m) => m.id)).toEqual(['core'])
  })

  it('flattens the server /api/system payload (toolchain, tailscale)', async () => {
    const wire = {
      version: '0.1.0',
      hostname: 'laptop',
      cpu: { model: 'Ryzen 7', threads: 16 },
      disk: null,
      gpu: 'AMD Radeon 780M Graphics (integrated, shared memory)',
      host: {
        ram: { total: 14.7e9, nominalGb: 16 },
        gpus: [],
        choices: [{ area: 'AI model', choice: 'Qwen3.5-4B-MTP-Q4_K_M', why: '16 GB RAM' }],
        setupAt: null,
      },
      toolchain: {
        ffmpeg: 'C:/ffmpeg.exe',
        ffmpegVersion: '9.0.2',
        hwEncoders: { h264: 'h264_amf', hevc: 'hevc_amf' },
        swEncoders: { h264: 'libx264', hevc: 'libx265', av1: 'libaom-av1' },
        hwDecode: null,
        whisper: 'C:/whisper-cli.exe',
        whisperModels: ['ggml-base.bin', 'ggml-large-v3-turbo-q5_0.bin'],
      },
      urls: ['https://192.168.1.2:8443'],
      tailscale: { installed: true, running: true, dnsName: 'laptop.ts.net', ips: ['100.1.2.3'] },
    }
    const { client } = setup(() => json(200, wire))
    expect(await client.system()).toEqual({
      version: '0.1.0',
      hostname: 'laptop',
      cpu: { model: 'Ryzen 7', threads: 16 },
      gpu: 'AMD Radeon 780M Graphics (integrated, shared memory)',
      host: {
        ram: { total: 14.7e9, nominalGb: 16 },
        gpus: [],
        choices: [{ area: 'AI model', choice: 'Qwen3.5-4B-MTP-Q4_K_M', why: '16 GB RAM' }],
        setupAt: null,
      },
      ffmpegVersion: '9.0.2',
      hwEncoders: { h264: 'h264_amf', hevc: 'hevc_amf' },
      swEncoders: { h264: 'libx264', hevc: 'libx265', av1: 'libaom-av1' },
      whisper: { installed: true, models: ['base', 'large-v3-turbo-q5_0'] },
      urls: ['https://192.168.1.2:8443'],
      tailscale: { hostname: 'laptop.ts.net', ip: '100.1.2.3' },
    })
    // No whisper, Tailscale not running.
    const bare = {
      ...wire,
      gpu: null,
      host: null,
      toolchain: { whisper: null },
      tailscale: { running: false, ips: [] },
    }
    const { client: c2 } = setup(() => json(200, bare))
    const info = await c2.system()
    expect(info.whisper).toEqual({ installed: false, models: [] })
    expect(info.hwEncoders).toBeUndefined()
    expect(info.tailscale).toBeUndefined()
    expect(info.gpu).toBeUndefined()
    expect(info.host).toBeUndefined()
  })
})

describe('URLs', () => {
  const client = new ApiClient({ baseUrl: '', getToken: () => 'se cret' })
  it('media URLs', () => {
    expect(client.mediaUrl('a1', 'proxy')).toBe('/api/assets/a1/proxy')
    expect(client.posterUrl('a1')).toBe('/api/assets/a1/poster.jpg?v=2')
    expect(client.waveformUrl('a1')).toBe('/api/assets/a1/waveform.json')
    expect(client.thumbsUrl('a1')).toBe('/api/assets/a1/thumbs.jpg?v=2')
    expect(client.thumbsIndexUrl('a1')).toBe('/api/assets/a1/thumbs.json?v=2')
    expect(client.exportFileUrl('j1')).toBe('/api/exports/j1/file')
    expect(client.exportFileUrl('j1', true)).toBe('/api/exports/j1/file?download=1')
    expect(client.assUrl('p1', 7)).toBe('/api/projects/p1/ass?rev=7')
    expect(client.chunkUrl('u1', 3)).toBe('/api/uploads/u1/chunks/3')
  })

  it('pack file URLs keep slashes but encode segments', () => {
    expect(client.packFileUrl('fonts/Bebas Neue/BebasNeue-Regular.ttf')).toBe(
      '/api/packs/files/fonts/Bebas%20Neue/BebasNeue-Regular.ttf',
    )
  })

  it('events URL switches to ws(s) and carries the token and app build', () => {
    expect(client.eventsUrl({ protocol: 'https:', host: 'box.local:8443' })).toBe(
      'wss://box.local:8443/api/events?token=se+cret&build=test00000000',
    )
    expect(client.eventsUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe(
      'ws://localhost:5173/api/events?token=se+cret&build=test00000000',
    )
  })
})

describe('renewConnections', () => {
  /** Hangs like a request on a network the phone has left. */
  const hanging = (init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error))
    })

  it('sends a hanging read again, once, and answers its caller', async () => {
    let calls = 0
    const { client, fetchMock } = setup((_, init) =>
      ++calls === 1 ? hanging(init) : json(200, []),
    )
    const list = client.projects()
    client.renewConnections(false) // too young: it is on the new connection
    expect(calls).toBe(1)
    client.renewConnections(false, Date.now() + 5_000)
    await expect(list).resolves.toEqual([])
    expect(calls).toBe(2)
    // Not on the browser's shared connection, which is the dead one.
    expect(fetchMock.mock.calls.map(([, init]) => init?.credentials)).toEqual(['include', 'omit'])
  })

  it('keeps off a connection that is known to be dead before anything waits on it', async () => {
    const { client, fetchMock } = setup(() => json(200, []))
    client.renewConnections(true)
    await client.projects()
    expect(fetchMock.mock.calls[0]![1]?.credentials).toBe('omit')
  })

  it('fails a hanging save, which its caller retries, and leaves other changes alone', async () => {
    const { client, fetchMock } = setup((_, init) => hanging(init))
    const save = client.saveProject(makeProject(), 1, 'dev')
    const settled = vi.fn<() => void>()
    void client.createProject({ name: 'x' }).then(settled, settled)
    client.renewConnections(false, Date.now() + 5_000)
    await expect(save).rejects.toMatchObject({ status: 0 })
    expect(settled).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
