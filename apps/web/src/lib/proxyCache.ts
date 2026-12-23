/**
 * Offline / replay cache for preview proxies, run by the service worker.
 *
 * The preview reads proxies with small HTTP Range requests. Chrome's HTTP cache keeps such
 * partial responses only loosely, so reopening a project away from home re-downloaded most
 * proxy bytes. Here the first range request of a proxy starts ONE sequential download of the
 * whole file (they are small: ~6.5 MB per minute at the remote proxy bitrate):
 * - range requests at or just ahead of the download position are answered from it as it
 *   arrives, so sequential playback costs no extra bytes;
 * - requests far ahead (a seek) go to the network directly;
 * - once complete the file is stored in Cache Storage and every later range (also offline)
 *   is cut from it locally. Entries expire LRU (see the service worker).
 *
 * Environment-agnostic (fetch / Cache / Response / Blob), so it is unit-tested in Node.
 */

export interface ProxyCacheOptions {
  /** Cache Storage bucket for complete proxies. */
  cache: () => Promise<Pick<Cache, 'match' | 'put'>>
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  /** Files larger than this are never buffered/cached (memory while downloading). */
  maxBytes?: number
  /** A range starting less than this past the download position waits for it. */
  waitAheadBytes?: number
  /** Give up waiting on the download after this long and ask the network (ms). */
  waitTimeoutMs?: number
  /** Called after a proxy is stored / served from the cache (LRU bookkeeping). */
  touch?: (url: string) => Promise<void> | void
  /** Skip background downloads (Save-Data). */
  saveData?: () => boolean
}

/** Cache Storage bucket of the service worker. */
export const PROXY_CACHE = 'rf-proxies'
export const PROXY_CACHE_MAX_BYTES = 96 * 1024 * 1024
const WAIT_AHEAD = 2 * 1024 * 1024
const WAIT_TIMEOUT_MS = 20_000

/** `/api/assets/<id>/proxy` (the preview's decode source) — and nothing else. */
export const isProxyUrl = (url: URL): boolean => /^\/api\/assets\/[^/]+\/proxy$/.test(url.pathname)

interface Download {
  chunks: Uint8Array[]
  received: number
  total: number
  type: string
  done: boolean
  failed: boolean
  waiters: Set<() => void>
  finished: Promise<void>
  ctl: AbortController
}

/** Inclusive byte range of a `Range: bytes=a-b` header (explicit end only), else undefined. */
export const parseByteRange = (
  header: string | null,
): { start: number; end: number } | undefined => {
  const m = /^bytes=(\d+)-(\d+)$/.exec(header?.trim() ?? '')
  if (!m) return undefined
  const start = Number(m[1])
  const end = Number(m[2])
  return end >= start ? { start, end } : undefined
}

const partial = (
  body: BodyInit,
  start: number,
  end: number,
  total: number,
  type: string,
): Response =>
  new Response(body, {
    status: 206,
    headers: {
      'content-type': type,
      'content-range': `bytes ${start}-${end}/${total}`,
      'content-length': String(end - start + 1),
      'accept-ranges': 'bytes',
    },
  })

