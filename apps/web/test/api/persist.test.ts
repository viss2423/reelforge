import type { Asset } from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cursorOf, withCursor } from '@/api/library.ts'
import {
  type PartName,
  PARTS,
  persistQueryCache,
  type PersistStorage,
  restoreLibrary,
  restorePart,
  type Snapshot,
  SNAPSHOT_MAX_AGE_MS,
  startPersistence,
} from '@/api/persist.ts'
import { createQueryClient, qk } from '@/api/queries.ts'

const memory = (initial: Partial<Record<PartName, Snapshot>> = {}) => {
  const texts = new Map<PartName, string>(
    Object.entries(initial).map(([k, v]) => [k as PartName, JSON.stringify(v)]),
  )
  const writes: PartName[] = []
  const storage: PersistStorage = {
    get: (part) => (part === 'home' ? texts.get(part) : Promise.resolve(texts.get(part))),
    set: (part, text) => {
      writes.push(part)
      texts.set(part, text)
    },
    clear: async () => texts.clear(),
  }
  const read = (part: PartName) => {
    const text = texts.get(part)
    return text === undefined ? undefined : (JSON.parse(text) as Snapshot)
  }
  return { storage, read, writes }
}

const projects = [{ id: 'p1', name: 'One', createdAt: '', updatedAt: '', duration: 0 }]
const asset = (id: string) => ({ id, name: id, createdAt: '2026-01-01' }) as unknown as Asset
const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  v: 2,
  at: 1_000,
  build: 'b1',
  entries: [{ key: qk.projects, data: projects, updatedAt: 1_000 }],
  ...over,
})

describe('what the device keeps of the lists', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('has the projects before the first frame, as stale data', () => {
    const qc = createQueryClient()
    const { storage } = memory({ home: snapshot({ at: Date.now() }) })
    const stop = startPersistence(qc, { storage, build: 'b1' })
    // Nothing awaited.
    expect(qc.getQueryData(qk.projects)).toEqual(projects)
    expect(qc.getQueryState(qk.projects)?.isInvalidated).toBe(true)
    stop()
  })

  it('writes only the part that changed, and not what it just read', async () => {
    const qc = createQueryClient()
    const mem = memory({ home: snapshot({ at: Date.now() }) })
    const stop = startPersistence(qc, { storage: mem.storage, build: 'b1' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mem.writes).toEqual([])
    qc.setQueryData(qk.projects, [...projects, { ...projects[0]!, id: 'p2' }])
    qc.setQueryData(qk.devices, [{ id: 'd' }]) // not kept
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mem.writes).toEqual(['home'])
    expect(mem.read('home')!.entries.map((e) => e.key)).toEqual([qk.projects])
    stop()
  })

  it('keeps the library with its cursor, written when it is quiet or the app is put away', async () => {
    const qc = createQueryClient()
    const mem = memory()
    const stop = persistQueryCache(qc, { storage: mem.storage, build: 'b1' })
    for (let i = 0; i < 5; i++) {
      qc.setQueryData(qk.assets, withCursor([asset('a'), asset(`n${i}`)], `lib.${i}`))
      await vi.advanceTimersByTimeAsync(PARTS.library.settleMs - 1_000)
    }
    expect(mem.writes).toEqual([])
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    vi.restoreAllMocks()
    expect(mem.writes).toEqual(['library'])
    stop()

    const next = createQueryClient()
    await restoreLibrary(next, { storage: mem.storage, build: 'b2' })
    const list = next.getQueryData<Asset[]>(qk.assets)
    expect(list?.map((a) => a.id)).toEqual(['a', 'n4'])
    expect(cursorOf(list)).toBe('lib.4')
  })

  it('never overwrites data that arrived first, and ignores old or foreign snapshots', () => {
    const from = (snap: Snapshot, build: string, now: number, qc = createQueryClient()) => [
      restorePart(qc, 'home', { storage: memory({ home: snap }).storage, build, now }),
      qc.getQueryData(qk.projects),
    ]
    const live = createQueryClient()
    live.setQueryData(qk.projects, [])
    expect(from(snapshot(), 'b1', 2_000, live)).toEqual([0, []])
    expect(from(snapshot(), 'b1', 1_001 + SNAPSHOT_MAX_AGE_MS)).toEqual([0, undefined])
    expect(from(snapshot({ v: 1 }), 'b1', 2_000)).toEqual([0, undefined])
    // The host's own words outlive an update of the app.
    expect(from(snapshot(), 'b2', 2_000)).toEqual([1, projects])
  })

  it('drops what the app derived itself when the app changed', async () => {
    const rest = snapshot({ entries: [{ key: qk.packs, data: [], updatedAt: 1 }] })
    const { storage } = memory({ rest })
    const qc = createQueryClient()
    expect(await restorePart(qc, 'rest', { storage, build: 'b2', now: 2_000 })).toBe(0)
    expect(await restorePart(qc, 'rest', { storage, build: 'b1', now: 2_000 })).toBe(1)
  })
})
