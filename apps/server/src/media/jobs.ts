/**
 * Platform media jobs: probe → (proxy, thumbnails, waveform). Each job updates the asset's
 * state field and emits an `asset` event so every connected device sees progress live.
 */
import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { canCutOut, needsFilm, needsRead, type Asset, type AssetSubject } from '@reelforge/core'
import { z } from 'zod'
import { objectModel } from '../ai/labels.ts'
import { cutsAnything } from '../ai/matte/models.ts'
import { readFrame, type RgbFrame } from '../ai/reframe/frames.ts'
import { findHead, maybeHead, pictureModel, readPicture } from '../ai/pictureRead.ts'
import { inferScene, sceneModel } from '../ai/sceneHint.ts'
import { analyzeSubject, decodeFrame, faceModel, saliencyModel } from '../ai/subject.ts'
import type { JobContext, JobDefinition } from '../contracts.ts'
import { assetDir, assetFile } from '../paths.ts'
import { frameFile, photoCopies, photoFile } from './photo.ts'
import { makeAudioProxy, makeProxy, wantsAudioProxy } from './proxy.ts'
import {
  assetFieldsFromInfo,
  probeFile,
  readMediaInfo,
  writeMediaInfo,
  type MediaInfo,
} from './probe.ts'
import { dropPieces } from './soundPiece.ts'
import { makeThumbnails } from './thumbnails.ts'
import { makeWaveform } from './waveform.ts'

/** Scheduling priorities (lower = sooner). Probe/thumbnails/waveform are interactive. */
export const PRIORITY = { probe: 10, thumbnails: 15, waveform: 15, proxy: 20 } as const

const AssetPayload = z.object({ assetId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) })

/** Typed helper: definitions are stored as JobDefinition<unknown>; payloads are validated. */
const define = <P>(def: JobDefinition<P>): JobDefinition => def as unknown as JobDefinition

const loadAsset = (ctx: JobContext): Asset => {
  const { assetId } = AssetPayload.parse(ctx.payload)
  const asset = ctx.store.getAsset(assetId)
  if (!asset) throw new Error(`asset not found: ${assetId}`)
  return asset
}

/** Patches the asset (if it still exists) and broadcasts it. */
const update = (ctx: JobContext, id: string, patch: Partial<Asset>): Asset | undefined => {
  if (!ctx.store.getAsset(id)) return undefined
  const asset = ctx.store.patchAsset(id, patch)
  ctx.emit({ type: 'asset', asset })
  return asset
}

/**
 * Runs `work` while keeping an asset state field in sync. On failure the field is set to
 * 'failed' (unless the job was cancelled, e.g. because the asset was deleted).
 */
const tracked = async <T>(
  ctx: JobContext,
  asset: Asset,
  field: 'proxy' | 'thumbnails' | 'waveform',
  work: (info: MediaInfo) => Promise<T>,
): Promise<T> => {
  if (field === 'proxy') update(ctx, asset.id, { proxy: 'processing' })
  try {
    const info = await readMediaInfo(ctx.paths, asset.id)
    const result = await work(info)
    update(ctx, asset.id, { [field]: 'ready' })
    return result
  } catch (err) {
    if (!ctx.signal.aborted) update(ctx, asset.id, { [field]: 'failed' })
    else if (field === 'proxy') update(ctx, asset.id, { proxy: 'pending' })
    throw err
  }
}

const probe = define<{ assetId: string }>({
  kind: 'probe',
  resource: 'io',
  defaultPriority: PRIORITY.probe,
  handler: async (ctx) => {
    const asset = loadAsset(ctx)
    await mkdir(assetDir(ctx.paths, asset.id), { recursive: true })
    let info: MediaInfo
    try {
      info = await probeFile(ctx.tools.ffprobe, assetFile(ctx.paths, asset, 'original'), {
        mime: asset.mime,
        signal: ctx.signal,
      })
    } catch (err) {
      if (!ctx.signal.aborted)
        update(ctx, asset.id, { proxy: 'failed', thumbnails: 'failed', waveform: 'failed' })
      throw err
    }
    await writeMediaInfo(ctx.paths, asset.id, info)
    // (A song from the library came with its proxy.)
    const song = wantsAudioProxy({ kind: asset.kind, duration: info.duration })
    const made = song && existsSync(assetFile(ctx.paths, asset, 'proxy'))
    const needsProxy = info.kind === 'video' || (song && !made)
    const needsWaveform = info.hasAudio
    update(ctx, asset.id, {
      ...assetFieldsFromInfo(info),
      proxy: made ? 'ready' : needsProxy ? 'pending' : 'not-needed',
      thumbnails: 'pending',
      waveform: needsWaveform ? 'pending' : 'not-needed',
    })
    const opts = { assetId: asset.id }
    // Thumbnails and waveform first: they are what the timeline shows immediately.
    ctx.enqueue('thumbnails', { assetId: asset.id }, opts)
    if (needsWaveform) ctx.enqueue('waveform', { assetId: asset.id }, opts)
    // A song takes seconds: not behind videos that take minutes. A mix of an hour waits its turn,
    // the phone plays it in pieces meanwhile (soundPiece.ts).
    if (song && !made && (info.duration ?? 0) <= SONG_MAX) await songProxy(ctx, asset)
    else if (needsProxy) ctx.enqueue('proxy', { assetId: asset.id }, opts)
    return info
  },
})

