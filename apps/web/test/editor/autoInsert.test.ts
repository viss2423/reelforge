import { sec, musicClips, type Asset } from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Uploader } from '@/api/uploader.ts'
import { planInsertions, watchTimelineUploads } from '@/editor/useAutoInsertUploads.ts'
import { createEditorStore } from '@/state/editorStore.ts'
import {
  enqueueUploads,
  resetUploadsForTests,
  uploadsStore,
  soundtrackFailure,
  type UploadTask,
} from '@/state/uploads.ts'
import { clipIds, makeAsset, makeProject } from '../fixtures.ts'

const task = (order: number, extra: Partial<UploadTask> = {}): UploadTask => ({
  id: `t${order}`,
  batchId: 'b1',
  order,
  name: `f${order}.mp4`,
  size: 1,
  mime: 'video/mp4',
  loaded: 0,
  status: 'done',
  projectId: 'p1',
  addToTimeline: true,
  inserted: false,
  asset: makeAsset({ id: `a${order}` }),
  ...extra,
})

const ids = (r: ReturnType<typeof planInsertions>) => ({
  insert: r.insert.map((x) => x.task.id),
  skip: r.skip.map((x) => x.id),
})

describe('planInsertions', () => {
  it('inserts finished uploads in pick order', () => {
    expect(ids(planInsertions([task(1), task(0)], 'p1', {}))).toEqual({
      insert: ['t0', 't1'],
      skip: [],
    })
  })

  it('waits for an earlier file that is still uploading', () => {
    const r = planInsertions(
      [task(0, { status: 'uploading', asset: undefined }), task(1)],
      'p1',
      {},
    )
    expect(ids(r)).toEqual({ insert: [], skip: [] })
  })

  it('waits until the host has probed the asset (duration known)', () => {
    const unprobed = task(0, { asset: makeAsset({ id: 'a0', duration: undefined }) })
    expect(ids(planInsertions([unprobed, task(1)], 'p1', {}))).toEqual({ insert: [], skip: [] })
    // The `asset` WS event updates the editor's map with the probed asset.
    const probed: Record<string, Asset> = { a0: makeAsset({ id: 'a0' }) }
    const r = planInsertions([unprobed, task(1)], 'p1', probed)
    expect(ids(r)).toEqual({ insert: ['t0', 't1'], skip: [] })
    expect(r.insert[0]?.asset).toBe(probed.a0)
  })

  it('skips failed/cancelled uploads and unreadable media without blocking the rest', () => {
    const r = planInsertions(
      [
        task(0, { status: 'error', asset: undefined }),
        task(1, { status: 'cancelled', asset: undefined }),
        task(2, { asset: makeAsset({ id: 'bad', duration: undefined, proxy: 'failed' }) }),
        task(3),
      ],
      'p1',
      {},
    )
    expect(ids(r)).toEqual({ insert: ['t3'], skip: ['t2'] })
  })

  it('ignores tasks for other projects, library-only uploads and inserted ones', () => {
    const r = planInsertions(
      [
        task(0, { projectId: 'other' }),
        task(1, { addToTimeline: false }),
        task(2, { inserted: true }),
        task(3),
      ],
      'p1',
      {},
    )
    expect(ids(r).insert).toEqual(['t3'])
  })

  it('orders batches independently', () => {
    const r = planInsertions(
      [
        task(0, { batchId: 'A', status: 'uploading', asset: undefined }),
        task(0, { id: 'b0', batchId: 'B' }),
      ],
      'p1',
      {},
    )
    expect(ids(r).insert).toEqual(['b0'])
  })
})

