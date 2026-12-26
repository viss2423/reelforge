/** A planned restart with a keeper: the running version stays until the next one is ready. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FromKeeper, Kept, ToKeeper } from '../src/kept.ts'
import { Restart } from '../src/restart.ts'

const setup = (busy = false) => {
  const said: ToKeeper[] = []
  const hears = new Map<FromKeeper, () => void>()
  const kept: Kept = {
    say: (m) => void said.push(m),
    on: (m, what) => void hears.set(m, what),
    onAlone: () => undefined,
    release: () => undefined,
  }
  const work = { busy }
  const leave = vi.fn<() => void>()
  const restart = new Restart({ kept, busy: () => work.busy, leave, patienceMs: 10_000 })
  return { said, work, leave, restart, hear: (m: FromKeeper) => hears.get(m)!() }
}
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('asks for the next version once, and leaves when that is ready', () => {
  const t = setup()
  expect(t.restart.state).toBeUndefined()
  t.restart.request(true)
  t.restart.request(true)
  expect([t.said, t.restart.state]).toEqual([['restart'], 'preparing'])
  expect(t.leave).not.toHaveBeenCalled()
  t.hear('leave')
  expect(t.leave).toHaveBeenCalledOnce()
})

it('lets work that began meanwhile finish, for a while', () => {
  const t = setup(true)
  t.restart.request(true)
  t.hear('leave')
  vi.advanceTimersByTime(5_000)
  expect([t.leave.mock.calls.length, t.restart.state]).toEqual([0, 'waiting'])
  t.work.busy = false
  vi.advanceTimersByTime(300)
  expect(t.leave).toHaveBeenCalledOnce()

  const long = setup(true)
  long.restart.request(true)
  long.hear('leave')
  vi.advanceTimersByTime(11_000)
  expect(long.leave).toHaveBeenCalledOnce()

  const now = setup(true)
  now.restart.request(false)
  now.hear('leave')
  expect(now.leave).toHaveBeenCalledOnce()
})

it('stays when the next version does not start, and can be asked again', () => {
  const t = setup()
  t.restart.request(true)
  t.hear('stay')
  expect([t.leave.mock.calls.length, t.restart.state]).toEqual([0, 'failed'])
  t.restart.request(true)
  expect(t.said).toEqual(['restart', 'restart'])

  // It died while this one waited for somebody's work.
  t.work.busy = true
  t.hear('leave')
  t.hear('stay')
  t.work.busy = false
  vi.advanceTimersByTime(60_000)
  expect(t.leave).not.toHaveBeenCalled()
})

it('without a keeper the launcher starts the next one', () => {
  const leave = vi.fn<() => void>()
  new Restart({ kept: undefined, busy: () => true, leave }).request(true)
  expect(leave).toHaveBeenCalledOnce()
})
