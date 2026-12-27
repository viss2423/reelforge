import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ExportSettings, type Project } from '@reelforge/core'
import { afterEach, expect, it, vi } from 'vitest'
import type { JobContext, JobDefinition } from '../../src/contracts.ts'
import { exportFile } from '../../src/paths.ts'
import { AHEAD, calmFor, SaveAhead, type AheadDeps } from '../../src/render/ahead.ts'
import { delay, log, waitFor } from '../helpers.ts'
import { makeApp, type Harness } from '../http/harness.ts'
import { mainClips, makeProject } from './harness.ts'

let h: Harness
let ahead: SaveAhead
afterEach(async () => {
  ahead.stop()
  await h.cleanup()
})

const settings = ExportSettings.parse({ fps: 60, music: 'keep' })

/** Saves that end when they are told to. */
const setup = async (over: Partial<AheadDeps> = {}) => {
  const saves: { id: string; end: () => void }[] = []
  const save = (ctx: JobContext): Promise<unknown> =>
    new Promise((resolve, reject) => {
      ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason as Error))
      ctx.progress(0.4, 'Encoding')
      const file = exportFile(ctx.paths, ctx.job.id)
      saves.push({
        id: ctx.job.id,
        end: () =>
          void mkdir(path.dirname(file), { recursive: true })
            .then(() => writeFile(file, 'film'))
            .then(() => resolve({ size: 4 })),
      })
    })
  const def = (kind: JobDefinition['kind'], quiet: boolean): JobDefinition => ({
    kind,
    resource: 'gpu-encode',
    defaultPriority: quiet ? 90 : 40,
    quiet,
    preemptible: quiet,
    handler: save,
  })
  const deps = { ahead: { take: (id: string, s: ExportSettings) => ahead.take(id, s) } }
  h = await makeApp({ definitions: [def('export', false), def(AHEAD, true)], deps })
  ahead = new SaveAhead({
    store: h.store,
    queue: () => h.queue,
    paths: h.paths,
    log,
    working: () => false,
    room: () => Promise.resolve(1e12),
    ...over,
  })
  h.queue.start()
  const project = makeProject([{ kind: 'main', clips: mainClips([{ duration: 1_000_000 }]) }])
  h.store.saveProject(project, 0)
  // What was exported last, some time ago, from another reel.
  h.store.putJob({
    id: 'before',
    kind: 'export',
    status: 'done',
    progress: 1,
    createdAt: new Date(0).toISOString(),
  })
  return { saves, project, last: () => h.store.jobsOfKind(AHEAD) }
}

const ask = (project: Project, s: object = {}) =>
  h.app.inject({
    method: 'POST',
    url: '/api/jobs',
    headers: h.headers,
    payload: {
      kind: 'export',
      projectId: project.id,
      payload: { projectId: project.id, settings: { ...ExportSettings.parse({}), ...s } },
    },
  })
const listed = async (): Promise<string[]> => {
  const r = await h.app.inject({ method: 'GET', url: '/api/jobs', headers: h.headers })
  return r.json<{ id: string }[]>().map((j) => j.id)
}

it('gives the video at once that was made before it was asked for', async () => {
  const { saves, project } = await setup()
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 1)
  saves[0]!.end()
  await h.queue.idle()
  // Until it is asked for it is nobody's.
  expect(await listed()).toEqual(['before'])
  const r = await ask(project)
  expect(r.json()).toMatchObject({ id: saves[0]!.id, kind: 'export', status: 'done' })
  expect(await listed()).toEqual([saves[0]!.id, 'before'])
  // And it is not made a second time.
  ahead.touch(project.id, 5)
  await delay(60)
  expect(saves).toHaveLength(1)
})

it('joins the save that is running, at the point it has reached, and nothing stops it any more', async () => {
  const { saves, project } = await setup()
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 1)
  const told: string[] = []
  h.bus.subscribe((e) => {
    if (e.type === 'job') told.push(`${e.job.kind} ${e.job.status}`)
  })
  const r = await ask(project)
  expect(r.json()).toMatchObject({ id: saves[0]!.id, kind: 'export', progress: 0.4 })
  ahead.touch(project.id, 5)
  await delay(60)
  saves[0]!.end()
  await h.queue.idle()
  expect(h.store.getJob(saves[0]!.id)?.status).toBe('done')
  expect(told.at(-1)).toBe('export done')
  expect(saves).toHaveLength(1)
})

