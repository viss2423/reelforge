/**
 * What is known about a video: the stretches of it worth showing, each with a read of its own
 * picture (`PictureRead`). Made once by the host after the import; it stays with the asset.
 * `reelOfParts` puts the chosen moments of a reel in terms the ideas understand, where a
 * recording that is shown twice is two pictures.
 */
import { z } from 'zod'
import type { AutoEditMoment } from '../ops/autoedit.ts'
import type { Asset, Us } from '../schema.ts'
import { PictureRead, READ_VERSION, readReel, type ReelRead } from './read.ts'
import { isWhole } from '../ops/part.ts'
import { seenAs } from './views.ts'

/** Films read before this version are read again (`needsFilm`). */
export const FILM_VERSION = 1
/** Most stretches kept of one recording. */
export const FILM_PARTS = 12

/** Not from the schema, which has a film in it. */
const Time = z.number().int().nonnegative()

export const FilmPart = z.object({
  /** Where to come in and go out: on a movement that starts and settles, where there is one. */
  start: Time,
  end: Time,
  /** Which camera take of the recording it is in, from 0. */
  take: z.number().int().min(0),
  /** How good a moment it is: steady, sharp, lit, something going on, somebody in it. */
  score: z.number().min(0).max(1),
  read: PictureRead,
})
export type FilmPart = z.infer<typeof FilmPart>

export const FilmRead = z.object({
  v: z.number().int().positive(),
  /** In time order, never overlapping. */
  parts: z.array(FilmPart).max(FILM_PARTS),
  /** Shaken, blurred, black or swept over: not to be shown when there is anything else. */
  bad: z.array(z.object({ start: Time, end: Time })).max(200),
})
export type FilmRead = z.infer<typeof FilmRead>

/** Whether the host should (still) look through a video. */
export const needsFilm = (a: Pick<Asset, 'kind' | 'film' | 'proxy'>): boolean =>
  a.kind === 'video' && a.proxy !== 'failed' && a.film?.v !== FILM_VERSION

const overlap = (p: FilmPart, start: Us, end: Us): number =>
  Math.min(p.end, end) - Math.max(p.start, start)

/** What a stretch of an asset shows: of a video the part nearest to it, else its own read. */
export function readAt(
  a: Pick<Asset, 'film' | 'read'>,
  start: Us,
  end: Us,
): PictureRead | undefined {
  const parts = a.film?.v === FILM_VERSION ? a.film.parts : []
  let best: FilmPart | undefined
  for (const p of parts) if (!best || overlap(p, start, end) > overlap(best, start, end)) best = p
  return best && best.read.v === READ_VERSION ? best.read : a.read
}

export interface ReelParts {
  reel: ReelRead
  /** The moments under the names the reel has for them, in the order given. */
  moments: AutoEditMoment[]
  /** The assets under those names. */
  assets: Record<string, Asset>
  /** The asset a name stands for. */
  assetOf: (name: string) => string
}

/**
 * The reel these moments make, one picture per moment. A name says which asset and which of
 * its moments (in the order of the recording), so that another cut of the same footage into
 * as many parts has the same names. Undefined where `readReel` has nothing to go by.
 */
export function reelOfParts(
  moments: readonly AutoEditMoment[],
  assets: Readonly<Record<string, Asset>>,
): ReelParts | undefined {
  const named: AutoEditMoment[] = []
  const shown: Record<string, Asset> = {}
  const real = new Map<string, string>()
  for (const m of moments) {
    const asset = assets[m.assetId]
    if (!asset) return undefined
    const k = moments.filter(
      (o) =>
        o.assetId === m.assetId &&
        (o.start < m.start ||
          (o.start === m.start && o !== m && moments.indexOf(o) < moments.indexOf(m))),
    ).length
    const id = k ? `${m.assetId}#${k}` : m.assetId
    const part = seenAs(asset, m.view)
    const read = asset.kind === 'video' ? readAt(asset, m.start, m.end) : part.read
    real.set(id, m.assetId)
    // Every part of a recording at its own time.
    const taken = asset.taken && new Date(Date.parse(`${asset.taken}Z`) + m.start / 1000)
    shown[id] = {
      ...part,
      id,
      ...(read ? { read } : {}),
      ...(taken && asset.kind === 'video' ? { taken: taken.toISOString().slice(0, 19) } : {}),
    }
    named.push({ ...m, assetId: id })
  }
  const read = readReel(Object.values(shown))
  if (!read) return undefined
  // Two views of one photo do not follow each other when there are others.
  const views = new Set(moments.flatMap((m) => (m.view ? [m.assetId] : [])))
  const names = [...views]
  const parts = new Set(named.flatMap((m) => (m.view && !isWhole(m.view) ? [m.assetId] : [])))
  const reel = {
    ...read,
    pictures: read.pictures.map((p) => {
      const i = names.indexOf(real.get(p.assetId)!)
      return i < 0 ? p : { ...p, group: -1 - i, ...(parts.has(p.assetId) ? { part: true } : {}) }
    }),
  }
  return { reel, moments: named, assets: shown, assetOf: (name) => real.get(name) ?? name }
}
