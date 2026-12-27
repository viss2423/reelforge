/** What the host keeps ready: shelves, the check of every song, and songs kept across restarts. */
import type { LibraryTrack } from '@reelforge/core'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Logger } from '../../src/contracts.ts'
import { MusicLibrary, MusicService } from '../../src/music/index.ts'
import { faultOf, measureSound } from '../../src/music/quality.ts'
import { comesByItself, holds, line, SHELVES, wants } from '../../src/music/shelves.ts'
import type { SourceTrack } from '../../src/music/types.ts'
import { ffmpeg, FFMPEG_BIN, makeTempDir, NO_FFMPEG } from '../ai/helpers.ts'
import { FakeSource, scriptedFetch, sourceTrack } from './helpers.ts'
import { readFileSync } from 'node:fs'

const shelf = (id: string) => SHELVES.find((s) => s.id === id)!

/** A host whose downloads and measurements are made up: `sounds` says how a song turns out. */
const host = (
  songs: SourceTrack[],
  sounds: (t: SourceTrack) => Partial<LibraryTrack> | string = () => ({}),
  over: Partial<ConstructorParameters<typeof MusicService>[0]> = {},
) => {
  const tmp = makeTempDir('rf-shelves-')
  const source = new FakeSource('fake', songs)
  const svc = new MusicService({
    dir: tmp.dir,
    ffmpeg: 'unused',
    sources: [source],
    stockPerDay: 1000,
    ...over,
  })
  const here = new Map<string, LibraryTrack>()
  const heard = (id: string): LibraryTrack => {
    const s = sounds(songs.find((x) => x.id === id)!)
    const t = { ...songs.find((x) => x.id === id)!, analyzed: true, cached: true }
    return { ...t, bpm: 120, energy: 0.6, beat: 0.8, ...(typeof s === 'string' ? {} : s) }
  }
  vi.spyOn(svc.library, 'searchCached').mockImplementation(async () =>
    songs.filter((t) => here.has(t.id)),
  )
  vi.spyOn(svc.library, 'toWire').mockImplementation(async (ts) => ts.map((t) => here.get(t.id)!))
  vi.spyOn(svc.library, 'refined').mockResolvedValue(true)
  vi.spyOn(svc.library, 'makeLight').mockResolvedValue('light.mp4')
  vi.spyOn(svc.library, 'describe').mockImplementation(async (id) => heard(id))
  // On the disk until it is found to be broken.
  const fetched = vi.spyOn(svc.library, 'analyze').mockImplementation(async (id) => {
    here.set(id, heard(id))
    return { bpm: 120, beats: [], downbeats: [], envelope: [], energy: 0.6, ms: 1 }
  })
  vi.spyOn(svc.library, 'inspect').mockImplementation(async (id) => {
    const s = sounds(songs.find((x) => x.id === id)!)
    if (typeof s !== 'string') return undefined
    here.delete(id)
    return s
  })
  return { svc, here, fetched, tmp, songs }
}

const many = (tag: string, n: number, over: Partial<SourceTrack> = {}): SourceTrack[] =>
  Array.from({ length: n }, (_, i) =>
    sourceTrack({
      id: `fake:${tag}-${i}`,
      title: `${tag} ${i}`,
      artist: `${tag} artist ${i}`,
      tags: [tag],
      ...over,
    }),
  )

