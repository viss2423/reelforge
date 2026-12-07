/** Chunked uploads, the asset library and asset file streaming. */
import { rm } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import type { Asset } from '@reelforge/core'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { matteProxyFile } from '../../ai/matte/index.ts'
import { findDuplicate } from '../../media/fingerprint.ts'
import { assetDir, assetFile, type AssetVariant } from '../../paths.ts'
import { type AppDeps, deviceOf, parse } from '../deps.ts'
import { HttpError, notFound } from '../errors.ts'
import { sendFile } from '../send.ts'

const IdParams = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) })
const ChunkParams = IdParams.extend({ index: z.coerce.number().int().nonnegative() })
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
})
const DeleteQuery = z.object({ force: z.enum(['0', '1', 'true', 'false']).optional() })

/** Deletes an asset's record and files (cancelling its jobs first). */
export const removeAsset = async (deps: AppDeps, id: string): Promise<void> => {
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
      if (existing) return reply.code(200).send({ duplicate: true, asset: existing })
    }
    const status = await uploads.create(body, deviceOf(req).id)
    return reply.code(201).send(status)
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
      return { received: result.received, chunks: result.chunks }
    })
  })

  app.post('/api/uploads/:id/complete', async (req, reply) => {
    const { asset, duplicate } = await uploads.completeUpload(parse(IdParams, req.params).id)
    if (duplicate) return reply.code(200).send(asset)
    bus.emit({ type: 'asset', asset })
    queue.enqueue('probe', { assetId: asset.id }, { assetId: asset.id })
    return reply.code(201).send(asset)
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
    return sendFile(req, reply, assetFile(paths, asset, spec.variant), {
      cache: 'immutable',
      ...(spec.type ? { type: spec.type } : {}),
    })
  })
}