/** Longer than this (µs) it is a mix or a recording. */
const SONG_MAX = 600_000_000

/** Where it cannot be made, the preview goes on playing the sound in pieces. */
const songProxy = async (ctx: JobContext, asset: Asset): Promise<{ audio: true } | undefined> => {
  try {
    await makeAudioProxy({
      ffmpeg: ctx.tools.ffmpeg,
      input: assetFile(ctx.paths, asset, 'original'),
      output: assetFile(ctx.paths, asset, 'proxy'),
      duration: ctx.store.getAsset(asset.id)?.duration,
      signal: ctx.signal,
    })
    update(ctx, asset.id, { proxy: 'ready' })
    await dropPieces(ctx.paths, asset.id)
    return { audio: true }
  } catch (err) {
    if (ctx.signal.aborted) throw err
    ctx.log.warn({ err, assetId: asset.id }, 'no light version of this song')
    update(ctx, asset.id, { proxy: 'not-needed' })
    return undefined
  }
}

/** Songs from before they had a light version. */
export const backfillSongs = (
  assets: readonly Asset[],
  enqueue: (kind: 'proxy', payload: { assetId: string }, opts: object) => unknown,
): number => {
  const old = assets.filter((a) => a.proxy === 'not-needed' && wantsAudioProxy(a))
  for (const a of old) enqueue('proxy', { assetId: a.id }, { assetId: a.id, priority: 65 })
  return old.length
}

const proxy = define<{ assetId: string }>({
  kind: 'proxy',
  resource: 'gpu-proxy',
  defaultPriority: PRIORITY.proxy,
  handler: async (ctx) => {
    const asset = loadAsset(ctx)
    if (asset.kind === 'audio') return songProxy(ctx, asset)
    const made = await tracked(ctx, asset, 'proxy', (info) =>
      makeProxy({
        tools: ctx.tools,
        info,
        input: assetFile(ctx.paths, asset, 'original'),
        output: assetFile(ctx.paths, asset, 'proxy'),
        signal: ctx.signal,
        onProgress: (p, eta) => ctx.progress(p, 'Creating editing proxy', eta),
      }),
    )
    try {
      if (needsFilm(asset)) ctx.enqueue('film', { assetId: asset.id }, { assetId: asset.id })
    } catch (err) {
      // Looking through the video is a help to Auto edit, not part of the import.
      ctx.log.warn({ err, assetId: asset.id }, 'video not queued for a look')
    }
    return made
  },
})

/**
 * A scene hint is optional. A missing or damaged model must never prevent thumbnail
 * generation, subject framing, or subsequent edits.
 */
const analyseScene = async (ctx: JobContext, asset: Asset, frame?: RgbFrame) => {
  if (asset.kind === 'audio' || asset.sceneHint || ctx.signal.aborted) return
  const model = sceneModel(ctx.paths)
  if (!model) return
  try {
    // Old uploads and video use the already scaled, tone-mapped poster.
    const sample =
      frame ??
      (await decodeFrame(ctx.tools.ffmpeg, assetFile(ctx.paths, asset, 'poster'), {
        signal: ctx.signal,
      }))
    if (ctx.signal.aborted) return
    const sceneHint = await inferScene(model, sample)
    if (!ctx.signal.aborted) update(ctx, asset.id, { sceneHint })
  } catch (err) {
    if (!ctx.signal.aborted) ctx.log.warn({ err, assetId: asset.id }, 'scene hint unavailable')
  }
}

/**
 * What the picture shows and feels like, for the idea of an edit. Like the scene hint it is
 * optional, and made once.
 */
