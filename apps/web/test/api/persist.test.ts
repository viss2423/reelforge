import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  persistQueryCache,
  restoreQueryCache,
  SNAPSHOT_MAX_AGE_MS,
  type PersistStorage,
  type Snapshot,
} from '@/api/persist.ts'
import { createQueryClient, qk } from '@/api/queries.ts'

const memory = (initial?: Snapshot) => {
  let snap = initial
  const storage: PersistStorage = {
    get: async () => snap,
    set: async (s) => void (snap = s),
    clear: async () => void (snap = undefined),
  }
  return { storage, current: () => snap }
}

const projects = [{ id: 'p1', name: 'One', createdAt: '', updatedAt: '', duration: 0 }]

describe('persisted query cache', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('writes persisted queries (debounced) and restores them as stale data', async () => {
    const qc = createQueryClient()
    const mem = memory()
    const stop = persistQueryCache(qc, mem.storage, 'b1')
    qc.setQueryData(qk.projects, projects)
    qc.setQueryData(qk.devices, [{ id: 'd' }]) // not persisted
    expect(mem.current()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    const snap = mem.current()!
    expect(snap.build).toBe('b1')
    expect(snap.entries.map((e) => e.key)).toEqual([qk.projects])
    stop()

    const fresh = createQueryClient()
    expect(await restoreQueryCache(fresh, mem.storage, 'b1', snap.at + 1000)).toBe(1)
    expect(fresh.getQueryData(qk.projects)).toEqual(projects)
    expect(fresh.getQueryState(qk.projects)?.isInvalidated).toBe(true)
    expect(fresh.getQueryData(qk.devices)).toBeUndefined()
  })

  it('never overwrites data that arrived first, and ignores old or foreign snapshots', async () => {
    const snap: Snapshot = {
      v: 1,
      at: 1_000,
      build: 'b1',
      entries: [{ key: qk.projects, data: projects, updatedAt: 1_000 }],
    }
    const live = createQueryClient()
    live.setQueryData(qk.projects, [])
    expect(await restoreQueryCache(live, memory(snap).storage, 'b1', 2_000)).toBe(0)
    expect(live.getQueryData(qk.projects)).toEqual([])

    const other = createQueryClient()
    expect(await restoreQueryCache(other, memory(snap).storage, 'b2', 2_000)).toBe(0)
    expect(
      await restoreQueryCache(other, memory(snap).storage, 'b1', 1_000 + SNAPSHOT_MAX_AGE_MS + 1),
    ).toBe(0)
    expect(other.getQueryData(qk.projects)).toBeUndefined()
  })
})
