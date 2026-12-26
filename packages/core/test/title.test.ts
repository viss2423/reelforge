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
    expect(title('order', 'bride', 'bride', 'people', 'table', 'cake')).toBe('and then cake')
    expect(title('order', 'table', 'pizza', 'salad', 'fruit', 'coffee')).toBe('coffee last')
  })

  it('says nothing that is not so', () => {
    // The other way round, or back again at the end.
    expect(title('order', 'sunset', 'child', 'waves', 'boat', 'beach')).toBeUndefined()
    expect(title('order', 'beach', 'waves', 'sunset', 'sunset', 'beach')).not.toBe(
      'beach until sunset',
    )
    // A cake in the middle is not how it ends.
    expect(
      title('order', 'bride', 'bride', 'people', 'cake', 'table', 'people', 'hands'),
    ).toBeUndefined()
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
})
