/** Source adapters against recorded API responses (no network). */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { creditLine, licenceFromCode, licenceFromUrl } from '../../src/music/licence.ts'
import {
  assertPublicHttps,
  getJson,
  RateGate,
  SourceUnavailableError,
} from '../../src/music/net.ts'
import { AudiusSource, mapAudius } from '../../src/music/sources/audius.ts'
import { creditsAnother } from '../../src/music/sources/screen.ts'
import { searchCatalogue } from '../../src/music/sources/catalogue.ts'
import { IncompetechSource, mapIncompetech } from '../../src/music/sources/incompetech.ts'
import { JamendoSource } from '../../src/music/sources/jamendo.ts'
import { mapOpenverse, OpenverseSource } from '../../src/music/sources/openverse.ts'
import { fixture, scriptedFetch, sourceTrack } from './helpers.ts'

const query = { terms: 'upbeat happy', tags: ['upbeat'], limit: 10 }

describe('licence policy', () => {
  it('accepts CC0, PD mark and CC BY; rejects NC, ND and SA', () => {
    expect(licenceFromUrl('http://creativecommons.org/publicdomain/zero/1.0/')).toMatchObject({
      code: 'cc0',
      attributionRequired: false,
    })
    expect(licenceFromUrl('https://creativecommons.org/publicdomain/mark/1.0/')).toMatchObject({
      code: 'pdm',
    })
    expect(licenceFromUrl('http://creativecommons.org/licenses/by/3.0/')).toEqual({
      code: 'by',
      name: 'CC BY 3.0',
      url: 'https://creativecommons.org/licenses/by/3.0/',
      attributionRequired: true,
    })
    for (const bad of ['by-nc', 'by-sa', 'by-nd', 'by-nc-sa', 'by-nc-nd'])
      expect(licenceFromUrl(`https://creativecommons.org/licenses/${bad}/4.0/`)).toBeUndefined()
    expect(licenceFromUrl('https://example.org/my-licence')).toBeUndefined()
    expect(licenceFromCode('sampling+')).toBeUndefined()
    expect(licenceFromCode('by')!.url).toBe('https://creativecommons.org/licenses/by/4.0/')
  })

  it('formats TASL credit lines', () => {
    const licence = licenceFromCode('by', '4.0')!
    expect(creditLine({ title: 'A', artist: 'B', pageUrl: 'https://x.org/1', licence })).toBe(
      '"A" by B (https://x.org/1) · CC BY 4.0',
    )
  })
})

