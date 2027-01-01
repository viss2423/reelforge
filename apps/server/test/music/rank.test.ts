import type { LibraryTrack } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import {
  dedupeTracks,
  rankTracks,
  sameAgain,
  scoreTrack,
  styleFit,
  tempoMatch,
} from '../../src/music/rank.ts'

const track = (over: Partial<LibraryTrack> & { id: string }): LibraryTrack => ({
  source: 'x',
  title: over.id,
  artist: 'A',
  licence: { code: 'by', name: 'CC BY 4.0', attributionRequired: true },
  duration: 120_000_000,
  tags: [],
  genres: [],
  cached: false,
  analyzed: false,
  ...over,
})

const q = { duration: 30_000_000, hasSpeech: false }

describe('tempoMatch', () => {
  it('treats half and double time as matches', () => {
    expect(tempoMatch(120, 120)).toBe(1)
    expect(tempoMatch(60, 120)).toBe(1)
    expect(tempoMatch(240, 120)).toBe(1)
    expect(tempoMatch(126, 120)).toBeGreaterThan(0.6)
    expect(tempoMatch(90, 120)).toBe(0)
  })
})

describe('rankTracks', () => {
  it('prefers mood matches, the target tempo and long-enough tracks', () => {
    const ranked = rankTracks(
      [
        track({ id: 'slow', tags: ['calm'], bpm: 70 }),
        track({ id: 'match', tags: ['energetic', 'edm'], bpm: 128 }),
        track({ id: 'short', tags: ['energetic', 'edm'], bpm: 128, duration: 12_000_000 }),
      ],
      { ...q, mood: 'energetic', targetBpm: 128 },
    )
    expect(ranked.map((t) => t.id)).toEqual(['match', 'short', 'slow'])
    expect(ranked[0]!.reasons).toContain('128 BPM')
    expect(ranked[0]!.reasons).toContain('energetic')
  })

  it('with speech, instrumentals beat vocal tracks', () => {
    const ranked = rankTracks(
      [track({ id: 'vocal', tags: ['vocals'] }), track({ id: 'inst', instrumental: true })],
      { ...q, hasSpeech: true },
    )
    expect(ranked[0]!.id).toBe('inst')
    expect(ranked[0]!.reasons).toContain('instrumental')
  })

  it('prefers licences without attribution, all else equal', () => {
    const cc0 = track({
      id: 'cc0',
      licence: { code: 'cc0', name: 'CC0 1.0', attributionRequired: false },
    })
    const ranked = rankTracks([track({ id: 'by' }), cc0], q)
    expect(ranked[0]!.id).toBe('cc0')
    expect(ranked[0]!.reasons).toContain('no credit needed')
    expect(ranked[1]!.reasons[0]).toMatch(/credit in caption/)
  })

  it('uses analysed energy against the mood', () => {
    const calm = scoreTrack(track({ id: 'a', energy: 0.3 }), { ...q, mood: 'chill' })
    const loud = scoreTrack(track({ id: 'b', energy: 0.95 }), { ...q, mood: 'chill' })
    expect(calm.score).toBeGreaterThan(loud.score)
  })

  it('scores stay within 0..1 and ties keep source order', () => {
    const ranked = rankTracks([track({ id: '1' }), track({ id: '2' })], q)
    expect(ranked.map((t) => t.id)).toEqual(['1', '2'])
    for (const t of ranked) expect(t.score).toBeGreaterThanOrEqual(0)
    for (const t of ranked) expect(t.score).toBeLessThanOrEqual(1)
  })
})

describe('dedupeTracks', () => {
  it('drops the same recording from a second source', () => {
    const out = dedupeTracks([
      track({ id: 'openverse:1', title: 'Night Drive!', artist: 'DJ X' }),
      track({ id: 'jamendo:9', title: 'night drive', artist: 'dj x' }),
      track({ id: 'jamendo:10', title: 'Night Drive (Instrumental)', artist: 'DJ X' }),
      track({ id: 'openverse:1', title: 'other' }),
    ])
    expect(out.map((t) => t.id)).toEqual(['openverse:1', 'jamendo:10'])
  })
})

