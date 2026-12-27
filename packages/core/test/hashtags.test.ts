import { describe, expect, it } from 'vitest'
import { MAX_HASHTAGS, reelHashtags, type PictureOccasion } from '../src/index.ts'

const read = (subjects: string[][], occasion?: PictureOccasion) => ({
  pictures: subjects.map((s) => ({ read: { subjects: s } })),
  ...(occasion ? { occasion } : {}),
})
const TODAY = ['lastminuteshopping', 'jordan11', 'spongecake', 'carnival', 'beachvibes']

describe('hashtags for a reel', () => {
  it('say what is in the pictures, and never only what is trending', () => {
    const tram = read([['train', 'street'], ['train'], ['building'], ['street']], 'city')
    expect(reelHashtags({ read: tram, trending: TODAY })).toEqual([
      '#citylife',
      '#ontherails',
      '#streetphotography',
    ])
    // Nothing is known: none, whatever is trending or the model thought of.
    expect(reelHashtags({ trending: TODAY, suggested: ['viral', 'fyp'] })).toEqual([])
    expect(reelHashtags({ read: read([[], [], []]), trending: TODAY })).toEqual([])
  })

  it('take a trending one that is about the same thing, and not one that only begins alike', () => {
    const beach = read([['beach', 'sea'], ['beach'], ['sea'], ['beach']], 'beach')
    expect(reelHashtags({ read: beach, trending: TODAY })).toContain('#beachvibes')
    const cars = read([['car'], ['car'], ['car'], ['car']])
    expect(reelHashtags({ read: cars, trending: TODAY })).toEqual(['#cars'])
  })

  it('take from the language model what fits and leave the rest', () => {
    const dogs = read([['dog'], ['dog'], ['dog', 'snow'], ['dog']], 'pets')
    const tags = reelHashtags({
      read: dogs,
      suggested: ['#puppylove', '#fyp', '#mondaymotivation'],
    })
    expect(tags).toContain('#puppylove')
    expect(tags).not.toContain('#fyp')
    expect(tags).not.toContain('#mondaymotivation')
  })

  it('do not go by one picture among many, unless it can be nothing else', () => {
    const one = read([['dog'], ['dog'], ['dog'], ['cat']], 'pets')
    expect(reelHashtags({ read: one })).not.toContain('#catsofinstagram')
    const party = read([['crowd'], ['crowd'], ['people'], ['people'], ['cake'], ['table']], 'party')
    expect(reelHashtags({ read: party })).toEqual(['#party'])
    const bride = read([['bride'], ['people'], ['people'], ['garden'], ['henna'], ['people']])
    expect(reelHashtags({ read: bride }).slice(0, 2)).toEqual(['#indianwedding', '#wedding'])
  })

  it('go by what the creator wrote', () => {
    const tags = reelHashtags({
      written: ['Our hike above Zermatt'],
      suggested: ['zermatt', 'reels'],
      trending: TODAY,
    })
    expect(tags).toEqual(['#hiking', '#zermatt'])
  })

  it('are never more than a few', () => {
    const all = ['beach', 'sea', 'waves', 'boat', 'sunset', 'pool', 'lake', 'river']
    const tags = reelHashtags({
      read: read([all, all, all, all], 'beach'),
      suggested: ['beachday', 'oceanview', 'sunsetlover', 'boatday'],
      trending: ['beachvibes', 'beachlook', 'beachhair'],
    })
    expect(tags).toHaveLength(MAX_HASHTAGS)
    expect(new Set(tags).size).toBe(tags.length)
  })
})
