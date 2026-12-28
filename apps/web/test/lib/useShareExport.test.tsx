import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { Job } from '@reelforge/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useShareExport } from '@/exports/useShareExport.ts'
import { fetchAhead, PREFETCH_MAX_BYTES, videoStore } from '@/exports/video.ts'

const share = vi.fn<(d: ShareData) => Promise<void>>()
const fetched = vi.fn<() => Promise<Response>>()

// The place of the video is one for the whole app.
afterEach(cleanup)
beforeEach(() => {
  share.mockReset().mockResolvedValue(undefined)
  fetched.mockReset().mockImplementation(async () => new Response('video'))
  vi.stubGlobal('fetch', fetched)
  Object.assign(navigator, { share, canShare: () => true })
  Object.assign(URL, { createObjectURL: () => 'blob:video', revokeObjectURL: () => undefined })
})

let n = 0
const job = (size: number) =>
  ({ id: `j${++n}`, status: 'done', result: { size } }) as unknown as Job
const render = (size: number, prefetch: boolean) => {
  const one = job(size)
  return renderHook(() => useShareExport(one, 'reel.mp4', '', { prefetch }))
}

it('shares inside the tap itself when the video was fetched ahead', async () => {
  const { result } = render(1000, true)
  await waitFor(() => expect(result.current.video.file).toBeDefined())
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
  fetched.mockResolvedValueOnce(new Response('', { status: 404 }))
  const { result } = render(1000, true)
  await waitFor(() => expect(result.current.video.error).toBeDefined())
  act(() => result.current.share())
  await waitFor(() => expect(share).toHaveBeenCalledOnce())
  expect(fetched).toHaveBeenCalledTimes(2)
})

it('has the song name on the clipboard when Instagram opens, without a second tap failing for it', async () => {
  const writeText = vi.fn<(t: string) => Promise<void>>().mockRejectedValue(new Error('no'))
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  share.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
  const one = job(1000)
  const { result } = renderHook(() =>
    useShareExport(one, 'reel.mp4', '', { prefetch: true, copy: 'Espresso' }),
  )
  await waitFor(() => expect(result.current.video.file).toBeDefined())
  act(() => result.current.share())
  expect(writeText).toHaveBeenCalledWith('Espresso')
  expect(share).toHaveBeenCalledOnce()
  await waitFor(() => expect(result.current.tapAgain).toBe(true))
  act(() => result.current.share())
  expect(share).toHaveBeenCalledTimes(2)
  expect(writeText).toHaveBeenCalledOnce()
  await act(async () => undefined)
})

/** 100 bytes in tens; `cut` ends the connection after that many of the whole. */
const film = Uint8Array.from({ length: 100 }, (_, i) => i)
const host = (cuts: number[]) => {
  const asked: (string | undefined)[] = []
  fetched.mockImplementation((async (_: string, init: RequestInit) => {
    const range = new Headers(init.headers).get('range') ?? undefined
    asked.push(range)
    let at = range ? Number(/=(\d+)-/.exec(range)![1]) : 0
    const cut = cuts.shift() ?? Number.POSITIVE_INFINITY
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (at >= cut) return c.error(new TypeError('Load failed'))
        if (at >= film.length) return c.close()
        c.enqueue(film.slice(at, (at += 10)))
      },
    })
    const headers = {
      etag: '"a"',
      'content-length': String(film.length - at),
      ...(range ? { 'content-range': `bytes ${at}-99/100` } : {}),
    }
    return new Response(body, { status: range ? 206 : 200, headers })
  }) as unknown as typeof fetched)
  return asked
}

it('goes on where it stopped when the connection breaks', async () => {
  const asked = host([40, 70])
  const parts: number[] = []
  const off = videoStore.subscribe((v) => parts.push(v.part))
  const { result } = render(100, true)
  await waitFor(() => expect(result.current.video.file).toBeDefined(), { timeout: 5000 })
  off()
  expect(asked).toEqual([undefined, 'bytes=40-', 'bytes=70-'])
  expect(result.current.video.file!.size).toBe(100)
  expect(parts.every((p, i) => i === 0 || p >= parts[i - 1]!)).toBe(true)
})