describe('shelves', () => {
  it('files a song by what it is, and counts it by how it sounds', () => {
    const t = (over: Partial<SourceTrack & LibraryTrack>) =>
      sourceTrack({ id: `x:${JSON.stringify(over)}`, ...over })
    expect(wants(shelf('party'), t({ tags: ['house'] }))).toBe(true)
    expect(wants(shelf('party'), t({ tags: ['house'], duration: 20_000_000 }))).toBe(false)
    expect(holds(shelf('party'), t({ tags: ['house'], bpm: 124, energy: 0.8, beat: 0.9 }))).toBe(
      true,
    )
    // Filed under dance, but it has no beat, or it crawls.
    expect(holds(shelf('party'), t({ tags: ['dance'], bpm: 124, energy: 0.8, beat: 0.1 }))).toBe(
      false,
    )
    expect(holds(shelf('slow'), t({ tags: ['downtempo'], bpm: 140 }))).toBe(false)
    // A quiet song mastered loudly is still sad; a club track its uploader calls sad is not.
    expect(holds(shelf('sad'), t({ tags: ['sad'], energy: 0.8 }))).toBe(true)
    expect(wants(shelf('sad'), t({ tags: ['sad', 'house'] }))).toBe(false)
    expect(wants(shelf('cinematic'), t({ tags: ['cinematic', 'rock'] }))).toBe(false)
    expect(holds(shelf('chill'), t({ tags: ['lofi', 'chill'], energy: 0.97 }))).toBe(true)
    // A raga is long; a reel uses half a minute of it.
    expect(holds(shelf('indian'), t({ tags: ['raga'], duration: 800_000_000 }))).toBe(true)
  })

  it('has every mood a reel asks for, and takes new and played songs first', () => {
    for (const id of ['slow', 'fast', 'happy', 'sad', 'cinematic', 'indian', 'party'])
      expect(shelf(id).songs).toBeGreaterThanOrEqual(14)
    const now = Date.parse('2026-12-25')
    const songs = [
      sourceTrack({ id: 'x:old', tags: ['happy'], releasedAt: '2010-01-01' }),
      sourceTrack({ id: 'x:new', tags: ['happy'], releasedAt: '2026-12-20', popularity: 0.9 }),
    ]
    expect(line(shelf('happy'), songs, now).map((t) => t.id)).toEqual(['x:new', 'x:old'])
  })

  it('fetches what dances before newer calm songs for a celebration, and nothing for Christmas', () => {
    const now = Date.parse('2026-12-01')
    const songs = [
      sourceTrack({ id: 'x:calm', tags: ['rabindra', 'indian'], releasedAt: '2026-11-01' }),
      sourceTrack({ id: 'x:dhol', tags: ['dhol', 'indian'], releasedAt: '2012-01-01' }),
      sourceTrack({ id: 'x:raga', tags: ['raga', 'sitar'], releasedAt: '2026-01-01' }),
    ]
    expect(line(shelf('festive'), songs, now).map((t) => t.id)).toEqual(['x:dhol', 'x:calm'])
    const carol = sourceTrack({ id: 'x:c', title: 'Carol Of The Techno', tags: ['house', 'party'] })
    expect(wants(shelf('party'), carol)).toBe(false)
    expect(wants(shelf('party'), { ...carol, title: 'Feeling Alive' })).toBe(true)
  })

  it('keeps old and undated songs off the shelves of today’s sound', () => {
    const t = (releasedAt?: string) =>
      sourceTrack({ id: 'x:a', tags: ['deephouse'], ...(releasedAt ? { releasedAt } : {}) })
    expect(wants(shelf('evening'), t('2022-01-01'))).toBe(true)
    expect(wants(shelf('evening'), t('2009-01-01'))).toBe(false)
    expect(wants(shelf('evening'), t())).toBe(false)
  })
})

