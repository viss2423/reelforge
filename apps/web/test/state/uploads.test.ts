import type { Asset } from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client.ts'
import type * as Api from '@/api/index.ts'
import type { Uploader, UploadFileOptions } from '@/api/uploader.ts'
import {
  MAX_CONCURRENT_FILES,
  cancelUpload,
  dismissUpload,
  enqueueUploads,
  onAssetUploaded,
  resetUploadsForTests,
  soundtrackFailure,
  retryUpload,
  secondsToSend,
  steadySeconds,
  uploadsStore,
  whenSettled,
  type UploadTask,
} from '@/state/uploads.ts'
import { makeAsset } from '../fixtures.ts'

const host = vi.hoisted(() => ({ back: [] as (() => void)[] }))
vi.mock(import('@/api/index.ts'), async (original) => {
  const real: typeof Api = await original()
  vi.spyOn(real.events, 'onReconnect').mockImplementation((cb) => {
    host.back.push(() => cb(false))
    return () => undefined
  })
  return real
})

/** Uploader double whose uploads finish when the test says so. */
class ManualUploader {
  calls: Array<{
    file: File
    opts: UploadFileOptions
    resolve: (a: Asset) => void
    reject: (e: unknown) => void
  }> = []
  upload(file: File, opts: UploadFileOptions = {}): Promise<Asset> {
    return new Promise((resolve, reject) => {
      this.calls.push({ file, opts, resolve, reject })
      opts.signal?.addEventListener('abort', () => reject(opts.signal?.reason))
    })
  }
}

const file = (name: string, size = 100) =>
  new File([new Uint8Array(size)], name, { type: 'video/mp4' })
const tasks = () => uploadsStore.getState().tasks
const tick = () => new Promise((r) => setTimeout(r, 0))

let up: ManualUploader

beforeEach(() => {
  up = new ManualUploader()
  resetUploadsForTests(up as unknown as Uploader)
})
afterEach(() => resetUploadsForTests())

describe('the time that sending still takes', () => {
  afterEach(() => void vi.useRealTimers())

  it('follows the line, and does not count the time the phone was put away', async () => {
    vi.useFakeTimers()
    localStorage.clear()
    enqueueUploads([file('a.jpg', 10_000)])
    expect(secondsToSend(10_000)).toBeUndefined()
    const send = async (loaded: number, ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
      up.calls[0]!.opts.onProgress!({ loaded, total: 10_000 })
      await vi.advanceTimersByTimeAsync(20)
    }
    // 1000 bytes a second.
    for (let s = 1; s <= 4; s++) await send(s * 1000, 980)
    expect(secondsToSend(6000)).toBeCloseTo(6, 0)
    await send(5000, 600_000)
    expect(secondsToSend(5000)).toBeLessThan(9)
  })

  it('is told as a countdown, though news of the bytes comes in large pieces', async () => {
    vi.useFakeTimers()
    localStorage.clear()
    enqueueUploads([file('a.jpg', 40_000)])
    const said: number[] = []
    const bare: number[] = []
    // 1000 bytes a second, 4000 at a time.
    for (let s = 1; s <= 32; s++) {
      await vi.advanceTimersByTimeAsync(1000)
      const loaded = s - (s % 4)
      up.calls[0]!.opts.onProgress!({ loaded: loaded * 1000, total: 40_000 })
      const left = steadySeconds(40_000 - loaded * 1000)
      if (s < 8) continue
      bare.push(secondsToSend(40_000 - loaded * 1000)!)
      said.push(left!)
    }
    const rise = (l: number[]) => Math.max(...l.slice(1).map((x, i) => x - l[i]!))
    expect(rise(bare)).toBeGreaterThan(2)
    expect(rise(said)).toBeLessThan(0.5)
    expect(said.at(-1)).toBeGreaterThan(6)
    expect(said.at(-1)).toBeLessThan(14)
  })
})

