/** Reels in a row get different songs; an old one is better than none. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { httpMusic } from '@/editor/panels/ai/autoedit/httpPorts.ts'
import { recentIdeas, recentSongs, rememberIdea } from '@/editor/panels/ai/autoedit/ports.ts'

const library = ['a', 'b', 'c'].map((id) => ({ id, title: id }))

const host = () => {
  const asked: { exclude: string[]; avoid: string[] }[] = []
  vi.spyOn(api, 'request').mockImplementation((async (
    _method: string,
    url: string,
    init: { body: { exclude?: string[]; avoid?: string[]; trackId?: string } },
  ) => {
    if (url.endsWith('/import')) return { asset: { id: `asset-${init.body.trackId}` } }
    const { exclude = [], avoid = [] } = init.body
    asked.push({ exclude, avoid })
    return { tracks: library.filter((t) => ![...exclude, ...avoid].includes(t.id)) }
  }) as never)
  return asked
}

afterEach(() => vi.restoreAllMocks())

describe('songs for the next reel', () => {
  it('each reel gets another song until all have been used', async () => {
    host()
    const got: string[] = []
    for (let i = 0; i < 3; i++) {
      const [best] = await httpMusic.suggest({ duration: 15_000_000, hasSpeech: false })
      await httpMusic.import(best!)
      got.push(best!.id)
    }
    expect(got).toEqual(['a', 'b', 'c'])
    expect(recentSongs()).toEqual(['c', 'b', 'a'])
    expect(
      (await httpMusic.suggest({ duration: 15_000_000, hasSpeech: false })).map((t) => t.id),
    ).toEqual(['a', 'b', 'c'])
  })

  it('a song kept out by the request stays out', async () => {
    const asked = host()
    await httpMusic.import({ id: 'b', title: 'b' })
    expect(
      (await httpMusic.suggest({ duration: 15_000_000, hasSpeech: false, exclude: ['a'] })).map(
        (t) => t.id,
      ),
    ).toEqual(['c'])
    expect(asked).toEqual([{ exclude: ['a'], avoid: ['b'] }])
  })
})

describe('ideas for the next reel', () => {
  it('knows the last ones, one for each reel, whatever it tried on the way', () => {
    rememberIdea('one', 'chapters')
    rememberIdea('two', 'pulse')
    rememberIdea('two', 'closer')
    expect(recentIdeas()).toEqual(['closer', 'chapters'])
    for (const reel of ['three', 'four']) rememberIdea(reel, 'match')
    expect(recentIdeas()).toEqual(['match', 'match', 'closer'])
    localStorage.setItem('rf.recentIdeas', '[["five","story"],7]')
    expect(recentIdeas()).toEqual([])
  })
})
