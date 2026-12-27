/** /api/music/* over the real app + queue (`music.suggest` job), fake source, real FFmpeg. */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { MusicSuggestResult, type Asset, type MusicImportResult } from '@reelforge/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { JobDefinition } from '../../src/contracts.ts'
import {
  MusicService,
  musicServiceFor,
  musicSuggestJob,
  setMusicService,
} from '../../src/music/index.ts'
import { assetFile } from '../../src/paths.ts'
import { FFMPEG_BIN, makeTempDir, NO_FFMPEG, skipBecause } from '../ai/helpers.ts'
import { makeApp, type Harness } from '../http/harness.ts'
import { FakeSource, scriptedFetch, sourceTrack, synthSong } from './helpers.ts'

/** Stand-in probe: the real one needs ffprobe on the stored file; here we only count it. */
const probed: string[] = []
const fakeProbe: JobDefinition = {
  kind: 'probe',
  resource: 'io',
  defaultPriority: 10,
  handler: async (ctx) => {
    probed.push((ctx.payload as { assetId: string }).assetId)
    return null
  },
}

describe.skipIf(skipBecause(NO_FFMPEG))('slow song sources', () => {
  it('gives a cold automatic edit alternate providers before retrying the same one', async () => {
    const tmp = makeTempDir('rf-music-alternatives-')
    try {
      const svc = new MusicService({
        dir: tmp.dir,
        ffmpeg: FFMPEG_BIN,
        sources: [
          new FakeSource(
            'one',
            Array.from({ length: 5 }, (_, i) =>
              sourceTrack({ id: 'one:' + i, tags: ['energetic'], bpm: 130 }),
            ),
          ),
          new FakeSource('two', [sourceTrack({ id: 'two:1' })]),
        ],
      })
      const r = await svc.suggest({ fast: true, mood: 'energetic', limit: 3, analyze: 0 })
      expect(r.tracks.map((t) => t.source)).toEqual(['one', 'two', 'one'])
      expect(svc.library.stats.downloads).toBe(0)
    } finally {
      tmp.cleanup()
    }
  })
  it('a song that takes forever does not hold up one that is ready', async () => {
    const tmp = makeTempDir('rf-music-slow-')
    const song = readFileSync(synthSong(path.join(tmp.dir, 'song.mp3')))
    const track = (id: string, host: string) =>
      sourceTrack({
        id,
        title: id,
        tags: ['energetic'],
        instrumental: true,
        audioUrl: `https://${host}/${id}.mp3`,
      })
    const held: (() => void)[] = []
    const slow = new Promise<void>((r) => held.push(r))
    const net = scriptedFetch({
      'https://slow.example.org/': () =>
        slow.then(() => new Response('gone', { status: 404 })) as never,
      'https://cdn.example.org/': song,
    })
    const service = new MusicService({
      dir: path.join(tmp.dir, 'music'),
      ffmpeg: FFMPEG_BIN,
      sources: [
        new FakeSource('fake', [
          track('fake:slow', 'slow.example.org'),
          track('fake:quick', 'cdn.example.org'),
        ]),
      ],
      fetch: net.fetch,
    })
    const began = Date.now()
    const { tracks } = await service.suggest({
      mood: 'energetic',
      duration: 15_000_000,
      analyze: 1,
    } as never)
    expect(tracks[0]).toMatchObject({ id: 'fake:quick', analyzed: true })
    expect(Date.now() - began).toBeLessThan(15_000)
    held.forEach((go) => go())
    await new Promise((r) => setTimeout(r, 200))
    tmp.cleanup()
  }, 30_000)
})

