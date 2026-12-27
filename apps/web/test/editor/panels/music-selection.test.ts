import { importFirst } from '@/editor/panels/ai/autoedit/song.ts'
import { makeAsset } from '../../fixtures.ts'
import { describe, expect, it, vi } from 'vitest'
import {
  musicOver,
  parseTrends,
  type MusicPort,
  type Trends,
  type TrendingSound,
} from '@/editor/panels/ai/autoedit/ports.ts'
import { buildsUp, quickFirst, suggestMusic } from '@/editor/panels/ai/autoedit/selection.ts'
import { vibeById } from '@/editor/panels/ai/autoedit/style.ts'

const options = { target: 15_000_000, hasSpeech: false, vibe: vibeById('chill') }
const song = {
  title: 'Almost Home',
  artist: 'Ellis',
  bpm: 99,
  mood: 'chill',
  energy: 0.48,
  genre: 'jazz',
}
const feed = parseTrends({
  topics: [{ text: 'Coast road' }],
  items: [
    {
      ref: 'live/coast',
      trend: 'Coast road',
      collection: 'templates',
      musicHint: { title: 'Almost Home \u2014 Ellis', bpm: 102 },
    },
  ],
  ideas: [
    {
      topic: 'Coast road',
      title: 'Sea views',
      template: 'live/coast',
      hooks: ['My route'],
      shots: ['One', 'Two'],
    },
  ],
  sounds: [
    { title: 'First', mood: 'energetic', bpm: 99 },
    { title: 'Slow', mood: 'chill', bpm: 70 },
    song,
  ],
})!
const signal = new AbortController().signal

