/** Songs the app takes by itself, and those only somebody who asks gets. */
import { describe, expect, it } from 'vitest'
import { MusicService } from '../../src/music/index.ts'
import type { SourceTrack } from '../../src/music/types.ts'
import { rude, unasked } from '../../src/music/unasked.ts'
import { makeTempDir } from '../ai/helpers.ts'
import { FakeSource, sourceTrack } from './helpers.ts'

const song = (id: string, over: Partial<SourceTrack> = {}) =>
  sourceTrack({ id: `fake:${id}`, title: id, artist: id, ...over })

describe('songs nobody asked for', () => {
  it('are English, Indian or instrumental, and never explicit', () => {
    const by = (over: Partial<SourceTrack>) => unasked(song(JSON.stringify(over), over))
    expect(by({ title: 'Home Again' })).toBe(true)
    expect(by({ title: 'El Dorado' })).toBe(true)
    expect(by({ title: 'आज से', tags: ['hindi'] })).toBe(true)
    expect(by({ title: 'Там, где сны' })).toBe(false)
    expect(by({ title: 'Там, где сны', tags: ['instrumental'] })).toBe(true)
    expect(by({ title: 'La palabra del pueblo' })).toBe(false)
    expect(by({ title: 'Home Again', tags: ['spanish'] })).toBe(false)
    expect(by({ title: 'Home Again', tags: ['explicit', 'instrumental'] })).toBe(false)
    expect(rude({ title: 'Two Bitches', artist: 'x', tags: [], genres: [] })).toBe(true)
    expect(rude({ title: 'Peacock in Essex', artist: 'x', tags: [], genres: [] })).toBe(false)
  })

  it('are chosen for a reel that way too; a language somebody names is found', async () => {
    const tmp = makeTempDir('rf-unasked-')
    const all = [
      song('Bitch Please', { tags: ['happy', 'spanish'], popularity: 1 }),
      song('La palabra del pueblo', { tags: ['happy', 'spanish'], popularity: 0.9 }),
      song('Porch', { tags: ['happy'], popularity: 0.1 }),
    ]
    const svc = new MusicService({
      dir: tmp.dir,
      ffmpeg: 'unused',
      sources: [Object.assign(new FakeSource('fake', all), { searchTtlMs: 0 })],
    })
    const ask = async (over: object) =>
      (
        await svc.suggest({ exclude: [], duration: 15_000_000, limit: 5, analyze: 0, ...over })
      ).tracks.map((t) => t.title)
    try {
      expect(await ask({ mood: 'upbeat' })).toEqual(['Porch'])
      expect(await ask({ vibe: 'spanish', asked: 'words' })).toEqual(['La palabra del pueblo'])
    } finally {
      tmp.cleanup()
    }
  })
})
