/** The order of Trending's songs, and the regions picked from the computer's time zone. */
import { describe, expect, it } from 'vitest'
import { reelFirst } from '../../src/trends/platform-mix.ts'
import { regionsFor } from '../../src/trends/sources/regions.ts'

const song = (text: string, ...platforms: ('instagram' | 'tiktok' | 'x')[]) => ({ text, platforms })

describe('reelFirst', () => {
  it('reel platforms, then charts, then Christmas songs', () => {
    const order = reelFirst([
      song('Snowman', 'instagram'),
      song('All I Want for Christmas Is You'),
      song('Aeroplane'),
      song('Vogue', 'tiktok'),
      song('Ashke'),
    ]).map((x) => x.text)
    expect(order).toEqual([
      'Vogue',
      'Aeroplane',
      'Ashke',
      'Snowman',
      'All I Want for Christmas Is You',
    ])
  })

  it('a chart full of Christmas songs keeps only a few of them', () => {
    const many = Array.from({ length: 30 }, (_, i) => song(`Christmas song ${i}`))
    expect(reelFirst([...many, song('Luxury')])).toHaveLength(9)
  })
})

describe('regionsFor', () => {
  it('adds the country the computer is in', () => {
    expect(regionsFor('Asia/Kolkata').map((r) => r.code)).toContain('IN')
    expect(regionsFor('Nowhere/Land').length).toBeGreaterThan(0)
  })
})
