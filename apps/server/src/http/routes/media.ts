/** Chunked uploads, the asset library and asset file streaming. */
import { rm } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { canCutOut, isMade, type Asset } from '@reelforge/core'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { matteProxyFile } from '../../ai/matte/index.ts'
import { cutsAnything } from '../../ai/matte/models.ts'
import { kindFor } from '../../media/uploads.ts'
import { findDuplicate } from '../../media/fingerprint.ts'
import { piecesOf, sheets } from '../../media/paper/index.ts'
import { PHOTO_SIDES, photoFile } from '../../media/photo.ts'
import { soundPiece } from '../../media/soundPiece.ts'
import { assetDir, assetFile, type AssetVariant } from '../../paths.ts'
import { type AppDeps, deviceOf, parse } from '../deps.ts'
import { HttpError, notFound } from '../errors.ts'
import { sendFile } from '../send.ts'

const IdParams = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) })
const ChunkParams = IdParams.extend({ index: z.coerce.number().int().nonnegative() })
/** Up to six hours. */
const PieceParams = IdParams.extend({ index: z.coerce.number().int().min(0).max(2160) })
const UploadPlace = z.object({
  projectId: z.string().min(1).max(64),
  slot: z.number().int().min(0).max(1000),
})
const CreateUpload = z.object({
  name: z.string().min(1).max(1000),
  size: z.number().int().positive(),
  mime: z.string().max(200).default(''),
  /** Content fingerprint (core `fingerprintPlan`, hex SHA-256): reuse a library copy. */
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** Preferred chunk size (slow links ask for smaller chunks); clamped by the host. */
  chunkSize: z.number().int().positive().optional(),
  /** The place in a reel the host makes. */
  reel: UploadPlace.optional(),
})
const PhotoQuery = z.object({
  side: z.coerce.number().pipe(z.literal(PHOTO_SIDES)).optional(),
})
const DeleteQuery = z.object({ force: z.enum(['0', '1', 'true', 'false']).optional() })

/** Cut-outs a handmade reel has enough with, and how long a request for paper waits for them. */
const CUTS = 10
const CUTS_WAIT_MS = 15_000

const PaperBody = z.object({ assetIds: z.array(IdParams.shape.id).min(1).max(100) })

/**
 * Deletes an asset's record and files (cancelling its jobs first), and the paper pieces made of
 * it that no reel uses. What all reels share, the sounds and the paper, always stays.
 */
export const removeAsset = async (deps: AppDeps, id: string): Promise<void> => {
  const asset = deps.store.getAsset(id)
  if (asset && isMade(asset) && !asset.paper?.of) return
  if (asset && !asset.paper) {
    const used = deps.store.assetUsage()
    for (const a of deps.store.listAssets())
      if (a.paper?.of === id && !used.has(a.id)) await removeAsset(deps, a.id)
  }
  deps.queue.cancelWhere((job) => job.assetId === id)
  deps.store.deleteAsset(id)
  // Cancelled FFmpeg processes may hold files open for a moment (Windows): retry briefly.
  await rm(assetDir(deps.paths, id), {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  })
}

const FILES: Record<string, { variant: AssetVariant; type?: string }> = {
  'thumbs.jpg': { variant: 'thumbs', type: 'image/jpeg' },
  'thumbs.json': { variant: 'thumbsIndex', type: 'application/json; charset=utf-8' },
  'poster.jpg': { variant: 'poster', type: 'image/jpeg' },
  'waveform.json': { variant: 'waveform', type: 'application/json; charset=utf-8' },
}