it('begins again after a change, and leaves nothing of the earlier one', async () => {
  const { saves, project, last } = await setup()
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 1)
  saves[0]!.end()
  await h.queue.idle()
  // Another name is no other video.
  h.store.saveProject({ ...project, name: 'other' }, 1)
  ahead.touch(project.id, 5)
  await delay(60)
  expect(saves).toHaveLength(1)
  const longer = makeProject([{ kind: 'main', clips: mainClips([{ duration: 2_000_000 }]) }])
  const changed = { ...longer, id: project.id }
  h.store.saveProject(changed, 2)
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 2)
  expect(existsSync(exportFile(h.paths, saves[0]!.id))).toBe(false)
  expect(last().map((r) => r.job.id)).toEqual([saves[1]!.id])
})

it('makes what is asked for when it is something else', async () => {
  const { saves, project, last } = await setup()
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 1)
  const r = await ask(project, { resolution: '720p' })
  await waitFor(() => saves.length === 2)
  expect(r.json()).toMatchObject({ id: saves[1]!.id, status: 'queued' })
  saves[1]!.end()
  await h.queue.idle()
  expect(last()).toEqual([])
  expect(await listed()).toEqual([saves[1]!.id, 'before'])
})

it('uses the settings of the last export, and holds no update back', async () => {
  const { saves, project, last } = await setup()
  await ask(project, settings)
  await waitFor(() => saves.length === 1)
  saves[0]!.end()
  await h.queue.idle()
  h.store.saveProject(
    {
      ...project,
      tracks: [...project.tracks, { ...project.tracks[0]!, id: 'x', clips: [] }],
      updatedAt: new Date(Date.now() + 1000).toISOString(),
    },
    1,
  )
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 2)
  expect(last()[0]!.payload).toMatchObject({ settings: { fps: 60 } })
  expect(h.queue.busyJobs()).toEqual([])
})

it('waits for the reel to be ready, and does nothing without room or on the battery', async () => {
  let working = true
  const { saves, project } = await setup({
    working: () => working,
    mains: () => Promise.resolve(false),
  })
  ahead.touch(project.id, 5)
  await delay(60)
  working = false
  ahead.touch(project.id, 5)
  await delay(60)
  expect(saves).toHaveLength(0)
})

it('keeps one video: the one of the reel touched last', async () => {
  const { saves, project, last } = await setup()
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 1)
  saves[0]!.end()
  await h.queue.idle()
  const other = makeProject([{ kind: 'main', clips: mainClips([{ duration: 3_000_000 }]) }])
  h.store.saveProject(other, 0)
  ahead.touch(other.id, 5)
  await waitFor(() => saves.length === 2)
  expect(existsSync(exportFile(h.paths, saves[0]!.id))).toBe(false)
  expect(last()).toHaveLength(1)
  // Deleting the reel deletes its video.
  saves[1]!.end()
  await h.queue.idle()
  const url = `/api/projects/${other.id}`
  await h.app.inject({ method: 'DELETE', url, headers: h.headers })
  await waitFor(() => !existsSync(exportFile(h.paths, saves[1]!.id)))
  expect(last()).toEqual([])
})

it('stops for a job that somebody waits for, and goes on after it', async () => {
  const { saves, project } = await setup()
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 1)
  h.queue.enqueue('export', {})
  await waitFor(() => saves.length === 2)
  expect(saves[1]!.id).not.toBe(saves[0]!.id)
  saves[1]!.end()
  await waitFor(() => saves.length === 3)
  expect(saves[2]!.id).toBe(saves[0]!.id)
})

it('waits longer each time a reel is changed and never exported', async () => {
  expect([0, 1, 2, 3, 9].map(calmFor)).toEqual([8000, 45_000, 180_000, 600_000, 600_000])
  const { saves, project } = await setup()
  const timer = vi.spyOn(globalThis, 'setTimeout')
  const waits = () => {
    timer.mockClear()
    ahead.onEvent({ type: 'project', projectId: project.id, revision: 1, origin: 'phone' })
    return timer.mock.calls.map((c) => c[1])
  }
  expect(waits()).toContain(8000)
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 1)
  expect(waits()).toContain(45_000)
  await ask(project)
  expect(waits()).toContain(8000)
  timer.mockRestore()
})

it('makes it again after an update, not what the earlier version made', async () => {
  const { saves, project, last } = await setup()
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 1)
  saves[0]!.end()
  await h.queue.idle()
  ahead.stop()
  ahead = new SaveAhead({
    store: h.store,
    queue: () => h.queue,
    paths: h.paths,
    log,
    build: 'newer',
    working: () => false,
    room: () => Promise.resolve(1e12),
  })
  ahead.touch(project.id, 5)
  await waitFor(() => saves.length === 2)
  expect(last().map((r) => r.job.id)).toEqual([saves[1]!.id])
})
