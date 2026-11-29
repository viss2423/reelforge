import { describe, expect, it } from 'vitest'
import { isProxyUrl, parseByteRange, ProxyCache } from '@/lib/proxyCache.ts'

const URL_ = 'https://host/api/assets/a_1/proxy'
const FILE = Uint8Array.from({ length: 10_000 }, (_, i) => i & 0xff)

/** A network that serves FILE (200 full body in `chunk`-sized pieces, or 206 ranges). */
function network(opts: { chunk?: number; gate?: Promise<void> } = {}) {
  const calls: Array<{ range: string | null; init?: RequestInit }> = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : undefined
    const range = req?.headers.get('range') ?? null
    calls.push({ range, ...(init ? { init } : {}) })
    const r = parseByteRange(range)
    if (r)
      return new Response(FILE.slice(r.start, r.end + 1), {
        status: 206,
        headers: { 'content-range': `bytes ${r.start}-${r.end}/${FILE.byteLength}` },
      })
    const size = opts.chunk ?? FILE.byteLength
    let pos = 0
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (pos > 0 && opts.gate) await opts.gate
        if (pos >= FILE.byteLength) return c.close()
        c.enqueue(FILE.slice(pos, pos + size))
        pos += size
      },
    })
    return new Response(body, {
      status: 200,
      headers: { 'content-length': String(FILE.byteLength), 'content-type': 'video/mp4' },
    })
  }
  return { fetch, calls }
}

const keyOf = (u: RequestInfo | URL): string =>
  typeof u === 'string' ? u : u instanceof URL ? u.href : u.url

function memoryCache() {
  const store = new Map<string, Response>()
  return {
    store,
    cache: async () => ({
      match: async (u: RequestInfo | URL) => store.get(keyOf(u))?.clone(),
      put: async (u: RequestInfo | URL, r: Response) => void store.set(keyOf(u), r),
    }),
  }
}

const get = (range?: string) => new Request(URL_, range ? { headers: { range } } : {}) as Request

const bytes = async (r: Response) => new Uint8Array(await r.arrayBuffer())

describe('proxy cache', () => {
  it('recognises only proxy URLs', () => {
    expect(isProxyUrl(new URL(URL_))).toBe(true)
    expect(isProxyUrl(new URL('https://host/api/assets/a_1/original'))).toBe(false)
    expect(isProxyUrl(new URL('https://host/api/assets/a_1/proxy/x'))).toBe(false)
  })

  it('serves sequential ranges from one background download, then from the cache', async () => {
    const net = network({ chunk: 1000 })
    const mem = memoryCache()
    const touched: string[] = []
    const pc = new ProxyCache({
      cache: mem.cache,
      fetch: net.fetch,
      touch: (u) => void touched.push(u),
    })
    let finished: Promise<unknown> = Promise.resolve()
    const r1 = await pc.handle(get('bytes=0-1499'), (p) => {
      finished = p
    })
    expect(r1.status).toBe(206)
    expect(r1.headers.get('content-range')).toBe('bytes 0-1499/10000')
    expect(await bytes(r1)).toEqual(FILE.slice(0, 1500))
    const r2 = await pc.handle(get('bytes=1500-4999'))
    expect(await bytes(r2)).toEqual(FILE.slice(1500, 5000))
    await finished
    // only the one full download hit the network
    expect(net.calls).toHaveLength(1)
    expect(net.calls[0]!.range).toBeNull()
    expect(mem.store.has(URL_)).toBe(true)
    expect(touched).toEqual([URL_])
    // later (also offline) reads are cut from the cache
    const r3 = await pc.handle(get('bytes=9990-20000'))
    expect(r3.status).toBe(206)
    expect(r3.headers.get('content-range')).toBe('bytes 9990-9999/10000')
    expect(await bytes(r3)).toEqual(FILE.slice(9990))
    expect((await pc.handle(get('bytes=10000-10001'))).status).toBe(416)
    expect(net.calls).toHaveLength(1)
  })

  it('sends a far-ahead seek to the network instead of waiting', async () => {
    let open!: () => void
    const net = network({ chunk: 500, gate: new Promise<void>((r) => (open = r)) })
    const mem = memoryCache()
    const pc = new ProxyCache({ cache: mem.cache, fetch: net.fetch, waitAheadBytes: 1000 })
    let finished: Promise<unknown> = Promise.resolve()
    expect(
      await bytes(
        await pc.handle(get('bytes=0-99'), (p) => {
          finished = p
        }),
      ),
    ).toEqual(FILE.slice(0, 100))
    const seek = await pc.handle(get('bytes=8000-8999'))
    expect(await bytes(seek)).toEqual(FILE.slice(8000, 9000))
    expect(net.calls.map((c) => c.range)).toEqual([null, 'bytes=8000-8999'])
    open()
    await finished
    expect(mem.store.has(URL_)).toBe(true)
  })

  it('never buffers files over the size cap', async () => {
    const net = network()
    const mem = memoryCache()
    const pc = new ProxyCache({ cache: mem.cache, fetch: net.fetch, maxBytes: 5000 })
    let finished: Promise<unknown> = Promise.resolve()
    const r = await pc.handle(get('bytes=0-99'), (p) => {
      finished = p
    })
    expect(await bytes(r)).toEqual(FILE.slice(0, 100))
    await finished
    expect(mem.store.size).toBe(0)
    await pc.handle(get('bytes=100-199'))
    // too large: remembered, no second download attempt
    expect(net.calls.map((c) => c.range)).toEqual([null, 'bytes=0-99', 'bytes=100-199'])
  })

  it('passes through when Save-Data is on', async () => {
    const net = network()
    const pc = new ProxyCache({
      cache: memoryCache().cache,
      fetch: net.fetch,
      saveData: () => true,
    })
    await pc.handle(get('bytes=0-99'))
    expect(net.calls.map((c) => c.range)).toEqual(['bytes=0-99'])
  })
})
