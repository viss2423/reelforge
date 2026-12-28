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
      await svc.stock()
      expect(refine).not.toHaveBeenCalled()
      busy = false
      await svc.stock()
      expect(refine.mock.calls.map(([id]) => id)).toEqual(['local:b'])
    } finally {
      tmp.cleanup()
    }
  })

  it('gives a quick reel, of songs that fit equally well, one that opens up in the middle', async () => {
    const tmp = makeTempDir('rf-build-')
    try {
      const svc = new MusicService({
        dir: tmp.dir,
        ffmpeg: 'unused',
        sources: [],
        // (Which of two equal songs comes first changes from day to day.)
        now: () => Date.UTC(2026, 11, 27),
      })
      const level = Array<number>(600).fill(-12)
      const opens = level.map((db, i) => (i < 20 ? -60 : i < 240 ? -22 : db))
      const songs: Record<string, number[]> = {
        'x:level': level,
        'x:opens': opens,
        'x:other': opens,
      }
      const tracks = Object.keys(songs).map((id) =>
        sourceTrack({
          id,
          analyzed: true,
          artist: id,
          tags: id === 'x:other' ? ['funeral'] : ['happy', 'pop'],
        }),
      )
      vi.spyOn(svc.library, 'searchCached').mockResolvedValue(tracks)
      vi.spyOn(svc.library, 'toWire').mockImplementation(async (ts) => ts.map((t) => ({ ...t })))
      vi.spyOn(svc.library, 'describe').mockImplementation(async (id) =>
        tracks.find((t) => t.id === id)!,
      )
      vi.spyOn(svc.library, 'analyze').mockImplementation(async (id) => ({
        bpm: 120,
        beats: Array.from({ length: 120 }, (_, i) => i * 500_000),
        downbeats: Array.from({ length: 30 }, (_, i) => i * 2_000_000),
        envelope: songs[id]!,
        energy: 0.6,
        ms: 1,
      }))
      const ask = async (build: boolean) => {
        const { tracks: out } = await svc.suggest({
          styles: [['happy', 'pop']],
          not: ['funeral'],
          duration: 10_000_000,
          fast: true,
          build,
        })
        return out.map((t) => [t.id, t.section!.rise])
      }
      expect(await ask(false)).toEqual([
        ['x:level', undefined],
        ['x:opens', undefined],
        ['x:other', undefined],
      ])
      // The one that does not fit stays last, however well it builds up.
      expect(await ask(true)).toEqual([
        ['x:opens', 24_000_000],
        ['x:level', undefined],
        ['x:other', 24_000_000],
      ])
    } finally {
      tmp.cleanup()
    }
  })

  it('asks a server that does not answer once, not once per song, and again after a rest', async () => {
    const tmp = makeTempDir('rf-dead-')
    try {
      let now = Date.UTC(2026, 11, 23)
      const asked: string[] = []
      const source = new FakeSource(
        'fake',
        ['happy', 'dark', 'jazz', 'rock', 'piano'].map((tag) =>
          sourceTrack({
            id: `fake:${tag}`,
            tags: [tag],
            artist: tag,
            audioUrl: `https://dead.example.org/${tag}.mp3`,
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
      await svc.stock()
      expect(asked).toHaveLength(1)
      now += 4 * 60_000
      await svc.stock()
      expect(asked).toHaveLength(1)
      now += 2 * 60_000
      await svc.stock()
      expect(asked).toHaveLength(2)
      // The second failure rests it for longer.
      now += 6 * 60_000
      await svc.stock()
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
