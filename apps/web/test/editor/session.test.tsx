/** Opening from this device's copy while an import or a save of an earlier visit is open. */
import { insertMediaClip, type Project } from '@reelforge/core'
import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { produce } from 'immer'
import { beforeEach, expect, it, vi } from 'vitest'
import { api, ApiError, auth, events } from '@/api/index.ts'
import { writeCopy } from '@/api/projectCopy.ts'
import { createQueryClient, qk } from '@/api/queries.ts'
import { useProjectSession } from '@/editor/session.ts'
import { editorStore } from '@/state/editorStore.ts'
import { noteReel } from '@/state/reels.ts'
import { hasOpenImport, resetImportsForTests, watchImports } from '@/state/imports.ts'
import { idbDraftStore } from '@/state/sync.ts'
import { uploadsStore } from '@/state/uploads.ts'
import { makeAsset, makeProject } from '../fixtures.ts'

const clip = makeAsset({ id: 'a1' })
const before = makeProject({
  id: 'p1',
  revision: 1,
  tracks: makeProject().tracks.map((t) => ({ ...t, clips: [] })),
})
const after: Project = produce(before, (d) => {
  insertMediaClip(d, { trackId: d.tracks.find((t) => t.kind === 'main')!.id, asset: clip })
  d.revision = 2
})
const assetIds = () =>
  editorStore
    .getState()
    .project?.tracks.flatMap((t) => t.clips.flatMap((c) => ('assetId' in c ? [c.assetId] : [])))

const open = (created?: Project) => {
  const qc = createQueryClient()
  if (created) qc.setQueryData(qk.project('p1'), created)
  qc.setQueryData(qk.projects, [
    { id: 'p1', name: 'x', createdAt: '', updatedAt: '', duration: 0, revision: 1 },
  ])
  qc.setQueryData(qk.assets, [clip])
  return renderHook(() => useProjectSession('p1'), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  })
}

beforeEach(async () => {
  auth.setSession({ token: 't', deviceId: 'd' })
  vi.spyOn(api, 'asset').mockResolvedValue(clip)
  vi.spyOn(api, 'assets').mockResolvedValue({ list: [clip] })
  resetImportsForTests()
  uploadsStore.setState({ tasks: [] })
  localStorage.setItem(
    'rf.imports',
    JSON.stringify({ p1: { at: Date.now(), files: [{ assetId: 'a1' }] } }),
  )
  watchImports()
  await writeCopy(before)
})

it('does not add a clip again that the host already has in the reel', async () => {
  vi.spyOn(api, 'project').mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, 600))
    return after
  })
  const h = open()
  await waitFor(() => expect(h.result.current.status).toBe('ready'))
  expect(assetIds()).toEqual([])
  await waitFor(() => expect(assetIds()).toEqual(['a1']))
  await waitFor(() => expect(hasOpenImport('p1')).toBe(false))
  expect(uploadsStore.getState().tasks).toEqual([])
})

it('leaves the clip owed while the host is out of reach, and looks again on reconnect', async () => {
  let reconnect = () => undefined as unknown
  vi.spyOn(events, 'onReconnect').mockImplementation((cb) => {
    reconnect = () => cb(true)
    return () => true
  })
  const project = vi.spyOn(api, 'project').mockRejectedValue(new ApiError(0, 'offline'))
  const h = open()
  await waitFor(() => expect(h.result.current.status).toBe('ready'))
  await new Promise((r) => setTimeout(r, 50))
  expect(uploadsStore.getState().tasks).toEqual([])
  expect(hasOpenImport('p1')).toBe(true)
  project.mockResolvedValue(before)
  reconnect()
  await waitFor(() => expect(uploadsStore.getState().tasks).toHaveLength(1))
})

it('does not open a copy older than the unsent edits', async () => {
  localStorage.removeItem('rf.imports')
  await idbDraftStore.set('p1', {
    baseRevision: 2,
    patches: [{ op: 'replace', path: ['name'], value: 'mine' }],
    savedAt: 1,
  })
  const project = vi.spyOn(api, 'project').mockResolvedValue(after)
  vi.spyOn(api, 'saveProject').mockResolvedValue(3)
  const h = open()
  await waitFor(() => expect(h.result.current.status).toBe('ready'))
  expect(project).toHaveBeenCalledOnce()
  await waitFor(() => expect(editorStore.getState().project?.name).toBe('mine'))
  expect(assetIds()).toEqual(['a1'])
})

it('shows the reel that was finished before the editor listened', async () => {
  localStorage.removeItem('rf.imports')
  const project = vi.spyOn(api, 'project').mockResolvedValue(after)
  // Home opens what it created itself; the host has the photos already, and is done.
  noteReel({
    projectId: 'p1',
    run: 'r1',
    state: 'ready',
    message: 'Ready',
    progress: 1,
    revision: 2,
    since: '2026-01-01T00:00:00Z',
  })
  open(before)
  await waitFor(() => expect(assetIds()).toEqual(['a1']))
  expect(project).toHaveBeenCalledOnce()
})