describe('trend order', () => {
  const trend = [
    {
      title: 'Club Hit',
      bpm: 126,
      genre: 'Dance',
      mood: 'energetic' as const,
      energy: 0.85,
      weight: 1,
    },
  ]
  it('ranks the track most similar to a trending sound first and says why', () => {
    const slow = track({ id: 'slow', bpm: 80, tags: ['ambient'], energy: 0.2 })
    const club = track({ id: 'club', bpm: 125, tags: ['dance', 'electronic'], energy: 0.8 })
    const plain = rankTracks([club, slow], { ...q, mood: 'chill' })
    expect(plain[0]!.id).toBe('slow')
    const ranked = rankTracks([slow, club], { ...q, mood: 'chill', trend })
    expect(ranked[0]!.id).toBe('club')
    expect(ranked[0]!.trendMatch).toMatchObject({ title: 'Club Hit' })
    expect(ranked[0]!.trendMatch!.similarity).toBeGreaterThan(0.8)
    expect(ranked[0]!.reasons[0]).toBe('sounds like Club Hit')
  })
  it('does not attach a chart name to a weak match or to a profile without musical evidence', () => {
    const slow = track({ id: 'slow', bpm: 80, tags: ['ambient'], energy: 0.2 })
    const unknown = { title: 'Recently named', artist: 'Guest', weight: 1 }
    expect(scoreTrack(slow, { ...q, trend: [unknown] })).toEqual(scoreTrack(slow, q))
    const weak = scoreTrack(slow, { ...q, trend: [unknown, ...trend] })
    expect(weak.trendMatch).toBeUndefined()
    expect(weak.reasons.join(' ')).not.toContain('sounds like')
    const club = track({ id: 'club', bpm: 126, tags: ['dance', 'electronic'], energy: 0.8 })
    expect(scoreTrack(club, { ...q, trend: [unknown, ...trend] }).trendMatch?.title).toBe(
      'Club Hit',
    )
  })

  it('leaves scores alone without trending sounds', () => {
    const t = track({ id: 'a', bpm: 120 })
    expect(scoreTrack(t, { ...q, trend: [] })).toEqual(scoreTrack(t, q))
  })
})

describe('choice', () => {
  const song = (id: string, artist: string, over = {}) =>
    track({ id, artist, tags: ['dark'], genres: ['metal'], ...over })

  it('does not fill the top with one artist when another fits as well', () => {
    const r = rankTracks(
      [song('a:1', 'One'), song('a:2', 'One'), song('a:3', 'One'), song('a:4', 'Two')],
      { ...q, mood: 'dark' },
    )
    expect(r.slice(0, 2).map((t) => t.artist)).toEqual(['One', 'Two'])
    expect(r).toHaveLength(4)
  })

  it('reads a genre from what the song is, not from its title', () => {
    const r = rankTracks(
      [
        song('a:1', 'One', { title: 'Gingerbread House', tags: [], genres: ['rock'] }),
        song('a:2', 'Two', { title: 'Tonight', tags: [], genres: ['house'] }),
      ],
      { ...q, genre: 'house' },
    )
    expect(r[0]!.id).toBe('a:2')
  })

  it('wants a clear beat where the reel is cut to one, and not for a calm reel', () => {
    const songs = [
      track({ id: 'x:free', beat: 0.1, bpm: 125, artist: 'a', tags: ['upbeat', 'calm'] }),
      track({ id: 'x:beat', beat: 0.8, bpm: 125, artist: 'b', tags: ['upbeat', 'calm'] }),
    ]
    const q = { duration: 30_000_000, hasSpeech: false }
    const score = (over: object) =>
      Object.fromEntries(rankTracks(songs, { ...q, ...over }).map((t) => [t.id, t.score]))
    const upbeat = score({ mood: 'upbeat' })
    expect(upbeat['x:beat']! - upbeat['x:free']!).toBeGreaterThan(0.08)
    const calm = score({ mood: 'chill' })
    expect(calm['x:beat']).toBeCloseTo(calm['x:free']!, 3)
  })
})

