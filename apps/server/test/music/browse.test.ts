/** The song list: what a category shows, and in which order. */
import type { LibraryTrack } from '@reelforge/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MusicService } from '../../src/music/index.ts'
import type { SourceTrack } from '../../src/music/types.ts'
import { makeTempDir } from '../ai/helpers.ts'
import { FakeSource, sourceTrack } from './helpers.ts'

const tmp = makeTempDir('rf-browse-')
afterEach(() => tmp.cleanup())

const host = (songs: SourceTrack[], ready: Record<string, Partial<LibraryTrack>> = {}) => {
  const svc = new MusicService({
    dir: tmp.dir,
    ffmpeg: 'unused',
    // Equal songs take turns from day to day.
    now: () => Date.parse('2026-12-25'),
    sources: [new FakeSource('fake', songs)],
  })
  vi.spyOn(svc.library, 'toWire').mockImplementation(async (ts) =>
    ts.map((t) => (ready[t.id] ? { ...t, analyzed: true, cached: true, ...ready[t.id] } : t)),
  )
  return async (q: Partial<Parameters<MusicService['search']>[0]>) =>
    (await svc.search({ limit: 20, ...q })).tracks.map((t) => t.id)
}
const song = (id: string, tags: string[], over: Partial<SourceTrack> = {}) =>
  sourceTrack({ id: `fake:${id}`, title: id, artist: id, tags, ...over })

describe('a category of songs', () => {
  it('does not take club music for cinematic because its uploader said so', async () => {
    const search = host([
      song('club', ['house', 'cinematic', 'epic', 'orchestral'], { popularity: 1 }),
      song('game', ['chiptune', 'cinematic', 'epic', 'orchestral'], { popularity: 1 }),
      song('score', ['cinematic', 'epic', 'orchestral']),
    ])
    expect((await search({ mood: 'cinematic' }))[0]).toBe('fake:score')
  })

  it('starts with songs the host has, when they fit about as well', async () => {
    const search = host(
      [song('far', ['happy'], { popularity: 1 }), song('here', ['happy']), song('other', ['doom'])],
      {
        'fake:here': {},
        'fake:other': {},
      },
    )
    expect((await search({ mood: 'upbeat' }))[0]).toBe('fake:here')
  })

  it('goes by the style first, and looks for words within it', async () => {
    const search = host([
      song('name', ['pop'], { title: 'Indian Summer' }),
      song('raga', ['raga'], { title: 'Rain' }),
      song('style', ['indian'], { title: 'Love' }),
      song('rain', ['pop'], { title: 'Rain' }),
    ])
    expect((await search({ genre: 'indian' })).slice(0, 2)).toEqual(['fake:style', 'fake:name'])
    // Not every song called Rain: the Indian one.
    const both = await search({ genre: 'indian', q: 'rain' })
    expect(both[0]).toBe('fake:raga')
    expect(both).not.toContain('fake:rain')
  })

  it('shows nothing rather than songs that have nothing to do with the name asked for', async () => {
    const search = host([song('Night Drive', ['house']), song('Morning', ['lofi'])])
    expect(await search({ q: 'Tum Hi Ho' })).toEqual([])
    expect(await search({ q: 'drive' })).toEqual(['fake:Night Drive'])
    // An occasion is not in the name of a song, but in its style.
    expect(await search({ q: 'gym' })).toEqual([])
    expect(await search({ q: 'party' })).toEqual(['fake:Night Drive'])
  })

  it('prefers songs without singing where somebody speaks', async () => {
    const search = host([
      song('sung', ['happy'], { instrumental: false, popularity: 1 }),
      song('played', ['happy'], { instrumental: true }),
    ])
    expect((await search({ mood: 'upbeat', speech: '1' }))[0]).toBe('fake:played')
  })
})
