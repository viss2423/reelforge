import { MusicMood } from '@reelforge/core'
import { describe, expect, it, vi } from 'vitest'
import { MusicLibrary, MusicService } from '../../src/music/index.ts'
import { dedupeTracks, rankTracks } from '../../src/music/rank.ts'
import { searchCatalogue } from '../../src/music/sources/catalogue.ts'
import { makeTempDir } from '../ai/helpers.ts'
import { FakeSource, sourceTrack } from './helpers.ts'

const song = (id: string, title: string, artist = 'संगीत') => sourceTrack({ id, title, artist })

describe('finding a recording', () => {
  const songs = [
    song('one:1', 'दिल'),
    song('two:1', 'दाल'),
    song('two:2', 'दिल!'),
    song('three:1', 'दिल', 'गीत'),
    song('four:1', '夜', '山'),
    song('four:2', '海', '山'),
    song('five:1', 'Cafe\u0301'),
    song('five:2', 'Café'),
    song('six:1', '🌙'),
    song('six:2', '🔥'),
  ]
  it('keeps distinct titles, vowel marks and artists, and collapses equivalent spellings', () => {
    expect(dedupeTracks(songs).map((t) => t.id)).toEqual([
      'one:1',
      'two:1',
      'three:1',
      'four:1',
      'four:2',
      'five:1',
      'six:1',
      'six:2',
    ])
  })
  it.each([
    ['दाल', 'two:1'],
    ['海', 'four:2'],
    ['गीत', 'three:1'],
  ])('looks up %s by title or artist', (terms, id) => {
    expect(
      searchCatalogue(songs, { terms, limit: 20, tags: [] }, Date.now()).map((t) => t.id),
    ).toEqual([id])
    expect(rankTracks(songs, { vibe: terms, duration: 30_000_000, hasSpeech: false })[0]?.id).toBe(
      id,
    )
  })
})

