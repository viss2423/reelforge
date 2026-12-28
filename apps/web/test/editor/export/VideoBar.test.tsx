/** The line under the top bar for whoever comes back to a reel whose video is being saved. */
import type { Job } from '@reelforge/core'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { createQueryClient, qk } from '@/api/queries.ts'
import { VideoBar } from '@/editor/export/VideoBar.tsx'
import { isExportWatched } from '@/exports/watch.ts'
import { editorStore } from '@/state/editorStore.ts'
import { makeProject, videoClip } from '../../fixtures.ts'
import { makeJob } from '../panels/helpers.ts'

const job = (over: Partial<Job> = {}): Job =>
  makeJob({ id: 'x1', kind: 'export', projectId: 'p1', status: 'running', progress: 0.4, ...over })

const onOpen = vi.fn<() => void>()
const ask = vi.fn<typeof api.reelVideo>()
const show = (jobs: Job[], current: Job | null) => {
  ask.mockReset().mockResolvedValue({ job: current })
  vi.spyOn(api, 'reelVideo').mockImplementation(ask)
  const qc = createQueryClient()
  qc.setQueryData(qk.jobs, jobs)
  render(
    <QueryClientProvider client={qc}>
      <VideoBar onOpen={onOpen} />
    </QueryClientProvider>,
  )
  return qc
}

beforeEach(() => {
  localStorage.clear()
  onOpen.mockReset()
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

it('says how far the video is, then offers it, without a gap and without a second notice', async () => {
  const running = job({ eta: 10_000_000 })
  const qc = show([running], running)
  const bar = await screen.findByTestId('video-bar')
  expect(bar.textContent).toMatch(/Saving your video · 40% · .*10 s/)
  await waitFor(() => expect(ask).toHaveBeenCalled())
  await act(async () => undefined)
  // The answer to the next question is slow: the line stays.
  ask.mockReturnValue(new Promise(() => undefined))
  act(() => void qc.setQueryData(qk.jobs, [job({ status: 'done', progress: 1 })]))
  expect(await screen.findByText('Your video is ready')).toBeTruthy()
  expect(isExportWatched('x1')).toBe(true)
  expect(isExportWatched('x1', true)).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Save video' }))
  expect(onOpen).toHaveBeenCalledOnce()
})

it('is put away for good', async () => {
  const done = job({ status: 'done', progress: 1 })
  show([done], done)
  fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
  expect(screen.queryByTestId('video-bar')).toBeNull()
  cleanup()
  show([done], done)
  await waitFor(() => expect(ask).toHaveBeenCalled())
  await act(async () => undefined)
  expect(screen.queryByTestId('video-bar')).toBeNull()
})

it('says nothing about the video of an earlier version', async () => {
  const done = job({ status: 'done', progress: 1 })
  show([done], null)
  await waitFor(() => expect(ask).toHaveBeenCalled())
  await act(async () => undefined)
  expect(screen.queryByTestId('video-bar')).toBeNull()
})
