/** Songs the host does not have yet: a sample at once, and work shared by all who ask. */
import { readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { MusicLibrary } from '../../src/music/index.ts'
import { measureSound } from '../../src/music/quality.ts'
import { ffmpeg, FFMPEG_BIN, makeTempDir, NO_FFMPEG } from '../ai/helpers.ts'
import { FakeSource, sourceTrack } from './helpers.ts'

describe.skipIf(NO_FFMPEG)('a song the host does not have yet', () => {
  const tmp = makeTempDir('rf-sample-')
  const used: MusicLibrary[] = []
  afterAll(() => {
    // A program that is being stopped holds its file for a moment on Windows.
    for (const lib of used) lib.unfollow()
    rmSync(tmp.dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 })
  })
  const songs = new Map<string, Buffer>()
  beforeAll(() => {
    const make = (name: string, codec: string[]) => {
      const file = path.join(tmp.dir, name)
      // Silent for 20 s, then noise: a sample from the beginning would be silent.
      const noise = "aevalsrc='0.4*gt(t,20)*(random(0)-0.5)':d=120:s=44100"
      ffmpeg(['-f', 'lavfi', '-i', noise, '-ac', '2', ...codec, file])
      songs.set(name, readFileSync(file))
    }
    make('song.mp3', ['-c:a', 'libmp3lame', '-b:a', '160k'])
    make('song.ogg', ['-c:a', 'libvorbis', '-b:a', '160k'])
  })

  /** A server with ranges; the whole song waits for `open`. */
  const server = (over: { ranges?: boolean } = {}) => {
    const asked: string[] = []
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    const stopped: string[] = []
    const fetchLike = async (input: string | URL | Request, init?: RequestInit) => {
      const name = path.posix.basename(
        new URL(input instanceof Request ? input.url : input).pathname,
      )
      const all = songs.get(name)!
      const range = new Headers(init?.headers).get('range')
      asked.push(`${name} ${range ?? 'all'}`)
      const type = name.endsWith('ogg') ? 'application/ogg' : 'audio/mpeg'
      if (range && over.ranges !== false) {
        const [, a, b] = /(\d+)-(\d+)/.exec(range)!
        const part = all.subarray(Number(a), Number(b) + 1)
        return new Response(new Uint8Array(part), {
          status: 206,
          headers: { 'content-type': type, 'content-length': String(part.length) },
        })
      }
      await new Promise<void>((go, no) => {
        void gate.then(go)
        init?.signal?.addEventListener('abort', () => {
          stopped.push(name)
          no(init.signal!.reason as Error)
        })
      })
      return new Response(new Uint8Array(all), { headers: { 'content-type': type } })
    }
    return { fetch: fetchLike as typeof fetch, asked, open, stopped }
  }

  const library = async (s: ReturnType<typeof server>, name: string) => {
    const lib = new MusicLibrary({
      dir: path.join(tmp.dir, name),
      ffmpeg: FFMPEG_BIN,
      fetch: s.fetch,
      sources: [
        new FakeSource(
          'fake',
          ['song.mp3', 'song.ogg'].map((f) =>
            sourceTrack({
              id: `fake:${f}`,
              title: f,
              duration: 120_000_000,
              audioUrl: `https://cdn.example.org/${f}`,
            }),
          ),
        ),
      ],
    })
    used.push(lib)
    await lib.search({ terms: 'x', tags: [], limit: 5 })
    return lib
  }

  const loud = async (file: string) => (await measureSound(FFMPEG_BIN, file)).lufs

  it.each(['song.mp3', 'song.ogg'])('plays %s from its middle before it is fetched', async (f) => {
    const s = server()
    const lib = await library(s, `quick-${f}`)
    const file = await lib.preview(`fake:${f}`)
    expect(statSync(file).size).toBeGreaterThan(60_000)
    expect(await loud(file)).toBeGreaterThan(-20)
    expect(lib.isCached(`fake:${f}`)).toBe(false)
    // The whole song follows by itself.
    s.open()
    await expect.poll(() => lib.isCached(`fake:${f}`), { timeout: 10_000 }).toBe(true)
    await lib.analyze(`fake:${f}`)
    expect(s.asked.filter((a) => a.endsWith('all'))).toHaveLength(1)
    // And its light version for the phone: it may be added next.
    await expect.poll(() => lib.light(`fake:${f}`), { timeout: 20_000 }).toBeDefined()
  })

  it('makes a light version only of the song listened to last', async () => {
    const s = server()
    s.open()
    const lib = await library(s, 'last')
    await lib.analyze('fake:song.mp3')
    await lib.analyze('fake:song.ogg')
    const made = new Map<string, AbortSignal>()
    vi.spyOn(lib, 'makeLight').mockImplementation(
      (id, signal) => new Promise(() => void made.set(id, signal!)),
    )
    await lib.preview('fake:song.mp3')
    await expect.poll(() => [...made.keys()]).toEqual(['fake:song.mp3'])
    await lib.preview('fake:song.ogg')
    await expect.poll(() => made.size).toBe(2)
    expect([...made.values()].map((x) => x.aborted)).toEqual([true, false])
  })

  it('fetches the whole song when its server sends no pieces', async () => {
    const s = server({ ranges: false })
    const lib = await library(s, 'whole')
    s.open()
    const file = await lib.preview('fake:song.mp3')
    expect(lib.isCached('fake:song.mp3')).toBe(true)
    expect(await loud(file)).toBeGreaterThan(-20)
  })

  it('goes on for the one who adds a song when the sample is stopped', async () => {
    const s = server()
    const lib = await library(s, 'shared')
    const listening = new AbortController()
    const sample = lib.ensureAudio('fake:song.mp3', listening.signal)
    const add = lib.ensureAudio('fake:song.mp3', new AbortController().signal)
    listening.abort()
    await expect(sample).rejects.toThrow('abort')
    s.open()
    expect(await add).toContain('audio.mp3')
    expect(s.stopped).toEqual([])
  })

  it('stops when nobody waits any more, and can be asked for again', async () => {
    const s = server()
    const lib = await library(s, 'stopped')
    const a = new AbortController()
    const first = lib.ensureAudio('fake:song.mp3', a.signal)
    await expect.poll(() => s.asked).toHaveLength(1)
    a.abort()
    await expect(first).rejects.toThrow('abort')
    expect(s.stopped).toEqual(['song.mp3'])
    s.open()
    expect(await lib.ensureAudio('fake:song.mp3')).toContain('audio.mp3')
  })
})