describe('background music stocking', () => {
  it('stops at the target without downloading extra tracks after each restart', async () => {
    const tmp = makeTempDir('rf-stock-')
    try {
      const source = new FakeSource('fake', [])
      const search = vi
        .spyOn(source, 'search')
        .mockImplementation(async (q) =>
          Array.from({ length: 6 }, (_, i) => sourceTrack({ id: 'fake:' + q.terms + ':' + i })),
        )
      let now = Date.UTC(2026, 10, 2)
      const setup = () => {
        const svc = new MusicService({
          dir: tmp.dir,
          ffmpeg: 'unused',
          sources: [source],
          now: () => now,
        })
        const cached = vi
          .spyOn(svc.library, 'searchCached')
          .mockResolvedValue([sourceTrack({ id: 'local:a', analyzed: true })])
        vi.spyOn(svc.library, 'toWire').mockImplementation(async (ts) => ts.map((t) => ({ ...t })))
        const analyze = vi.spyOn(svc.library, 'analyze').mockResolvedValue({
          bpm: 120,
          beats: [],
          downbeats: [],
          envelope: [],
          energy: 0.6,
          ms: 1,
        })
        return { svc, analyze, cached }
      }
      const first = setup()
      first.analyze.mockRejectedValueOnce(new Error('upstream unavailable'))
      expect(await first.svc.stock(undefined, 1)).toBe(MusicMood.options.length)
      expect(first.analyze).toHaveBeenCalledTimes(MusicMood.options.length + 1)
      expect(new Set(first.analyze.mock.calls.map(([id]) => id)).size).toBe(
        MusicMood.options.length + 1,
      )
      const restart = setup()
      expect(await restart.svc.stock(undefined, 1)).toBe(0)
      expect(restart.analyze).not.toHaveBeenCalled()
      expect(search).toHaveBeenCalledTimes(MusicMood.options.length)
      now += 86_400_000
      expect(await restart.svc.stock(undefined, 1)).toBe(MusicMood.options.length)
      const short = setup()
      short.cached.mockResolvedValue([
        sourceTrack({ id: 'local:short', analyzed: true, duration: 5_000_000 }),
      ])
      expect(await short.svc.stock(undefined, 1)).toBe(MusicMood.options.length)
    } finally {
      tmp.cleanup()
    }
  })

  it('gives stocked songs better beats, but not while the host has work', async () => {
    const tmp = makeTempDir('rf-refine-')
    try {
      let busy = true
      const svc = new MusicService({
        dir: tmp.dir,
        ffmpeg: 'unused',
        sources: [new FakeSource('fake', [])],
        busy: () => busy,
      })
      const songs = ['a', 'b'].map((x) => sourceTrack({ id: `local:${x}`, analyzed: true }))
      vi.spyOn(svc.library, 'searchCached').mockResolvedValue(songs)
      vi.spyOn(svc.library, 'toWire').mockImplementation(async (ts) => ts.map((t) => ({ ...t })))
      vi.spyOn(svc.library, 'refined').mockImplementation(async (id) => id === 'local:a')
      const refine = vi.spyOn(svc.library, 'refine').mockResolvedValue({
        bpm: 120,
        beats: [],
        downbeats: [],
        envelope: [],
        energy: 0.6,
        ms: 1,
      })
      await svc.stock(undefined, 1)
      expect(refine).not.toHaveBeenCalled()
      busy = false
      await svc.stock(undefined, 1)
      expect(refine.mock.calls.map(([id]) => id)).toEqual(['local:b'])
    } finally {
      tmp.cleanup()
    }
  })

  it('asks a server that does not answer once, not once per song, and again after a rest', async () => {
    const tmp = makeTempDir('rf-dead-')
    try {
      let now = Date.UTC(2026, 11, 23)
      const asked: string[] = []
      const source = new FakeSource('fake', [])
      vi.spyOn(source, 'search').mockImplementation(async (q) =>
        Array.from({ length: 6 }, (_, i) =>
          sourceTrack({
            id: `fake:${q.terms}:${i}`,
            title: `${q.terms} ${i}`,
            audioUrl: `https://dead.example.org/${encodeURIComponent(q.terms)}/${i}.mp3`,
          }),
        ),
      )
      const svc = new MusicService({
        dir: tmp.dir,
        ffmpeg: 'unused',
        sources: [source],
        now: () => now,
        fetch: async (input) => {
          asked.push(String(input instanceof Request ? input.url : input))
          throw new TypeError('fetch failed')
        },
      })
      await svc.stock(undefined, 1)
      expect(asked).toHaveLength(1)
      now += 4 * 60_000
      await svc.stock(undefined, 1)
      expect(asked).toHaveLength(1)
      now += 2 * 60_000
      await svc.stock(undefined, 1)
      expect(asked).toHaveLength(2)
      // The second failure rests it for longer.
      now += 6 * 60_000
      await svc.stock(undefined, 1)
      expect(asked).toHaveLength(2)
    } finally {
      tmp.cleanup()
    }
  })

  it('gives up a download that goes silent, but not one that is only slow', async () => {
    const tmp = makeTempDir('rf-silent-')
    try {
      const body = (parts: number, everyMs: number, ends: boolean) => {
        let sent = 0
        return new ReadableStream<Uint8Array>({
          async pull(c) {
            if (sent === parts) return ends ? c.close() : new Promise(() => undefined)
            await new Promise((r) => setTimeout(r, everyMs))
            sent++
            c.enqueue(new Uint8Array(64))
          },
        })
      }
      const library = new MusicLibrary({
        dir: tmp.dir,
        ffmpeg: 'unused',
        sources: [
          new FakeSource('fake', [
            sourceTrack({ id: 'fake:slow', audioUrl: 'https://a.example.org/slow.mp3' }),
            sourceTrack({ id: 'fake:silent', audioUrl: 'https://b.example.org/silent.mp3' }),
          ]),
        ],
        stallMs: 1_000,
        fetch: async (url, init) => {
          const silent = String(url instanceof Request ? url.url : url).includes('silent')
          const stream = body(silent ? 1 : 5, 250, !silent)
          const piped = stream.pipeThrough(new TransformStream(), { signal: init!.signal! })
          return new Response(piped, { headers: { 'content-type': 'audio/mpeg' } })
        },
      })
      await library.search({ terms: 'x', tags: [], limit: 5 })
      await expect(library.ensureAudio('fake:slow')).resolves.toMatch(/audio\.mp3$/)
      await expect(library.ensureAudio('fake:silent')).rejects.toThrow(/stopped answering/)
      expect([library.resting('fake:slow'), library.resting('fake:silent')]).toEqual([false, true])
    } finally {
      tmp.cleanup()
    }
  })
})
