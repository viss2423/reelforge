/** Export after the app was reloaded: the running export is shown, never a second one. */
import type { Job } from '@reelforge/core'
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/api/index.ts'
import { createQueryClient, qk } from '@/api/queries.ts'
import { ExportDialog } from '@/editor/export/ExportDialog.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { makeProject, videoClip } from '../../fixtures.ts'
import { makeJob } from '../panels/helpers.ts'

vi.mock('@/editor/session.ts', () => ({ flushProject: async () => undefined }))

const job = (over: Partial<Job> = {}): Job =>
  makeJob({ id: 'x1', kind: 'export', projectId: 'p1', status: 'running', progress: 0.4, ...over })

const start = vi.fn<typeof api.startExport>()
const current = vi.fn<typeof api.reelVideo>()
let starting: { mockRestore: () => void }

const open = (jobs?: Job[]) => {
  const qc = createQueryClient()
  if (jobs) qc.setQueryData(qk.jobs, jobs)
  render(
    <QueryClientProvider client={qc}>
      <ExportDialog open onClose={() => undefined} />
    </QueryClientProvider>,
  )
  return qc
}

beforeEach(() => {
  start.mockReset().mockResolvedValue(job({ id: 'new' }))
  starting = vi.spyOn(api, 'startExport').mockImplementation(start)
  current.mockReset().mockResolvedValue({ job: null })
  vi.spyOn(api, 'reelVideo').mockImplementation(current)
  localStorage.clear()
  editorStore.getState().load(
    makeProject({
      id: 'p1',
      tracks: [{ id: 'main', kind: 'main', clips: [videoClip(0, 4_000_000)] }],
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows the export that is running, and its result when it finishes', async () => {
  current.mockResolvedValue({ job: job() })
  const qc = open([job({ id: 'other', projectId: 'p2', progress: 0.9 }), job()])
  expect(screen.queryByTestId('export-start')).toBeNull()
  expect(screen.getByText('40%')).toBeTruthy()
  await waitFor(() => expect(current).toHaveBeenCalled())
  qc.setQueryData(qk.jobs, [job({ status: 'failed', error: 'disk full' })])
  expect(await screen.findByText('disk full')).toBeTruthy()
})

it('starts all the same when the app was just being updated', async () => {
  starting.mockRestore()
  const make = vi
    .spyOn(api, 'exportProject')
    .mockResolvedValue(job({ id: 'new' }))
    .mockRejectedValueOnce(new ApiError(0, 'Load failed'))
  open([])
  fireEvent.click(screen.getByTestId('export-start'))
  await waitFor(() => expect(make).toHaveBeenCalledTimes(2), { timeout: 3000 })
})

it('exports as usual when nothing was made of this reel as it is', async () => {
  open([job({ projectId: 'p2' }), job({ status: 'done' })])
  fireEvent.click(await screen.findByTestId('export-start'))
  await waitFor(() => expect(start).toHaveBeenCalledOnce())
})

it('gives the finished video when the app was closed meanwhile, and a new one when asked', async () => {
  const done = job({ status: 'done', progress: 1 })
  current.mockResolvedValue({ job: done })
  open([done])
  expect(await screen.findByTestId('export-done')).toBeTruthy()
  expect(screen.queryByTestId('export-start')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'New export' }))
  fireEvent.click(await screen.findByTestId('export-start'))
  await waitFor(() => expect(start).toHaveBeenCalledOnce())
})

it('shows the settings, not the export of an earlier version that still runs', async () => {
  current.mockResolvedValue({ job: null })
  open([job()])
  expect(await screen.findByTestId('export-start')).toBeTruthy()
})