describe('filling the shelves', () => {
  it('fills evenly, stops when full, and fetches nothing again after a restart', async () => {
    const h = host([...many('happy', 60), ...many('dark', 60)])
    try {
      expect(await h.svc.stock(undefined, 10)).toBe(10)
      const of = (tag: string) => [...h.here.keys()].filter((id) => id.includes(tag)).length
      // Both have songs after a short run, not one shelf after the other.
      expect(Math.min(of('happy'), of('dark'))).toBeGreaterThanOrEqual(3)
      await h.svc.stock(undefined, 500)
      expect([of('happy'), of('dark')]).toEqual([shelf('happy').songs, shelf('dark').songs])
      const before = h.fetched.mock.calls.length
      expect(await h.svc.stock(undefined, 500)).toBe(0)
      expect(h.fetched.mock.calls).toHaveLength(before)
    } finally {
      h.tmp.cleanup()
    }
  })

  it('does not count what is broken or sounds wrong, and goes on to the next song', async () => {
    const h = host(many('jazz', 40), (t) =>
      Number(t.id.split('-')[1]) % 2 ? 'mostly silence' : {},
    )
    try {
      await h.svc.stock(undefined, 500)
      expect(h.here.size).toBe(shelf('jazz').songs)
      expect([...h.here.keys()].every((id) => Number(id.split('-')[1]) % 2 === 0)).toBe(true)
    } finally {
      h.tmp.cleanup()
    }
    // "Sad" songs that are loud: the shelf gives up instead of fetching all of them.
    const wrong = host(many('sad', 200), () => ({ energy: 0.95 }))
    try {
      await wrong.svc.stock(undefined, 500)
      expect(wrong.here.size).toBe(3 * shelf('sad').songs)
    } finally {
      wrong.tmp.cleanup()
    }
  })

  it('takes few songs of one artist, none already in a reel, none while the host works', async () => {
    const one = host([...many('happy', 30, { artist: 'Same' }), ...many('happy', 0)])
    try {
      await one.svc.stock(undefined, 500)
      expect(one.here.size).toBe(2)
    } finally {
      one.tmp.cleanup()
    }
    let busy = true
    const h = host(many('happy', 3), () => ({}), {
      busy: () => busy,
      usedTracks: () => new Map([['fake:happy-0', 1]]),
    })
    try {
      await h.svc.stock(undefined, 500)
      expect(h.here.size).toBe(0)
      busy = false
      await h.svc.stock(undefined, 500)
      expect([...h.here.keys()].toSorted()).toEqual(['fake:happy-1', 'fake:happy-2'])
    } finally {
      h.tmp.cleanup()
    }
  })

  it('drops the song it is fetching as soon as a reel is made, and goes on later', async () => {
    let busy = false
    const h = host(many('happy', 6), () => ({}), { busy: () => busy })
    try {
      let stopped = 0
      const quick = h.fetched.getMockImplementation()!
      h.fetched.mockImplementation((id, signal) =>
        h.here.size < 2
          ? quick(id, signal)
          : new Promise((_, no) => {
              busy = true
              signal!.addEventListener('abort', () => {
                stopped++
                no(signal!.reason as Error)
              })
            }),
      )
      expect(await h.svc.stock(undefined, 500)).toBe(2)
      expect(stopped).toBe(1)
      busy = false
      h.fetched.mockImplementation(quick)
      await h.svc.stock(undefined, 500)
      expect(h.here.size).toBe(6)
    } finally {
      h.tmp.cleanup()
    }
  })

  it('fetches much on an empty host, and two songs a run once there is enough to choose from', async () => {
    const h = host([...many('happy', 80), ...many('dark', 80), ...many('spoken', 60)])
    try {
      expect(await h.svc.stock()).toBe(10)
      for (const t of h.songs.filter((x) => x.tags.includes('spoken')))
        h.here.set(t.id, { ...t, cached: true, analyzed: true, bpm: 90, energy: 0.3 })
      expect(await h.svc.stock()).toBe(2)
    } finally {
      h.tmp.cleanup()
    }
  })

  it('gives every shelf its first songs before any gets more, and the rest over days', async () => {
    let now = Date.parse('2026-12-20')
    const h = host([...many('happy', 60), ...many('dark', 60), ...many('raga', 60)], undefined, {
      now: () => now,
      stockPerDay: 6,
    })
    const of = (tag: string) => [...h.here.keys()].filter((id) => id.includes(tag)).length
    try {
      await h.svc.stock(undefined, 20)
      expect([of('happy'), of('dark'), of('raga')]).toEqual([5, 5, 10])
      await h.svc.stock(undefined, 4)
      expect(h.here.size).toBe(24)
      // What is left of the day, however often it is asked for.
      await h.svc.stock(undefined, 500)
      await h.svc.stock(undefined, 500)
      expect(h.here.size).toBe(26)
      now += 86_400_000
      await h.svc.stock(undefined, 500)
      expect(h.here.size).toBe(32)
    } finally {
      h.tmp.cleanup()
    }
  })

  it('fetches nothing on battery, and stops when the plug is pulled', async () => {
    let mains = false
    const h = host(many('happy', 6), undefined, { mains: async () => mains })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      expect(await h.svc.stock(undefined, 500)).toBe(0)
      expect(h.fetched).not.toHaveBeenCalled()
      mains = true
      h.fetched.mockImplementation(
        (_id, signal) =>
          new Promise((_, no) => {
            signal!.addEventListener('abort', () => no(signal!.reason as Error))
            mains = false
            vi.advanceTimersByTime(120_000)
          }),
      )
      expect(await h.svc.stock(undefined, 500)).toBe(0)
      expect(h.fetched).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      h.tmp.cleanup()
    }
  })

  it('makes light versions of what it fetched, so an added song plays at once', async () => {
    const h = host(many('happy', 3))
    const light = vi.spyOn(h.svc.library, 'makeLight').mockResolvedValue('light.mp4')
    try {
      await h.svc.stock(undefined, 500)
      expect(light.mock.calls.map(([id]) => id).toSorted()).toEqual([...h.here.keys()].toSorted())
      expect(light).toHaveBeenCalledTimes(3)
    } finally {
      h.tmp.cleanup()
    }
  })

  it('says once why it fetches nothing, and does not try for ever where a song is too heavy', async () => {
    const said: unknown[] = []
    const log = { info: (x: unknown) => said.push(x), warn: () => undefined } as unknown as Logger
    let on = false
    let now = Date.parse('2026-12-25')
    const h = host(many('happy', 60), undefined, {
      log,
      mains: async () => on,
      stockPerDay: 2,
      now: () => now,
    })
    const light = vi.spyOn(h.svc.library, 'makeLight').mockRejectedValue(new Error('timed out'))
    try {
      await h.svc.stock(undefined, 100)
      await h.svc.stock(undefined, 100)
      expect(said).toEqual([{ why: 'the host runs on its battery' }])
      on = true
      await h.svc.stock(undefined, 100)
      const tried = light.mock.calls.length
      expect(tried).toBe(h.here.size)
      await h.svc.stock(undefined, 100)
      await h.svc.stock(undefined, 100)
      expect(said.slice(1)).toEqual([{ why: '2 songs fetched today, that is enough' }])
      expect(light.mock.calls.length).toBe(tried)
      now += 86_400_000
      expect(await h.svc.stock(undefined, 100)).toBe(2)
    } finally {
      h.tmp.cleanup()
    }
  })

  it('stops after three failures in a row: there is no connection', async () => {
    const h = host(many('happy', 20))
    try {
      h.fetched.mockRejectedValue(new TypeError('fetch failed'))
      expect(await h.svc.stock(undefined, 500)).toBe(0)
      expect(h.fetched.mock.calls).toHaveLength(3)
    } finally {
      h.tmp.cleanup()
    }
  })

  it('takes in the newest song of every style each day, one by an artist, no second version', async () => {
    let now = Date.parse('2026-12-20')
    // Enough for the first songs of every shelf, all of them older.
    const old = ['pop', 'folk', 'lofi', 'house', 'rabindra', 'love', 'phonk', 'rock'].flatMap(
      (tag) => many(tag, 60, { releasedAt: '2018-01-01' }),
    )
    const song = (id: string, title: string, artist: string, tag: string, day: string) =>
      sourceTrack({ id: `fake:${id}`, title, artist, tags: [tag], releasedAt: day })
    const fresh = [
      song('p1', 'Sun', 'Ann', 'pop', '2026-12-18'),
      song('p2', 'Sun (slow version)', 'Ann', 'pop', '2026-12-17'),
      song('p3', 'Rain', 'Ann', 'pop', '2026-12-10'),
      song('s1', 'Letter', 'Ann', 'folk', '2026-12-16'),
      song('s2', 'Field', 'Ben', 'folk', '2026-11-01'),
      song('l1', 'Tea', 'Cat', 'lofi', '2026-10-01'),
      song('d1', 'Floor', 'Dan', 'house', '2026-09-01'),
      song('i1', 'Song of Rain', 'Eva', 'rabindra', '2025-06-01'),
      song('m1', 'Blood', 'Fay', 'metal', '2026-12-19'),
    ]
    const h = host(old, () => ({}), { now: () => now, stockPerDay: 5 })
    const came = () => fresh.filter((t) => h.here.has(t.id)).map((t) => t.title)
    try {
      while ((await h.svc.stock(undefined, 40)) > 5);
      now += 86_400_000
      h.songs.push(...fresh)
      await h.svc.stock(undefined, 500)
      expect(came()).toEqual(['Sun', 'Field', 'Tea', 'Floor', 'Song of Rain'])
      await h.svc.stock(undefined, 500)
      expect(came()).toHaveLength(5)
      now += 86_400_000
      await h.svc.stock(undefined, 500)
      expect(came()).toContain('Rain')
      expect(came()).not.toContain('Sun (slow version)')
      expect(came()).not.toContain('Blood')
    } finally {
      h.tmp.cleanup()
    }
  })

  it('lets in English, Indian and instrumental songs, the rest only by search', () => {
    const by = (over: Partial<SourceTrack>) =>
      comesByItself(sourceTrack({ id: `x:${JSON.stringify(over)}`, ...over }))
    expect(by({ title: 'Home Again' })).toBe(true)
    expect(by({ title: 'El Dorado' })).toBe(true)
    expect(by({ title: 'आज से', tags: ['hindi'] })).toBe(true)
    expect(by({ title: 'Там, где сны' })).toBe(false)
    expect(by({ title: 'Там, где сны', tags: ['instrumental'] })).toBe(true)
    expect(by({ title: 'La palabra del pueblo' })).toBe(false)
    expect(by({ title: 'Home Again', tags: ['spanish'] })).toBe(false)
    expect(by({ title: 'Home Again', tags: ['explicit', 'instrumental'] })).toBe(false)
  })

  it('takes two new songs a week of one artist, and rather none than a third', async () => {
    let now = Date.parse('2026-12-20')
    const old = ['lofi', 'chill'].flatMap((tag) => many(tag, 80, { releasedAt: '2018-01-01' }))
    const h = host(old, () => ({}), { now: () => now, stockPerDay: 1 })
    const mine = () => [...h.here.values()].filter((t) => t.artist === 'Cat').length
    try {
      while ((await h.svc.stock(undefined, 40)) > 1);
      h.songs.push(
        ...Array.from({ length: 9 }, (_, i) =>
          sourceTrack({
            id: `fake:cat-${i}`,
            title: `Tea ${i}`,
            artist: 'Cat',
            tags: ['lofi'],
            releasedAt: '2026-12-01',
            bpm: 90,
          }),
        ),
      )
      const days: number[] = []
      for (let day = 0; day < 8; day++) {
        now += 86_400_000
        // eslint-disable-next-line no-await-in-loop -- one day after the other
        await h.svc.stock(undefined, 500)
        days.push(mine())
      }
      expect(days.slice(0, 2)).toEqual([1, 2])
      expect(days.at(-1)).toBeGreaterThan(2)
    } finally {
      h.tmp.cleanup()
    }
  })

  it('exchanges some songs for new ones once a day when all is full', async () => {
    let now = Date.parse('2026-12-20')
    const songs = many('happy', 40, { releasedAt: '2026-12-01' })
    const h = host(songs, () => ({}), { now: () => now })
    try {
      await h.svc.stock(undefined, 500)
      const full = h.here.size
      await h.svc.stock(undefined, 500)
      expect(h.here.size).toBe(full)
      now += 86_400_000
      await h.svc.stock(undefined, 500)
      expect(h.here.size).toBe(full + 1)
    } finally {
      h.tmp.cleanup()
    }
  })
})