describe.skipIf(skipBecause(NO_FFMPEG))('music routes', () => {
  let h: Harness
  let tmp: ReturnType<typeof makeTempDir>
  let source: FakeSource

  beforeAll(async () => {
    tmp = makeTempDir('rf-music-routes-')
    const song = readFileSync(synthSong(path.join(tmp.dir, 'song.mp3')))
    h = await makeApp({ definitions: [musicSuggestJob, fakeProbe] })
    source = new FakeSource('fake', [
      sourceTrack({ id: 'fake:1', title: 'Calm Thing', tags: ['calm'], instrumental: true }),
      sourceTrack({
        id: 'fake:2',
        title: 'Party Starter',
        tags: ['energetic', 'edm'],
        instrumental: true,
        licence: { code: 'by', name: 'CC BY 4.0', attributionRequired: true },
        attribution: '"Party Starter" by Artist · CC BY 4.0',
      }),
    ])
    const net = scriptedFetch({ 'https://cdn.example.org/': song })
    setMusicService(
      h.paths.root,
      new MusicService({
        dir: path.join(h.paths.root, 'music'),
        ffmpeg: FFMPEG_BIN,
        sources: [source],
        fetch: net.fetch,
      }),
    )
  })
  afterAll(async () => {
    setMusicService(h.paths.root, undefined)
    await h.cleanup()
    tmp.cleanup()
  })

  it('requires auth', async () => {
    expect((await h.app.inject({ url: '/api/music/sources' })).statusCode).toBe(401)
  })

  it('lists sources', async () => {
    const res = await h.app.inject({ url: '/api/music/sources', headers: h.headers })
    expect(res.json()).toEqual([
      { id: 'fake', name: 'fake', available: true, homepage: 'https://example.org' },
    ])
  })

  it('searches by mood without downloading anything', async () => {
    const res = await h.app.inject({
      url: '/api/music/search?mood=energetic&limit=5',
      headers: h.headers,
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { tracks: Array<{ id: string; cached: boolean }> }
    expect(body.tracks[0]!.id).toBe('fake:2')
    expect(body.tracks.every((t) => !t.cached)).toBe(true)
    expect(res.body).not.toContain('cdn.example.org')
    expect(
      (await h.app.inject({ url: '/api/music/search?bpmMin=10', headers: h.headers })).statusCode,
    ).toBe(400)
  })

  it('suggests through the music.suggest job and analyses the top pick', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/music/suggest',
      headers: h.headers,
      // The fast fallback may legitimately win after five seconds under CPU load.
      // Isolate the analysis assertion from that race (covered by slow song sources).
      payload: {
        mood: 'energetic',
        duration: 15_000_000,
        hasSpeech: true,
        analyze: 1,
        exclude: ['fake:1'],
      },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as MusicSuggestResult & { jobId: string }
    MusicSuggestResult.parse(body)
    const best = body.tracks[0]!
    expect(best).toMatchObject({ id: 'fake:2', analyzed: true, cached: true })
    expect(best.section!.end - best.section!.start).toBe(15_000_000)
    expect(best.bpm).toBeGreaterThan(100)
    expect(h.store.getJob(body.jobId)).toMatchObject({ kind: 'music.suggest', status: 'done' })
  })

  it('lists cached music locally and downloads the original bytes with a useful name', async () => {
    const url = '/api/music/tracks/fake%3A2/download'
    expect((await h.app.inject({ url })).statusCode).toBe(401)
    const { headers } = h
    const available = await h.app.inject({ url: '/api/music/available', headers })
    expect(available.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'fake:2', cached: true })]),
    )
    expect(available.body).not.toContain('audioUrl')
    const res = await h.app.inject({ url, headers })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-disposition']).toContain('Party Starter.mp3')
    expect(res.rawPayload.equals(readFileSync(path.join(tmp.dir, 'song.mp3')))).toBe(true)
    expect(
      (await h.app.inject({ url: '/api/music/tracks/fake:missing/download', headers })).statusCode,
    ).toBe(404)
  })

  it('answers a waiting creator from the songs on the host, without those already used', async () => {
    const ask = async (payload: object) =>
      (
        await h.app.inject({
          method: 'POST',
          url: '/api/music/suggest',
          headers: h.headers,
          payload: { duration: 15_000_000, fast: true, ...payload },
        })
      ).json() as MusicSuggestResult
    const { stats } = musicServiceFor(h.paths, {} as never).library
    const before = { ...stats }
    const here = await ask({})
    // Only the top pick was requested in the preceding test.
    expect(here.tracks.map((t) => t.id)).toContain('fake:2')
    expect(here.tracks.every((t) => t.cached)).toBe(true)
    expect(here.tracks[0]!.section).toBeDefined()
    expect(stats.downloads).toBe(before.downloads)
    // Already used: the other song is searched for.
    const previous = source.calls.length
    expect((await ask({ genre: 'not-in-any-tags' })).tracks[0]!.id).toBe('fake:2')
    expect(source.calls).toHaveLength(previous)
    const other = await ask({ exclude: ['fake:2'] })
    expect(other.tracks.map((t) => t.id)).toEqual(['fake:1'])
    // A single tag hit remains first, but Remix should still offer a
    // second playable song without another download or provider request.
    const beforeSwaps = { ...stats }
    const beforeQueries = source.calls.length
    const swaps = await ask({ mood: 'energetic', limit: 3 })
    expect(swaps.tracks.map((t) => t.id)).toEqual(['fake:2', 'fake:1'])
    expect((await ask({ mood: 'energetic', exclude: ['fake:1'] })).tracks.map((t) => t.id)).toEqual(
      ['fake:2'],
    )
    expect((await ask({ mood: 'energetic', avoid: ['fake:1'] })).tracks.map((t) => t.id)).toEqual([
      'fake:2',
    ])
    expect(source.calls.length).toBe(beforeQueries)
    expect(stats.downloads).toBe(beforeSwaps.downloads)
    // Both heard lately: the one heard longest ago comes first, and nothing is searched for.
    for (const avoid of [
      ['fake:1', 'fake:2'],
      ['fake:2', 'fake:1'],
    ]) {
      const again = await ask({ avoid })
      expect(again.tracks[0]!.id).toBe(avoid[1])
    }
    expect((await ask({ avoid: ['fake:2'] })).tracks[0]!.id).toBe('fake:1')
    // A trend link names an already licensed recording. Include it despite
    // conflicting tags and recent use, while honouring explicit exclusions.
    const named = {
      mood: 'energetic',
      sound: { title: ' CALM  Thing ', artist: 'artist' },
      avoid: ['fake:1'],
      limit: 1,
    }
    const downloads = stats.downloads
    expect((await ask(named)).tracks[0]).toMatchObject({
      id: 'fake:1',
      cached: true,
      analyzed: true,
    })
    expect((await ask({ ...named, exclude: ['fake:1'] })).tracks[0]!.id).toBe('fake:2')
    expect(
      (await ask({ ...named, sound: { title: 'Calm Thing', artist: 'Another' } })).tracks[0]!.id,
    ).toBe('fake:2')
    expect(stats.downloads).toBe(downloads)
  })

  it('imports a pick as an audio asset with licence, beats and chorus', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/music/import',
      headers: h.headers,
      payload: { trackId: 'fake:2', length: 10_000_000 },
    })
    expect(res.statusCode).toBe(201)
    const body = res.json() as MusicImportResult
    const asset = h.store.getAsset(body.asset.id) as Asset
    expect(asset).toMatchObject({
      kind: 'audio',
      name: 'Artist - Party Starter.mp3',
      mime: 'audio/mpeg',
    })
    expect(asset.music).toMatchObject({
      source: 'fake',
      trackId: 'fake:2',
      attribution: '"Party Starter" by Artist · CC BY 4.0',
      licence: { code: 'by' },
    })
    expect(asset.beats!.length).toBeGreaterThan(50)
    expect(body.section.end - body.section.start).toBe(10_000_000)
    expect(existsSync(assetFile(h.paths, asset, 'original'))).toBe(true)
    await expect.poll(() => probed).toContain(asset.id)
  })

  it('streams a cached 10 s preview with ranges', async () => {
    const res = await h.app.inject({ url: '/api/music/tracks/fake:2/preview', headers: h.headers })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('audio/mp4')
    const part = await h.app.inject({
      url: '/api/music/tracks/fake:2/preview',
      headers: { ...h.headers, range: 'bytes=0-99' },
    })
    expect(part.statusCode).toBe(206)
    expect(part.rawPayload.length).toBe(100)
  })

  it('404s unknown tracks and validates ids', async () => {
    expect(
      (await h.app.inject({ url: '/api/music/tracks/fake:nope', headers: h.headers })).statusCode,
    ).toBe(404)
    expect(
      (await h.app.inject({ url: '/api/music/tracks/..%2Fetc/preview', headers: h.headers }))
        .statusCode,
    ).toBe(400)
    const imp = await h.app.inject({
      method: 'POST',
      url: '/api/music/import',
      headers: h.headers,
      payload: { trackId: 'fake:nope' },
    })
    expect(imp.statusCode).toBe(404)
  })

  it('answers with warnings and no tracks when every source fails', async () => {
    // A library of its own: with songs found before, those are offered instead.
    const down = new FakeSource('fake', [])
    down.fail = 'offline'
    const shared = musicServiceFor(h.paths, {} as never)
    setMusicService(
      h.paths.root,
      new MusicService({
        dir: path.join(tmp.dir, 'empty'),
        ffmpeg: FFMPEG_BIN,
        sources: [down],
        fetch: scriptedFetch({}).fetch,
      }),
    )
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/music/suggest',
      headers: h.headers,
      payload: { vibe: 'zzz unmatched vibe', analyze: 0 },
    })
    setMusicService(h.paths.root, shared)
    expect(res.statusCode).toBe(200)
    const body = res.json() as MusicSuggestResult
    expect(body.tracks).toEqual([])
    expect(body.warnings.join(' ')).toMatch(/offline/)
  })

  it('a song the library leaves out later stays in the reels that have it', async () => {
    const { headers } = h
    const made = await h.app.inject({
      method: 'POST',
      url: '/api/music/import',
      headers,
      payload: { trackId: 'fake:2' },
    })
    const { asset } = made.json() as MusicImportResult
    const listed = async () =>
      ((await h.app.inject({ url: '/api/assets', headers })).json() as Asset[]).find(
        (a) => a.id === asset.id,
      )
    expect((await listed())!.music!.leftOut).toBeUndefined()
    const leaving = Object.assign(source, { leftOut: async () => () => true })
    try {
      // Marked, so that nobody chooses it again; its file is still there.
      expect((await listed())!.music!.leftOut).toBe(true)
      expect(
        (await h.app.inject({ url: `/api/assets/${asset.id}/original`, headers })).statusCode,
      ).toBe(200)
      expect((await h.app.inject({ url: '/api/music/available', headers })).json()).toEqual([])
    } finally {
      Reflect.deleteProperty(leaving, 'leftOut')
    }
  })
})
