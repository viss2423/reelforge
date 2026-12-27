import { expect, it } from 'vitest'
import { fingerprintPlan, pictureFingerprintPlan, withoutDoubles } from '../src/fingerprint.ts'

const text = (s: string) => new TextEncoder().encode(s)
const A = '0F8FAD5B-D9CB-469F-A165-70867728950E'
const B = '7C9E6679-7425-40DE-944B-E07FC1F90AE7'

/** What of a file counts, as text. */
const counts = (s: string): string => {
  const plan = pictureFingerprintPlan(s.length, text(s))!
  return plan.prefix + plan.ranges.map(([a, b]) => s.slice(a, b)).join('')
}

it('everything of a photo counts but the UUID it got when it was picked', () => {
  const photo = (id: string, picture = 'picture', date = '2026:12-24') =>
    `notes-${date}-${id}--more-${picture}`
  expect(counts(photo(A))).toBe(counts(photo(B)))
  expect(counts(photo(A))).toContain('--more-picture')
  expect(counts(photo(A))).not.toBe(counts(photo(A, 'picturf')))
  expect(counts(photo(A))).not.toBe(counts(photo(A, 'picture', '2026:12-25')))
  expect(counts(`${A}${B}x`)).toBe(counts(`${B}${A}x`))
})

it('a photo without one is known by its own fingerprint', () => {
  for (const s of ['', 'picture', `-${A.slice(1)}`, `${A.slice(0, 35)}G`, A.slice(0, 35)])
    expect(pictureFingerprintPlan(s.length, text(s))).toBeUndefined()
})

it('large photos are read in parts, none of them twice or not at all', () => {
  const size = 9 * 1024 * 1024
  const head = new Uint8Array(4096)
  head.set(text(A), 2100)
  const { ranges } = pictureFingerprintPlan(size, head)!
  expect(ranges[0]).toEqual([0, 2100])
  expect(ranges[1]![0]).toBe(2136)
  const [, ...rest] = ranges
  expect(rest.slice(1).map(([start]) => start)).toEqual(rest.slice(0, -1).map(([, end]) => end))
  expect(ranges.at(-1)![1]).toBe(size)
  expect(Math.max(...ranges.map(([a, b]) => b - a))).toBeLessThanOrEqual(4 * 1024 * 1024)
  expect(fingerprintPlan(size).ranges).toHaveLength(3)
})

it('of doubles the first one is shown, and everything else', () => {
  const a = (id: string, createdAt: string, picture?: string) => ({
    id,
    createdAt,
    ...(picture ? { picture } : {}),
  })
  const list = [
    a('new', '3', 'x'),
    a('old', '1', 'x'),
    a('other', '2', 'y'),
    a('p', '1'),
    a('q', '1'),
  ]
  expect(withoutDoubles(list).map((x) => x.id)).toEqual(['old', 'other', 'p', 'q'])
})
