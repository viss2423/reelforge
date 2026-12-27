import { describe, expect, it } from 'vitest'
import { READ_VERSION, titleOf, type PictureRead, type ReelRead } from '../src/index.ts'

const reel = (...things: string[]): ReelRead => ({
  sure: 0,
  moods: [],
  pictures: things.map((s, i) => ({
    assetId: `p${i}`,
    group: i,
    read: { v: READ_VERSION, seen: true, subjects: s.split(' ') } as unknown as PictureRead,
  })),
})
const title = (about: 'order' | 'whole', ...things: string[]) => {
  const r = reel(...things)
  return titleOf(
    r,
    r.pictures.map((p) => p.assetId),
    about,
  )
}

describe('titleOf', () => {
  it('says what the pictures do in their order', () => {
    expect(title('order', 'beach', 'waves', 'child', 'boat', 'sunset')).toBe('beach until sunset')
    expect(title('order', 'forest', 'river', 'people', 'snow', 'snow')).toBe('forest, then snow')
    expect(title('order', 'bride', 'bride', 'people', 'cake', 'table')).toBe('and then cake')
    expect(title('order', 'table', 'pizza', 'salad', 'fruit', 'coffee')).toBe('coffee last')
  })

  it('says nothing that is not so', () => {
    // The other way round, or back again at the end.
    expect(title('order', 'sunset', 'child', 'waves', 'boat', 'beach')).toBeUndefined()
    expect(title('order', 'beach', 'waves', 'sunset', 'sunset', 'beach')).not.toBe(
      'beach until sunset',
    )
    // Half is not most, and all of them goes without saying.
    expect(title('whole', 'dog', 'cat', 'dog', 'cat')).toBeUndefined()
    expect(title('whole', 'dog', 'dog', 'dog', 'dog')).toBeUndefined()
    expect(title('whole', 'dog', 'dog', 'dog', 'cat')).toBe('mostly dogs, some cats')
    expect(title('whole', 'horse', 'horse', 'horse', 'street')).toBe('mostly horses')
    expect(title('whole', 'neon', 'neon', 'neon', 'street')).toBeUndefined()
    // Not over the one picture it is not true of.
    expect(title('whole', 'street', 'horse', 'horse', 'horse')).toBeUndefined()
  })

  it('has none for pictures it cannot say anything about', () => {
    expect(title('order', 'people', 'table', 'person', 'shop')).toBeUndefined()
    expect(title('whole', 'people', 'people', 'people', 'shop')).toBeUndefined()
    expect(title('order', 'beach', 'sunset')).toBeUndefined()
  })

  it('names a wedding when nearly every picture shows it, the first one too', () => {
    const said = (...sure: number[]) => {
      const r = reel(...sure.map(() => 'people'))
      r.pictures.forEach((p, i) => (p.read!.occasions = { wedding: sure[i]! }))
      return titleOf(
        r,
        r.pictures.map((p) => p.assetId),
        'whole',
      )
    }
    expect(said(0.9, 0.8, 0.2, 0.9, 0.7)).toBe('the wedding')
    expect(said(0.3, 0.8, 0.9, 0.9, 0.7)).toBeUndefined()
    expect(said(0.9, 0.8, 0.2, 0.1, 0.7)).toBeUndefined()
  })
})