describe('new reel soundtrack placement', () => {
  const opts = {
    projectId: 'p1',
    addToTimeline: true,
    soundtrack: { length: sec(10), start: 'drop' as const },
  }
  const photo = makeAsset({ id: 'portrait', kind: 'image', mime: 'image/jpeg' })
  const song = makeAsset({
    id: 'song',
    kind: 'audio',
    mime: 'audio/mpeg',
    duration: sec(35),
    hasVideo: false,
    beats: [sec(12), sec(13)],
    music: {
      title: 'The Coast',
      trackId: 'library:1',
      source: 'library',
      artist: 'Ella',
      licence: { code: 'cc0', name: 'CC0', attributionRequired: false },
      section: { start: sec(12), end: sec(22) },
    },
  })
  const pending = makeAsset({ id: 'waiting', kind: 'audio', duration: undefined, proxy: 'pending' })
  const cleanups: Array<() => void> = []
  function open(assets: Asset[] = [], ask?: Parameters<typeof watchTimelineUploads>[2]) {
    const store = createEditorStore()
    store
      .getState()
      .load(makeProject({ tracks: [{ id: 'main', kind: 'main', clips: [] }] }), assets)
    cleanups.push(watchTimelineUploads('p1', store, ask))
    return store
  }
  beforeEach(() => {
    resetUploadsForTests()
    vi.useFakeTimers()
  })
  afterEach(() => {
    for (const stop of cleanups.splice(0)) stop()
    resetUploadsForTests()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it.each([
    ['drop', 12],
    ['start', 0],
  ] as const)('places the licensed song at timeline zero from %s exactly once', (start, from) => {
    enqueueUploads([photo, song], { ...opts, soundtrack: { ...opts.soundtrack, start } })
    const store = open([
      makeAsset({ id: song.id, kind: 'audio', duration: sec(34), waveform: 'ready' }),
    ])
    const project = () => store.getState().project!
    expect(clipIds(project())).toHaveLength(1)
    expect(musicClips(project())).toMatchObject([
      { assetId: 'song', start: 0, in: sec(from), duration: sec(10) },
    ])
    expect(store.getState().assets.song?.music?.trackId).toBe('library:1')
    store.getState().upsertAsset({ ...song, waveform: 'ready' })
    enqueueUploads([song], opts)
    expect(musicClips(project())).toHaveLength(1)
    expect(soundtrackFailure('p1')).toBeUndefined()
  })
  it('keeps the chosen section and beat grid when a file upload races a partial metadata refresh', async () => {
    const upload = vi.spyOn(Uploader.prototype, 'upload').mockResolvedValue(song)
    const { section: _section, ...credits } = song.music!
    const store = open([
      makeAsset({
        id: song.id,
        kind: 'audio',
        duration: sec(34),
        music: { ...credits, title: 'Updated title' },
      }),
    ])
    enqueueUploads([photo, new File(['music'], 'song.mp3', { type: 'audio/mpeg' })], opts)
    await vi.advanceTimersByTimeAsync(0)
    expect(upload).toHaveBeenCalledOnce()
    expect(musicClips(store.getState().project!)).toMatchObject([
      { assetId: 'song', in: sec(12), start: 0, duration: sec(10) },
    ])
    expect(store.getState().assets.song).toMatchObject({
      music: { title: 'Updated title', section: song.music!.section },
      beats: song.beats,
    })
  })
  it('keeps footage on the main track and treats the selected video-backed track as audio only', () => {
    const store = open()
    const video = makeAsset({ id: 'footage', kind: 'video', hasAudio: true })
    enqueueUploads([video, { ...song, kind: 'video' }], opts)
    expect(uploadsStore.getState().tasks[0]?.soundtrack).toBeUndefined()
    expect(clipIds(store.getState().project)).toHaveLength(1)
    expect(musicClips(store.getState().project!)).toMatchObject([{ assetId: 'song', in: sec(12) }])
    expect(store.getState().assets.song?.kind).toBe('video')
  })
  it('asks the host after a missed probe, starts earlier for a late drop and never polls again', async () => {
    const ask = vi.fn<(id: string) => Promise<Asset>>(async () => ({
      ...song,
      id: 'waiting',
      duration: sec(17),
    }))
    const store = open([], ask)
    enqueueUploads([photo, pending], opts)
    expect(musicClips(store.getState().project!)).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(3100)
    expect(musicClips(store.getState().project!)).toMatchObject([
      { in: sec(7), duration: sec(10), start: 0 },
    ])
    await vi.advanceTimersByTimeAsync(190000)
    expect(ask).toHaveBeenCalledOnce()
    expect(soundtrackFailure('p1')).toBeUndefined()
  })
  it('ignores a recovery request completed after navigating away', async () => {
    const request = Promise.withResolvers<Asset>()
    const store = open([], () => request.promise)
    enqueueUploads([pending], opts)
    await vi.advanceTimersByTimeAsync(3100)
    store.getState().load(makeProject({ id: 'other' }), [])
    request.resolve({ ...song, id: 'waiting' })
    await vi.advanceTimersByTimeAsync(6000)
    expect(store.getState().assets.waiting).toBeUndefined()
    expect(musicClips(store.getState().project!)).toHaveLength(0)
  })
  it('makes an unreadable song a terminal failure before notifying Auto Edit', () => {
    const store = open()
    const observed: string[] = []
    const off = uploadsStore.subscribe((s) => {
      if (s.tasks.some((t) => t.soundtrack && t.inserted))
        observed.push(soundtrackFailure('p1') ?? 'missing')
    })
    enqueueUploads([photo, { ...pending, proxy: 'failed' }], opts)
    off()
    expect(observed[0]).toMatch(/corrupt/)
    expect(musicClips(store.getState().project!)).toHaveLength(0)
    expect(clipIds(store.getState().project)).toHaveLength(1)
  })
  it('does not keep launch blocked forever on a lost or unavailable probe', async () => {
    open([], async () => pending)
    enqueueUploads([photo, pending], opts)
    await vi.advanceTimersByTimeAsync(181000)
    expect(soundtrackFailure('p1')).toMatch(/too long/)
    expect(uploadsStore.getState().tasks.every((t) => t.inserted)).toBe(true)
  })
})