const analysePicture = async (
  ctx: JobContext,
  asset: Asset,
  known: { frame?: RgbFrame | undefined; subject?: AssetSubject | undefined } = {},
) => {
  const model = pictureModel(ctx.paths)
  if (!needsRead(asset, model !== undefined) || ctx.signal.aborted) return
  const unread = (err: unknown): void => {
    if (!ctx.signal.aborted) ctx.log.warn({ err, assetId: asset.id }, 'picture not read')
  }
  try {
    const frame =
      known.frame ??
      (await decodeFrame(ctx.tools.ffmpeg, assetFile(ctx.paths, asset, 'poster'), {
        signal: ctx.signal,
      }))
    const subject = known.subject ?? asset.subject
    const read = await readPicture(frame, { model, subject, onError: unread })
    if (ctx.signal.aborted) return
    update(ctx, asset.id, { read })
  } catch (err) {
    unread(err)
  }
}

/** The copy of a photo that is looked at: more than any model sees. */
const LOOKED_AT = 1440

const analysePhoto = async (
  ctx: JobContext,
  asset: Asset,
  /** Read together with its copies. */
  frame?: RgbFrame,
): Promise<void> => {
  try {
    const objects = objectModel(ctx.paths)
    let seen: RgbFrame | undefined
    const subject = await analyzeSubject({
      ffmpeg: ctx.tools.ffmpeg,
      file: await photoFile({ paths: ctx.paths, ffmpeg: ctx.tools.ffmpeg }, asset, LOOKED_AT),
      frame,
      onFrame: (frame) => {
        seen = frame
        return analyseScene(ctx, asset, frame)
      },
      faceModel: faceModel(ctx.paths),
      saliencyModel: saliencyModel(ctx.paths),
      ...(objects ? { objectModel: objects } : {}),
      signal: ctx.signal,
    })
    update(ctx, asset.id, { subject })
    await analysePicture(ctx, asset, { frame: seen, subject })
  } catch (err) {
    if (ctx.signal.aborted) throw err
    ctx.log.warn({ err, assetId: asset.id }, 'subject analysis failed')
  }
}

/**
 * What takes longer than all the rest together and is not needed to begin an edit, once every
 * photo that is waiting has been read: where an animal looks at us, and the cut-out.
 */
const head = define<{ assetId: string; added?: boolean }>({
  kind: 'head',
  resource: 'cpu',
  defaultPriority: 30,
  handler: async (ctx) => {
    const asset = loadAsset(ctx)
    const model = pictureModel(ctx.paths)
    // (An older photo that is only read again is cut out when an edit asks for it.)
    if (ctx.payload.added) cutOutAhead(ctx, asset.id)
    if (!model || !asset.subject || !asset.read?.seen) return undefined
    if (!maybeHead(asset.subject, asset.read.subjects)) return undefined
    const frame = await decodeFrame(ctx.tools.ffmpeg, assetFile(ctx.paths, asset, 'poster'), {
      signal: ctx.signal,
    })
    const subject = await findHead(frame, asset.subject, asset.read.subjects, model)
    // Moved by nobody else in the meantime: the photo is looked at once.
    if (!ctx.signal.aborted && subject !== asset.subject) update(ctx, asset.id, { subject })
    return undefined
  },
})

/** An animal: where it looks at us is found first. Others are cut out while photos are read. */
export const looksCloser = (a: Asset | undefined): boolean =>
  !!a?.subject && !!a.read?.seen && maybeHead(a.subject, a.read.subjects)

/** Cut-outs in line at most, for photos that no edit has asked for yet. */
export const CUT_AHEAD = 3

/**
 * Has the subject of a new photo cut out before an edit asks for it, after everything that is
 * waited for. Only with the model that can cut out anything; the one for people spoils pets.
 */
const cutOutAhead = (ctx: JobContext, assetId: string): void => {
  const asset = ctx.store.getAsset(assetId)
  if (ctx.signal.aborted || !asset || asset.matte || !canCutOut(asset.subject)) return
  if (!cutsAnything(ctx.paths)) return
  // They take longer than looking at the photos: of many, an edit asks for those it wants most.
  if (ctx.store.listJobs({ active: true }).filter((j) => j.kind === 'matte').length >= CUT_AHEAD)
    return
  ctx.enqueue('matte', { assetId, model: 'auto' }, { assetId, priority: 70 })
}