describe('OpenverseSource', () => {
  it('maps the recorded search response', async () => {
    const f = scriptedFetch({ 'https://api.openverse.org/v1/audio/': fixture('openverse-search') })
    const src = new OpenverseSource({ fetch: f.fetch, gate: new RateGate(0) })
    const tracks = await src.search(query)
    expect(tracks.length).toBe(5)
    const t = tracks[0]!
    expect(t).toMatchObject({
      source: 'openverse',
      provider: 'jamendo',
      title: 'Think About You',
      licence: { code: 'by', attributionRequired: true },
      duration: 176_000_000,
    })
    expect(t.id).toMatch(/^openverse:[0-9a-f-]{36}$/)
    expect(t.audioUrl).toMatch(/^https:\/\/prod-1\.storage\.jamendo\.com\//)
    expect(t.attribution).toContain('Think About You')
    expect(tracks.find((x) => x.title.includes('Instrumental'))!.instrumental).toBe(true)
    const url = new URL(f.calls[0]!)
    expect(url.searchParams.get('license')).toBe('cc0,pdm,by')
    expect(url.searchParams.get('category')).toBe('music')
    expect(url.searchParams.get('q')).toBe('upbeat happy')
  })

  it('drops non-music, short, mature and unacceptable licences', () => {
    const base = {
      id: 'x',
      title: 'T',
      url: 'https://a.org/x.mp3',
      license: 'by',
      duration: 60_000,
    }
    expect(mapOpenverse(base)).toBeDefined()
    expect(mapOpenverse({ ...base, license: 'by-nc' })).toBeUndefined()
    expect(mapOpenverse({ ...base, duration: 5_000 })).toBeUndefined()
    expect(mapOpenverse({ ...base, category: 'sound_effect' })).toBeUndefined()
    expect(mapOpenverse({ ...base, mature: true })).toBeUndefined()
    expect(mapOpenverse({ ...base, url: null })).toBeUndefined()
    expect(mapOpenverse({ ...base, license: 'cc0' })!.attribution).toBeUndefined()
  })

  it('backs off after HTTP 429 using Retry-After', async () => {
    let now = 0
    const gate = new RateGate(0, () => now)
    const f = scriptedFetch({
      'https://api.openverse.org/': () =>
        new Response('slow down', { status: 429, headers: { 'retry-after': '120' } }),
    })
    const src = new OpenverseSource({ fetch: f.fetch, gate })
    await expect(src.search(query)).rejects.toBeInstanceOf(SourceUnavailableError)
    expect(src.unavailable()).toMatch(/rate limited/)
    await expect(src.search(query)).rejects.toThrow(/rate limited/)
    expect(f.calls).toHaveLength(1) // the second search never hit the network
    now += 121_000
    expect(src.unavailable()).toBeUndefined()
  })
})

const song = (over: Record<string, unknown> = {}) => ({
  id: 'abc',
  title: 'Night Drive',
  user: { name: 'Kronie' },
  genre: 'Lo-Fi',
  mood: 'Peaceful',
  tags: 'chill,beats',
  duration: 120,
  license: 'Attribution CC BY',
  release_date: '2026-12-01T00:00:00Z',
  bpm: 90,
  play_count: 1000,
  permalink: '/kronie/night-drive',
  ...over,
})

describe('AudiusSource', () => {
  it('reads an upload with its licence, credit, tempo and our mood words', () => {
    const t = mapAudius(song(), 0.9)!
    expect(t).toMatchObject({
      id: 'audius:abc',
      licence: { code: 'by' },
      duration: 120_000_000,
      bpm: 90,
      releasedAt: '2026-12-01T00:00:00Z',
      popularity: 0.9,
    })
    expect(t.attribution).toContain('audius.co/kronie/night-drive')
    expect(t.tags).toEqual(expect.arrayContaining(['chill', 'lofi']))
    expect(t.audioUrl).toMatch(/^https:\/\/api\.audius\.co\/v1\/tracks\/abc\/stream/)
  })

  it('leaves out what may not be used: other licences, gated songs, remixes and covers', () => {
    for (const over of [
      { license: 'All rights reserved' },
      { license: 'Attribution-NonCommercial CC BY-NC' },
      { license: null },
      { is_stream_gated: true },
      { is_delete: true },
      { duration: 12 },
      { duration: 4000 },
      { title: 'sicko mode (dj remix)' },
      { title: 'star shopping cover' },
      { title: 'Vocal Sample 37' },
      { title: 'Dance (Some Film)-(FreeSongs.in)' },
      { tags: 'bootleg' },
    ])
      expect(mapAudius(song(over))).toBeUndefined()
  })

  it('reads every chart once, then answers from the list, best fit and newest first', async () => {
    const f = scriptedFetch({
      'https://api.audius.co/v1/tracks/trending': {
        data: [
          song({ id: 'old', title: 'Old', release_date: '2019-01-01', user: { name: 'a' } }),
          song({ id: 'new', title: 'New', user: { name: 'b' } }),
          song({ id: 'loud', title: 'Loud', genre: 'Rock', mood: 'Fiery', tags: 'guitar' }),
        ],
      },
    })
    const now = Date.parse('2026-12-15')
    const src = new AudiusSource({ fetch: f.fetch, gate: new RateGate(0), now: () => now })
    const q = { terms: '', tags: ['chill'], limit: 10 }
    expect((await src.search(q)).map((t) => t.id)).toEqual(['audius:new', 'audius:old'])
    const calls = f.calls.length
    await src.search(q)
    expect(f.calls).toHaveLength(calls)
  })

  describe('uploaders whose songs carry a generator’s labels', () => {
    const day = (n: number) => new Date(Date.parse('2026-12-20') - n * 86_400_000).toISOString()
    /** `n` songs, one every `every` days, the first `marked` with a numbered label. */
    const uploads = (
      id: string,
      n: number,
      every: number,
      marked: number,
      name = 'Remastered',
      ago = 0,
    ) =>
      Array.from({ length: n }, (_, i) =>
        song({
          id: `${id}${i}`,
          title: i < marked ? `Song ${i} (Remastered x2)` : `Song ${i} (${name})`,
          release_date: day(ago + i * every),
          user: { id, name: id },
        }),
      )
    /** The list made from charts with each uploader's last song, and their other uploads. */
    const list = async (all: Record<string, unknown[]>, file?: string) => {
      const src = new AudiusSource({
        ...(file ? { file } : {}),
        gate: new RateGate(0),
        fetch: async (url) => {
          const u = url instanceof Request ? url.url : url.toString()
          const id = /\/users\/(\w+)\//.exec(u)?.[1]
          const data = id
            ? all[id]
            : u.includes('/trending')
              ? Object.values(all).map((songs) => songs.at(-1))
              : u.includes('query=sitar')
                ? Object.values(all).flat()
                : []
          return new Response(JSON.stringify({ data }))
        },
      })
      await src.refresh()
      return src
    }
    const artists = async (src: AudiusSource) =>
      [...new Set((await src.all()).map((t) => t.artist))].toSorted()

    it('leaves out all of theirs, and nobody else’s', async () => {
      const src = await list({
        // Labels on some, and more songs a month than anybody writes.
        flood: uploads('flood', 60, 1, 7),
        // Labels on a good part.
        part: uploads('part', 12, 20, 4),
        // "(Remastered)" is what people write too, however many there are.
        honest: uploads('honest', 40, 1, 0),
        // The work of years, put up in one day.
        joined: uploads('joined', 60, 20, 0, 'Live'),
        // One such name in years.
        once: uploads('once', 30, 20, 1),
        // One song says that a machine helped.
        helped: uploads('helped', 30, 20, 0, 'Live').with(
          3,
          song({ id: 'h', title: 'Words', tags: 'pop,ai', user: { id: 'helped', name: 'helped' } }),
        ),
      })
      expect(await artists(src)).toEqual(['helped', 'honest', 'joined', 'once'])
      expect((await src.all()).some((t) => t.title === 'Words')).toBe(false)
      // The one song with the label is not used.
      expect((await src.all()).some((t) => t.title.includes('x2'))).toBe(false)
    })

    it('looks through everybody in a list from before, not only those in the charts', async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'rf-audius-'))
      // Five who put out songs this year, and 35 who have not for years.
      const many = Array.from({ length: 40 }, (_, i) => {
        const id = `a${i}`
        return { id, songs: uploads(id, 3, 20, 0, 'Live', i < 5 ? 0 : 2000) }
      })
      const flood = uploads('flood', 60, 1, 7)
      const old = [...many.flatMap((m) => m.songs), ...flood.slice(20)].map((r) => mapAudius(r)!)
      const seed = path.join(dir, 'old.json')
      writeFileSync(seed, JSON.stringify({ at: Date.now(), tracks: old }))
      const asked: string[] = []
      const src = new AudiusSource({
        file: path.join(dir, 'audius.json'),
        seed,
        gate: new RateGate(0),
        fetch: async (url) => {
          const u = url instanceof Request ? url.url : url.toString()
          asked.push(u)
          const data = u.includes('/users/flood/')
            ? flood
            : u.includes('/tracks?id=')
              ? [...flood, ...many.flatMap((m) => m.songs)].filter((r) =>
                  u.includes(`id=${(r as { id: string }).id}&`),
                )
              : []
          return new Response(JSON.stringify({ data }))
        },
      })
      await src.refresh()
      const left = new Set((await src.all()).map((t) => t.artist))
      expect(left.has('flood')).toBe(false)
      expect(left.size).toBe(40)
      expect(asked.filter((u) => u.includes('/users/'))).toHaveLength(41)
      // Only once: after that a share of them at a time.
      asked.length = 0
      await src.refresh()
      expect(asked.filter((u) => u.includes('/tracks?id='))).toHaveLength(0)
      const again = asked.filter((u) => u.includes('/users/'))
      expect(again.length).toBeLessThan(10)
      // Whoever gave a song away this year is looked at every time, and so is what is new.
      for (let i = 0; i < 5; i++) expect(again.join()).toContain(`/users/a${i}/`)
      expect(asked.filter((u) => u.includes('sort_method=recent&offset=0')).length).toBe(21)
    })

    it('has the other songs of artists in the charts when the network ends a long reading', async () => {
      const songs = uploads('ann', 12, 20, 0, 'Live')
      const src = new AudiusSource({
        gate: new RateGate(0),
        fetch: async (url) => {
          const u = url instanceof Request ? url.url : url.toString()
          if (u.includes('sort_method=popular')) return new Response('', { status: 429 })
          const data = u.includes('/users/ann/') ? songs : u.includes('/trending') ? [songs[0]] : []
          return new Response(JSON.stringify({ data }))
        },
      })
      await src.refresh()
      expect(await src.all()).toHaveLength(12)
    })

    it('stops asking at the first refusal, keeps its list and asks again only later', async () => {
      let now = 0
      let asked = 0
      let open = Infinity
      const songs = uploads('ann', 12, 20, 0, 'Live')
      const src = new AudiusSource({
        gate: new RateGate(1, () => now),
        fetch: async () => {
          if (++asked > open)
            return new Response('', { status: 429, headers: { 'retry-after': '600' } })
          return new Response(JSON.stringify({ data: songs }))
        },
      })
      await src.refresh()
      const all = asked
      expect(all).toBeGreaterThan(100)

      // Refused in the middle, with a hundred more already waiting for their turn.
      asked = 0
      open = 20
      await src.refresh()
      expect(asked).toBeLessThan(30)
      expect(await src.all()).toHaveLength(12)

      // Asked again at once: nothing is sent, the list stays.
      asked = 0
      await src.refresh().catch(() => undefined)
      expect(asked).toBe(0)
      expect(await src.all()).toHaveLength(12)

      now += 601_000
      open = Infinity
      await src.refresh()
      expect(asked).toBeGreaterThan(30)
    })

    it('lets nobody new in whom it could not look through', async () => {
      const crowd = Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [`old${i}`, uploads(`old${i}`, 10, 20, 0, 'Live')]),
      )
      const all: Record<string, unknown[]> = { ...crowd }
      let refused = false
      const src = new AudiusSource({
        gate: new RateGate(0),
        fetch: async (url) => {
          const u = url instanceof Request ? url.url : url.toString()
          const id = /\/users\/(\w+)\//.exec(u)?.[1]
          if (id && refused) return new Response('', { status: 429 })
          const data = id
            ? all[id]
            : u.includes('/trending')
              ? Object.values(all).map((songs) => songs[0])
              : []
          return new Response(JSON.stringify({ data }))
        },
      })
      await src.refresh()
      expect(await src.all()).toHaveLength(120)
      all.new = uploads('new', 3, 20, 0, 'Live')
      refused = true
      await src.refresh()
      expect(await src.all()).toHaveLength(120)
    })

    it('still knows them after a restart, in a search and for songs fetched before', async () => {
      const file = path.join(mkdtempSync(path.join(tmpdir(), 'rf-audius-')), 'audius.json')
      const all = { flood: uploads('flood', 60, 1, 7), once: uploads('once', 30, 20, 1) }
      await list(all, file)
      // Only songs of theirs without a label are left to be seen.
      const later = await list({ flood: all.flood.slice(20), once: all.once }, file)
      expect(await artists(later)).toEqual(['once'])
      const found = await later.deeper({ terms: 'sitar', tags: [], limit: 10 })
      expect(new Set(found.map((t) => t.artist))).toEqual(new Set(['once']))
      // An older list with a song of theirs is still being read again.
      const seed = path.join(path.dirname(file), 'old.json')
      const stale = {
        at: Date.now(),
        tracks: [mapAudius(all.flood.at(-1)), mapAudius(all.once[5])],
      }
      writeFileSync(seed, JSON.stringify(stale))
      writeFileSync(
        `${path.join(path.dirname(file), 'new.json')}.uploaders`,
        readFileSync(`${file}.uploaders`),
      )
      const waiting = new AudiusSource({
        file: path.join(path.dirname(file), 'new.json'),
        seed,
        gate: new RateGate(0),
        fetch: () => new Promise(() => undefined),
      })
      const now = await waiting.search({ terms: '', tags: ['chill'], limit: 10 })
      expect(now.map((t) => t.artist)).toEqual(['once'])
      expect((await waiting.all()).map((t) => t.artist)).toEqual(['once'])
      const left = await later.leftOut()
      expect(left(mapAudius(all.flood.at(-1))!)).toBe(true)
      expect(left(mapAudius(all.once.at(-1))!)).toBe(false)
    })
  })

  it('one artist never fills the list', () => {
    const tracks = Array.from({ length: 8 }, (_, i) => mapAudius(song({ id: `t${i}` }))!)
    const now = Date.parse('2026-12-15')
    expect(searchCatalogue(tracks, { terms: '', tags: [], limit: 20 }, now)).toHaveLength(3)
  })
})

