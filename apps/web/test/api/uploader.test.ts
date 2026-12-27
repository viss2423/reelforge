import type { Asset } from '@reelforge/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type ApiClient } from '@/api/client.ts'
import {
  Uploader,
  contentFingerprint,
  xhrChunkSender,
  fileFingerprint,
  type ChunkRequest,
  type ResumeRecord,
  type ResumeStore,
} from '@/api/uploader.ts'
import { makeAsset } from '../fixtures.ts'

const CHUNK = 10

class MemoryResume implements ResumeStore {
  map = new Map<string, ResumeRecord>()
  get = vi.fn<ResumeStore['get']>(async (fp) => this.map.get(fp))
  set = vi.fn<ResumeStore['set']>(async (fp, r) => void this.map.set(fp, r))
  delete = vi.fn<ResumeStore['delete']>(async (fp) => void this.map.delete(fp))
}

const makeApi = () => {
  let n = 0
  const api = {
    authHeaders: () => ({ authorization: 'Bearer t' }),
    chunkUrl: (id: string, i: number) => `/api/uploads/${id}/chunks/${i}`,
    initUpload: vi.fn<
      (input: Record<string, unknown>) => Promise<{ uploadId: string; chunkSize: number }>
    >(async () => ({
      uploadId: `u${++n}`,
      chunkSize: CHUNK,
    })),
    uploadStatus: vi.fn<(id: string) => Promise<{ received: number[] }>>(async () => ({
      received: [],
    })),
    completeUpload: vi.fn<(id: string) => Promise<Asset>>(async (id) =>
      makeAsset({ id: `asset-${id}` }),
    ),
  }
  return api
}

const makeFile = (size: number, name = 'video.mp4') => {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) bytes[i] = i % 251
  return new File([bytes], name, { type: 'video/mp4', lastModified: 1234 })
}

const chunkIndex = (req: ChunkRequest) => Number(req.url.split('/').at(-1))

const setup = (
  sendChunk: (req: ChunkRequest) => Promise<void> = async (req) => req.onProgress(req.blob.size),
  opts: { parallel?: number; maxRetries?: number } = {},
) => {
  const api = makeApi()
  const resume = new MemoryResume()
  const send = vi.fn<(req: ChunkRequest) => Promise<void>>(sendChunk)
  const uploader = new Uploader({
    api: api as unknown as ApiClient,
    sendChunk: send,
    resume,
    retryBaseMs: 1,
    ...opts,
  })
  return { api, resume, send, uploader }
}

