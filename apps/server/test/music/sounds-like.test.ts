import { describe, expect, it } from 'vitest'
import type { LibraryTrack } from '@reelforge/core'
import {
  beatGridFit,
  camelot,
  keyMatch,
  rankTracks,
  trendSimilarity,
} from '../../src/music/rank.ts'
import { soundProfile } from '../../src/trends/sounds.ts'

const track = (over: Partial<LibraryTrack>): LibraryTrack => ({
  id: 'x',
  source: 'openverse',
  title: 'Track',
  artist: 'Someone',
  licence: { code: 'cc0', name: 'CC0', attributionRequired: false },
  duration: 120_000_000,
  tags: [],
  genres: [],
  cached: false,
  analyzed: true,
  ...over,
})

describe('"sounds like" a trending song (metadata only)', () => {
  it('tempo: ±4 % or half/double lines the beat grids up', () => {
    expect(beatGridFit(124, 124)).toBe(1)
    expect(beatGridFit(128, 124)).toBe(1) // +3.2 %
    expect(beatGridFit(62, 124)).toBe(1) // half time
    expect(beatGridFit(250, 124)).toBe(1) // double time
    expect(beatGridFit(132, 124)).toBeLessThan(0.6) // +6.5 %: grids drift
    expect(beatGridFit(90, 124)).toBe(0)
  })

  it('key: same, relative and Camelot neighbours are compatible', () => {
    expect(camelot('A minor')).toBe('8A')
    expect(camelot('C♯m')).toBe('12A')
    expect(keyMatch('C', 'C')).toBe(1)
    expect(keyMatch('C', 'Am')).toBe(0.85) // relative minor
    expect(keyMatch('C', 'G')).toBe(0.7) // one fifth away
    expect(keyMatch('C', 'F#')).toBe(0.25)
    expect(keyMatch(undefined, 'C')).toBe(0.5)
  })

  it('Last.fm tags and key steer the match; the profile carries them', () => {
    const profile = soundProfile({
      title: 'Last Christmas',
      artist: 'Wham!',
      bpm: 107,
      measured: true,
      weight: 1,
      key: 'D',
      tags: ['christmas', 'synthpop', '80s'],
    })
    expect(profile).toMatchObject({ key: 'D', tags: ['christmas', 'synthpop', '80s'] })
    const synth = track({ id: 'synth', bpm: 108, key: 'D', tags: ['synthpop', '80s'], energy: 0.6 })
    const trap = track({ id: 'trap', bpm: 140, key: 'F#', tags: ['trap'], energy: 0.9 })
    expect(trendSimilarity(synth, profile)).toBeGreaterThan(0.85)
    expect(trendSimilarity(trap, profile)).toBeLessThan(0.4)
    const ranked = rankTracks([trap, synth], {
      duration: 30_000_000,
      hasSpeech: false,
      trend: [profile],
    })
    expect(ranked[0]!.id).toBe('synth')
    expect(ranked[0]!.reasons[0]).toBe('sounds like Last Christmas')
  })
})
