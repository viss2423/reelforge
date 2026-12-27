/**
 * The video of a reel, saved before anybody asks for it: as soon as the reel is ready, or was
 * changed and then left alone for a moment, with the settings of the last export. Asking for it
 * then gives it at once, or joins it at the point it has reached.
 *
 * It is a quiet job: it runs while nothing else does, stops for anything somebody waits for, and
 * holds no update back. There is one at most, for the reel touched last, and it is no export of
 * the user's until they ask for it.
 */
import { createHash } from 'node:crypto'
import { rm, statfs } from 'node:fs/promises'
import {
  ExportSettings,
  reelLength,
  type Job,
  type Project,
  type ServerEvent,
} from '@reelforge/core'
import type { DataPaths, JobContext, JobDefinition, Logger } from '../contracts.ts'
import type { SqliteStore } from '../db/store.ts'
import type { JobQueue } from '../jobs/queue.ts'
import { exportFile, exportPoster } from '../paths.ts'
import { runExport } from './index.ts'
import type { RenderOutcome } from './pipeline.ts'

export const AHEAD = 'export.ahead'
/**
 * Left alone for this long: the first save of a reel, the second and so on, until it is exported.
 * One that is changed again and again and never exported costs a few saves, not one per change.
 */
export const CALM_MS = [8_000, 45_000, 180_000, 600_000] as const
/** Told of a change: how long it waits, for a reel that was saved ahead `times` before. */
export const calmFor = (times: number): number => CALM_MS[Math.min(times, CALM_MS.length - 1)]!
/** With less room than this on the disk nothing is saved that nobody asked for. */
const ROOM = 3 * 1024 ** 3

interface AheadPayload {
  projectId: string
  settings: ExportSettings
  /** What the video would show: see `keyOf`. */
  key: string
}

export interface AheadDeps {
  store: SqliteStore
  queue: () => JobQueue
  paths: DataPaths
  log: Logger
  /** Another version can make another picture. */
  build?: string | undefined
  /** The host still works on this reel. */
  working: (projectId: string) => boolean
  /** Runs from the mains (or has no battery). */
  mains?: () => Promise<boolean>
  room?: () => Promise<number>
}

/** Everything the picture and the sound are made of; not the name, the cover or the revision. */
export const keyOf = (
  d: Pick<AheadDeps, 'store' | 'build'>,
  project: Project,
  settings: ExportSettings,
): string => {
  const { name: _n, cover: _c, revision: _r, createdAt: _a, updatedAt: _u, ...made } = project
  const ids = new Set(
    project.tracks.flatMap((t) => t.clips.flatMap((c) => ('assetId' in c ? [c.assetId] : []))),
  )
  const parts = [...ids].map((id = '') => {
    const a = d.store.getAsset(id)
    return [id, a?.size, a?.matte, a?.cleanVoice]
  })
  const as = {
    ...ExportSettings.parse(settings),
    fps: settings.fps ?? project.settings.fps,
    music: settings.music ?? 'keep',
  }
  const sorted = Object.entries(as).toSorted(([a], [b]) => (a < b ? -1 : 1))
  return createHash('sha256')
    .update(JSON.stringify([d.build, made, parts, sorted]))
    .digest('hex')
}

export class SaveAhead {
  readonly #d: AheadDeps
  #timer: ReturnType<typeof setTimeout> | undefined
  /** Saves begun for the reel touched last, since it was exported. */
  #begun: { projectId: string; times: number } | undefined
  #stopped = false
  /** One change after the other. */
  #turn: Promise<void> = Promise.resolve()

  constructor(d: AheadDeps) {
    this.#d = d
  }

  /** (The bus's events are cheap to hear: the work is done when it is calm.) */
  onEvent(e: ServerEvent): void {
    if (e.type === 'project') this.touch(e.projectId)
  }

