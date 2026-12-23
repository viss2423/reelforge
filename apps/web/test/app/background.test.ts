import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FOREGROUND_LOCK, foregroundIdle, yieldBackground } from '@/app/background.ts'

/** Web Locks for one name: shared holders together, an exclusive request after them. */
class FakeLocks {
  holders = new Set<Promise<unknown>>()
  request = vi.fn<(...args: unknown[]) => Promise<unknown>>(async (name, opts, cb) => {
    if (name !== FOREGROUND_LOCK) throw new Error(`unexpected lock ${String(name)}`)
    const run = cb as () => Promise<unknown>
    if ((opts as { mode?: string }).mode !== 'shared') {
      await Promise.all(this.holders)
      return run()
    }
    const held = run()
    this.holders.add(held)
    await held
    this.holders.delete(held)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { locks: new FakeLocks() })
  vi.stubGlobal('PerformanceObserver', undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('background downloads', () => {
  it('wait until the screen someone opened is there, then leave no timer', async () => {
    yieldBackground()
    const free = vi.fn<() => void>()
    void foregroundIdle().then(free)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(free).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(600)
    expect(free).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('run at once when no screen is loading, or without the Web Locks API', async () => {
    await expect(foregroundIdle()).resolves.toBeUndefined()
    vi.stubGlobal('navigator', {})
    yieldBackground()
    await expect(foregroundIdle()).resolves.toBeUndefined()
  })
})