describe('music for Auto Edit', () => {
  it('uses the idea template tempo, enriching its named song from the actual chart feed', async () => {
    expect(feed.topics).toEqual([{ name: 'Coast road' }])
    expect(feed.templates[0]).toMatchObject({ trend: 'Coast road', collection: 'templates' })
    expect(feed.ideas?.[0]).toMatchObject({ template: 'live/coast', shots: ['One', 'Two'] })
    const suggest = vi.fn<MusicPort['suggest']>(async () => [])
    const onReference = vi.fn<(s: TrendingSound) => void>()
    await suggestMusic(
      { suggest },
      { ...options, topic: 'Sea views', trends: Promise.resolve(feed), onReference },
      signal,
    )
    expect(suggest).toHaveBeenCalledWith(
      expect.objectContaining({ sound: { ...song, bpm: 102 }, fast: true, analyze: 0 }),
      signal,
    )
    expect(onReference).toHaveBeenCalledWith(
      expect.objectContaining({ name: song.title, artist: song.artist, bpm: 102 }),
    )
  })
  it('picks the closest tempo in the selected mood, never blindly the top chart song', async () => {
    const suggest = vi.fn<MusicPort['suggest']>(async () => [])
    await suggestMusic({ suggest }, { ...options, trends: Promise.resolve(feed) }, signal)
    expect(suggest.mock.calls[0]![0].sound).toEqual(song)
  })
  it('keeps a licensed title and artist match ahead of different artists or remixes', async () => {
    const suggest = vi.fn<MusicPort['suggest']>(async () => [
      { id: 'other', title: song.title, artist: 'Someone else', license: 'CC BY' },
      { id: 'mix', title: song.title + ' Remix', artist: song.artist, license: 'CC BY' },
      { id: 'match', title: '  Almost  home ', artist: 'ELLIS', license: 'CC BY' },
    ])
    const found = await suggestMusic({ suggest }, { ...options, musicHint: song }, signal)
    expect(found.map((t) => t.id)).toEqual(['match', 'other', 'mix'])
    expect(found.filter((t) => t.exactMatch)).toHaveLength(1)
  })
  it('preserves an explicit mood or song ahead of automatic matching', async () => {
    const suggest = vi.fn<MusicPort['suggest']>(async () => [])
    const input = { ...options, musicHint: song, trends: new Promise<Trends>(() => {}) }
    await suggestMusic({ suggest }, { ...input, mood: 'romantic' }, signal)
    expect(suggest.mock.calls[0]![0].mood).toBe('romantic')
    expect(suggest.mock.calls[0]![0].sound).toBeUndefined()
    await suggestMusic(
      { suggest },
      { ...input, song: { title: 'One', artist: 'Three', bpm: 137, use: 'similar' } },
      signal,
    )
    expect(suggest.mock.calls[1]![0].sound).toEqual({ title: 'One', artist: 'Three', bpm: 137 })
  })
  it('treats a tempo-only template as a tempo request without inventing a recording', async () => {
    const suggest = vi.fn<MusicPort['suggest']>(async () => [])
    const onReference = vi.fn<(s: TrendingSound) => void>()
    await suggestMusic(
      { suggest },
      { ...options, musicHint: { title: 'Any track at ~100 BPM', bpm: 100 }, onReference },
      signal,
    )
    expect(suggest.mock.calls[0]![0]).toMatchObject({ mood: 'chill', targetBpm: 100 })
    expect(suggest.mock.calls[0]![0].sound).toBeUndefined()
    expect(onReference).not.toHaveBeenCalled()
  })
  it('maps descriptive tempo cues to a nearby chart sound and preserves the template tempo', async () => {
    const suggest = vi.fn<MusicPort['suggest']>(async () => [])
    const onReference = vi.fn<(s: TrendingSound) => void>()
    await suggestMusic(
      { suggest },
      {
        ...options,
        musicHint: { title: 'Soft jazz, ~101 BPM' },
        trends: Promise.resolve(feed),
        onReference,
      },
      signal,
    )
    expect(suggest.mock.calls[0]![0].sound).toEqual({ ...song, bpm: 101 })
    expect(onReference).toHaveBeenCalledWith(expect.objectContaining({ name: 'Almost Home' }))
  })
  it('tries another recording if the first import is unplayable', async () => {
    const tracks = [
      { id: 'bad', title: 'Invalid' },
      { id: 'ok', title: 'Real audio' },
    ]
    const music: MusicPort = {
      suggest: async () => tracks,
      import: async (track) => ({
        asset: makeAsset({
          id: track.id,
          kind: track.id === 'bad' ? 'image' : 'audio',
          duration: 30_000_000,
        }),
      }),
    }
    expect((await importFirst({ music }, tracks, signal, 15_000_000))?.track.id).toBe('ok')
  })
  it('retries a stalled automatic import but preserves the full timeout for the last pick', async () => {
    const stall = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(stall.signal)
    try {
      const tracks = [
        { id: 'stuck', title: 'Stalled' },
        { id: 'ok', title: 'Local' },
      ]
      const calls: AbortSignal[] = []
      const music: MusicPort = {
        suggest: async () => tracks,
        import: async (t, s) => {
          calls.push(s!)
          if (t.id === 'stuck')
            return new Promise<never>((_, reject) =>
              s!.addEventListener('abort', () => reject(s!.reason), { once: true }),
            )
          return { asset: makeAsset({ id: t.id, kind: 'audio', duration: 30_000_000 }) }
        },
      }
      const pending = importFirst({ music }, tracks, signal, 15_000_000)
      stall.abort()
      expect((await pending)?.track.id).toBe('ok')
      expect(calls[1]).toBe(signal)
      expect(timeout).toHaveBeenCalledOnce()
    } finally {
      timeout.mockRestore()
    }
  })
  it('falls back on a slow feed and cancels without starting library work', async () => {
    vi.useFakeTimers()
    try {
      const suggest = vi.fn<MusicPort['suggest']>(async () => [])
      const input = { ...options, trends: new Promise<Trends>(() => {}) }
      const pending = suggestMusic({ suggest }, input, signal)
      await vi.advanceTimersByTimeAsync(125)
      await pending
      expect(suggest.mock.calls[0]![0]).toMatchObject({ mood: 'chill', order: 'trend', limit: 5 })
      const stop = new AbortController()
      const next = suggestMusic({ suggest }, input, stop.signal)
      stop.abort(new Error('Stopped'))
      await expect(next).rejects.toThrow('Stopped')
      expect(suggest).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('prefers a fast song for many short shots, but not one that does not fit', () => {
    const t = (id: string, bpm: number, score: number) => ({ id, title: id, bpm, score })
    const ids = (...l: ReturnType<typeof t>[]) => quickFirst(l).map((x) => x.id)
    expect(ids(t('slow', 84, 0.8), t('fast', 124, 0.75))).toEqual(['fast', 'slow'])
    expect(ids(t('fits', 84, 0.8), t('techno', 130, 0.4))).toEqual(['fits', 'techno'])
  })

  it('wants music that builds up for quick, hard and handmade reels only', () => {
    const reel = { length: 10_000_000, pictures: 6, hasSpeech: false, style: 'natural' as const }
    expect(buildsUp(reel)).toBe(false)
    expect(buildsUp({ ...reel, pictures: 8 })).toBe(true)
    expect(buildsUp({ ...reel, style: 'beatdrop' })).toBe(true)
    expect(buildsUp({ ...reel, words: 'a handmade collage' })).toBe(true)
    expect(buildsUp({ ...reel, pictures: 8, hasSpeech: true })).toBe(false)
    expect(buildsUp({ ...reel, length: 3_000_000, pictures: 3 })).toBe(false)
  })

  it('asks the host for it and passes on where the music opens up', async () => {
    const section = { start: 14_000_000, end: 24_000_000, rise: 19_000_000 }
    const request = vi.fn<(method: string, path: string, opts?: object) => Promise<never>>(
      async () => ({ asset: makeAsset(), section }) as never,
    )
    const music = musicOver(request)
    const got = await music.import({ id: 'x:1', title: 'x' }, signal, 10_000_000, true)
    expect(got.section).toEqual(section)
    expect(request.mock.calls[0]![2]).toMatchObject({ body: { build: true, length: 10_000_000 } })
    const suggest = vi.fn<MusicPort['suggest']>(async () => [])
    await suggestMusic({ suggest }, { ...options, build: true }, signal)
    expect(suggest.mock.calls[0]![0]).toMatchObject({ build: true })
  })

  it('asks for what goes with the pictures, and lets a chosen song or mood go first', async () => {
    const wish = { mood: 'romantic' as const, styles: [['love'], ['folk']], not: ['techno'] }
    const suggest = vi.fn<MusicPort['suggest']>(async () => [])
    const trends = Promise.resolve(feed)
    await suggestMusic({ suggest }, { ...options, wish, trends }, signal)
    expect(suggest.mock.calls[0]![0]).toMatchObject(wish)
    // The style of today's hit says nothing about these pictures.
    expect(suggest.mock.calls[0]![0]).not.toHaveProperty('sound')

    for (const own of [{ song: { ...song, use: 'similar' as const } }, { mood: 'energetic' }]) {
      suggest.mockClear()
      await suggestMusic({ suggest }, { ...options, wish, trends, ...own }, signal)
      expect(suggest.mock.calls[0]![0]).not.toHaveProperty('styles')
    }
  })
})
