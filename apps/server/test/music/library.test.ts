/**
 * MusicLibrary with real FFmpeg on a synthetic song: search cache, single-flight downloads,
 * analysis (BPM, chorus) persisted across restarts, previews, LRU pruning and URL safety.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { MusicLibrary, trackKey } from '../../src/music/library.ts'
import { FFMPEG_BIN, FFPROBE, makeTempDir, NO_FFMPEG, skipBecause } from '../ai/helpers.ts'
import { execFileSync } from 'node:child_process'
import { FakeSource, scriptedFetch, SONG_BPM, sourceTrack, synthSong } from './helpers.ts'

const CDN = 'https://cdn.example.org/'

it('still knows the songs it showed after a restart', async () => {
  const tmp = makeTempDir('rf-music-shown-')
  const song = sourceTrack({ id: 'fake:shown' })
  const net = scriptedFetch({ [song.audioUrl]: () => new Response(new Uint8Array(4096).fill(42)) })
  const start = (tracks: (typeof song)[]) =>
    new MusicLibrary({
      dir: tmp.dir,
      sources: [new FakeSource('fake', tracks)],
      ffmpeg: FFMPEG_BIN,
      fetch: net.fetch,
    })
  try {
    await start([song]).search({ terms: '', tags: [], limit: 2 })
    // A phone that still shows the list asks the next version for the song.
    let next = start([])
    await expect.poll(async () => (next = start([])).get(song.id)).toMatchObject({ id: song.id })
    await next.ensureAudio(song.id)
    // On the disk now: what is stored there counts.
    const last = start([])
    await last.get(song.id)
    expect(last.isCached(song.id)).toBe(true)
  } finally {
    tmp.cleanup()
  }
})

it('keeps an active download without metadata when pruning a full cache', async () => {
  const tmp = makeTempDir('rf-music-stream-')
  const old = sourceTrack({ id: 'fake:old' })
  const fresh = sourceTrack({ id: 'fake:fresh' })
  const chunk = new Uint8Array(4096).fill(42)
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  const lib = new MusicLibrary({
    dir: tmp.dir,
    sources: [new FakeSource('fake', [old, fresh])],
    ffmpeg: FFMPEG_BIN,
    maxCacheBytes: 6144,
    fetch: scriptedFetch({
      [old.audioUrl]: () => new Response(chunk),
      [fresh.audioUrl]: () => new Response(readable),
    }).fetch,
  })
  try {
    await lib.search({ terms: '', tags: [], limit: 2 })
    await lib.ensureAudio(old.id)
    await lib.prune()
    const download = lib.ensureAudio(fresh.id)
    const partial = path.join(tmp.dir, 'tracks', trackKey(fresh.id), 'audio.download')
    await writer.write(chunk)
    await expect.poll(async () => (await stat(partial)).size).toBe(chunk.length)
    const pruning = lib.prune()
    expect(lib.prune()).toBe(pruning)
    const result = await pruning
    await writer.close()
    const file = await download
    expect(readFileSync(file).equals(chunk)).toBe(true)
    expect(result.removed).toBe(1)
    expect(lib.isCached(old.id)).toBe(false)
    expect(lib.isCached(fresh.id)).toBe(true)
    await lib.prune()
  } finally {
    tmp.cleanup()
  }
})

describe.skipIf(skipBecause(NO_FFMPEG))('MusicLibrary (FFmpeg)', () => {
  let tmp: ReturnType<typeof makeTempDir>
  let song: Buffer

  beforeAll(() => {
    tmp = makeTempDir('rf-music-')
    song = readFileSync(synthSong(path.join(tmp.dir, 'song.mp3')))
  })
  afterAll(() => tmp.cleanup())

  const setup = (name: string, opts: { now?: () => number; maxCacheBytes?: number } = {}) => {
    const source = new FakeSource('fake', [
      sourceTrack({ id: 'fake:1', title: 'Song One', tags: ['upbeat'] }),
      sourceTrack({ id: 'fake:2', title: 'Song Two' }),
    ])
    const net = scriptedFetch({ [CDN]: song })
    const lib = new MusicLibrary({
      dir: path.join(tmp.dir, name),
      ffmpeg: FFMPEG_BIN,
      sources: [source],
      fetch: net.fetch,
      ...opts,
    })
    return { source, net, lib }
  }
  const q = { terms: 'upbeat', tags: [], limit: 10 }

  it('caches searches for a day and falls back to the stale cache when a source fails', async () => {
    let now = 1_000_000
    const { source, lib } = setup('search', { now: () => now })
    const a = await lib.search(q)
    expect(a.tracks.map((t) => t.id)).toEqual(['fake:1', 'fake:2'])
    await lib.search(q)
    expect(source.calls).toHaveLength(1)
    expect(lib.stats.searchCacheHits).toBe(1)
    now += 25 * 3600 * 1000
    source.fail = 'HTTP 500'
    const stale = await lib.search(q)
    expect(source.calls).toHaveLength(2)
    expect(stale.tracks).toHaveLength(2)
    expect(stale.warnings).toEqual(['fake: HTTP 500'])
    expect(await lib.describe('fake:1')).toMatchObject({ cached: false, analyzed: false })
    expect(JSON.stringify(await lib.toWire(stale.tracks))).not.toContain('audioUrl')
  })

  it('a feed that is still warming up can return results on the very next request', async () => {
    const { source, lib } = setup('warming')
    source.tracks = []
    expect((await lib.search(q)).tracks).toEqual([])
    source.tracks = [sourceTrack({ id: 'fake:one' })]
    expect((await lib.search(q)).tracks).toHaveLength(1)
  })
  it('replaces an expired link after a new search until the recording is on disk', async () => {
    let now = 0
    const { source, lib } = setup('renew', { now: () => now })
    await lib.search(q)
    source.tracks[0] = { ...source.tracks[0]!, audioUrl: CDN + 'working.mp3' }
    now += 2 * 86400000
    await lib.search(q)
    expect((await lib.get('fake:1'))?.audioUrl).toBe(CDN + 'working.mp3')
  })
  it('plays a preview before the beats of a song are known', async () => {
    const { lib } = setup('quick')
    await lib.search(q)
    expect(existsSync(await lib.preview('fake:1'))).toBe(true)
    lib.unfollow()
    expect(await lib.describe('fake:1')).toMatchObject({ cached: true, analyzed: false })
  })

  it('keeps the first beats when the neural model cannot run', async () => {
    const source = new FakeSource('fake', [sourceTrack({ id: 'fake:1' })])
    const lib = new MusicLibrary({
      dir: path.join(tmp.dir, 'refine'),
      ffmpeg: FFMPEG_BIN,
      sources: [source],
      fetch: scriptedFetch({ [CDN]: song }).fetch,
      beatModel: () => ({ model: 'missing.onnx', filterbank: 'missing.bin' }),
    })
    await lib.search(q)
    const first = await lib.analyze('fake:1')
    expect(first.engine).toBe('dsp')
    expect(await lib.refined('fake:1')).toBe(false)
    expect((await lib.refine('fake:1')).beats).toEqual(first.beats)
  })

  it('does not wait long for the network when the host has songs of its own', async () => {
    const own = Object.assign(
      new FakeSource(
        'own',
        ['a', 'b', 'c', 'd'].map((x) => sourceTrack({ id: `own:${x}` })),
      ),
      { searchTtlMs: 0 },
    )
    const slow = Object.assign(new FakeSource('slow', []), {
      search: () => new Promise<never>(() => undefined),
    })
    const lib = new MusicLibrary({
      dir: path.join(tmp.dir, 'grace'),
      ffmpeg: FFMPEG_BIN,
      sources: [slow, own],
    })
    expect((await lib.search(q)).tracks).toHaveLength(4)
  })

  it('leaves the network alone when the lists on the host have enough', async () => {
    const list = (n: number) =>
      Object.assign(
        new FakeSource(
          'own',
          Array.from({ length: n }, (_, i) => sourceTrack({ id: `own:${i}` })),
        ),
        { searchTtlMs: 0, deeper: async () => [sourceTrack({ id: 'own:deep' })] },
      )
    const far = new FakeSource('far', [sourceTrack({ id: 'far:1' })])
    const search = (own: FakeSource, only?: string) =>
      new MusicLibrary({
        dir: path.join(tmp.dir, `far-${own.tracks.length}`),
        ffmpeg: FFMPEG_BIN,
        sources: [own, far],
      }).search(q, only ? { only } : {})
    expect((await search(list(8))).tracks).toHaveLength(8)
    expect(far.calls).toHaveLength(0)
    expect((await search(list(1))).tracks.map((t) => t.id)).toEqual(['own:0', 'far:1', 'own:deep'])
    // Asked for by name, it answers.
    expect((await search(list(8), 'far')).tracks.map((t) => t.id)).toEqual(['far:1'])
  })

  it('does not offer a song again that its server no longer has', async () => {
    const lib = new MusicLibrary({
      dir: path.join(tmp.dir, 'gone'),
      ffmpeg: FFMPEG_BIN,
      sources: [new FakeSource('fake', [sourceTrack({ id: 'fake:1' }), sourceTrack({ id: 'fake:2', title: 'B' })])], // prettier-ignore
      fetch: scriptedFetch({}).fetch,
    })
    await lib.search(q)
    await expect(lib.ensureAudio('fake:1')).rejects.toThrow(/404/)
    expect((await lib.search(q)).tracks.map((t) => t.id)).toEqual(['fake:2'])
  })

  /**
   * A server whose line drops after `drops[i]` bytes of answer i; it can send the rest. With
   * `saved`, it drops only once the bytes are in that file; else at once, before any is saved.
   */
  const flaky = (bytes: Uint8Array, drops: (number | 'none' | 'short')[], saved?: string) => {
    const asked: (string | null)[] = []
    const fetch = (async (_url: unknown, init?: RequestInit) => {
      const range = new Headers(init?.headers).get('range')
      asked.push(range)
      const drop = drops.shift()
      if (drop === 'none') throw new TypeError('fetch failed')
      const from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0)
      const rest = bytes.slice(from)
      const sent = drop === undefined ? rest : rest.slice(0, drop === 'short' ? 50 : drop)
      let given = false
      return new Response(
        new ReadableStream({
          async pull(c) {
            if (!given && sent.length) {
              given = true
              c.enqueue(sent)
              return
            }
            if (typeof drop !== 'number') {
              c.close()
              return
            }
            if (saved)
              await vi.waitUntil(
                () => existsSync(saved) && statSync(saved).size >= from + sent.length,
                { interval: 1, timeout: 20_000 },
              )
            c.error(new TypeError('terminated'))
          },
        }),
        {
          status: range ? 206 : 200,
          headers: {
            'content-type': 'audio/mpeg',
            'content-length': String(rest.length),
            etag: '"v1"',
            ...(range
              ? { 'content-range': `bytes ${from}-${bytes.length - 1}/${bytes.length}` }
              : {}),
          },
        },
      )
    }) as typeof globalThis.fetch
    return { fetch, asked }
  }
  const partOf = (name: string) =>
    path.join(tmp.dir, name, 'tracks', trackKey('fake:1'), 'audio.download')
  const lines = (name: string, fetch: typeof globalThis.fetch) =>
    new MusicLibrary({
      dir: path.join(tmp.dir, name),
      ffmpeg: FFMPEG_BIN,
      sources: [new FakeSource('fake', [sourceTrack({ id: 'fake:1' })])],
      resumeWaitMs: 1,
      fetch,
    })
  const data = Uint8Array.from({ length: 1000 }, (_, i) => i % 251)

  it('goes on with a download where the connection was lost', async () => {
    const net = flaky(data, [300, 'short', 200], partOf('line'))
    const lib = lines('line', net.fetch)
    await lib.search(q)
    expect(Uint8Array.from(readFileSync(await lib.ensureAudio('fake:1')))).toEqual(data)
    expect(net.asked).toEqual([null, 'bytes=300-', 'bytes=350-', 'bytes=550-'])
    expect(lib.resting('fake:1')).toBe(false)
  })

  it('asks again when the line drops before anything is on the disk', async () => {
    const net = flaky(data, [300, 400, 200])
    const lib = lines('early', net.fetch)
    await lib.search(q)
    expect(Uint8Array.from(readFileSync(await lib.ensureAudio('fake:1')))).toEqual(data)
    expect(net.asked).toHaveLength(4)
    expect(lib.resting('fake:1')).toBe(false)
  })

  it('never joins pieces of two versions of a song', async () => {
    const newer = data.map((x) => (x + 7) % 251)
    // The first piece is saved, then the song is replaced there and the line drops at once.
    const first = flaky(data, [300], partOf('version'))
    const second = flaky(newer, [400])
    let n = 0
    const lib = lines('version', (async (url: string, init?: RequestInit) => {
      if (n++ === 0) return first.fetch(url, init)
      const headers = new Headers(init?.headers)
      // Another version is sent whole; its own pieces can be asked for.
      if (n === 2) headers.delete('range')
      const res = await second.fetch(url, { ...init, headers })
      res.headers.set('etag', '"v2"')
      return res
    }) as typeof globalThis.fetch)
    await lib.search(q)
    expect(Uint8Array.from(readFileSync(await lib.ensureAudio('fake:1')))).toEqual(newer)
  })

  it('starts over when the server cannot send a part, and never keeps half a song', async () => {
    const whole = flaky(data, [300], partOf('over'))
    const plain = (async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      headers.delete('range')
      return whole.fetch(url, { ...init, headers })
    }) as typeof globalThis.fetch
    const lib = lines('over', plain)
    await lib.search(q)
    expect(Uint8Array.from(readFileSync(await lib.ensureAudio('fake:1')))).toEqual(data)

    const dead = flaky(data, [100, 'none'], partOf('lost'))
    const lost = lines('lost', dead.fetch)
    await lost.search(q)
    await expect(lost.ensureAudio('fake:1')).rejects.toThrow(/fetch failed/)
    // A server that sends nothing is not asked again and again.
    expect(dead.asked).toHaveLength(2)
    expect(await lost.describe('fake:1')).toMatchObject({ cached: false })
    // Asked for again later, it is there.
    expect(readFileSync(await lost.ensureAudio('fake:1'))).toHaveLength(1000)
  })

  it('fetches at most two songs at a time from a public server', async () => {
    let now = 0
    let most = 0
    const lib = new MusicLibrary({
      dir: path.join(tmp.dir, 'places'),
      ffmpeg: FFMPEG_BIN,
      sources: [
        new FakeSource(
          'fake',
          [1, 2, 3, 4, 5].map((i) =>
            sourceTrack({
              id: `fake:${i}`,
              title: `S${i}`,
              audioUrl: `https://upload.wikimedia.org/${i}.ogg`,
            }),
          ),
        ),
      ],
      fetch: (async () => {
        most = Math.max(most, ++now)
        // Until the next one is here too, however slow the machine is; the last one stays alone.
        await vi.waitFor(() => expect(now).toBeGreaterThan(1), 500).catch(() => undefined)
        await new Promise((r) => setTimeout(r, 15))
        now--
        return new Response(new Uint8Array([1]), { headers: { 'content-type': 'application/ogg' } })
      }) as typeof fetch,
    })
    await lib.search(q)
    const files = await Promise.all([1, 2, 3, 4, 5].map((i) => lib.ensureAudio(`fake:${i}`)))
    expect(most).toBe(2)
    expect(files.every((f) => f.endsWith('.ogg'))).toBe(true)
  })

  it('returns working providers when another search reaches its deadline', async () => {
    const quick = new FakeSource('quick', [sourceTrack({ id: 'quick:1' })])
    const slow = {
      id: 'slow',
      name: 'Slow',
      homepage: 'https://example.org',
      unavailable: () => undefined,
      search: async (_q: unknown, signal?: AbortSignal) =>
        new Promise<never>((_, reject) => {
          // On a slow machine it is over before this is asked, as `fetch` would notice.
          signal?.throwIfAborted()
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        }),
    }
    const lib = new MusicLibrary({
      dir: path.join(tmp.dir, 'stuck'),
      sources: [slow, quick],
      ffmpeg: FFMPEG_BIN,
    })
    const result = await lib.search(q, { timeoutMs: 20 })
    expect(result.tracks.map((t) => t.id)).toEqual(['quick:1'])
    expect(result.warnings).toEqual(['Slow: timed out'])
  })
  it('downloads once, analyses once, survives a restart and renders a 10 s preview', async () => {
    const { lib, net } = setup('dl')
    await lib.search(q)
    const files = await Promise.all([1, 2, 3].map(() => lib.ensureAudio('fake:1')))
    expect(new Set(files).size).toBe(1)
    expect(lib.stats.downloads).toBe(1)
    expect(net.calls.filter((c) => c.startsWith(CDN))).toHaveLength(1)

    const a = await lib.analyze('fake:1')
    expect(Math.abs(a.bpm - SONG_BPM)).toBeLessThanOrEqual(2)
    expect(a.envelope.length).toBeGreaterThan(500)
    expect(a.downbeats.length).toBeGreaterThan(5)
    const chorus = MusicLibrary.section(a, 10_000_000)
    expect(chorus.start).toBeGreaterThanOrEqual(11_000_000)
    expect(chorus.start).toBeLessThanOrEqual(13_000_000)
    await lib.analyze('fake:1')
    expect(lib.stats.analyses).toBe(1)

    // A new process sees the cached audio + analysis without any network.
    const again = new MusicLibrary({
      dir: lib.dir,
      ffmpeg: FFMPEG_BIN,
      sources: [],
      fetch: net.fetch,
    })
    expect(await again.describe('fake:1')).toMatchObject({
      cached: true,
      analyzed: true,
      bpm: expect.any(Number),
    })
    expect((await again.searchCached(['upbeat'])).map((t) => t.id)).toEqual(['fake:1'])
    expect(await again.searchCached(['jazz'])).toEqual([])
    // Rules made after it was fetched count too: a title that is not offered any more.
    const song = (await again.get('fake:1'))!
    const { title } = song
    song.title = 'Spank that ass'
    expect(await again.searchCached(['upbeat'])).toEqual([])
    song.title = title

    const preview = await again.preview('fake:1')
    expect(again.stats.analyses).toBe(0)
    expect(existsSync(preview)).toBe(true)
    const probe = FFPROBE ?? FFMPEG_BIN.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1')
    const d = Number(
      execFileSync(probe, [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'csv=p=0',
        preview,
      ])
        .toString()
        .trim(),
    )
    expect(d).toBeGreaterThan(9.5)
    expect(d).toBeLessThan(10.5)
    expect(await again.preview('fake:1')).toBe(preview)
    again.unfollow()
  })

  it('prunes the least recently used tracks beyond the budget', async () => {
    let now = 0
    const { lib } = setup('prune', { now: () => (now += 1000), maxCacheBytes: song.length * 1.5 })
    await lib.search(q)
    await lib.ensureAudio('fake:1')
    await lib.ensureAudio('fake:2')
    const r = await lib.prune()
    expect(r.removed).toBeGreaterThanOrEqual(1)
    expect(lib.isCached('fake:1')).toBe(false)
    expect(lib.isCached('fake:2')).toBe(true)
    expect(await readdir(path.join(lib.dir, 'tracks'))).toHaveLength(1)
  })

  it('refuses unsafe URLs, non-audio responses and unknown tracks', async () => {
    const { lib, source } = setup('unsafe')
    source.tracks = [
      sourceTrack({ id: 'fake:local', audioUrl: 'https://127.0.0.1/x.mp3' }),
      sourceTrack({ id: 'fake:html', audioUrl: 'https://html.example.org/x' }),
    ]
    const html = scriptedFetch({
      'https://html.example.org/': () =>
        new Response('<html>', { headers: { 'content-type': 'text/html' } }),
    })
    const lib2 = new MusicLibrary({
      dir: lib.dir,
      ffmpeg: FFMPEG_BIN,
      sources: [source],
      fetch: html.fetch,
    })
    await lib2.search(q)
    await expect(lib2.ensureAudio('fake:local')).rejects.toThrow(/refusing/)
    await expect(lib2.ensureAudio('fake:html')).rejects.toThrow(/not an audio file/)
    await expect(lib2.ensureAudio('fake:missing')).rejects.toThrow(/unknown track/)
    expect(lib2.isCached('fake:html')).toBe(false)
  })
})
