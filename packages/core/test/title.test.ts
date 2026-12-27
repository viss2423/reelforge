import { expect, it } from 'vitest'
import { READ_VERSION, titleOf, type PictureRead, type ReelRead } from '../src/index.ts'

const said = (...sure: (number | undefined)[]): string | undefined => {
  const pictures = sure.map((wedding, i) => ({
    assetId: `p${i}`,
    group: i,
    read: {
      v: READ_VERSION,
      seen: true,
      subjects: ['cat'],
      occasions: wedding === undefined ? {} : { wedding },
    } as unknown as PictureRead,
  }))
  const reel: ReelRead = { sure: 0, moods: [], pictures }
  return titleOf(
    reel,
    pictures.map((p) => p.assetId),
  )
}

it('names a wedding when nearly every picture shows it, the first one too', () => {
  expect(said(0.9, 0.8, 0.2, 0.9, 0.7)).toBe('the wedding')
  expect(said(0.3, 0.8, 0.9, 0.9, 0.7)).toBeUndefined()
  expect(said(0.9, 0.8, 0.2, 0.1, 0.7)).toBeUndefined()
  expect(said(0.9, 0.9)).toBeUndefined()
})

it('does not say what everybody sees', () => {
  expect(said(undefined, undefined, undefined, undefined)).toBeUndefined()
})