describe('IncompetechSource', () => {
  it('does not truncate the entire single-artist catalogue to three recordings', async () => {
    const list = Array.from({ length: 38 }, (_, i) => ({
      title: 'Bright ' + i,
      filename: 'song' + i + '.mp3',
      feel: 'Bright',
      length: '00:01:20',
    }))
    const net = scriptedFetch({ 'https://incompetech.com/': list })
    const src = new IncompetechSource({ fetch: net.fetch })
    expect(await src.search({ ...query, limit: 25 })).toHaveLength(25)
    expect(await src.search({ ...query, limit: 4 })).toHaveLength(4)
    expect(net.calls).toHaveLength(1)
  })
  it('reads a piece: credit, tempo, feel as our mood words, download address', () => {
    const t = mapIncompetech({
      title: 'The Britons',
      filename: 'The Britons.mp3',
      length: '00:05:07',
      instruments: 'Lute, Drums',
      bpm: '180',
      feel: 'Bright, Bouncy',
      uploaded: '2026-06-29',
    })!
    expect(t).toMatchObject({
      id: 'incompetech:The-Britons.mp3',
      artist: 'Kevin MacLeod',
      duration: 307_000_000,
      bpm: 180,
      instrumental: true,
      licence: { code: 'by' },
    })
    expect(t.tags).toEqual(expect.arrayContaining(['upbeat', 'lute']))
    expect(t.audioUrl).toMatch(/\/mp3-royaltyfree\/The%20Britons\.mp3$/)
    expect(mapIncompetech({ title: 'x', filename: 'x.mp3', length: '00:00:04' })).toBeUndefined()
  })
})

