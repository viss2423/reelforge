import { describe, expect, it } from 'vitest'
import { fontUrlsToLoad } from './fonts.ts'

const file = (family: string, name: string) => ({ family, url: `/fonts/${family}/${name}.ttf?v=1` })

describe('fontUrlsToLoad', () => {
  it('adds the faces of a family in file-name order, as the export reads them', () => {
    const fonts = [
      file('Inter', 'Inter-Regular'),
      file('Inter', 'Inter-SemiBold'),
      file('Inter', 'Inter-ExtraBold'),
      file('Anton', 'Anton-Regular'),
    ]
    expect(fontUrlsToLoad(['inter'], fonts, new Set())).toEqual([
      '/fonts/Inter/Inter-ExtraBold.ttf?v=1',
      '/fonts/Inter/Inter-Regular.ttf?v=1',
      '/fonts/Inter/Inter-SemiBold.ttf?v=1',
    ])
    expect(fontUrlsToLoad(['Inter'], fonts, new Set([fonts[0]!.url]))).toHaveLength(2)
  })
})