describe.skipIf(NO_FFMPEG)('listening by measurement', () => {
  const make = (file: string, source: string): string => {
    ffmpeg(['-f', 'lavfi', '-i', source, '-c:a', 'libmp3lame', '-b:a', '64k', file])
    return file
  }

  it('hears silence, a missing side and half a file', async () => {
    const tmp = makeTempDir('rf-quality-')
    try {
      const at = (n: string) => path.join(tmp.dir, `${n}.mp3`)
      const good = await measureSound(FFMPEG_BIN, make(at('good'), 'aevalsrc=0.3*sin(2*PI*330*t)|0.3*sin(2*PI*331*t):d=40')) // prettier-ignore
      expect(good.seconds).toBeCloseTo(40, 0)
      expect(good.lufs).toBeGreaterThan(-20)
      expect(faultOf(good, 40)).toBeUndefined()
      expect(faultOf(good, 200)).toBe('cut short')
      const side = await measureSound(FFMPEG_BIN, make(at('side'), 'aevalsrc=0.3*sin(2*PI*330*t)|0:d=40')) // prettier-ignore
      expect(faultOf(side, 40)).toBe('one side missing')
      const gaps = await measureSound(FFMPEG_BIN, make(at('gaps'), "aevalsrc='0.3*sin(2*PI*330*t)*lt(mod(t,10),6)':d=40")) // prettier-ignore
      expect(gaps.silence).toBeCloseTo(0.4, 1)
      expect(faultOf(gaps, 40)).toBe('mostly silence')
      const none = await measureSound(FFMPEG_BIN, make(at('none'), 'anullsrc=d=40'))
      expect(faultOf(none, 40)).toBe('too quiet')
    } finally {
      tmp.cleanup()
    }
  })

  it('remembers across restarts what it heard, and which songs were no good', async () => {
    const tmp = makeTempDir('rf-heard-')
    try {
      const song = path.join(tmp.dir, 'song.mp3')
      make(song, "aevalsrc='(0.05+0.4*gt(t,20))*sin(2*PI*110*t)*exp(-9*mod(t,0.5))':d=44")
      const quiet = path.join(tmp.dir, 'quiet.mp3')
      make(quiet, 'anullsrc=d=44')
      const open = () =>
        new MusicLibrary({
          dir: path.join(tmp.dir, 'music'),
          ffmpeg: FFMPEG_BIN,
          sources: [
            new FakeSource('fake', [
              sourceTrack({ id: 'fake:good', duration: 30_000_000 }),
              sourceTrack({ id: 'fake:quiet', title: 'Q', duration: 44_000_000 }),
            ]),
          ],
          fetch: scriptedFetch({
            'https://cdn.example.org/fake%3Agood': readFileSync(song),
            'https://cdn.example.org/fake%3Aquiet': readFileSync(quiet),
          }).fetch,
        })
      const lib = open()
      const ask = { terms: 'x', tags: [], limit: 5 }
      await lib.search(ask)
      await lib.analyze('fake:good')
      expect(await lib.inspect('fake:good')).toBeUndefined()
      const heard = await lib.describe('fake:good')
      expect(heard).toMatchObject({ analyzed: true, bpm: 120 })
      // The catalogue said 30 s.
      expect(heard!.duration / 1e6).toBeCloseTo(44, 0)
      expect(heard!.beat).toBeGreaterThan(0.6)
      expect(heard!.lift).toBeGreaterThan(10)
      expect(JSON.stringify(heard)).not.toContain('lufs')
      await lib.analyze('fake:quiet')
      expect(await lib.inspect('fake:quiet')).toBe('too quiet')

      const again = open()
      expect(await again.describe('fake:good')).toEqual(heard)
      expect((await again.search(ask)).tracks.map((t) => t.id)).toEqual(['fake:good'])
      expect(again.refused('fake:quiet')).toBe('too quiet')
      expect(existsSync(path.join(tmp.dir, 'music', 'refused.json'))).toBe(true)
    } finally {
      tmp.cleanup()
    }
  })
})
