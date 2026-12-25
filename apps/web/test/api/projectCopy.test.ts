import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { api, auth } from '@/api/index.ts'
import {
  closeProject,
  isCopy,
  openProject,
  readCopy,
  requestProject,
  writeCopy,
} from '@/api/projectCopy.ts'
import { forgetHost } from '@/app/forget.ts'
import { idbClear, idbGet, idbKeys, idbSet } from '@/lib/idb.ts'
import { makeProject } from '../fixtures.ts'

let host: MockInstance<typeof api.project>

beforeEach(async () => {
  await idbClear('cache')
  await idbClear('drafts')
  auth.setSession({ token: 'tok', deviceId: 'dev1' })
  host = vi.spyOn(api, 'project')
})

describe('project copies', () => {
  it('opens a copy without a request when the project list has nothing newer', async () => {
    await writeCopy(makeProject({ id: 'a', revision: 4 }))
    const p = await openProject('a', 4)
    expect(p.revision).toBe(4)
    expect(isCopy(p)).toBe(true)
    expect(host).not.toHaveBeenCalled()
  })

  it('asks the host when the list has a newer revision, or does not know the project', async () => {
    await writeCopy(makeProject({ id: 'a', revision: 4 }))
    host.mockResolvedValue(makeProject({ id: 'a', revision: 5 }))
    expect((await openProject('a', 5)).revision).toBe(5)
    expect((await openProject('a', undefined)).revision).toBe(5)
    expect(host).toHaveBeenCalledTimes(2)
  })

  it('uses the answer already asked for on the tap, once', async () => {
    host.mockResolvedValue(makeProject({ id: 'b' }))
    requestProject('b')
    await openProject('b', 1)
    expect(host).toHaveBeenCalledTimes(1)
    await openProject('b', 1)
    expect(host).toHaveBeenCalledTimes(2)
  })

  it('keeps the eight opened last', async () => {
    for (let i = 0; i < 10; i++) void writeCopy(makeProject({ id: `p${i}` }))
    await writeCopy(makeProject({ id: 'p2' }))
    expect(await readCopy('p1')).toBeUndefined()
    expect(await readCopy('p2')).toBeDefined()
    expect(await readCopy('p9')).toBeDefined()
    expect((await idbKeys('cache')).filter((k) => String(k).startsWith('project:'))).toHaveLength(8)
  })

  it('unpairing forgets the host but keeps edits it never received', async () => {
    const qc = new QueryClient()
    qc.setQueryData(['projects'], [1])
    await writeCopy(makeProject({ id: 'a' }))
    await idbSet('drafts', 'a', { patches: [] })
    auth.clear()
    await forgetHost(qc)
    await writeCopy(makeProject({ id: 'late' }))
    expect(qc.getQueryData(['projects'])).toBeUndefined()
    expect(await idbKeys('cache')).toEqual([])
    expect(await idbGet('drafts', 'a')).toBeDefined()
  })

  it('opened again at once, waits for the edits it was left with', async () => {
    let onHost = 4
    host.mockImplementation(async () => makeProject({ id: 'c', revision: onHost }))
    await writeCopy(makeProject({ id: 'c', revision: 4 }))
    const save = Promise.withResolvers<void>()
    closeProject('c', save.promise)
    // The tap on Home, with a list that still has the old revision.
    requestProject('c')
    const opened = openProject('c', 4)
    await new Promise((r) => setTimeout(r, 20))
    expect(host).not.toHaveBeenCalled()
    onHost = 5
    save.resolve()
    expect((await opened).revision).toBe(5)
  })

  it('opens all the same when that save fails or never ends', async () => {
    host.mockResolvedValue(makeProject({ id: 'd', revision: 2 }))
    closeProject('d', Promise.reject(new Error('offline')))
    expect((await openProject('d', 2)).revision).toBe(2)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      closeProject('d', new Promise(() => undefined))
      const opened = openProject('d', 2)
      await vi.advanceTimersByTimeAsync(4_000)
      vi.useRealTimers()
      expect((await opened).revision).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