describe('JamendoSource', () => {
  it('is unavailable without a client id and never calls the API', async () => {
    const f = scriptedFetch({})
    const src = new JamendoSource({ fetch: f.fetch })
    expect(src.unavailable()).toMatch(/client id/)
    expect(await src.search(query)).toEqual([])
    expect(f.calls).toHaveLength(0)
  })

  it('maps tracks, keeping only downloadable CC0/BY ones', async () => {
    const f = scriptedFetch({ 'https://api.jamendo.com/v3.0/tracks/': fixture('jamendo-tracks') })
    const src = new JamendoSource({ clientId: 'abc', fetch: f.fetch, gate: new RateGate(0) })
    const tracks = await src.search({ ...query, instrumental: true })
    expect(tracks.map((t) => t.id)).toEqual(['jamendo:1670486'])
    expect(tracks[0]).toMatchObject({
      instrumental: true,
      genres: ['corporate', 'indie'],
      duration: 100_000_000,
    })
    expect(tracks[0]!.tags).toContain('speed_high')
    const url = new URL(f.calls[0]!)
    expect(url.searchParams.get('ccnc')).toBe('false')
    expect(url.searchParams.get('ccnd')).toBe('false')
    expect(url.searchParams.get('vocalinstrumental')).toBe('instrumental')
  })
})