describe('Uploader', () => {
  it('reuses a library asset with the same content without sending a chunk', async () => {
    const { api, send, uploader } = setup()
    const existing = makeAsset({ id: 'already-here' })
    api.initUpload.mockResolvedValueOnce({ duplicate: true, asset: existing } as never)
    const progress: number[] = []
    const asset = await uploader.upload(makeFile(25), {
      onProgress: (p) => progress.push(p.loaded),
    })
    expect(asset.id).toBe('already-here')
    expect(send).not.toHaveBeenCalled()
    expect(api.completeUpload).not.toHaveBeenCalled()
    expect(progress.at(-1)).toBe(25)
  })

  it('fingerprints are the same for the same bytes and differ otherwise', async () => {
    const a = await contentFingerprint(makeFile(25, 'a.mp4'))
    const b = await contentFingerprint(makeFile(25, 'renamed.mp4'))
    const c = await contentFingerprint(makeFile(26))
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(b).toBe(a)
    expect(c).not.toBe(a)
  })

  it('fingerprints bytes across the full file', async () => {
    const bytes = new Uint8Array(8 * 1024 * 1024)
    const original = await contentFingerprint(new Blob([bytes]))
    bytes[2 * 1024 * 1024] = 1
    expect(original).toMatch(/^[a-f0-9]{64}$/)
    expect(await contentFingerprint(new Blob([bytes]))).not.toBe(original)
  })

  it('says what the picture of a photo is, whatever the phone wrote into its notes', async () => {
    const { api, uploader } = setup()
    const sent = async (id: string, type: string) => {
      const file = new File([`notes ${id} picture`], `${id}.jpg`, { type })
      await uploader.upload(file)
      return api.initUpload.mock.lastCall![0] as { fingerprint: string; picture?: string }
    }
    const a = await sent('0F8FAD5B-D9CB-469F-A165-70867728950E', 'image/jpeg')
    const b = await sent('7C9E6679-7425-40DE-944B-E07FC1F90AE7', 'image/jpeg')
    expect(a.picture).toMatch(/^[0-9a-f]{64}$/)
    expect(b.picture).toBe(a.picture)
    expect(b.fingerprint).not.toBe(a.fingerprint)
    expect((await sent('no id', 'image/jpeg')).picture).toBeUndefined()
  })

  it('sends a file again, read here first, when it did not arrive as it is', async () => {
    const file = makeFile(25)
    const slices: Blob[] = []
    const cut = file.slice.bind(file)
    vi.spyOn(file, 'slice').mockImplementation((...a) => {
      const part = cut(...a)
      slices.push(part)
      return part
    })
    // A browser that sends the beginning of the file for every part of it.
    const host = new Map<number, Uint8Array>()
    const { api, send, uploader } = setup(async (req) => {
      const ok = new Uint8Array(await req.blob.arrayBuffer())
      const wrong = new Uint8Array(await cut(0, req.blob.size).arrayBuffer())
      host.set(chunkIndex(req), slices.includes(req.blob) ? wrong : ok)
      req.onProgress(req.blob.size)
    })
    const whole = new Uint8Array(await file.arrayBuffer())
    api.completeUpload.mockImplementation(async (id) => {
      const here = [0, 1, 2].flatMap((i) => [...host.get(i)!])
      if (here.every((b, i) => b === whole[i])) return makeAsset({ id: `asset-${id}` })
      host.clear()
      throw new ApiError(409, 'the file did not arrive as it was sent')
    })
    const progress: number[] = []
    const asset = await uploader.upload(file, { onProgress: (p) => progress.push(p.loaded) })
    expect(asset.id).toBe('asset-u1')
    expect(send).toHaveBeenCalledTimes(6)
    expect(progress.at(-1)).toBe(25)
  })

  it('starts from nothing the next time when a file never arrives whole', async () => {
    const { api, send, uploader, resume } = setup()
    api.completeUpload.mockRejectedValue(new ApiError(409, 'damaged'))
    await expect(uploader.upload(makeFile(25))).rejects.toMatchObject({ status: 409 })
    expect(send).toHaveBeenCalledTimes(6)
    expect(resume.map.size).toBe(0)
  })

  it('slices the file into server-sized chunks and completes', async () => {
    const { api, send, uploader, resume } = setup()
    const file = makeFile(25)
    const progress: number[] = []
    const asset = await uploader.upload(file, { onProgress: (p) => progress.push(p.loaded) })
    expect(asset.id).toBe('asset-u1')
    // The content fingerprint lets the host spot a file it already has.
    expect(api.initUpload).toHaveBeenCalledWith({
      name: 'video.mp4',
      size: 25,
      mime: 'video/mp4',
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    const sent = send.mock.calls.map(([r]) => [chunkIndex(r), r.blob.size])
    expect(sent.toSorted((a, b) => a[0]! - b[0]!)).toEqual([
      [0, 10],
      [1, 10],
      [2, 5],
    ])
    // Chunk bytes are the right slice of the file.
    const last = send.mock.calls.find(([r]) => chunkIndex(r) === 2)![0]
    expect([...new Uint8Array(await last.blob.arrayBuffer())]).toEqual([20, 21, 22, 23, 24])
    expect(send.mock.calls[0]?.[0].headers).toEqual({ authorization: 'Bearer t' })
    expect(progress[0]).toBe(0)
    expect(progress.at(-1)).toBe(25)
    expect(progress).toEqual(progress.toSorted((a, b) => a - b))
    expect(api.completeUpload).toHaveBeenCalledWith('u1', undefined)
    expect(resume.map.size).toBe(0)
  })

  it('never reads the whole file into memory', async () => {
    const { uploader } = setup()
    const file = makeFile(40)
    const whole = [vi.spyOn(file, 'arrayBuffer'), vi.spyOn(file, 'text'), vi.spyOn(file, 'stream')]
    await uploader.upload(file)
    for (const spy of whole) expect(spy).not.toHaveBeenCalled()
  })

  it('runs at most `parallel` chunk requests at once', async () => {
    let active = 0
    let peak = 0
    const { uploader, send } = setup(async (req) => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 2))
      req.onProgress(req.blob.size)
      active--
    })
    await uploader.upload(makeFile(CHUNK * 10))
    expect(send).toHaveBeenCalledTimes(10)
    expect(peak).toBe(3)
  })

  it('retries failed chunks with backoff and resets their progress', async () => {
    const failures = new Map([[1, 2]])
    const progress: number[] = []
    const { uploader, send } = setup(async (req) => {
      const i = chunkIndex(req)
      const left = failures.get(i) ?? 0
      req.onProgress(req.blob.size / 2)
      if (left > 0) {
        failures.set(i, left - 1)
        throw new ApiError(i === 1 ? 0 : 503, 'flaky')
      }
      req.onProgress(req.blob.size)
    })
    await uploader.upload(makeFile(30), { onProgress: (p) => progress.push(p.loaded) })
    expect(send.mock.calls.filter(([r]) => chunkIndex(r) === 1)).toHaveLength(3)
    expect(progress.at(-1)).toBe(30)
  })

  it('gives up on non-retryable errors and aborts sibling chunks', async () => {
    const aborted: number[] = []
    const { uploader, api } = setup(async (req) => {
      const i = chunkIndex(req)
      if (i === 0) throw new ApiError(413, 'too large')
      await new Promise<void>((resolve, reject) => {
        req.signal.addEventListener('abort', () => {
          aborted.push(i)
          reject(new DOMException('Aborted', 'AbortError'))
        })
        setTimeout(resolve, 1000)
      })
    })
    await expect(uploader.upload(makeFile(30))).rejects.toMatchObject({ status: 413 })
    expect(aborted.toSorted((a, b) => a - b)).toEqual([1, 2])
    expect(api.completeUpload).not.toHaveBeenCalled()
  })

  it('gives up after maxRetries', async () => {
    const { uploader, send } = setup(
      async () => {
        throw new ApiError(500, 'down')
      },
      { maxRetries: 2, parallel: 1 },
    )
    await expect(uploader.upload(makeFile(5))).rejects.toMatchObject({ status: 500 })
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('keeps going through a 2-minute loss of connection (a retry count gave up after ~20 s)', async () => {
    let clock = 0
    const outage = (api: { failed: number }) => async (req: ChunkRequest) => {
      // Each attempt costs 10 s of wall time; the link is back after 120 s.
      clock += 10_000
      if (clock < 120_000) {
        api.failed++
        throw new ApiError(0, 'network error during chunk upload')
      }
      req.onProgress(req.blob.size)
    }
    const counter = { failed: 0 }
    const api = makeApi()
    const uploader = new Uploader({
      api: api as unknown as ApiClient,
      sendChunk: outage(counter),
      resume: new MemoryResume(),
      retryBaseMs: 1,
      parallel: 1,
      now: () => clock,
    })
    await expect(uploader.upload(makeFile(25))).resolves.toMatchObject({ id: 'asset-u1' })
    expect(counter.failed).toBe(11) // well past the 6 retries that used to be the limit

    // Past the grace period it still fails, and says why.
    clock = 0
    const strict = new Uploader({
      api: makeApi() as unknown as ApiClient,
      sendChunk: outage({ failed: 0 }),
      resume: new MemoryResume(),
      retryBaseMs: 1,
      parallel: 1,
      networkGraceMs: 30_000,
      now: () => clock,
    })
    await expect(strict.upload(makeFile(25))).rejects.toMatchObject({ status: 0 })
  })

  it('a phone put away for ten minutes goes on, though the first try after it fails too', async () => {
    let clock = 0
    let tries = 0
    const uploader = new Uploader({
      api: makeApi() as unknown as ApiClient,
      sendChunk: async (req) => {
        tries++
        // Failed as the screen went dark, and again before the radio was back.
        if (tries === 2) clock += 10 * 60_000
        if (tries <= 2) throw new ApiError(0, 'network error during chunk upload')
        req.onProgress(req.blob.size)
      },
      resume: new MemoryResume(),
      retryBaseMs: 1,
      parallel: 1,
      now: () => clock,
    })
    await expect(uploader.upload(makeFile(5))).resolves.toMatchObject({ id: 'asset-u1' })
  })

  it('asks for chunks sized to the learned link speed and learns from each upload', async () => {
    let clock = 0
    const recorded: Array<[number, number]> = []
    const api = makeApi()
    const uploader = new Uploader({
      api: api as unknown as ApiClient,
      sendChunk: async (req) => {
        clock += 1_000
        req.onProgress(req.blob.size)
      },
      resume: new MemoryResume(),
      retryBaseMs: 1,
      now: () => clock,
      // ~2 Mb/s relayed link.
      link: { estimate: () => 250_000, record: (b, ms) => void recorded.push([b, ms]) },
    })
    await uploader.upload(makeFile(25))
    expect(api.initUpload.mock.calls[0]).toEqual([
      expect.objectContaining({ chunkSize: 1024 * 1024 }),
    ])
    expect(recorded).toHaveLength(1)
    expect(recorded[0]![0]).toBe(25)

    // Unknown link: the host's default.
    const api2 = makeApi()
    await new Uploader({
      api: api2 as unknown as ApiClient,
      sendChunk: async (req) => req.onProgress(req.blob.size),
      resume: new MemoryResume(),
      link: { estimate: () => undefined, record: () => undefined },
    }).upload(makeFile(5))
    expect(api2.initUpload.mock.calls[0]![0]).not.toHaveProperty('chunkSize')
  })

  it('retries the moment the browser is back online instead of waiting out the backoff', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    let first = true
    const api = makeApi()
    const uploader = new Uploader({
      api: api as unknown as ApiClient,
      sendChunk: async (req) => {
        if (first) {
          first = false
          setTimeout(() => {
            onLine.mockReturnValue(true)
            window.dispatchEvent(new Event('online'))
          }, 20)
          throw new ApiError(0, 'offline')
        }
        req.onProgress(req.blob.size)
      },
      resume: new MemoryResume(),
      retryBaseMs: 60_000, // a minute of backoff, unless "online" cuts it short
      parallel: 1,
    })
    const started = Date.now()
    await uploader.upload(makeFile(5))
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('resumes a known upload, sending only missing chunks', async () => {
    const { uploader, api, resume, send } = setup()
    const file = makeFile(30)
    resume.map.set(fileFingerprint(file), { uploadId: 'old', chunkSize: CHUNK, createdAt: 0 })
    api.uploadStatus.mockResolvedValueOnce({ received: [0, 2] })
    const progress: number[] = []
    const asset = await uploader.upload(file, { onProgress: (p) => progress.push(p.loaded) })
    expect(api.initUpload).not.toHaveBeenCalled()
    expect(api.uploadStatus).toHaveBeenCalledWith('old', undefined)
    expect(send.mock.calls.map(([r]) => r.url)).toEqual(['/api/uploads/old/chunks/1'])
    expect(progress[0]).toBe(20)
    expect(asset.id).toBe('asset-old')
  })

  it('starts over when the remembered upload is gone (404)', async () => {
    const { uploader, api, resume } = setup()
    const file = makeFile(10)
    resume.map.set(fileFingerprint(file), { uploadId: 'gone', chunkSize: CHUNK, createdAt: 0 })
    api.uploadStatus.mockRejectedValueOnce(new ApiError(404, 'unknown upload'))
    await uploader.upload(file)
    expect(api.initUpload).toHaveBeenCalledOnce()
    expect(api.completeUpload).toHaveBeenCalledWith('u1', undefined)
  })

  it('restarts once when the server forgets the upload mid-way', async () => {
    let expiredOnce = false
    const { uploader, api } = setup(async (req) => {
      if (req.url.includes('/u1/') && !expiredOnce) {
        expiredOnce = true
        throw new ApiError(410, 'expired')
      }
    })
    const asset = await uploader.upload(makeFile(20))
    expect(api.initUpload).toHaveBeenCalledTimes(2)
    expect(asset.id).toBe('asset-u2')
  })

  it('remembers the upload id per file fingerprint while in progress', async () => {
    const { uploader, resume } = setup(async () => {
      expect(resume.map.get(fileFingerprint(file))?.uploadId).toBe('u1')
    })
    const file = makeFile(10)
    await uploader.upload(file)
    expect(resume.set).toHaveBeenCalledOnce()
  })

  it('cancels with AbortError and keeps the resume record', async () => {
    const ctrl = new AbortController()
    const { uploader, api, resume } = setup(
      (req) =>
        new Promise<void>((_, reject) => {
          req.signal.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
          ctrl.abort(new DOMException('cancelled', 'AbortError'))
        }),
    )
    await expect(uploader.upload(makeFile(30), { signal: ctrl.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(api.completeUpload).not.toHaveBeenCalled()
    expect(resume.map.size).toBe(1)
  })

  it('rejects immediately when already aborted', async () => {
    const { uploader, api } = setup()
    await expect(
      uploader.upload(makeFile(5), { signal: AbortSignal.abort() }),
    ).rejects.toBeDefined()
    expect(api.initUpload).not.toHaveBeenCalled()
  })

  it('asks again when the reply to "complete" is lost', async () => {
    const { api, resume, uploader } = setup()
    api.completeUpload.mockRejectedValueOnce(new ApiError(0, 'Load failed'))
    const asset = await uploader.upload(makeFile(25))
    expect(asset.id).toBe('asset-u1')
    expect(api.completeUpload).toHaveBeenCalledTimes(2)
    expect(api.initUpload).toHaveBeenCalledOnce()
    expect(resume.map.size).toBe(0)
  })

  it('starts over when the host no longer knows the upload at "complete"', async () => {
    const { api, uploader } = setup()
    // The host restarted after registering the file; its content is recognised.
    api.completeUpload.mockRejectedValueOnce(new ApiError(404, 'upload not found'))
    api.initUpload
      .mockResolvedValueOnce({ uploadId: 'u1', chunkSize: CHUNK })
      .mockResolvedValueOnce({ duplicate: true, asset: makeAsset({ id: 'kept' }) } as never)
    expect((await uploader.upload(makeFile(25))).id).toBe('kept')
  })

  it('completes empty files without sending chunks', async () => {
    const { uploader, send, api } = setup()
    await uploader.upload(makeFile(0))
    expect(send).not.toHaveBeenCalled()
    expect(api.completeUpload).toHaveBeenCalledOnce()
  })

  it('handles a 1 GB file without allocating it (sizes only)', async () => {
    const GB = 1024 ** 3
    const api = makeApi()
    api.initUpload.mockResolvedValue({ uploadId: 'big', chunkSize: 8 * 1024 * 1024 })
    const sizes: number[] = []
    // A File-like whose slice() returns lightweight Blobs: no 1 GB buffer is ever created.
    const huge = {
      name: 'huge.mov',
      size: GB,
      type: 'video/quicktime',
      lastModified: 1,
      slice: (start: number, end: number) => ({ size: end - start }) as Blob,
    } as unknown as File
    const uploader = new Uploader({
      api: api as unknown as ApiClient,
      resume: new MemoryResume(),
      sendChunk: async (req) => void sizes.push(req.blob.size),
    })
    await uploader.upload(huge)
    expect(sizes).toHaveLength(128)
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(GB)
  })
})

describe('fileFingerprint', () => {
  it('identifies a file by name, size, mtime and type', () => {
    expect(fileFingerprint(makeFile(3, 'a.mp4'))).toBe('a.mp4|3|1234|video/mp4')
    expect(fileFingerprint(makeFile(3, 'a.mp4'))).not.toBe(fileFingerprint(makeFile(4, 'a.mp4')))
  })
})

describe('xhrChunkSender', () => {
  /** An XHR on a connection that died silently: no error, no progress, no reply. */
  class DeadXhr {
    static last: DeadXhr | undefined
    upload: { onprogress?: (e: { loaded: number }) => void } = {}
    onabort?: () => void
    aborted = false
    constructor() {
      DeadXhr.last = this
    }
    open() {}
    setRequestHeader() {}
    send() {}
    abort() {
      this.aborted = true
      this.onabort?.()
    }
  }

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const start = () => {
    vi.useFakeTimers()
    vi.stubGlobal('XMLHttpRequest', DeadXhr)
    const ctrl = new AbortController()
    let error: unknown
    void xhrChunkSender({
      url: '/chunk',
      blob: new Blob(['x']),
      headers: {},
      signal: ctrl.signal,
      onProgress: () => undefined,
    }).catch((err: unknown) => (error = err))
    return { ctrl, error: () => error }
  }

  it('gives up on a connection that carries nothing, as a retryable network error', async () => {
    const { error } = start()
    await vi.advanceTimersByTimeAsync(40_000)
    DeadXhr.last!.upload.onprogress!({ loaded: 1 })
    await vi.advanceTimersByTimeAsync(40_000)
    expect(error()).toBeUndefined() // slow, but alive
    await vi.advanceTimersByTimeAsync(10_000)
    expect(DeadXhr.last!.aborted).toBe(true)
    expect(error()).toMatchObject({ name: 'ApiError', status: 0, retryable: true })
  })

  it('a cancelled upload is still an abort, not a network error', async () => {
    const { ctrl, error } = start()
    ctrl.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(error()).toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(error()).toMatchObject({ name: 'AbortError' })
  })
})
