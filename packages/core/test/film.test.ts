import { describe, expect, it } from 'vitest'
import {
  applyConcept,
  Asset as AssetSchema,
  FILM_VERSION,
  makeConcepts,
  needsFilm,
  readAt,
  READ_VERSION,
  reelOfParts,
  type Asset,
  type AutoEditMoment,
  type FilmRead,
  type PictureRead,
} from '../src/index.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000

/** A fingerprint of its own per number; the same number is the same moment. */
const print = (n: number): string => {
  let s = n * 7919 + 1
  return btoa(
    String.fromCharCode(...Array.from({ length: 128 }, () => (s = (s * 48271) % 2147483647) & 255)),
  )
}

const read = (n: number, r: Partial<PictureRead> = {}): PictureRead => ({
  v: READ_VERSION,
  seen: true,
  palette: [
    { hex: '#8899aa', share: 0.6 },
    { hex: '#334455', share: 0.4 },
  ],
  warmth: 0,
  contrast: 0.5,
  brightness: 0.5,
  colour: 0.4,
  light: 'day',
  shot: 'medium',
  motion: 0.3,
  moods: {},
  subjects: [],
  occasions: {},
  stages: {},
  quality: 0.5,
  print: print(n),
  ...r,
})

const film: FilmRead = {
  v: FILM_VERSION,
  parts: [
    { start: 0, end: 3 * SEC, take: 0, score: 0.6, read: read(21, { subjects: ['boat'] }) },
    { start: 6 * SEC, end: 9 * SEC, take: 1, score: 0.8, read: read(22, { subjects: ['dog'] }) },
  ],
  bad: [],
}
const video = asset({
  id: 'v',
  kind: 'video',
  duration: 12 * SEC,
  proxy: 'ready',
  read: read(20),
  film,
})
const photo = (n: number): Asset =>
  asset({ id: `p${n}`, kind: 'image', width: 1600, height: 1200, read: read(n) })

describe('a video that was looked through', () => {
  it('is known by the stretch that is shown', () => {
    expect(readAt(video, 6.5 * SEC, 8 * SEC)?.subjects).toEqual(['dog'])
    expect(readAt(video, 0, 2 * SEC)?.subjects).toEqual(['boat'])
    // Not looked through (yet): its first picture.
    expect(readAt({ ...video, film: undefined }, 6 * SEC, 8 * SEC)).toBe(video.read)
  })

  it('is looked through once per version', () => {
    expect(needsFilm(video)).toBe(false)
    expect(needsFilm({ ...video, film: { ...film, v: 0 } as never })).toBe(true)
    expect(needsFilm(photo(1))).toBe(false)
  })

  it('stays usable when what was stored of it cannot be read', () => {
    expect(AssetSchema.parse({ ...video, film: { v: 'x' } }).film).toBeUndefined()
  })
})

describe('a reel of photos and parts of a video', () => {
  const assets = Object.fromEntries([video, photo(1), photo(2), photo(3)].map((a) => [a.id, a]))
  const moment = (assetId: string, start = 0): AutoEditMoment => ({
    assetId,
    start,
    end: start + 2 * SEC,
  })
  const moments = [moment('v', 6 * SEC), moment('p1'), moment('p2'), moment('v'), moment('p3')]

  it('is a picture per moment', () => {
    const parts = reelOfParts(moments, assets)!
    expect(parts.reel.pictures).toHaveLength(5)
    expect(new Set(parts.moments.map((m) => m.assetId)).size).toBe(5)
    expect(parts.moments.map((m) => parts.assetOf(m.assetId))).toEqual(
      moments.map((m) => m.assetId),
    )
    const later = parts.reel.pictures.find((p) => p.assetId === parts.moments[0]!.assetId)
    expect(later?.read.subjects).toEqual(['dog'])
  })

  it('has the same names whatever the order of the moments', () => {
    const names = (ms: readonly AutoEditMoment[]) =>
      new Map(reelOfParts(ms, assets)!.moments.map((m) => [`${m.start}`, m.assetId]))
    expect(names(moments.toReversed()).get('6000000')).toBe(names(moments).get('6000000'))
  })

  it('follows an idea like photos do, and loses nothing', () => {
    const parts = reelOfParts(moments, assets)!
    const [concept] = makeConcepts(parts.reel, { target: 10 * SEC, style: 'natural', seed: 1 })
    expect(concept).toBeDefined()
    const plan = applyConcept(
      { moments: parts.moments, creative: { style: 'natural', seed: 1, target: 10 * SEC } },
      concept!,
      parts.reel,
      parts.assets,
    )!
    const shown = plan.moments.map((m) => `${parts.assetOf(m.assetId)} ${m.start}`)
    expect(shown.toSorted()).toEqual(moments.map((m) => `${m.assetId} ${m.start}`).toSorted())
  })
})
