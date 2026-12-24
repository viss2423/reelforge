import { describe, expect, it } from 'vitest'
import { GpuLock } from '../../src/ai/gpu.ts'
import { createSemaphore } from '../../src/ai/llm/port.ts'
import { pairInstances } from '../../src/ai/llm/index.ts'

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

describe('createSemaphore (urgent)', () => {
  it('runs an urgent waiter before queued ones, without exceeding the bound', async () => {
    const sem = createSemaphore(1)
    const order: string[] = []
    const job = (name: string) => async () => {
      order.push(name)
      await tick(5)
    }
    const all = [
      sem.run(job('batch 1')),
      sem.run(job('batch 2')),
      sem.run(job('batch 3')),
      sem.run(job('person'), true),
    ]
    await Promise.all(all)
    // The running call finishes; the person goes next, then the queued batch calls in order.
    expect(order).toEqual(['batch 1', 'person', 'batch 2', 'batch 3'])
  })
})

describe('pairInstances', () => {
  const fake = (name: string, log: string[]) => {
    let busy = false
    return {
      setBusy: (b: boolean) => (busy = b),
      llm: {
        available: async () => true,
        busy: () => busy,
        info: async () => undefined,
        unload: async () => void log.push(`unload ${name}`),
        warm: async () => (log.push(`warm ${name}`), true),
        complete: async (req: { prompt: string; urgent?: boolean }) => {
          log.push(`${name}: ${req.prompt}${req.urgent ? ' (urgent)' : ''}`)
          return { text: '', tokensPerSecond: 1 }
        },
      },
    }
  }

  it('shares the busy batch instance instead of loading a second model', async () => {
    const log: string[] = []
    const main = fake('main', log)
    const batch = fake('batch', log)
    const pair = pairInstances(main.llm, batch.llm, 0)
    // Idle batch: the interactive request unloads it and runs on the main instance.
    await pair.main.complete({ prompt: 'a' })
    expect(log).toEqual(['unload batch', 'main: a'])
    // Trends run in progress: the request jumps the batch queue, no second load, no warm-up.
    log.length = 0
    batch.setBusy(true)
    await pair.main.complete({ prompt: 'b' })
    expect(await pair.main.warm()).toBe(false)
    expect(log).toEqual(['batch: b (urgent)'])
    // The batch instance unloads an idle main instance before it loads.
    log.length = 0
    batch.setBusy(false)
    await pair.batch.complete({ prompt: 'c' })
    expect(log).toEqual(['unload main', 'batch: c'])
    // Never unloads a busy one.
    log.length = 0
    main.setBusy(true)
    await pair.batch.complete({ prompt: 'd' })
    expect(log).toEqual(['batch: d'])
  })

  it('leaves the model to the chat between two messages', async () => {
    const log: string[] = []
    const pair = pairInstances(fake('main', log).llm, fake('batch', log).llm, 80)
    await pair.main.complete({ prompt: 'first' })
    const later = pair.batch.complete({ prompt: 'trends' })
    await tick(30)
    await pair.main.complete({ prompt: 'second' })
    expect(log).toEqual(['unload batch', 'main: first', 'unload batch', 'main: second'])
    await later
    expect(log.slice(4)).toEqual(['unload main', 'batch: trends'])
    // A stopped run does not wait it out.
    const stop = new AbortController()
    await pair.main.complete({ prompt: 'third' })
    const waiting = pair.batch.complete({ prompt: 'more', signal: stop.signal })
    stop.abort(new Error('stopped'))
    await expect(waiting).rejects.toThrow('stopped')
  })
})
