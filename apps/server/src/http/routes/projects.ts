/** Project CRUD, optimistic-concurrency saves, duplication and the preview `.ass`. */
import {
  applyTemplate,
  buildAss,
  createProject,
  insertAudioClip,
  insertMediaClip,
  newId,
  Project,
  resolveBuiltinAnimation,
  type AnimationPreset,
  type Asset,
} from '@reelforge/core'
import { statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { RevisionConflictError } from '../../contracts.ts'
import { coverFile, exportFile, exportPoster } from '../../paths.ts'
import type { PacksService } from '../../packs/service.ts'
import { type AppDeps, parse } from '../deps.ts'
import { HttpError, notFound } from '../errors.ts'
import { sendFile } from '../send.ts'
import { removeAsset } from './media.ts'

const IdParams = z.object({ id: z.string().min(1).max(64) })
const CreateBody = z.object({
  name: z.string().trim().min(1).max(200),
  templateRef: z.string().min(3).max(200).optional(),
  assetIds: z.array(z.string().min(1).max(64)).max(500).optional(),
})
const DeleteQuery = z.object({ media: z.enum(['keep', 'unused']).optional() })
const RemakeBody = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  templateRef: z.string().min(3).max(200).optional(),
})
const CoverQuery = z.object({
  size: z.enum(['full', 'thumb']).optional(),
  download: z.enum(['0', '1', 'true', 'false']).optional(),
})
const SaveBody = z.object({
  project: Project,
  expectedRevision: z.number().int().nonnegative(),
  deviceId: z.string().min(1).max(64),
})

/** Animation resolver over core's builtins (`builtin/<id>`) + installed packs (for buildAss). */
export const animationResolver =
  (packs: PacksService) =>
  (ref: string): AnimationPreset | undefined =>
    resolveBuiltinAnimation(ref) ?? packs.findAnimation(ref)

const loadAssets = (deps: AppDeps, ids: readonly string[]): Asset[] =>
  ids.map((id) => {
    const asset = deps.store.getAsset(id)
    if (!asset) throw new HttpError(404, 'not_found', `asset not found: ${id}`)
    return asset
  })

