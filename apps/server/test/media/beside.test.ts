/** Paper is a bonus: workers that cannot start or stop halfway never leave anyone waiting. */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const how = vi.hoisted(() => ({
  now: 'works' as 'works' | 'throws' | 'breaks' | 'leaves' | 'refuses',
}))
const begun: FakeWorker[] = []

class FakeWorker extends EventEmitter {
  constructor() {
    super()
    if (how.now === 'throws') throw new Error('no memory')
    begun.push(this)
    if (how.now === 'breaks')
      setImmediate(() => {
        this.emit('error', new Error('no such file'))
        this.emit('exit', 1)
      })
  }
  postMessage() {
    if (how.now === 'refuses') throw new Error('cannot be copied')
    if (how.now === 'leaves') setImmediate(() => this.emit('exit', 1))
    if (how.now === 'works') setImmediate(() => this.emit('message', { made: new Uint8Array(1) }))
  }
  async terminate() {
    // It is gone a little later, as a real one.
    setTimeout(() => this.emit('exit', 0), 50)
  }
  ref() {}
  unref() {}
}
vi.mock('node:worker_threads', () => ({ Worker: FakeWorker }))

let beside: typeof import('../../src/media/paper/beside.ts').beside
beforeEach(async () => {
  vi.resetModules()
  begun.length = 0
  ;({ beside } = await import('../../src/media/paper/beside.ts'))
})
afterEach(() => {
  vi.useRealTimers()
})
const sheet = () => beside('sheet', 'cream', 10, 10)

it.each(['throws', 'breaks', 'leaves', 'refuses'] as const)(
  'a worker that %s: every piece asked for is given up, and later ones are made',
  async (fault) => {
    how.now = fault
    const all = await Promise.allSettled(Array.from({ length: 7 }, sheet))
    expect(all.map((x) => x.status)).toEqual(all.map(() => 'rejected'))
    how.now = 'works'
    expect(await Promise.all(Array.from({ length: 5 }, sheet))).toHaveLength(5)
    expect(begun.length).toBeGreaterThan(0)
  },
  5000,
)

it('one that is just being let go is not given work', async () => {
  how.now = 'works'
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await sheet()
  // Its rest is over, and it has not quite gone yet.
  vi.advanceTimersByTime(20_010)
  await sheet()
  expect(begun).toHaveLength(2)
})