describe('styles from the pictures', () => {
  const wish = {
    styles: [['romantic', 'love'], ['acoustic', 'folk'], ['piano']],
    not: ['techno', 'chiptune', 'christmas'],
  }
  const love = track({ id: 'love', tags: ['love', 'acoustic'], releasedAt: '2024-05-01', bpm: 84 })
  const folk = track({ id: 'folk', tags: ['folk'], releasedAt: '2023-05-01', bpm: 100 })
  const game = track({
    id: 'game',
    tags: ['chiptune', 'upbeat', 'love'],
    releasedAt: '2025-01-01',
    bpm: 128,
  })
  const club = track({ id: 'club', tags: ['techno', 'upbeat'], releasedAt: '2025-01-01', bpm: 128 })

  it('lead over the tempo of the hit of the day', () => {
    const trend = [
      { title: 'Hit', artist: 'B', bpm: 128, genre: 'techno', mood: 'upbeat', energy: 0.9 },
    ]
    const base = { ...q, mood: 'upbeat' as const, trend: trend as never }
    const songs = [club, game, folk, love]
    expect(
      rankTracks(songs, { ...base, ...wish })
        .map((t) => t.id)
        .slice(0, 2),
    ).toEqual(expect.arrayContaining(['love', 'folk']))
    // Without them the club track wins: what put techno under a wedding.
    expect(['club', 'game']).toContain(rankTracks(songs, base)[0]!.id)
  })

  it('counts more than the mood word, and tells good songs apart', () => {
    const happy = track({
      id: 'happy',
      tags: ['upbeat', 'happy', 'positive', 'piano'],
      bpm: 118,
      releasedAt: '2026-11-01',
    })
    const [a, b] = rankTracks([happy, { ...love, bpm: 118, releasedAt: '2026-11-01' }], {
      ...q,
      mood: 'upbeat',
      ...wish,
      now: Date.parse('2026-12-01'),
    })
    expect(a!.id).toBe('love')
    expect(a!.score).toBeGreaterThan(b!.score)
  })

  it('takes a song that fits before one that only has the tempo', () => {
    const fast = track({ id: 'fast', tags: ['upbeat', 'energetic'], bpm: 132 })
    const slow = track({ id: 'slow', tags: ['folk'], bpm: 97 })
    const quick = { ...q, ...wish, mood: 'upbeat' as const, targetBpm: 132 }
    expect(rankTracks([fast, slow], quick)[0]!.id).toBe('slow')
  })

  it('takes an old song that fits before one of this week that does not, and of two that fit the newer', () => {
    const now = Date.parse('2026-12-27')
    const week = track({ id: 'week', tags: ['pop'], bpm: 118, releasedAt: '2026-12-24' })
    const old = track({ id: 'old', tags: ['folk'], bpm: 90, releasedAt: '2017-05-01' })
    const late = track({ id: 'late', tags: ['folk'], bpm: 90, releasedAt: '2026-12-01' })
    for (const mood of ['upbeat', 'romantic', undefined] as const) {
      const reel = { ...q, ...wish, ...(mood ? { mood } : {}), now }
      expect(rankTracks([week, old], reel)[0]!.id).toBe('old')
      expect(rankTracks([old, late], reel)[0]!.id).toBe('late')
    }
  })

  it('finds a carol by its title, out of any reel that did not ask', () => {
    const carol = track({ id: 'c', title: 'A Christmas Night', tags: ['love', 'folk'] })
    expect(styleFit(carol, wish)).toBeLessThan(0)
    expect(styleFit(carol, { ...wish, not: [] })).toBeGreaterThan(0)
  })

  it('gives the next reel another artist and another kind of music', () => {
    const last = track({ id: 'last', artist: 'P', tags: ['deephouse', 'house'] })
    const same = track({ id: 'same', artist: 'P', tags: ['deephouse', 'house'], bpm: 122 })
    const other = track({ id: 'other', artist: 'Q', tags: ['funk'], bpm: 118 })
    const styles = [['house', 'funk']]
    const first = (unlike?: LibraryTrack) =>
      rankTracks([same, other], { ...q, styles, not: [], unlike })[0]!.id
    expect(first(last)).toBe('other')
    expect(sameAgain(same, last)).toBeGreaterThan(sameAgain(other, last))
    // Not so much that an unfitting song wins.
    const wrong = track({ id: 'wrong', artist: 'Z', tags: ['techno'] })
    expect(rankTracks([wrong, same], { ...q, styles, not: ['techno'], unlike: last })[0]!.id).toBe(
      'same',
    )
  })

  it('takes the sitar song of 2014 for an Indian celebration, not the newest house', () => {
    const sitar = track({
      id: 'sitar',
      tags: ['sitar', 'upbeat', 'cinematic', 'epic', 'orchestral', 'synth', 'electronic'],
      releasedAt: '2014-11-17',
      bpm: 97,
    })
    const house = track({
      id: 'house',
      tags: ['house', 'afro', 'upbeat'],
      releasedAt: '2026-11-25',
      bpm: 126,
      energy: 0.91,
    })
    const ranked = rankTracks([house, sitar], {
      ...q,
      mood: 'upbeat',
      styles: [['dhol', 'sitar'], ['tabla'], ['indian']],
      not: [],
      now: Date.parse('2026-12-26'),
    })
    expect(ranked[0]!.id).toBe('sitar')
  })

  it('brings a fitting song of some reels ago before one that does not fit, never the last one', () => {
    const others = Array.from({ length: 11 }, (_, i) => `h${i}`)
    const misfit = track({ id: 'misfit', tags: ['reggae'], releasedAt: '2008-01-01', bpm: 84 })
    const first = (heard: string[]) =>
      rankTracks([misfit, love, folk], { ...q, ...wish, heard })[0]!.id
    expect(first([])).toBe('love')
    expect(first(['love', ...others])).toBe('folk')
    expect(first(['folk', ...others.slice(1), 'love'])).toBe('love')
  })

  it('still knows what fits when every fitting song was on several reels', () => {
    const misfit = track({ id: 'misfit', tags: ['reggae'], releasedAt: '2008-01-01', bpm: 84 })
    const used = new Map([
      ['love', 5],
      ['folk', 4],
    ])
    expect(rankTracks([misfit, love, folk], { ...q, ...wish, used })[0]!.id).toBe('love')
  })

  it('takes the newer of two songs that fit equally, in soft styles too', () => {
    const now = Date.parse('2026-12-26')
    const styles = [['lofi', 'jazz'], ['chill']]
    const at = (year: number, tag = 'lofi') =>
      track({
        id: `${tag}${year}`,
        artist: `A${year}`,
        tags: [tag],
        bpm: 84,
        releasedAt: `${year}-06-01`,
      })
    const order = (...l: LibraryTrack[]) =>
      rankTracks(l, { ...q, mood: 'chill', styles, not: [], now }).map((t) => t.id)
    expect(order(at(2019), at(2023), at(2025))).toEqual(['lofi2025', 'lofi2023', 'lofi2019'])
    // New does not make up for a style that does not fit.
    expect(order(at(2019), at(2026, 'rock'))[0]).toBe('lofi2019')
    // Nobody knows how old it is: after one that is known to be of today, before one of 2006.
    const { releasedAt: _, ...undated } = at(2000, 'jazz')
    expect(order({ ...undated, id: 'undated' }, at(2025))[0]).toBe('lofi2025')
  })

  it('believes a song with one style more than one tagged with all of them', () => {
    const styles = [['jazz', 'soul'], ['funk']]
    const fit = (tags: string[]) => styleFit(track({ id: tags.join(), tags }), { styles, not: [] })
    const every = [
      'jazz',
      'soul',
      'funk',
      'electro',
      'hiphop',
      'reggae',
      'lounge',
      'ambient',
      'house',
      'folk',
    ]
    expect(fit(['jazz'])).toBeGreaterThan(fit(every))
  })

  it('takes a dated song only when nothing newer fits as well, but old jazz is fine', () => {
    const styles = [['house', 'jazz']]
    const at = (tag: string, year: string) =>
      styleFit(track({ id: tag + year, tags: [tag], releasedAt: `${year}-01-01` }), {
        styles,
        not: [],
      })
    expect(at('house', '2006')).toBeLessThan(at('house', '2022'))
    expect(at('jazz', '2006')).toBeGreaterThan(at('house', '2006'))
  })
})