it('keeps the video when the sheet is closed and opened again', async () => {
  const asked = host([])
  const one = job(100)
  const show = () => renderHook(() => useShareExport(one, 'reel.mp4', '', { prefetch: true }))
  const first = show()
  await waitFor(() => expect(first.result.current.video.url).toBe('blob:video'))
  first.unmount()
  expect(show().result.current.video.file).toBeDefined()
  expect(asked).toHaveLength(1)
})

it('leaves the video that is looked at alone when another save finishes', async () => {
  const asked = host([])
  const { result, unmount } = render(100, true)
  fetchAhead(job(100))
  await waitFor(() => expect(result.current.video.file).toBeDefined())
  expect(asked).toHaveLength(1)
  unmount()
  fetchAhead(job(100))
  await waitFor(() => expect(asked).toHaveLength(2))
})

it('does not wait for a video that lost its place to another', async () => {
  host([])
  const first = render(100, true)
  await waitFor(() => expect(first.result.current.video.file).toBeDefined())
  const second = render(100, true)
  await waitFor(() => expect(second.result.current.video.file).toBeDefined())
  expect(first.result.current.video).toMatchObject({ lost: true })
  // A tap brings it back.
  act(() => first.result.current.share())
  await waitFor(() => expect(share).toHaveBeenCalledOnce())
})

it('is finished with the last byte, also when the connection ends without a word', async () => {
  const asked = host([100])
  const { result } = render(100, true)
  await waitFor(() => expect(result.current.video.file?.size).toBe(100))
  expect(asked).toHaveLength(1)
})

it('says after a few seconds that it waits, and stops saying so when more arrives', async () => {
  vi.useFakeTimers()
  try {
    let line!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (line = c) })
    fetched.mockResolvedValueOnce(new Response(body, { headers: { 'content-length': '4' } }))
    render(4, true)
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    line.enqueue(new Uint8Array(1))
    await wait(1000)
    expect(videoStore.getState()).toMatchObject({ part: 0.25, waiting: false })
    // Nothing breaks, nothing comes: a phone that lost its signal.
    await wait(4000)
    expect(videoStore.getState()).toMatchObject({ part: 0.25, waiting: true })
    line.enqueue(new Uint8Array(1))
    await wait(100)
    expect(videoStore.getState()).toMatchObject({ part: 0.5, waiting: false })
    expect(fetched).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it('keeps asking for the rest when a resumed response is only part of the video', async () => {
  fetched
    .mockResolvedValueOnce(
      new Response(film.slice(0, 40), { headers: { 'content-length': '100' } }),
    )
    .mockResolvedValueOnce(
      new Response(film.slice(40, 70), {
        status: 206,
        headers: { 'content-length': '30', 'content-range': 'bytes 40-69/100' },
      }),
    )
    .mockResolvedValueOnce(
      new Response(film.slice(70), {
        status: 206,
        headers: { 'content-length': '30', 'content-range': 'bytes 70-99/100' },
      }),
    )
  const { result } = render(100, true)
  await waitFor(() => expect(result.current.video.file).toBeDefined(), { timeout: 5000 })
  expect(result.current.video.file?.size).toBe(100)
  expect(fetched).toHaveBeenNthCalledWith(
    3,
    expect.anything(),
    expect.objectContaining({ headers: expect.objectContaining({ range: 'bytes=70-' }) }),
  )
})

it('starts over instead of joining an overlapping response to a broken transfer', async () => {
  fetched
    .mockResolvedValueOnce(
      new Response(film.slice(0, 40), { headers: { 'content-length': '100' } }),
    )
    .mockResolvedValueOnce(
      new Response(film.slice(30), {
        status: 206,
        headers: { 'content-length': '70', 'content-range': 'bytes 30-99/100' },
      }),
    )
    .mockResolvedValueOnce(new Response(film))
  const { result } = render(100, true)
  await waitFor(() => expect(result.current.video.file).toBeDefined(), { timeout: 5000 })
  expect(result.current.video.file?.size).toBe(100)
  expect(fetched).toHaveBeenNthCalledWith(
    3,
    expect.anything(),
    expect.objectContaining({ headers: expect.not.objectContaining({ range: expect.anything() }) }),
  )
})
