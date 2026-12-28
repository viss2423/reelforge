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
  vi.spyOn(api, 'startExport').mockImplementation(start)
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
  const qc = open([job({ id: 'other', projectId: 'p2', progress: 0.9 }), job()])
  expect(screen.queryByTestId('export-start')).toBeNull()
  expect(screen.getByText('40%')).toBeTruthy()
  qc.setQueryData(qk.jobs, [job({ status: 'failed', error: 'disk full' })])
  expect(await screen.findByText('disk full')).toBeTruthy()
})

it('starts no second export when the job list was not loaded yet', async () => {
  // The list never answers; the question asked before starting does.
  const jobs = vi
    .spyOn(api, 'jobs')
    .mockImplementation((filter) =>
      filter?.active ? Promise.resolve([job()]) : new Promise(() => undefined),
    )
  const qc = open()
  fireEvent.click(await screen.findByTestId('export-start'))
  await waitFor(() => expect(jobs).toHaveBeenCalledWith({ projectId: 'p1', active: true }))
  await waitFor(() => expect(screen.queryByTestId('export-start')).toBeNull())
  expect(start).not.toHaveBeenCalled()
  qc.clear()
})

it('starts all the same when the app was just being updated', async () => {
  const jobs = vi
    .spyOn(api, 'jobs')
    .mockResolvedValue([])
    .mockRejectedValueOnce(new ApiError(0, 'Load failed'))
  open([])
  fireEvent.click(screen.getByTestId('export-start'))
  await waitFor(() => expect(start).toHaveBeenCalledOnce(), { timeout: 3000 })
  expect(jobs).toHaveBeenCalledTimes(2)
})

it('exports as usual when nothing runs for this reel', async () => {
  vi.spyOn(api, 'jobs').mockResolvedValue([])
  open([job({ projectId: 'p2' }), job({ status: 'done' })])
  fireEvent.click(screen.getByTestId('export-start'))
  await waitFor(() => expect(start).toHaveBeenCalledOnce())
})
