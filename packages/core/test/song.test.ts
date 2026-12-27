import { describe, expect, it } from 'vitest'
import { songScene, songWish, type PictureRead, type ReelRead } from '../src/index.ts'

const read = (o: Partial<PictureRead>): PictureRead =>
  ({
    v: 1,
    seen: true,
    light: 'day',
    shot: 'medium',
    moods: {},
    subjects: [],
    occasions: {},
    ...o,
  }) as PictureRead
const reel = (...reads: Partial<PictureRead>[]): ReelRead =>
  ({
    pictures: reads.map((r, i) => ({ assetId: `a${i}`, read: read(r), group: i })),
    moods: Object.entries(reads[0]!.moods ?? {}).map(([mood, share]) => ({ mood, share })),
    sure: 0.5,
  }) as unknown as ReelRead
const all = (n: number, r: Partial<PictureRead>) => reel(...Array.from({ length: n }, () => r))

describe('the song that goes with the pictures', () => {
  // What the picture model said about real sets of photos (means of the set).
  it('knows what is going on', () => {
    const { wedding, ...rest } = {
      family: 0.65,
      party: 0.55,
      wedding: 0.53,
      sport: 0.47,
      hike: 0.43,
    }
    expect(songScene(all(8, { occasions: { ...rest, wedding } }))).toBe('wedding')
    expect(songScene(all(8, { occasions: rest }))).not.toBe('wedding')
    expect(
      songScene(all(6, { subjects: ['crowd'], occasions: { sport: 0.89, party: 0.87 } })),
    ).toBe('concert')
    expect(songScene(all(8, { light: 'night', occasions: { party: 0.63, city: 0.58 } }))).toBe(
      'night',
    )
    expect(songScene(all(8, { occasions: { hike: 0.89, sport: 0.33 } }))).toBe('hike')
    expect(songScene(all(8, { occasions: { beach: 0.45, hike: 0.42 } }))).toBe('travel')
    expect(
      songScene(all(8, { occasions: { sport: 0.27, party: 0.23, food: 0.18 } })),
    ).toBeUndefined()
    expect(
      songScene(
        reel({ subjects: ['sari'] }, { subjects: ['henna'] }, { occasions: { wedding: 0.9 } }),
      ),
    ).toBe('festival')
  })

  it('puts no song about heartbreak under a wedding, unless it is asked for', () => {
    const wedding = all(4, { occasions: { wedding: 0.8 } })
    expect(songWish(wedding).not).toEqual(expect.arrayContaining(['pain', 'heartbreak', 'tears']))
    expect(songWish(wedding, 'about heartbreak').not).not.toContain('heartbreak')
    expect(songWish(all(4, { subjects: ['stage'], occasions: { party: 0.8 } })).not).toEqual(
      expect.arrayContaining(['chill', 'tropical']),
    )
  })

  it('puts nothing sad under playful pets and nothing calm under a concert', () => {
    const pets = all(4, { occasions: { pets: 0.9 }, moods: { playful: 0.6 } })
    expect(songWish(pets).not).toContain('sad')
    expect(songWish(pets, undefined, 'chill').not).toContain('sad')
    expect(songWish(all(4, { subjects: ['stage'], occasions: { party: 0.8 } })).not).toContain(
      'calm',
    )
    // A wedding takes a tender song the catalogues call sad.
    expect(songWish(all(4, { occasions: { wedding: 0.8 } })).not).not.toContain('sad')
  })

  it('has a mood for a celebration, and none of the comedy for a playful dog', () => {
    const feast = songWish(reel({ subjects: ['sari'] }, { subjects: ['henna'] }, {}))
    expect(feast.mood).toBe('upbeat')
    expect(feast.not).toEqual(expect.arrayContaining(['raga', 'guzheng']))
    expect(songWish(all(4, { occasions: { pets: 0.9 }, moods: { playful: 0.6 } })).mood).toBe(
      'upbeat',
    )
    expect(songWish(all(4, { occasions: { pets: 0.9 } })).not).toContain('sexy')
    // Somebody's own words about the mood win.
    expect(songWish(all(4, { occasions: { pets: 0.9 } }), 'dreamy').mood).not.toBe('upbeat')
  })

  it('takes one lamp at night for a lamp', () => {
    const night = { light: 'night' as const, occasions: { city: 0.6 } }
    expect(songScene(reel({ ...night, subjects: ['oil lamps'] }, night, night))).toBe('night')
  })

  it('asks for a love song at a wedding and never for a video game', () => {
    const w = songWish(all(8, { occasions: { wedding: 0.6 }, moods: { joyful: 0.4 } }))
    expect(w.styles[0]).toContain('love')
    expect(w.not).toEqual(expect.arrayContaining(['techno', 'chiptune', 'comedy', 'christmas']))
    expect(w.mood).toBe('upbeat')
  })

  it('listens to the words before the pictures', () => {
    const dogs = all(4, { occasions: { pets: 0.9 }, moods: { playful: 0.6 } })
    expect(songWish(dogs, 'our wedding day').styles[0]).toContain('love')
    const own = songWish(dogs, 'phonk edit of my dog')
    expect(own.styles[0]).toEqual(['phonk'])
    // Asked for by name: allowed, whatever the pictures are.
    const loud = songWish(dogs, 'techno')
    expect(loud.styles[0]).toEqual(['techno'])
    expect(loud.not).not.toContain('techno')
    expect(songWish(dogs).not).toContain('techno')
  })

  it('keeps the style somebody chose, and takes what suits the pictures from it', () => {
    const cat = all(27, { light: 'indoor', occasions: { pets: 0.9 }, moods: { playful: 0.5 } })
    const soft = songWish(cat, undefined, 'chill')
    expect(soft.mood).toBe('chill')
    expect(soft.styles[0]).toEqual(expect.arrayContaining(['funk', 'lofi', 'indiepop']))
    expect(soft.styles[0]).not.toContain('deephouse')
    expect(soft.not).toContain('techno')
    // Hype was asked for: a hike does not forbid it.
    const loud = songWish(all(8, { occasions: { hike: 0.9 } }), undefined, 'energetic')
    expect(loud.not).not.toContain('trap')
    expect(loud.styles[0]).toContain('trap')
    // Pictures that say nothing leave the style as it is.
    expect(songWish(all(3, { seen: false }), undefined, 'lofi').styles[0]).toContain('lofi')
  })

  it('asks for an easy song of today when the pictures say nothing', () => {
    const w = songWish(all(3, { seen: false }))
    expect(w.mood).toBeUndefined()
    expect(w.styles[0]).toContain('indiepop')
    expect(w.not).toEqual(expect.arrayContaining(['techno', 'chiptune', 'christmas']))
  })
})
