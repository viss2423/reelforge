/**
 * Host administration: loopback-only routes the self-updater and watchdog
 * (scripts/windows/*.ps1) call on the machine itself, and the authenticated update settings
 * the Settings screen shows.
 *
 * - `GET  /api/admin/status`   build, uptime and whether anything would be interrupted by a
 *   restart (running/queued jobs other than the preemptible trend run, active uploads).
 * - `POST /api/admin/restart`  drain and exit with {@link RESTART_EXIT_CODE}; the launcher
 *   starts the (new) release at once. `{ "ifIdle": true }` refuses (409) while busy.
 * - `GET/PUT /api/updates`, `POST /api/updates/check` for Settings.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { isLoopbackRequest } from '../../auth/index.ts'
import { type AppDeps, parse } from '../deps.ts'
import { HttpError } from '../errors.ts'

/** Exit code of a planned restart: the launcher relaunches immediately (no back-off). */
export const RESTART_EXIT_CODE = 75

const RestartBody = z.object({ ifIdle: z.boolean().optional() }).nullish()
const UpdatesBody = z.object({ enabled: z.boolean() })

const requireLoopback = (req: FastifyRequest): void => {
  if (!isLoopbackRequest(req.socket.remoteAddress, req.headers))
    throw new HttpError(403, 'loopback_only', 'only available on the host machine')
}

export const busyOf = (deps: Pick<AppDeps, 'queue' | 'uploads' | 'writes'>) => {
  const jobs = deps.queue.busyJobs()
  const uploads = deps.uploads.activeCount()
  const requests = deps.writes?.open ?? 0
  return {
    idle: jobs.length === 0 && uploads === 0 && requests === 0,
    jobs: jobs.length,
    kinds: [...new Set(jobs.map((j) => j.kind))],
    uploads,
    requests,
  }
}

const seenAgo = (deps: Pick<AppDeps, 'auth'>): number | null => {
  const last = Math.max(...deps.auth.listDevices().map((d) => Date.parse(d.lastSeenAt)))
  return Number.isFinite(last) ? Math.max(0, Math.round((Date.now() - last) / 1000)) : null
}

export const adminRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const pub = { config: { public: true } }

  app.get('/api/admin/status', pub, async (req, reply) => {
    requireLoopback(req)
    void reply.header('cache-control', 'no-store')
    return {
      ok: true,
      version: deps.version,
      build: deps.build ?? null,
      webBuild: deps.webBuild?.() ?? null,
      pid: process.pid,
      uptime: Math.round(process.uptime()),
      ...busyOf(deps),
      // Seconds since any device asked for something: the updater keeps out of the way.
      seen: seenAgo(deps),
      restart: deps.restart?.state ?? null,
      updates: { enabled: deps.updates?.settings.enabled ?? false },
    }
  })

  app.post('/api/admin/restart', pub, async (req, reply) => {
    requireLoopback(req)
    const body = parse(RestartBody, req.body)
    const { restart } = deps
    if (!restart) throw new HttpError(501, 'not_supported', 'restart is not available')
    const busy = busyOf(deps)
    if (body?.ifIdle && !busy.idle)
      throw new HttpError(409, 'busy', 'jobs or uploads are running', busy)
    req.log.info({ busy }, 'restart requested')
    // answer first, then drain: the caller waits for /api/health of the new process
    reply.raw.once('finish', () => setImmediate(() => restart.request(body?.ifIdle ?? false)))
    return reply.code(202).send({ restarting: true, exitCode: RESTART_EXIT_CODE })
  })

  app.get('/api/updates', async () => {
    const u = deps.updates
    return {
      available: u?.available ?? false,
      enabled: u?.settings.enabled ?? false,
      state: (await u?.state()) ?? null,
      build: deps.build ?? null,
      webBuild: deps.webBuild?.() ?? null,
    }
  })

  app.put('/api/updates', async (req) => {
    const u = deps.updates
    if (!u) throw new HttpError(501, 'not_supported', 'updates are not available')
    return u.setEnabled(parse(UpdatesBody, req.body).enabled)
  })

  app.post('/api/updates/check', async (_req, reply) => {
    if (!deps.updates?.checkNow())
      throw new HttpError(501, 'not_supported', 'the updater is not installed on this host')
    return reply.code(202).send({ started: true })
  })
}
