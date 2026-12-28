/** Job submission/listing/cancellation and export downloads. */
import { ExportSettings, JobKind, type Job } from '@reelforge/core'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { exportFile, exportPoster } from '../../paths.ts'
import { currentExport } from '../../render/current.ts'
import { type AppDeps, deviceOf, parse } from '../deps.ts'
import { HttpError, notFound } from '../errors.ts'
import { sendFile } from '../send.ts'

const IdParams = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) })
const ExportParams = z.object({ jobId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) })
const CreateJob = z.object({
  kind: JobKind,
  payload: z.unknown().default({}),
  projectId: z.string().min(1).max(64).optional(),
  assetId: z.string().min(1).max(64).optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  /** Chosen by the client: repeating it returns the job it already started. */
  requestId: z.string().min(8).max(64).optional(),
})
const ExportPayload = z.object({ projectId: z.string(), settings: ExportSettings })
const ListQuery = z.object({
  active: z.enum(['0', '1', 'true', 'false']).optional(),
  projectId: z.string().max(64).optional(),
  assetId: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
})
const DownloadQuery = z.object({ download: z.enum(['0', '1', 'true', 'false']).optional() })

// Control characters plus the characters Windows forbids in file names.
// oxlint-disable-next-line no-control-regex -- matching control characters is the point
const UNSAFE_FILE_CHARS = /[\u0000-\u001f<>:"/\\|?*]+/g

const safeFileName = (name: string): string =>
  name.replace(UNSAFE_FILE_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'reel'

export const jobRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const { store, queue, paths } = deps

  const current = { store, queue, paths, build: deps.build?.sha }

  /** Prefer the queue's live copy (fresher progress than the throttled persisted one). */
  const fresh = (job: Job): Job => queue.active(job.id) ?? job

  /** Request id → job id, so a phone that lost the reply does not start a second export. */
  const requests = new Map<string, string>()

  app.post('/api/jobs', async (req, reply) => {
    const body = parse(CreateJob, req.body)
    const key = body.requestId && `${deviceOf(req).id}:${body.requestId}`
    const earlier = key ? store.getJob(requests.get(key) ?? '') : undefined
    if (earlier) return reply.code(200).send(fresh(earlier))
    if (!queue.has(body.kind))
      throw new HttpError(400, 'unsupported_job', `job kind not available: ${body.kind}`)
    if (body.projectId && !store.getProject(body.projectId)) throw notFound('project')
    if (body.assetId && !store.getAsset(body.assetId)) throw notFound('asset')
    const asked = body.kind === 'export' ? ExportPayload.safeParse(body.payload).data : undefined
    const project = asked && store.getProject(asked.projectId)
    // The same video again, also after the reply was lost and the server started anew.
    const same = project && (await currentExport(current, project, asked.settings))
    if (same) return reply.code(200).send(same)
    const made = asked && deps.ahead?.take(asked.projectId, asked.settings)
    const job =
      made ??
      queue.enqueue(body.kind, body.payload, {
        ...(body.projectId ? { projectId: body.projectId } : {}),
        ...(body.assetId ? { assetId: body.assetId } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
      })
    if (key) {
      requests.set(key, job.id)
      if (requests.size > 200) requests.delete(requests.keys().next().value!)
    }
    return reply.code(201).send(job)
  })

  /** The export of this reel as it is now, for an app that was closed meanwhile. */
  app.get('/api/projects/:id/export', async (req) => {
    const project = store.getProject(parse(IdParams, req.params).id)
    if (!project) throw notFound('project')
    return { job: (await currentExport(current, project)) ?? null }
  })

  app.get('/api/jobs', async (req) => {
    const q = parse(ListQuery, req.query)
    const active = q.active === undefined ? undefined : q.active === '1' || q.active === 'true'
    return store
      .listJobs({
        ...(q.projectId ? { projectId: q.projectId } : {}),
        ...(q.assetId ? { assetId: q.assetId } : {}),
        ...(active !== undefined ? { active } : {}),
        ...(q.limit ? { limit: q.limit } : {}),
      })
      .filter((j) => !active || !queue.ending(j.id))
      .map(fresh)
      .filter((j) => j.kind !== 'export.ahead')
  })

  app.get('/api/jobs/:id', async (req) => {
    const { id } = parse(IdParams, req.params)
    const job = queue.active(id) ?? store.getJob(id)
    if (!job) throw notFound('job')
    return job
  })

  app.post('/api/jobs/:id/cancel', async (req) => {
    const { id } = parse(IdParams, req.params)
    const job = queue.cancel(id)
    if (!job) throw notFound('job')
    // (When somebody says "it stopped": was it the button?)
    req.log.info({ job: id, kind: job.kind, by: req.device?.id, at: job.progress }, 'job cancelled')
    return job
  })

  app.get('/api/exports/:jobId/file', async (req, reply) => {
    const { jobId } = parse(ExportParams, req.params)
    const q = parse(DownloadQuery, req.query)
    const job = store.getJob(jobId)
    if (!job || job.kind !== 'export') throw notFound('export')
    if (job.status !== 'done') throw new HttpError(409, 'not_ready', `export is ${job.status}`)
    const project = job.projectId ? store.getProject(job.projectId) : undefined
    const download = q.download === '1' || q.download === 'true'
    return sendFile(req, reply, exportFile(paths, jobId), {
      cache: 'immutable',
      type: 'video/mp4',
      ...(download ? { downloadName: `${safeFileName(project?.name ?? 'reel')}.mp4` } : {}),
    })
  })

  /** A picture out of the finished video: what a player shows until it is played. */
  app.get('/api/exports/:jobId/poster.jpg', async (req, reply) => {
    const { jobId } = parse(ExportParams, req.params)
    const job = store.getJob(jobId)
    if (job?.kind !== 'export' || job.status !== 'done') throw notFound('export')
    return sendFile(req, reply, exportPoster(paths, jobId), {
      cache: 'immutable',
      type: 'image/jpeg',
    })
  })
}
