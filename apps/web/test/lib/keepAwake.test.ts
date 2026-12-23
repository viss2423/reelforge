import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { keepAwake, LEASE_MS, letSleep } from '@/lib/keepAwake.ts'

const release = vi.fn<() => Promise<void>>()
const request = vi.fn<() => Promise<unknown>>()
let dropped: (() => void) | undefined

beforeEach(() => {
  vi.useFakeTimers()
  release.mockReset().mockResolvedValue(undefined)
  request.mockReset().mockImplementation(async () => ({
    release,
    addEventListener: (_: string, cb: () => void) => (dropped = cb),
  }))
  Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true })
})
afterEach(async () => {
  for (const k of ['a', 'b']) letSleep(k)
  await vi.advanceTimersByTimeAsync(0)
  vi.useRealTimers()
})

it('holds one lock for several jobs and releases it with the last', async () => {
  keepAwake('a')
  keepAwake('b')
  await vi.advanceTimersByTimeAsync(0)
  expect(request).toHaveBeenCalledOnce()
  letSleep('a')
  await vi.advanceTimersByTimeAsync(0)
  expect(release).not.toHaveBeenCalled()
  letSleep('b')
  await vi.advanceTimersByTimeAsync(0)
  expect(release).toHaveBeenCalledOnce()
})

it('lets the screen sleep when progress stops', async () => {
  keepAwake('a')
  await vi.advanceTimersByTimeAsync(LEASE_MS - 1000)
  keepAwake('a')
  await vi.advanceTimersByTimeAsync(LEASE_MS - 1000)
  expect(release).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1000)
  expect(release).toHaveBeenCalledOnce()
})

it('asks again when the app returns, and not once the work is done', async () => {
  keepAwake('a')
  await vi.advanceTimersByTimeAsync(0)
  dropped?.()
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(request).toHaveBeenCalledTimes(2)
  letSleep('a')
  await vi.advanceTimersByTimeAsync(0)
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(request).toHaveBeenCalledTimes(2)
})

it('releases a lock granted after the work has finished', async () => {
  let grant!: (v: unknown) => void
  request.mockImplementationOnce(() => new Promise((r) => (grant = r)))
  keepAwake('a')
  letSleep('a')
  grant({ release, addEventListener: () => undefined })
  await vi.advanceTimersByTimeAsync(0)
  expect(release).toHaveBeenCalledOnce()
})
