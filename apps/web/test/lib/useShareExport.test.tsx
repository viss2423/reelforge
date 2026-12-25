import { act, renderHook, waitFor } from '@testing-library/react'
import type { Job } from '@reelforge/core'
import { beforeEach, expect, it, vi } from 'vitest'
import { PREFETCH_MAX_BYTES, useShareExport } from '@/exports/useShareExport.ts'

const share = vi.fn<(d: ShareData) => Promise<void>>()
const fetched = vi.fn<() => Promise<Response>>()

beforeEach(() => {
  share.mockReset().mockResolvedValue(undefined)
  fetched.mockReset().mockImplementation(async () => new Response('video'))
  vi.stubGlobal('fetch', fetched)
  Object.assign(navigator, { share, canShare: () => true })
})

const job = (size: number) => ({ id: 'j1', status: 'done', result: { size } }) as unknown as Job
const render = (size: number, prefetch: boolean) =>
  renderHook(() => useShareExport(job(size), 'reel.mp4', '', { prefetch }))

it('shares inside the tap itself when the video was fetched ahead', async () => {
  const { result } = render(1000, true)
  await waitFor(() => expect(fetched).toHaveBeenCalledOnce())
  await act(async () => undefined)
  act(() => result.current.share())
  // Synchronously: anything awaited first can cost the tap on an iPhone.
  expect(share).toHaveBeenCalledOnce()
  expect(share.mock.calls[0]?.[0].files?.[0]?.name).toBe('reel.mp4')
  await act(async () => undefined)
  expect(fetched).toHaveBeenCalledOnce()
})

it('leaves a big video for the tap, and keeps it for the next when the first expired', async () => {
  share.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
  const { result } = render(PREFETCH_MAX_BYTES + 1, true)
  await act(async () => undefined)
  expect(fetched).not.toHaveBeenCalled()
  act(() => result.current.share())
  await waitFor(() => expect(result.current.tapAgain).toBe(true))
  expect(result.current.busy).toBe(false)
  act(() => result.current.share())
  expect(share).toHaveBeenCalledTimes(2)
  await waitFor(() => expect(result.current.tapAgain).toBe(false))
  expect(fetched).toHaveBeenCalledOnce()
})

it('fetches again after a failure', async () => {
  fetched.mockResolvedValueOnce(new Response('', { status: 503 }))
  const { result } = render(1000, true)
  await waitFor(() => expect(fetched).toHaveBeenCalledOnce())
  await act(async () => undefined)
  act(() => result.current.share())
  await waitFor(() => expect(share).toHaveBeenCalledOnce())
  expect(fetched).toHaveBeenCalledTimes(2)
})

it('has the song name on the clipboard when Instagram opens, without a second tap failing for it', async () => {
  const writeText = vi.fn<(t: string) => Promise<void>>().mockRejectedValue(new Error('no'))
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  share.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
  const { result } = renderHook(() =>
    useShareExport(job(1000), 'reel.mp4', '', { prefetch: true, copy: 'Espresso' }),
  )
  await waitFor(() => expect(fetched).toHaveBeenCalledOnce())
  await act(async () => undefined)
  act(() => result.current.share())
  expect(writeText).toHaveBeenCalledWith('Espresso')
  expect(share).toHaveBeenCalledOnce()
  await waitFor(() => expect(result.current.tapAgain).toBe(true))
  act(() => result.current.share())
  expect(share).toHaveBeenCalledTimes(2)
  expect(writeText).toHaveBeenCalledOnce()
  await act(async () => undefined)
})