  touch(projectId: string, wait = calmFor(this.#timesOf(projectId))): void {
    if (this.#stopped) return
    clearTimeout(this.#timer)
    // What is being made of an earlier version only takes the computer's time.
    this.#turn = this.#turn.then(() => this.#dropStale()).catch(() => undefined)
    this.#timer = setTimeout(() => {
      this.#turn = this.#turn
        .then(() => this.#begin(projectId))
        .catch((err: unknown) => this.#d.log.warn({ err, projectId }, 'video not saved ahead'))
    }, wait)
    this.#timer.unref()
  }

  #timesOf(projectId: string): number {
    return this.#begun?.projectId === projectId ? this.#begun.times : 0
  }

  stop(): void {
    this.#stopped = true
    clearTimeout(this.#timer)
  }

  /** The video of exactly this, if it is made or being made: from now on it is an export. */
  take(projectId: string, settings: ExportSettings): Job | undefined {
    const { store } = this.#d
    const project = store.getProject(projectId)
    const made = store
      .jobsOfKind(AHEAD)
      .find((r) => (r.payload as AheadPayload).projectId === projectId)
    if (!project || !made) return undefined
    if ((made.payload as AheadPayload).key !== keyOf(this.#d, project, settings)) {
      // They want another one: this one is in the way.
      this.#turn = this.#turn.then(() => this.#remove(made.job.id)).catch(() => undefined)
      return undefined
    }
    const job = this.#d.queue().promote(made.job.id, 'export')
    if (job) this.#begun = undefined
    if (job) this.#d.log.info({ job: job.id, at: job.progress }, 'export was made ahead')
    return job
  }

  async #dropStale(): Promise<void> {
    const { store } = this.#d
    for (const { job, payload } of store.jobsOfKind(AHEAD)) {
      const p = payload as AheadPayload
      const project = store.getProject(p.projectId)
      // oxlint-disable-next-line no-await-in-loop -- there is one
      if (!project || keyOf(this.#d, project, p.settings) !== p.key) await this.#remove(job.id)
    }
  }

  async #remove(id: string): Promise<void> {
    await this.#d.queue().cancelWhereSettled((j) => j.id === id)
    // Asked for in the meantime: it is the user's now.
    if (this.#d.store.getJob(id)?.kind === 'export') return
    this.#d.store.deleteJob(id)
    await Promise.all(
      [exportFile, exportPoster].map((f) => rm(f(this.#d.paths, id), { force: true })),
    )
  }

  async #begin(projectId: string): Promise<void> {
    const { store, queue, paths } = this.#d
    if (this.#stopped) return
    if (this.#d.working(projectId)) return this.touch(projectId)
    const project = store.getProject(projectId)
    if (!project || reelLength(project) <= 0) return
    if ((await this.#d.mains?.()) === false) return
    const exports = store.jobsOfKind('export')
    // They have it already, as it is now.
    if (
      exports.some(
        ({ job }) =>
          job.projectId === projectId &&
          job.createdAt > project.updatedAt &&
          job.status !== 'cancelled' &&
          job.status !== 'failed',
      )
    )
      return
    const last = exports[0]?.payload as { settings?: unknown } | undefined
    const { range: _, ...rest } = ExportSettings.catch(ExportSettings.parse({})).parse(
      last?.settings ?? {},
    )
    const settings: ExportSettings = { ...rest, music: rest.music ?? 'keep' }
    const key = keyOf(this.#d, project, settings)
    const others = store.jobsOfKind(AHEAD)
    if (others.some((r) => (r.payload as AheadPayload).key === key && r.job.status !== 'cancelled'))
      return
    // oxlint-disable-next-line no-await-in-loop -- there is one
    for (const { job } of others) await this.#remove(job.id)
    const room = this.#d.room ?? (() => statfs(paths.root).then((s) => s.bavail * s.bsize))
    if ((await room()) < ROOM) return
    this.#begun = { projectId, times: this.#timesOf(projectId) + 1 }
    queue().enqueue(AHEAD, { projectId, settings, key } satisfies AheadPayload, { projectId })
  }
}

export const aheadJob = (keyNow: (p: Project, s: ExportSettings) => string): JobDefinition => ({
  kind: AHEAD,
  resource: 'gpu-encode',
  defaultPriority: 90,
  preemptible: true,
  quiet: true,
  handler: async (ctx): Promise<RenderOutcome> => {
    const { projectId, settings, key } = ctx.payload as AheadPayload
    const project = ctx.store.getProject(projectId)
    // (After a restart, or a long wait.)
    if (!project || keyNow(project, settings) !== key) throw new Error('changed meanwhile')
    return runExport(ctx as JobContext<AheadPayload>)
  },
})