describe('net', () => {
  it('only fetches public https URLs', () => {
    expect(() => assertPublicHttps('https://cdn.example.org/a.mp3')).not.toThrow()
    for (const bad of [
      'http://cdn.example.org/a.mp3',
      'https://127.0.0.1/a.mp3',
      'https://[::1]/a',
      'https://localhost/a',
      'https://nas.local/a',
      'https://intranet/a',
      'file:///etc/passwd',
      'not a url',
    ])
      expect(() => assertPublicHttps(bad)).toThrow(/refusing|invalid URL/)
  })

  it('spaces requests through the gate', async () => {
    const gate = new RateGate(50)
    const f = scriptedFetch({ 'https://a.example.org/': { ok: true } })
    const t0 = performance.now()
    await Promise.all([1, 2, 3].map(() => getJson(f.fetch, gate, 'https://a.example.org/x')))
    expect(performance.now() - t0).toBeGreaterThanOrEqual(95)
  })

  it('reports offline as unavailable', async () => {
    const fetch = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof globalThis.fetch
    await expect(getJson(fetch, new RateGate(0), 'https://a.example.org/x')).rejects.toThrow(
      /offline/,
    )
  })
})

describe('free catalogue hygiene', () => {
  it('leaves out songs whose title credits somebody else', () => {
    expect(creditsAnother('Tere Liye - Asim Azhar', 'The Saab')).toBe(true)
    expect(creditsAnother('Sajda Karu (Atif Aslam Version)', 'The Saab')).toBe(true)
    expect(creditsAnother('Tum Hi Aana (From Marjaavaan)', 'The Saab')).toBe(true)
    expect(creditsAnother('Nightfall - Purrple Cat', 'Purrple Cat')).toBe(false)
    expect(creditsAnother('Nightfall (Instrumental Version)', 'Purrple Cat')).toBe(false)
    expect(creditsAnother('Nightfall - Part II', 'Purrple Cat')).toBe(false)
  })

  it('keeps a cooldown across restarts', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'rf-gate-')), 'x.wait')
    new RateGate(0, () => 1000, file).coolDown(3_600_000)
    expect(new RateGate(0, () => 2000, file).coolingMs).toBe(3_599_000)
    expect(new RateGate(0, () => 4_000_000, file).coolingMs).toBe(0)
  })

  it('gives a slot back when the search that booked it is cancelled', async () => {
    vi.useFakeTimers()
    try {
      const gate = new RateGate(1000, () => 0)
      await gate.acquire()
      const c = new AbortController()
      const second = gate.acquire(c.signal)
      c.abort(new Error('typed on'))
      await expect(second).rejects.toThrow('typed on')
      const got = vi.fn<() => void>()
      void gate.acquire().then(got)
      await vi.advanceTimersByTimeAsync(1000)
      expect(got).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('finds Indian instruments for the name of an Indian language', () => {
    const t = [
      sourceTrack({ id: 'x:1', tags: ['sitar'] }),
      sourceTrack({ id: 'x:2', tags: ['guitar'] }),
    ]
    expect(searchCatalogue(t, { terms: 'hindi', tags: [], limit: 5 }, 0).map((x) => x.id)).toEqual([
      'x:1',
    ])
  })
})
