/**
 * Looks through a video for Auto edit, once, after its editing copy is there: which stretches
 * are worth showing and what each of them shows (`FilmRead`). It works on the small copy, in
 * the background, and stops at once for anything the user waits for.
 */
import {
  FILM_PARTS,
  FILM_VERSION,
  needsFilm,
  type Asset,
  type FilmPart,
  type FilmRead,
} from '@reelforge/core'
import type { JobContext, JobDefinition } from '../../contracts.ts'
import { assetFile } from '../../paths.ts'
import { pictureModel, readPicture } from '../pictureRead.ts'
import type { RgbFrame } from '../reframe/frames.ts'
import { analyzeSubject, faceModel, saliencyModel } from '../subject.ts'
import { chooseParts } from './parts.ts'
import { trackVideo } from './track.ts'

/** After everything an import needs, and the photos. */
export const FILM_PRIORITY = 60
/** Frames a second looked at. */
const FPS = 8
/** Longer recordings are looked at more thinly: a movement still shows. */
const THIN = 10 * 60
/** Somebody's face is worth this much of a score. */
const FACE = 0.12

const r3 = (v: number): number => Math.round(v * 1000) / 1000

export interface FilmDeps {
  ffmpeg: string
  file: string
  asset: Pick<Asset, 'duration' | 'width' | 'height'>
  models: { face?: string | undefined; saliency?: string | undefined; picture?: string | undefined }
  signal: AbortSignal
  onError?: (err: unknown) => void
}

export const readFilm = async (d: FilmDeps): Promise<FilmRead> => {
  const duration = d.asset.duration ?? 0
  const track = await trackVideo({
    ffmpeg: d.ffmpeg,
    file: d.file,
    width: d.asset.width ?? 16,
    height: d.asset.height ?? 9,
    fps: duration > THIN * 1e6 ? FPS / 2 : FPS,
    signal: d.signal,
  })
  const { parts, bad } = chooseParts(track, duration, FILM_PARTS)
  const out: FilmPart[] = []
  // One after the other: it is not to fill the machine.
  for (const p of parts) {
    d.signal.throwIfAborted()
    try {
      let frame: RgbFrame | undefined
      // oxlint-disable-next-line no-await-in-loop
      const subject = await analyzeSubject({
        ffmpeg: d.ffmpeg,
        file: d.file,
        seek: p.at / 1e6,
        ...(d.models.face ? { faceModel: d.models.face } : {}),
        ...(d.models.saliency ? { saliencyModel: d.models.saliency } : {}),
        signal: d.signal,
        onFrame: async (f) => void (frame = f),
      })
      // oxlint-disable-next-line no-await-in-loop
      const read = await readPicture(frame!, {
        model: d.models.picture,
        subject,
        ...(d.onError ? { onError: d.onError } : {}),
      })
      const face = subject.source === 'face' ? FACE : 0
      const score = Math.min(1, p.score * (0.8 + 0.2 * read.quality) + face)
      out.push({ start: p.start, end: p.end, take: p.take, score: r3(score), read })
    } catch (err) {
      // One frame that cannot be read costs that stretch, not the others.
      d.signal.throwIfAborted()
      d.onError?.(err)
    }
  }
  return { v: FILM_VERSION, parts: out, bad: bad.slice(0, 200) }
}

export const filmJob: JobDefinition = {
  kind: 'film',
  resource: 'cpu',
  defaultPriority: FILM_PRIORITY,
  preemptible: true,
  quiet: true,
  handler: async (ctx: JobContext) => {
    const { assetId } = ctx.payload as { assetId: string }
    const asset = ctx.store.getAsset(assetId)
    if (!asset || !needsFilm(asset)) return { skipped: true }
    const film = await readFilm({
      ffmpeg: ctx.tools.ffmpeg,
      // The editing copy: a fraction of the work, and upright.
      file: assetFile(ctx.paths, asset, asset.proxy === 'ready' ? 'proxy' : 'original'),
      asset,
      models: {
        face: faceModel(ctx.paths),
        saliency: saliencyModel(ctx.paths),
        picture: pictureModel(ctx.paths),
      },
      signal: ctx.signal,
      onError: (err) => ctx.log.warn({ err, assetId }, 'part of a video not read'),
    })
    ctx.signal.throwIfAborted()
    if (ctx.store.getAsset(assetId))
      ctx.emit({ type: 'asset', asset: ctx.store.patchAsset(assetId, { film }) })
    return { parts: film.parts.length }
  },
}

/** Queues the videos from before there was this, or before this version of it. */
export const backfillFilms = (
  assets: readonly Asset[],
  enqueue: (kind: 'film', payload: { assetId: string }, opts: object) => unknown,
): number => {
  const old = assets.filter((a) => a.proxy === 'ready' && needsFilm(a))
  for (const a of old)
    enqueue('film', { assetId: a.id }, { assetId: a.id, priority: FILM_PRIORITY + 5 })
  return old.length
}