const unsatisfiable = (total: number): Response =>
  new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}` } })

export class ProxyCache {
  readonly #o: Required<Omit<ProxyCacheOptions, 'touch' | 'saveData'>> &
    Pick<ProxyCacheOptions, 'touch' | 'saveData'>
  readonly #downloads = new Map<string, Download>()
  /** URLs that are too large or failed to download: always go to the network. */
  readonly #skip = new Set<string>()

  constructor(opts: ProxyCacheOptions) {
    this.#o = {
      maxBytes: PROXY_CACHE_MAX_BYTES,
      waitAheadBytes: WAIT_AHEAD,
      waitTimeoutMs: WAIT_TIMEOUT_MS,
      ...opts,
    }
  }

  /**
   * Answer a proxy GET. `waitUntil` keeps the service worker alive for a download it starts.
   */
  async handle(request: Request, waitUntil?: (p: Promise<unknown>) => void): Promise<Response> {
    const url = request.url
    const range = parseByteRange(request.headers.get('range'))
    const cache = await this.#o.cache()
    const hit = await cache.match(url)
    if (hit) {
      void this.#o.touch?.(url)
      const blob = await hit.blob()
      const type = hit.headers.get('content-type') ?? 'video/mp4'
      if (!range) return new Response(blob, { status: 200, headers: { 'content-type': type } })
      if (range.start >= blob.size) return unsatisfiable(blob.size)
      const end = Math.min(range.end, blob.size - 1)
      return partial(blob.slice(range.start, end + 1), range.start, end, blob.size, type)
    }
    if (!range) return this.#o.fetch(request)
    let dl = this.#downloads.get(url)
    if (!dl && !this.#skip.has(url) && !this.#o.saveData?.()) {
      dl = this.#start(url, request)
      if (dl) waitUntil?.(dl.finished)
    }
    if (dl && !dl.failed && range.start < dl.received + this.#o.waitAheadBytes) {
      const res = await this.#fromDownload(dl, range.start, range.end)
      if (res) return res
    }
    return this.#o.fetch(request)
  }

  /** Gives up running downloads: nothing of them is stored. */
  stop(): void {
    for (const dl of this.#downloads.values()) dl.ctl.abort()
  }

  #start(url: string, request: Request): Download | undefined {
    const dl: Download = {
      chunks: [],
      received: 0,
      total: Number.POSITIVE_INFINITY,
      type: 'video/mp4',
      done: false,
      failed: false,
      waiters: new Set(),
      finished: Promise.resolve(),
      ctl: new AbortController(),
    }
    const wake = (): void => {
      for (const w of dl.waiters) w()
      dl.waiters.clear()
    }
    const fail = (): void => {
      dl.failed = true
      dl.chunks = []
      this.#downloads.delete(url)
      this.#skip.add(url)
      wake()
    }
    this.#downloads.set(url, dl)
    dl.finished = (async () => {
      try {
        const res = await this.#o.fetch(url, {
          credentials: request.credentials,
          signal: dl.ctl.signal,
          // background fill: let the page's own requests go first
          priority: 'low',
        } as RequestInit)
        const total = Number(res.headers.get('content-length'))
        if (res.status !== 200 || !res.body || !(total > 0) || total > this.#o.maxBytes) {
          void res.body?.cancel()
          fail()
          return
        }
        dl.total = total
        dl.type = res.headers.get('content-type') ?? 'video/mp4'
        const reader = res.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          dl.chunks.push(value)
          dl.received += value.byteLength
          wake()
        }
        if (dl.received !== total) {
          fail()
          return
        }
        dl.ctl.signal.throwIfAborted()
        dl.done = true
        wake()
        const blob = new Blob(dl.chunks as BlobPart[], { type: dl.type })
        const cache = await this.#o.cache()
        await cache.put(
          url,
          new Response(blob, {
            headers: { 'content-type': dl.type, 'content-length': String(total) },
          }),
        )
        this.#downloads.delete(url)
        await this.#o.touch?.(url)
      } catch {
        fail()
      }
    })()
    return dl
  }

  /** Bytes [start, end] once the download has them; undefined → ask the network. */
  async #fromDownload(dl: Download, start: number, end: number): Promise<Response | undefined> {
    const deadline = Date.now() + this.#o.waitTimeoutMs
    while (!dl.failed && dl.received <= Math.min(end, dl.total - 1) && !dl.done) {
      const left = deadline - Date.now()
      if (left <= 0) return undefined
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left)
        dl.waiters.add(() => {
          clearTimeout(t)
          resolve()
        })
      })
    }
    if (dl.failed) return undefined
    if (start >= dl.total) return unsatisfiable(dl.total)
    const last = Math.min(end, dl.total - 1)
    const out = new Uint8Array(last - start + 1)
    let pos = 0
    for (const c of dl.chunks) {
      const cStart = pos
      const cEnd = pos + c.byteLength // exclusive
      pos = cEnd
      if (cEnd <= start) continue
      if (cStart > last) break
      const from = Math.max(start, cStart) - cStart
      const to = Math.min(last + 1, cEnd) - cStart
      out.set(c.subarray(from, to), cStart + from - start)
    }
    return partial(out, start, last, dl.total, dl.type)
  }
}