/** Photos whose turn comes next, in that order. */
const newPhotos = (ctx: JobContext): Asset[] =>
  ctx.store
    .listJobs({ active: true })
    .filter((j) => j.kind === 'thumbnails' && j.status === 'queued')
    .toSorted((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
    .flatMap((j) => (j.assetId && ctx.store.getAsset(j.assetId)) || [])
    .filter((a) => a.kind === 'image' && a.thumbnails === 'pending')

const thumbnails = define<{ assetId: string; sceneOnly?: boolean; pictureOnly?: boolean }>({
  kind: 'thumbnails',
  resource: 'cpu',
  defaultPriority: PRIORITY.thumbnails,
  handler: async (ctx) => {
    const asset = loadAsset(ctx)
    if (ctx.payload.sceneOnly && asset.thumbnails === 'ready') {
      await analyseScene(ctx, asset)
      await analysePicture(ctx, asset)
      if (asset.kind === 'image' && !ctx.signal.aborted)
        ctx.enqueue('head', { assetId: asset.id }, { assetId: asset.id })
      return { sceneOnly: true }
    }
    let videoScene: Promise<void> | undefined
    let seen: RgbFrame | undefined
    const looks = asset.kind === 'image' && !asset.paper && !ctx.payload.pictureOnly
    const layout = await tracked(ctx, asset, 'thumbnails', async (info) => {
      const at = { paths: ctx.paths, ffmpeg: ctx.tools.ffmpeg }
      const quick = await photoCopies(at, asset, () => newPhotos(ctx))
      const look = frameFile(ctx.paths, asset.id, 'look')
      if (quick && looks) seen = await readFrame(look).catch(() => undefined)
      await rm(look, { force: true })
      if (quick) return quick
      return makeThumbnails({
        tools: ctx.tools,
        info,
        input: await photoFile(at, asset),
        sprite: assetFile(ctx.paths, asset, 'thumbs'),
        index: assetFile(ctx.paths, asset, 'thumbsIndex'),
        poster: assetFile(ctx.paths, asset, 'poster'),
        signal: ctx.signal,
        // re-broadcast the asset: previews waiting for this clip's proxy retry the poster
        onPoster: () => {
          update(ctx, asset.id, {})
          if (asset.kind === 'video')
            videoScene = analyseScene(ctx, asset).then(() => analysePicture(ctx, asset))
        },
      })
    })
    if (looks) {
      await analysePhoto(ctx, asset, seen)
      if (!looksCloser(ctx.store.getAsset(asset.id))) cutOutAhead(ctx, asset.id)
      else if (!ctx.signal.aborted)
        ctx.enqueue('head', { assetId: asset.id, added: true }, { assetId: asset.id })
    }
    await videoScene
    return layout
  },
})

/**
 * Earlier photos missing subject data use the full photo pipeline. Other assets
 * missing scene context only need their existing poster, at background priority.
 */
export const backfillSubjects = (
  assets: readonly Asset[],
  enqueue: (
    kind: 'thumbnails',
    payload: { assetId: string; sceneOnly?: boolean },
    opts: object,
  ) => unknown,
  /** The host can tell what photos show: those never looked at run again too. */
  labels = false,
  scenes = false,
  /** The host has the picture model: assets it has not seen are read (again). */
  pictures = false,
): number => {
  let n = 0
  for (const a of assets) {
    const done = a.subject && (!labels || a.subject.labels)
    if (a.kind === 'audio' || a.paper || a.thumbnails !== 'ready') continue
    const sceneOnly = a.kind === 'video' || !!done
    if (sceneOnly && (!scenes || a.sceneHint) && (!pictures || !needsRead(a, true))) continue
    enqueue(
      'thumbnails',
      { assetId: a.id, ...(sceneOnly ? { sceneOnly: true } : {}) },
      { assetId: a.id, priority: 60 },
    )
    n++
  }
  return n
}

const waveform = define<{ assetId: string }>({
  kind: 'waveform',
  resource: 'cpu',
  defaultPriority: PRIORITY.waveform,
  handler: async (ctx) => {
    const asset = loadAsset(ctx)
    return tracked(ctx, asset, 'waveform', (info) =>
      makeWaveform({
        ffmpeg: ctx.tools.ffmpeg,
        info,
        input: assetFile(ctx.paths, asset, 'original'),
        output: assetFile(ctx.paths, asset, 'waveform'),
        signal: ctx.signal,
      }),
    )
  },
})

/** probe, proxy, thumbnails, waveform. */
export const platformJobs: readonly JobDefinition[] = [probe, proxy, thumbnails, head, waveform]