describe('upload queue', () => {
  it('queues files in pick order and uploads two at a time', async () => {
    const ids = enqueueUploads([file('a'), file('b'), file('c')], {
      projectId: 'p1',
      addToTimeline: true,
    })
    expect(tasks().map((t) => [t.name, t.order, t.status])).toEqual([
      ['a', 0, 'uploading'],
      ['b', 1, 'uploading'],
      ['c', 2, 'queued'],
    ])
    expect(new Set(tasks().map((t) => t.batchId)).size).toBe(1)
    expect(tasks()[0]).toMatchObject({ projectId: 'p1', addToTimeline: true, inserted: false })
    expect(up.calls).toHaveLength(MAX_CONCURRENT_FILES)
    up.calls[0]?.resolve(makeAsset({ id: 'A' }))
    await tick()
    expect(tasks().find((t) => t.id === ids[0])).toMatchObject({ status: 'done', loaded: 100 })
    expect(tasks().find((t) => t.id === ids[0])?.asset?.id).toBe('A')
    expect(up.calls).toHaveLength(3)
    expect(tasks()[2]?.status).toBe('uploading')
  })

  it('coalesces progress into animation frames', async () => {
    const [id] = enqueueUploads([file('a', 1000)])
    up.calls[0]?.opts.onProgress?.({ loaded: 100, total: 1000 })
    up.calls[0]?.opts.onProgress?.({ loaded: 400, total: 1000 })
    expect(tasks()[0]?.loaded).toBe(0)
    await new Promise((r) => requestAnimationFrame(() => r(undefined)))
    expect(tasks().find((t) => t.id === id)?.loaded).toBe(400)
  })

  it('notifies onAssetUploaded listeners', async () => {
    const cb = vi.fn<(asset: Asset, task: UploadTask) => void>()
    onAssetUploaded(cb)
    enqueueUploads([file('a')])
    up.calls[0]?.resolve(makeAsset({ id: 'A' }))
    await tick()
    expect(cb).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'A' }),
      expect.objectContaining({ name: 'a' }),
    )
  })

  it('records failures and retries them', async () => {
    const [id] = enqueueUploads([file('a')])
    up.calls[0]?.reject(new Error('disk full'))
    await tick()
    expect(tasks()[0]).toMatchObject({ status: 'error', error: 'disk full' })
    retryUpload(id!)
    expect(tasks()[0]?.status).toBe('uploading')
    expect(up.calls).toHaveLength(2)
  })

  it('resumes uploads that lost the connection when the device is back online', async () => {
    enqueueUploads([file('net'), file('big')])
    up.calls[0]?.reject(new ApiError(0, 'network error during chunk upload'))
    up.calls[1]?.reject(new ApiError(413, 'too large'))
    await tick()
    expect(tasks().map((t) => [t.status, t.retryable])).toEqual([
      ['error', true],
      ['error', false],
    ])
    window.dispatchEvent(new Event('online'))
    expect(tasks().map((t) => t.status)).toEqual(['uploading', 'error'])
    expect(up.calls).toHaveLength(3)
    expect(up.calls[2]?.file.name).toBe('net')
  })

  it('goes on by itself when the computer can be reached again', async () => {
    enqueueUploads([file('net')])
    up.calls[0]?.reject(new ApiError(0, 'network error during chunk upload'))
    await tick()
    expect(tasks()[0]?.status).toBe('error')
    for (const back of host.back) back()
    expect(tasks()[0]?.status).toBe('uploading')
    expect(up.calls).toHaveLength(2)
  })

  it('cancels running and queued uploads', async () => {
    const [a, b, c] = enqueueUploads([file('a'), file('b'), file('c')])
    cancelUpload(a!)
    cancelUpload(c!)
    await tick()
    const byId = (id: string) => tasks().find((t) => t.id === id)?.status
    expect(byId(a!)).toBe('cancelled')
    expect(byId(c!)).toBe('cancelled')
    expect(byId(b!)).toBe('uploading')
    // The cancelled queued task never starts.
    expect(up.calls.map((x) => x.file.name)).toEqual(['a', 'b'])
  })

  it('dismiss removes a task', () => {
    const [id] = enqueueUploads([file('a')])
    dismissUpload(id!)
    expect(tasks()).toEqual([])
  })

  it('reports an uploaded soundtrack failure after dismissal and clears it on replacement', async () => {
    const opts = {
      projectId: 'p1',
      addToTimeline: true,
      soundtrack: { length: 5000000, start: 'start' as const },
    }
    const ids = enqueueUploads([makeAsset(), file('music.mp3')], opts)
    expect(tasks()[0]?.soundtrack).toBeUndefined()
    expect(tasks()[1]?.soundtrack).toEqual(opts.soundtrack)
    up.calls[0]!.reject(new Error('File not supported'))
    await tick()
    expect(soundtrackFailure('p1')).toBe('File not supported')
    expect(soundtrackFailure('other')).toBeUndefined()
    dismissUpload(ids[1]!)
    expect(soundtrackFailure('p1')).toBe('File not supported')
    enqueueUploads([file('replacement.mp3')], opts)
    expect(soundtrackFailure('p1')).toBeUndefined()
  })
  it('does not upload an in-flight soundtrack twice after a repeated retry', async () => {
    const [id] = enqueueUploads([file('sound.mp3')], {
      projectId: 'p1',
      addToTimeline: true,
      soundtrack: { start: 'drop', length: 10000000 },
    })
    up.calls[0]!.reject(new Error('Network lost'))
    await tick()
    retryUpload(id!)
    retryUpload(id!)
    expect(up.calls).toHaveLength(2)
    up.calls[1]!.resolve(makeAsset({ kind: 'audio' }))
    await tick()
    expect(soundtrackFailure('p1')).toBeUndefined()
  })
  it('whenSettled resolves once every task finished', async () => {
    const ids = enqueueUploads([file('a'), file('b')])
    const settled = whenSettled(ids)
    up.calls[0]?.resolve(makeAsset())
    up.calls[1]?.reject(new Error('x'))
    const result = await settled
    expect(result.map((t) => t.status)).toEqual(['done', 'error'])
  })
})
