import type { Asset } from '@reelforge/core'
import { QueryObserver } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { applyChanges, cursorOf, withCursor } from '@/api/library.ts'
import { applyServerEvent, assetsOptions, createQueryClient, qk } from '@/api/queries.ts'

const asset = (id: string, over: Partial<Asset> = {}): Asset =>
  ({ id, name: id, createdAt: `2026-01-0${id.charCodeAt(0) - 96}`, ...over }) as Asset
const names = (list: readonly Asset[] | undefined) => list?.map((a) => a.name)

afterEach(() => vi.restoreAllMocks())

describe('the media list', () => {
  it('takes over what changed, newest first, and keeps the rest as it is', () => {
    const [a, b, c] = [asset('a'), asset('b'), asset('c')]
    const list = withCursor([c, b, a], 'l.3')
    const next = applyChanges(list, list, {
      cursor: 'l.6',
      changed: [asset('a', { name: 'A' }), asset('d')],
      removed: ['b'],
    })
    expect(names(next)).toEqual(['d', 'c', 'A'])
    expect(next[1]).toBe(c)
    expect(cursorOf(next)).toBe('l.6')
    expect(cursorOf(list)).toBe('l.3')
  })

  it('does not go back behind an event that came while the host was asked', () => {
    const asked = [asset('a')]
    const now = [asset('a', { name: 'newest' })]
    const next = applyChanges(now, asked, {
      cursor: 'l.2',
      changed: [asset('a', { name: 'older' })],
      removed: [],
    })
    expect(names(next)).toEqual(['newest'])
  })

  it('stays the same list for a screen while its items are the same', () => {
    const qc = createQueryClient()
    const [a, b] = [asset('a'), asset('b')]
    const seen: unknown[] = []
    qc.setQueryData(qk.assets, withCursor([b, a], 'l.1'))
    const o = new QueryObserver(qc, {
      ...assetsOptions,
      enabled: false,
      select: (l: Asset[]) => l.filter((x) => x.id === 'a'),
    })
    const stop = o.subscribe((r) => seen.push(r.data))
    applyServerEvent(qc, { type: 'asset', asset: asset('b', { name: 'B' }) })
    expect(names(qc.getQueryData(qk.assets))).toEqual(['B', 'a'])
    expect(new Set([...seen, o.getCurrentResult().data]).size).toBe(1)
    expect(o.getCurrentResult().data).toEqual([a])
    stop()
  })

  it('is asked for in full once, then only for changes; an event keeps the place', async () => {
    const ask = vi
      .spyOn(api, 'assets')
      .mockResolvedValueOnce({ list: [asset('b'), asset('a')], cursor: 'l.2' })
      .mockResolvedValueOnce({ changes: { cursor: 'l.4', changed: [asset('c')], removed: ['a'] } })
    const qc = createQueryClient()
    const stop = new QueryObserver(qc, assetsOptions).subscribe(() => undefined)
    await vi.waitFor(() => expect(qc.getQueryData(qk.assets)).toBeDefined())
    applyServerEvent(qc, { type: 'asset', asset: asset('b', { name: 'B' }) })
    await qc.invalidateQueries({ queryKey: qk.assets })
    expect(ask.mock.calls.map((c) => c[1])).toEqual([undefined, 'l.2'])
    const list = qc.getQueryData<Asset[]>(qk.assets)
    expect(names(list)).toEqual(['c', 'B'])
    expect(cursorOf(list)).toBe('l.4')
    stop()
  })
})