export const projectRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const { store, packs, bus, queue } = deps

  const getProject = (id: string): Project => {
    const project = store.getProject(id)
    if (!project) throw notFound('project')
    return project
  }

  /** mtime (ms) of the rendered cover thumbnail, if the project has one. */
  const coverAt = (id: string): number | undefined => {
    try {
      return Math.round(statSync(coverFile(deps.paths, id, true)).mtimeMs)
    } catch {
      return undefined
    }
  }

  /** With how far the host is with the ones it makes. */
  const withReels = <P extends { id: string }>(list: P[]) => {
    const made = deps.reels?.statuses()
    return list.map((p) => (made?.has(p.id) ? { ...p, reel: made.get(p.id) } : p))
  }

  app.get('/api/projects', async () =>
    withReels(
      store.listProjects().map((p) => {
        const at = coverAt(p.id)
        return at === undefined ? p : { ...p, coverAt: at }
      }),
    ),
  )

  // The rendered cover (job `cover`): full 1080×1920 or the 360-px grid thumbnail.
  app.get('/api/projects/:id/cover.jpg', async (req, reply) => {
    const { id } = parse(IdParams, req.params)
    const q = parse(CoverQuery, req.query)
    const project = getProject(id)
    const download = q.download === '1' || q.download === 'true'
    const name = project.name
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 60)
    return sendFile(req, reply, coverFile(deps.paths, id, q.size === 'thumb'), {
      cache: 'revalidate',
      type: 'image/jpeg',
      ...(download ? { downloadName: `${name || 'reel'}-cover.jpg` } : {}),
    })
  })

  /** A new project from library assets (in order), optionally through a template. */
  const newProject = (name: string, assets: Asset[], templateRef?: string): Project => {
    let project: Project
    if (templateRef) {
      const template = packs.findTemplate(templateRef)
      if (!template) throw new HttpError(404, 'not_found', `template not found: ${templateRef}`)
      project = applyTemplate(template, assets, { packs: packs.snapshot.manifests, name })
    } else {
      project = createProject({ name })
      const main = project.tracks.find((t) => t.kind === 'main')
      for (const asset of assets) {
        if (asset.kind === 'audio') insertAudioClip(project, { asset, at: 0 })
        else if (main) insertMediaClip(project, { trackId: main.id, asset })
      }
    }
    return project
  }

  app.post('/api/projects', async (req, reply) => {
    const body = parse(CreateBody, req.body)
    const project = newProject(body.name, loadAssets(deps, body.assetIds ?? []), body.templateRef)
    const revision = store.saveProject(project, 0)
    return reply.code(201).send({ ...project, revision })
  })

  // "Make another reel from these": a new project from the same photos and videos (main
  // track first, in order, then overlays), without re-uploading anything.
  app.post('/api/projects/:id/remake', async (req, reply) => {
    const source = getProject(parse(IdParams, req.params).id)
    const body = parse(RemakeBody, req.body ?? {})
    const ids: string[] = []
    const kinds = (k: string) => (k === 'main' ? 0 : k === 'overlay' ? 1 : 2)
    for (const t of source.tracks.toSorted((a, b) => kinds(a.kind) - kinds(b.kind))) {
      if (t.kind !== 'main' && t.kind !== 'overlay') continue
      for (const c of t.clips)
        if ((c.type === 'video' || c.type === 'image') && !ids.includes(c.assetId))
          ids.push(c.assetId)
    }
    const assets = ids.flatMap((id) => {
      const a = store.getAsset(id)
      return a ? [a] : []
    })
    if (!assets.length) throw new HttpError(409, 'no_media', 'this project has no photos or videos')
    const name = body.name ?? `${source.name} (2)`.slice(0, 200)
    const project = newProject(name, assets, body.templateRef)
    const revision = store.saveProject(project, 0)
    return reply.code(201).send({ ...project, revision })
  })

  app.get('/api/projects/:id', async (req) => getProject(parse(IdParams, req.params).id))

  app.put('/api/projects/:id', { bodyLimit: 32 * 1024 * 1024 }, async (req, reply) => {
    const { id } = parse(IdParams, req.params)
    const body = parse(SaveBody, req.body)
    if (body.project.id !== id)
      throw new HttpError(400, 'id_mismatch', 'project id does not match URL')
    const doc: Project = { ...body.project, updatedAt: new Date().toISOString() }
    let revision: number
    try {
      revision = store.saveProject(doc, body.expectedRevision)
    } catch (err) {
      if (!(err instanceof RevisionConflictError)) throw err
      // The client rebases its pending patches onto the current document.
      return reply.code(409).send({
        error: { code: 'revision_conflict', message: err.message },
        revision: err.current,
        project: store.getProject(id) ?? null,
      })
    }
    bus.emit({ type: 'project', projectId: id, revision, origin: body.deviceId })
    return { revision }
  })

  // Deleting a project removes everything that exists only for it: its jobs (cancelled first,
  // so a running export or cover can't write after the cleanup), their rows, export MP4s and the
  // rendered cover. Assets stay: they are the host-wide media library other projects share.
  app.delete('/api/projects/:id', async (req, reply) => {
    const { id } = parse(IdParams, req.params)
    const q = parse(DeleteQuery, req.query)
    getProject(id)
    const unused =
      q.media === 'unused'
        ? [...store.assetUsage()].filter(([, users]) => users.length === 1 && users[0]?.id === id)
        : []
    store.deleteProject(id)
    deps.reels?.forget(id)
    const cleanup = queue
      .cancelWhereSettled((job) => job.projectId === id)
      .then(async () => {
        const files = [coverFile(deps.paths, id), coverFile(deps.paths, id, true)]
        for (const job of store.deleteProjectJobs(id))
          if (job.kind.startsWith('export'))
            files.push(exportFile(deps.paths, job.id), exportPoster(deps.paths, job.id))
        await Promise.all(files.map((file) => rm(file, { force: true })))
      })
    // Remove the unused media records before yielding, while this usage snapshot is current.
    await Promise.all([cleanup, ...unused.map(([assetId]) => removeAsset(deps, assetId))])
    return reply.code(204).send()
  })

  app.post('/api/projects/:id/duplicate', async (req, reply) => {
    const source = getProject(parse(IdParams, req.params).id)
    const now = new Date().toISOString()
    const copy: Project = {
      ...structuredClone(source),
      id: newId('p'),
      name: `${source.name} (copy)`.slice(0, 200),
      createdAt: now,
      updatedAt: now,
      revision: 0,
    }
    const revision = store.saveProject(copy, 0)
    return reply.code(201).send({ ...copy, revision })
  })

  app.get('/api/projects/:id/ass', async (req, reply) => {
    const project = getProject(parse(IdParams, req.params).id)
    // The document only changes with the project revision or the installed packs.
    const etag = `"${project.id}-${project.revision}-${packs.version ?? 'none'}"`
    void reply.header('etag', etag).header('cache-control', 'no-cache')
    if (req.headers['if-none-match'] === etag) return reply.code(304).send()
    const ass = buildAss(project, { resolveAnimation: animationResolver(packs) })
    return reply.type('text/plain; charset=utf-8').send(ass)
  })
}
