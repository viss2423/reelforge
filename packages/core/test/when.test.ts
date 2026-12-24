import { describe, expect, it } from 'vitest'
import {
  dateOf,
  makeConcepts,
  READ_VERSION,
  readReel,
  reelOfParts,
  type Asset,
  type PictureRead,
} from '../src/index.ts'
import { asset } from './helpers.ts'

const read = (i: number): PictureRead => ({
  v: READ_VERSION,
  seen: true,
  palette: [{ hex: ['#3366aa', '#aa3344', '#44aa55'][i % 3]!, share: 0.7 }],
  warmth: 0,
  contrast: 0.5,
  brightness: 0.5,
  colour: 0.5,
  light: 'day',
  shot: i % 2 ? 'wide' : 'medium',
  motion: 0.3,
  moods: {},
  subjects: [],
  occasions: {},
  stages: {},
  quality: 0.5,
})
const photos = (...taken: (string | undefined)[]): Asset[] =>
  taken.map((t, i) =>
    asset({ kind: 'image', width: 3024, height: 4032, read: read(i), ...(t ? { taken: t } : {}) }),
  )
const TRIP = [
  '2026-10-15T09:00:00',
  '2026-10-14T18:30:00',
  '2026-10-15T11:20:00',
  '2026-10-14T17:00:00',
  '2026-10-15T19:45:00',
  '2026-10-14T19:10:00',
]
const o = { target: 15_000_000, style: 'natural', seed: 1 } as const

describe('a reel whose pictures know when they were taken', () => {
  it('can be told as it happened, with a new chapter for a new day', () => {
    const images = photos(...TRIP)
    const chapters = makeConcepts(readReel(images)!, o).find((c) => c.id === 'chapters')!
    const at = new Map(images.map((a) => [a.id, a.taken!]))
    const days = chapters.shots.map((s) => at.get(s.assetId)!.slice(0, 10))
    expect(days).toEqual(days.toSorted())
    const next = days.findIndex((d) => d.endsWith('15'))
    expect(chapters.shots[next]!.turn).toBe(true)
    expect(chapters.shots).toHaveLength(6)
  })

  it('has no such order when one of them does not know, or all are of one moment', () => {
    const idea = (images: Asset[]) =>
      makeConcepts(readReel(images)!, o).some((c) => c.id === 'chapters')
    expect(idea(photos(...TRIP))).toBe(true)
    expect(idea(photos(...TRIP.slice(1), undefined))).toBe(false)
    expect(idea(photos(...TRIP.map((_, i) => `2026-10-14T18:30:0${i}`)))).toBe(false)
  })

  it('knows the parts of a recording by their own time', () => {
    const images = photos(...TRIP)
    const video = asset({ kind: 'video', read: read(1), taken: '2026-10-14T18:00:00' })
    const all = Object.fromEntries([...images, video].map((a) => [a.id, a]))
    const parts = reelOfParts(
      [
        ...images.map((a) => ({ assetId: a.id, start: 0, end: 2_000_000 })),
        { assetId: video.id, start: 90_000_000, end: 92_000_000 },
        { assetId: video.id, start: 0, end: 2_000_000 },
      ],
      all,
    )!
    const times = parts.reel.pictures.filter((p) => p.moving).map((p) => p.taken!)
    expect(Math.abs(times[0]! - times[1]!)).toBe(90_000)
  })
})

describe('the date on the album', () => {
  const date = (locale: string, ...taken: (string | undefined)[]) =>
    dateOf(readReel(photos(...taken))!, locale)?.replaceAll(/[\u2009\u202f\u00a0]/g, ' ')

  it('as it is written on this device', () => {
    expect(date('en-GB', ...TRIP)).toMatch(/^14\s?–\s?15 October$/)
    expect(date('en-US', ...TRIP)).toMatch(/^October 14\s?–\s?15$/)
    expect(date('de', ...TRIP)).toMatch(/^14\.\s?–\s?15\. Oktober$/)
  })

  it('a night out is one day, also after midnight', () => {
    const night = ['2026-10-14T22:00:00', '2026-10-14T23:40:00', '2026-10-15T02:15:00']
    expect(date('en-GB', ...night, '2026-10-15T03:30:00')).toBe('14 October')
  })

  it('months or years for longer, and none where one is missing', () => {
    const far = [
      '2026-05-01T12:00:00',
      '2026-05-09T12:00:00',
      '2026-06-01T12:00:00',
      '2026-10-01T12:00:00',
    ]
    expect(date('en-GB', ...far)).toMatch(/^May\s?–\s?October 2026$/)
    expect(date('en-GB', '2019-05-01T12:00:00', ...far)).toMatch(/^2019\s?–\s?2026$/)
    expect(date('en-GB', ...far, undefined)).toBeUndefined()
    expect(date('no such language', ...far)).toBeUndefined()
  })
})