export const mediaRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const { store, uploads, queue, bus, paths } = deps

  const getAsset = (id: string): Asset => {
    const asset = store.getAsset(id)
    if (!asset) throw notFound('asset')
    return asset
  }

  /* ------------------------------------------------------------ uploads */

  app.post('/api/uploads', async (req, reply) => {
    const body = parse(CreateUpload, req.body)
    // Already in the library (same content): nothing to send, the existing asset is reused.
    if (body.fingerprint) {
      const existing = await findDuplicate(store, paths, body.fingerprint, body.size)
      if (existing) {
        if (body.reel) deps.reels?.fill(body.reel, existing.id)
        return reply.code(200).send({ duplicate: true, asset: existing })
      }
    }
    const status = await uploads.create(body, deviceOf(req).id)
    if (body.reel) deps.reels?.coming(kindFor(body.mime, body.name))
    return reply.code(201).send(status)
  })

  /** Registers a file that is here whole, and puts it into the reel it is for. */
  const finish = async (id: string) => {
    const place = uploads.placeOf(id)
    const done = await uploads.completeUpload(id)
    const { asset } = done
    if (!done.duplicate) {
      bus.emit({ type: 'asset', asset })
      queue.enqueue('probe', { assetId: asset.id }, { assetId: asset.id })
    }
    if (place) deps.reels?.fill(place, asset.id)
    return done
  }
  /** Files for a reel do not wait for the phone to say so: it may be put away by now. */
  const finishAlone = (id: string): void =>
    void finish(id).catch((err: unknown) =>
      deps.log.warn({ err, upload: id }, 'upload not finished'),
    )
  if (deps.reels) for (const id of uploads.leftWhole()) finishAlone(id)

  // An upload begun earlier (it is picked up where it stopped) now is for this reel.
  app.put('/api/uploads/:id/reel', async (req, reply) => {
    const { id } = parse(IdParams, req.params)
    if (uploads.wantedIn(id, parse(UploadPlace, req.body))) finishAlone(id)
    return reply.code(204).send()
  })

  app.get('/api/uploads/:id', async (req) => uploads.status(parse(IdParams, req.params).id))

  // Chunk bodies are streamed straight to disk: register a pass-through parser for any
  // content type in this encapsulated scope so Fastify never buffers 8 MiB per request.
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', (_req, payload, done) => done(null, payload))
    scope.put('/api/uploads/:id/chunks/:index', async (req: FastifyRequest) => {
      const { id, index } = parse(ChunkParams, req.params)
      const header = req.headers['content-length']
      const length = header === undefined ? undefined : Number(header)
      const body = (req.body ?? req.raw) as Readable
      const result = await uploads.writeChunk(id, index, body, length)
      if (deps.reels && result.received === result.chunks && uploads.placeOf(id)) finishAlone(id)
      return { received: result.received, chunks: result.chunks }
    })
  })

  app.post('/api/uploads/:id/complete', async (req, reply) => {
    const { asset, duplicate } = await finish(parse(IdParams, req.params).id)
    return reply.code(duplicate ? 200 : 201).send(asset)
  })

  app.delete('/api/uploads/:id', async (req, reply) => {
    await uploads.abort(parse(IdParams, req.params).id)
    return reply.code(204).send()
  })

  /* ------------------------------------------------------------ assets */

  app.get('/api/assets', async () => store.listAssets())

  // Which projects use each asset: { [assetId]: [{ id, name }] } (unused assets are absent).
  app.get('/api/assets/usage', async () => Object.fromEntries(store.assetUsage()))

  app.get('/api/assets/:id', async (req) => getAsset(parse(IdParams, req.params).id))

  app.delete('/api/assets/:id', async (req, reply) => {
    const asset = getAsset(parse(IdParams, req.params).id)
    const q = parse(DeleteQuery, req.query)
    const force = q.force === '1' || q.force === 'true'
    const users = store.assetUsage().get(asset.id) ?? []
    // Media still used by a reel is never deleted by accident (`?force=1` to insist).
    if (users.length && !force)
      return reply.code(409).send({
        error: {
          code: 'in_use',
          message: `used by ${users.length} project${users.length === 1 ? '' : 's'}`,
        },
        projects: users,
      })
    await removeAsset(deps, asset.id)
    return reply.code(204).send()
  })

  // Photos as paper pieces for a handmade edit, with the sheets they are laid on. Made once each.
  app.post('/api/papers', async (req, reply) => {
    const { assetIds } = parse(PaperBody, req.body)
    const gone = new AbortController()
    reply.raw.once('close', () => gone.abort())
    const d = {
      signal: gone.signal,
      paths,
      store,
      ffmpeg: deps.tools.ffmpeg,
      onMade: (asset: Asset) => bus.emit({ type: 'asset', asset }),
    }
    const ids = [...new Set(assetIds)]
    const subjects = ids
      .flatMap((id) => store.getAsset(id) ?? [])
      .filter((a) => a.kind === 'image' && !a.paper && canCutOut(a.subject))
      .toSorted((a, b) => b.subject!.confidence - a.subject!.confidence)
    // The clearest of those that are not separated yet, up to as many as the reel needs.
    const missing = cutsAnything(paths)
      ? subjects
          .filter((a) => !a.matte)
          .slice(0, Math.max(0, CUTS - subjects.filter((a) => a.matte).length))
          .map((a) => a.id)
      : []
    const queued = new Set(
      store
        .listJobs({ active: true })
        .flatMap((j) => (j.kind === 'matte' ? (j.assetId ?? []) : [])),
    )
    for (const assetId of missing)
      if (!queued.has(assetId))
        queue.enqueue('matte', { assetId, model: 'auto' }, { assetId, priority: 45 })
    const until = Date.now() + CUTS_WAIT_MS
    const made = await Promise.allSettled([
      sheets(d),
      ...ids.map(async (id) => {
        const photo = store.getAsset(id)
        if (!photo) return []
        // The print is there at once; the cut-out follows when the subject is separated.
        const first = await piecesOf(d, photo)
        const cutting = (): boolean =>
          missing.includes(id) && !/ready|failed/.test(store.getAsset(id)?.matte?.status ?? '')
        while (cutting() && Date.now() < until && !gone.signal.aborted) await sleep(150)
        const now = store.getAsset(id)
        return now?.matte?.status === 'ready' ? piecesOf(d, now) : first
      }),
    ])
    // A photo that cannot be read has no paper; the edit then does without.
    for (const m of made)
      if (m.status === 'rejected' && !gone.signal.aborted)
        req.log.warn({ err: m.reason as unknown }, 'no paper')
    return made.flatMap((m) => (m.status === 'fulfilled' ? m.value : []))
  })

  const stream =
    (variant: 'original' | 'proxy') => async (req: FastifyRequest, reply: FastifyReply) => {
      const asset = getAsset(parse(IdParams, req.params).id)
      if (variant === 'proxy' && asset.proxy !== 'ready')
        throw new HttpError(404, 'not_ready', `proxy is ${asset.proxy}`)
      return sendFile(req, reply, assetFile(paths, asset, variant), {
        cache: 'immutable',
        type: variant === 'proxy' ? 'video/mp4' : asset.mime || 'application/octet-stream',
      })
    }
  app.get('/api/assets/:id/original', stream('original'))
  app.get('/api/assets/:id/proxy', stream('proxy'))
  // Ten seconds of a sound that has no light version yet.
  app.get('/api/assets/:id/sound/:index', async (req, reply) => {
    const { id, index } = parse(PieceParams, req.params)
    const asset = getAsset(id)
    if (asset.kind !== 'audio') throw notFound('sound')
    const file = await soundPiece({ paths, ffmpeg: deps.tools.ffmpeg }, asset, index)
    return sendFile(req, reply, file, { cache: 'immutable', type: 'audio/mp4' })
  })
  // A photo in its true colours, no larger than the preview needs it.
  app.get('/api/assets/:id/photo', async (req, reply) => {
    const asset = getAsset(parse(IdParams, req.params).id)
    const { side } = parse(PhotoQuery, req.query)
    const file = await photoFile({ paths, ffmpeg: deps.tools.ffmpeg }, asset, side)
    const original = file === assetFile(paths, asset, 'original')
    return sendFile(req, reply, file, {
      cache: 'immutable',
      ...(original ? { type: asset.mime || 'application/octet-stream' } : {}),
    })
  })
  // Preview mask of the AI matte (H.264 for videos, PNG for stills). Clients add `?v=<matte
  // version>` so the immutable cache never serves a rebuilt matte stale.
  app.get('/api/assets/:id/matte', async (req, reply) => {
    const asset = getAsset(parse(IdParams, req.params).id)
    if (asset.matte?.status !== 'ready')
      throw new HttpError(404, 'not_ready', `matte is ${asset.matte?.status ?? 'missing'}`)
    return sendFile(req, reply, matteProxyFile(paths, asset), {
      cache: 'immutable',
      type: asset.kind === 'image' ? 'image/png' : 'video/mp4',
    })
  })

  app.get('/api/assets/:id/:file', async (req, reply) => {
    const params = parse(IdParams.extend({ file: z.string() }), req.params)
    const spec = FILES[params.file]
    if (!spec) throw notFound('file')
    const asset = getAsset(params.id)
    // One that is being made again is not to be kept.
    const made = spec.variant === 'waveform' || asset.thumbnails === 'ready'
    return sendFile(req, reply, assetFile(paths, asset, spec.variant), {
      cache: made ? 'immutable' : 'revalidate',
      ...(spec.type ? { type: spec.type } : {}),
    })
  })
}
