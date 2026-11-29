import { describe, expect, it } from 'vitest'
import { GpuLock } from '../../src/ai/gpu.ts'
import { createSemaphore } from '../../src/ai/llm/port.ts'

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

describe('GpuLock', () => {
  it('lets shared holders overlap and makes the exclusive one wait for them', async () => {
    const lock = new GpuLock()
    const log: string[] = []
    let endA!: () => void
    const a = lock.shared(async () => {
      log.push('a+')
      await new Promise<void>((r) => (endA = r))
      log.push('a-')
    })
    await lock.shared(async () => {
      log.push('b')
    })
    expect(lock.sharedHolders).toBe(1)
    const ex = lock.exclusive(
      async () => {
        log.push('ex')
      },
      {
        before: async () => {
          log.push('before')
        },
      },
    )
    await tick()
    expect(log).toEqual(['a+', 'b'])
    expect(lock.contended).toBe(true)
    // Writer preference: a new shared request queues behind the waiting exclusive one.
    const c = lock.shared(async () => {
      log.push('c')
    })
    endA()
    await Promise.all([a, ex, c])
    expect(log).toEqual(['a+', 'b', 'a-', 'before', 'ex', 'c'])
    expect(lock.contended).toBe(false)
  })

  it('releases on errors and on aborted waits', async () => {
    const lock = new GpuLock()
    await expect(lock.exclusive(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(lock.contended).toBe(false)
    let end!: () => void
    const s = lock.shared(() => new Promise<void>((r) => (end = r)))
    const ac = new AbortController()
    const ex = lock.exclusive(() => Promise.resolve('x'), { signal: ac.signal })
    await tick()
    const waiting = lock.shared(() => Promise.resolve('later'))
    ac.abort()
    await expect(ex).rejects.toThrow(/abort/i)
    // The aborted exclusive waiter no longer holds back shared requests.
    await expect(waiting).resolves.toBe('later')
    end()
    await s
  })
})

describe('createSemaphore', () => {
  it('bounds concurrency and keeps FIFO order', async () => {
    const sem = createSemaphore(2)
    let active = 0
    let max = 0
    const order: number[] = []
    await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        sem.run(async () => {
          active++
          max = Math.max(max, active)
          order.push(i)
          await tick(5)
          active--
        }),
      ),
    )
    expect(max).toBe(2)
    expect(order).toEqual([1, 2, 3, 4, 5])
  })
})
