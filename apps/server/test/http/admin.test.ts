import { request } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JobDefinition } from '../../src/contracts.ts'
import { UpdateService, type UpdateSettings } from '../../src/update/service.ts'
import { tempDir, waitFor } from '../helpers.ts'
import { makeApp, REMOTE, type Harness } from './harness.ts'

let h: Harness | undefined
let cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await h?.cleanup()
  h = undefined
  for (const c of cleanups) await c()
  cleanups = []
})

const blockingProbe = (): { def: JobDefinition; release: () => void } => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  return {
    def: { kind: 'probe', resource: 'io', defaultPriority: 1, handler: () => gate },
    release,
  }
}

const updatesFor = (dataDir: string, root: string, spawnFn?: never) => {
  let saved: UpdateSettings | undefined
  return new UpdateService({
    dataDir,
    root,
    platform: 'win32',
    settings: { get: () => saved, set: (v) => void (saved = v) },
    ...(spawnFn ? { spawnFn } : {}),
  })
}

describe('admin routes', () => {
  it('status is loopback-only and reports what a restart would interrupt', async () => {
    const probe = blockingProbe()
    h = await makeApp({
      definitions: [probe.def],
      deps: { build: { sha: 'abcabcabcabc', date: '' } },
    })
    const remote = await h.app.inject({ url: '/api/admin/status', remoteAddress: REMOTE })
    expect(remote.statusCode).toBe(403)
    const idle = (await h.app.inject({ url: '/api/admin/status' })).json()
    expect(idle).toMatchObject({ idle: true, jobs: 0, uploads: 0, build: { sha: 'abcabcabcabc' } })

    // How long ago somebody used it.
    await h.app.inject({ url: '/api/projects', headers: h.headers })
    expect((await h.app.inject({ url: '/api/admin/status' })).json().seen).toBeLessThan(60)

    h.queue.enqueue('probe', { assetId: 'a' })
    await waitFor(() => h!.queue.busyJobs().length === 1)
    const busy = (await h.app.inject({ url: '/api/admin/status' })).json()
    expect(busy).toMatchObject({ idle: false, jobs: 1, kinds: ['probe'] })

    // an upload in progress counts too
    const up = await h.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: h.headers,
      payload: { name: 'a.mp4', size: 10, mime: 'video/mp4' },
    })
    expect(up.statusCode).toBeLessThan(300)
    expect((await h.app.inject({ url: '/api/admin/status' })).json().uploads).toBe(1)
    probe.release()
  })

  it('a change that is not answered yet is work, until it is or its phone is gone', async () => {
    const writes = { open: 0 }
    h = await makeApp({ deps: { writes } })
    const idle = async () => (await h!.app.inject({ url: '/api/admin/status' })).json().idle
    const made = await h.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: h.headers,
      payload: { name: 'One' },
    })
    expect([made.statusCode < 300, await idle()]).toEqual([true, true])

    const url = await h.app.listen({ port: 0, host: '127.0.0.1' })
    const phone = request(`${url}/api/projects`, {
      method: 'POST',
      headers: { ...h.headers, 'content-type': 'application/json', 'content-length': 20 },
    })
    phone.on('error', () => undefined)
    phone.write('{"name":')
    await waitFor(() => writes.open === 1)
    expect(await idle()).toBe(false)
    phone.destroy()
    await waitFor(() => writes.open === 0)
    expect(await idle()).toBe(true)
  })

  it('ends soon after it was told to, whoever is still being served', async () => {
    h = await makeApp()
    const url = await h.app.listen({ port: 0, host: '127.0.0.1' })
    const phone = request(`${url}/api/projects`, {
      method: 'POST',
      headers: { ...h.headers, 'content-type': 'application/json', 'content-length': 20 },
    })
    const cut = new Promise((resolve) => phone.once('error', resolve))
    phone.write('{"name":')
    await new Promise((resolve) => setTimeout(resolve, 200))
    const from = performance.now()
    await h.app.close()
    expect(performance.now() - from).toBeLessThan(4_000)
    await cut
  }, 15_000)

  it('restart answers 202 then drains; ifIdle refuses while busy', async () => {
    const probe = blockingProbe()
    const restart = vi.fn<(ifIdle: boolean) => void>()
    h = await makeApp({
      definitions: [probe.def],
      deps: { restart: { request: restart, state: 'preparing' } },
    })
    expect(
      (await h.app.inject({ method: 'POST', url: '/api/admin/restart', remoteAddress: REMOTE }))
        .statusCode,
    ).toBe(403)
    h.queue.enqueue('probe', { assetId: 'a' })
    await waitFor(() => h!.queue.busyJobs().length === 1)
    const refused = await h.app.inject({
      method: 'POST',
      url: '/api/admin/restart',
      payload: { ifIdle: true },
    })
    expect(refused.statusCode).toBe(409)
    const ok = await h.app.inject({ method: 'POST', url: '/api/admin/restart' })
    expect(ok.statusCode).toBe(202)
    expect(ok.json()).toEqual({ restarting: true, exitCode: 75 })
    await waitFor(() => restart.mock.calls.length === 1)
    // The updater follows it here while this version still answers.
    expect((await h.app.inject({ url: '/api/admin/status' })).json().restart).toBe('preparing')
    probe.release()
  })

  it('update settings, state and check-now for Settings', async () => {
    const { dir, cleanup } = await tempDir('rf-upd-')
    cleanups.push(cleanup)
    const root = path.join(dir, 'release')
    await mkdir(path.join(root, 'scripts', 'windows'), { recursive: true })
    await writeFile(path.join(root, 'scripts', 'windows', 'update.ps1'), '# stub')
    await mkdir(path.join(dir, 'releases'), { recursive: true })
    await writeFile(
      path.join(dir, 'releases', 'state.json'),
      '﻿{"lastCheckAt":"2026-11-28T10:00:00Z","result":"up-to-date","junk":1}',
    )
    const spawned: string[][] = []
    const spawnFn = ((cmd: string, args: string[]) => {
      spawned.push([cmd, ...args])
      return { on: () => undefined, unref: () => undefined }
    }) as never
    const updates = updatesFor(dir, root, spawnFn)
    h = await makeApp({ deps: { updates } })
    const get = await h.app.inject({ url: '/api/updates', headers: h.headers })
    expect(get.json()).toMatchObject({
      available: true,
      enabled: true,
      state: { result: 'up-to-date', lastCheckAt: '2026-11-28T10:00:00Z' },
    })
    expect(get.json().state.junk).toBeUndefined()
    expect((await h.app.inject({ url: '/api/updates' })).statusCode).toBe(401)
    const put = await h.app.inject({
      method: 'PUT',
      url: '/api/updates',
      headers: h.headers,
      payload: { enabled: false },
    })
    expect(put.json()).toEqual({ enabled: false })
    expect((await h.app.inject({ url: '/api/admin/status' })).json().updates).toEqual({
      enabled: false,
    })
    const check = await h.app.inject({
      method: 'POST',
      url: '/api/updates/check',
      headers: h.headers,
    })
    expect(check.statusCode).toBe(202)
    expect(spawned[0]![0]).toBe('powershell.exe')
    expect(spawned[0]).toContain('-Now')
  })

  it('check-now is 501 where the updater is not installed', async () => {
    h = await makeApp()
    expect(
      (await h.app.inject({ method: 'POST', url: '/api/updates/check', headers: h.headers }))
        .statusCode,
    ).toBe(501)
  })
})
