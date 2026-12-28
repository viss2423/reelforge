/** An app that was closed while a video was saved finds it again; the same video is made once. */
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ExportSettings, type Job, type Project } from '@reelforge/core'
import { afterEach, expect, it } from 'vitest'
import type { JobContext } from '../../src/contracts.ts'
import { JobQueue } from '../../src/jobs/queue.ts'
import { exportFile } from '../../src/paths.ts'
import { currentExport, keyOf } from '../../src/render/current.ts'
import { log, waitFor } from '../helpers.ts'
import { makeApp, type Harness } from '../http/harness.ts'
import { mainClips, makeProject } from './harness.ts'

let h: Harness
afterEach(() => h.cleanup())

const setup = async () => {
  const saves: { id: string; end: () => void }[] = []
  const save = (ctx: JobContext): Promise<unknown> => {
    const { projectId, settings } = ctx.payload as { projectId: string; settings: ExportSettings }
    const of = { made: keyOf(ctx, ctx.store.getProject(projectId)!, settings) }
    ctx.job.result = of
    return new Promise((resolve, reject) => {
      ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason as Error))
      ctx.progress(0.4, 'Encoding', 9_000_000)
      const file = exportFile(ctx.paths, ctx.job.id)
      saves.push({
        id: ctx.job.id,
        end: () =>
          void mkdir(path.dirname(file), { recursive: true })
            .then(() => writeFile(file, 'film'))
            .then(() => resolve({ size: 4, ...of })),
      })
    })
  }
  const definitions = [
    {
      kind: 'export' as const,
      resource: 'gpu-encode' as const,
      defaultPriority: 40,
      handler: save,
    },
  ]
  h = await makeApp({ definitions })
  h.queue.start()
  const project = makeProject([{ kind: 'main', clips: mainClips([{ duration: 1_000_000 }]) }])
  h.store.saveProject(project, 0)
  return { saves, project, definitions }
}
const ask = async (project: Project, s: object = {}): Promise<Job> =>
  (
    await h.app.inject({
      method: 'POST',
      url: '/api/jobs',
      headers: h.headers,
      payload: {
        kind: 'export',
        projectId: project.id,
        payload: { projectId: project.id, settings: { ...ExportSettings.parse({}), ...s } },
      },
    })
  ).json<Job>()
const current = async (project: Project): Promise<Job | null> => {
  const url = `/api/projects/${project.id}/export`
  return (await h.app.inject({ url, headers: h.headers })).json<{ job: Job | null }>().job
}
const change = (project: Project, revision: number) =>
  h.store.saveProject(
    {
      ...project,
      tracks: makeProject([{ kind: 'main', clips: mainClips([{ duration: 2_000_000 }]) }]).tracks,
    },
    revision,
  )

it('tells of the save that runs, then of the finished video, and makes it once', async () => {
  const { saves, project } = await setup()
  expect(await current(project)).toBeNull()
  const { id } = await ask(project)
  await waitFor(() => saves.length === 1)
  expect(await current(project)).toMatchObject({ id, status: 'running', progress: 0.4, eta: 9e6 })
  expect((await ask(project)).id).toBe(id)
  saves[0]!.end()
  await h.queue.idle()
  // Another name is no other video.
  h.store.saveProject({ ...project, name: 'other' }, 1)
  expect(await current(project)).toMatchObject({ id, status: 'done' })
  expect(await ask(project)).toMatchObject({ id, status: 'done' })
  expect(saves).toHaveLength(1)
})

it('makes a new one after a change, with other settings, and when the file is gone', async () => {
  const { saves, project } = await setup()
  const first = await ask(project)
  await waitFor(() => saves.length === 1)
  // Changed while it is saved: that is the video of an earlier version.
  change(project, 1)
  expect(await current(project)).toBeNull()
  const second = await ask(project)
  expect(second.id).not.toBe(first.id)
  saves[0]!.end()
  await waitFor(() => saves.length === 2)
  saves[1]!.end()
  await h.queue.idle()
  expect((await current(project))?.id).toBe(second.id)
  const large = await ask(project, { resolution: '2160p' })
  expect([first.id, second.id]).not.toContain(large.id)
  await waitFor(() => saves.length === 3)
  saves[2]!.end()
  await h.queue.idle()
  await rm(exportFile(h.paths, large.id))
  expect((await current(project))?.id).toBe(second.id)
  expect((await ask(project, { resolution: '2160p' })).id).not.toBe(large.id)
  await waitFor(() => saves.length === 4)
  saves[3]!.end()
})

it('offers a video of an earlier version of the app, and makes it anew when asked for', async () => {
  const { saves, project } = await setup()
  const { id } = await ask(project)
  await waitFor(() => saves.length === 1)
  saves[0]!.end()
  await h.queue.idle()
  const d = { store: h.store, queue: h.queue, paths: h.paths, build: 'newer' }
  const now = h.store.getProject(project.id)!
  expect((await currentExport(d, now))?.id).toBe(id)
  expect(await currentExport(d, now, ExportSettings.parse({ music: 'keep' }))).toBeUndefined()
})

it('finds the save again after the server was started anew in the middle of it', async () => {
  const { saves, project, definitions } = await setup()
  const { id } = await ask(project)
  await waitFor(() => saves.length === 1)
  await h.queue.stop()
  const { store, bus, paths } = h
  const queue = new JobQueue({
    store,
    bus,
    paths: () => paths,
    tools: {} as never,
    log,
    definitions,
  })
  expect(queue.recover()).toMatchObject({ queued: 1 })
  const now = () => currentExport({ store, queue, paths }, store.getProject(project.id)!)
  expect(await now()).toMatchObject({ id, status: 'queued' })
  queue.start()
  await waitFor(() => saves.length === 2)
  expect(await now()).toMatchObject({ id, status: 'running', progress: 0.4 })
  saves[1]!.end()
  await queue.idle()
  expect(await now()).toMatchObject({ id, status: 'done' })
  await queue.stop()
})
