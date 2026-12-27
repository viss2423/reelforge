/** "From your library": grouping/filtering and library assets in the upload queue. */
import { afterEach, describe, expect, it } from 'vitest'
import { groupLibrary } from '@/screens/home/LibraryPicker.tsx'
import { planInsertions } from '@/editor/useAutoInsertUploads.ts'
import { enqueueUploads, resetUploadsForTests, uploadsStore } from '@/state/uploads.ts'
import { makeAsset } from '../fixtures.ts'

const beach = makeAsset({
  id: 'b',
  name: 'beach-day.jpg',
  kind: 'image',
  createdAt: '2026-11-30T10:00:00Z',
})
const city = makeAsset({ id: 'c', name: 'city.mp4', createdAt: '2026-12-01T09:00:00Z' })
const song = makeAsset({
  id: 's',
  name: 'song.mp3',
  kind: 'audio',
  createdAt: '2026-12-01T09:30:00Z',
})
const usage = {
  b: [{ id: 'p1', name: 'Trip' }],
  c: [
    { id: 'p1', name: 'Trip' },
    { id: 'p2', name: 'City' },
  ],
}

describe('groupLibrary', () => {
  it('lists visual media, newest first, grouped by day', () => {
    const g = groupLibrary([beach, song, city], usage, { kind: 'all', query: '', group: 'date' })
    expect(g.flatMap((x) => x.assets.map((a) => a.id))).toEqual(['c', 'b'])
    expect(g).toHaveLength(2)
  })
  it('filters by type and file name', () => {
    expect(
      groupLibrary([beach, city], usage, { kind: 'image', query: '', group: 'date' })[0]!.assets,
    ).toEqual([beach])
    expect(
      groupLibrary([beach, city], usage, { kind: 'all', query: 'BEACH', group: 'date' })[0]!.assets,
    ).toEqual([beach])
    expect(
      groupLibrary([beach, city], usage, { kind: 'all', query: 'zzz', group: 'date' }),
    ).toEqual([])
  })
  it('groups by the reels that use each asset, unused last', () => {
    const lone = makeAsset({ id: 'l', name: 'lone.mp4' })
    const g = groupLibrary([beach, city, lone], usage, { kind: 'all', query: '', group: 'project' })
    expect(g.map((x) => [x.label, x.assets.map((a) => a.id)])).toEqual([
      ['Trip', ['c', 'b']],
      ['City', ['c']],
      ['Not in a reel yet', ['l']],
    ])
  })
  it('shows a photo that is there twice once, in every reel it is in', () => {
    const picture = 'p'
    const first = makeAsset({ ...beach, id: 'first', picture })
    const again = makeAsset({ ...beach, id: 'again', picture, createdAt: '2026-12-02T10:00:00Z' })
    const all = [again, first, city]
    const by = (group: 'date' | 'project', used = usage) =>
      groupLibrary(all, used, { kind: 'all', query: '', group }).map((g) => [
        g.label,
        g.assets.map((a) => a.id),
      ])
    expect(by('date').flatMap(([, ids]) => ids)).toEqual(['c', 'first'])
    const inReel = { ...usage, again: [{ id: 'p2', name: 'City' }] }
    expect(by('project', inReel)).toEqual([
      ['City', ['again', 'c']],
      ['Trip', ['c']],
    ])
  })
})

describe('library assets in the upload queue', () => {
  afterEach(() => resetUploadsForTests())
  it('are done at once, keep pick order and are placed without uploading', () => {
    const ids = enqueueUploads([city, beach], { projectId: 'p9', addToTimeline: true })
    const tasks = uploadsStore.getState().tasks
    expect(tasks.map((t) => [t.id, t.status, t.asset?.id])).toEqual([
      [ids[0], 'done', 'c'],
      [ids[1], 'done', 'b'],
    ])
    const plan = planInsertions(tasks, 'p9', {})
    expect(plan.insert.map((x) => x.asset.id)).toEqual(['c', 'b'])
  })
})
