/**
 * The export that shows a reel as it is now: running, waiting or finished. An app that was closed
 * while a video was made finds it again with this, and asking for the same video twice gives the
 * one that is there. After a change of the reel there is none.
 */
import { createHash } from 'node:crypto'
import { access } from 'node:fs/promises'
import { ExportSettings, type Job, type Project } from '@reelforge/core'
import type { DataPaths, Store } from '../contracts.ts'
import type { SqliteStore } from '../db/store.ts'
import type { JobQueue } from '../jobs/queue.ts'
import { exportFile } from '../paths.ts'

/** Everything the picture and the sound are made of; not the name, the cover or the revision. */
export const keyOf = (
  d: { store: Pick<Store, 'getAsset'>; build?: string | undefined },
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

/** What an export says about itself from its first moment on: what it shows, and who made it. */
export interface MadeOf {
  /** `keyOf` without the build. */
  made: string
  build?: string
}

export interface CurrentDeps {
  store: SqliteStore
  queue: Pick<JobQueue, 'active' | 'ending'>
  paths: DataPaths
  build?: string | undefined
}

const there = (file: string): Promise<boolean> =>
  access(file).then(
    () => true,
    () => false,
  )

/**
 * `wanted`: only with these settings, and made by this version of the app (another one can make
 * another picture). Otherwise the newest of the whole reel, however it was saved.
 */
export const currentExport = async (
  d: CurrentDeps,
  project: Project,
  wanted?: ExportSettings,
): Promise<Job | undefined> => {
  const keys = { store: d.store }
  for (const { job: stored, payload } of d.store.jobsOfKind('export', 200)) {
    if (stored.projectId !== project.id || d.queue.ending(stored.id)) continue
    const job = d.queue.active(stored.id) ?? stored
    if (job.status === 'failed' || job.status === 'cancelled') continue
    const parsed = ExportSettings.safeParse((payload as { settings?: unknown } | null)?.settings)
    if (!parsed.success || (!wanted && parsed.data.range)) continue
    const now = keyOf(keys, project, parsed.data)
    if (wanted && now !== keyOf(keys, project, wanted)) continue
    const of = job.result as Partial<MadeOf> | undefined
    if (job.status === 'done') {
      // Made before exports said what they show: nothing was saved since.
      const same = of?.made ? of.made === now : !wanted && job.createdAt > project.updatedAt
      if (!same || (wanted && of?.build !== d.build)) continue
      // oxlint-disable-next-line no-await-in-loop -- the first one that is there
      if (!(await there(exportFile(d.paths, job.id)))) continue
      return job
    }
    // One that waits is made of the reel as it is when its turn comes.
    if (job.status === 'queued' || !of?.made || of.made === now) return job
  }
  return undefined
}
