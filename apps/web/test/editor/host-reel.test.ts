/** A reel the host makes, as the app shows it and goes on with it. */
import {
  createProject,
  insertMediaClip,
  mainTrack,
  type Asset,
  type ReelStatus,
} from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/api/index.ts'
import {
  followOnHost,
  makeFromClips,
  sendMissing,
  watchHostReel,
} from '@/editor/panels/ai/autoedit/host.ts'
import { autoEditSessions } from '@/editor/panels/ai/autoedit/session.ts'
import { aiTasks } from '@/editor/panels/ai/tasks.ts'
import * as session from '@/editor/session.ts'
import { GAP_MS, watchWorking, workingOn } from '@/editor/working.ts'
import { editorStore, YOUR_VERSION } from '@/state/editorStore.ts'
import { noteReel, reelsStore, timeLeft } from '@/state/reels.ts'
import { resetUploadsForTests, uploadsStore } from '@/state/uploads.ts'

const photo = (id: string): Asset => ({
  id,
  kind: 'image',
  name: `${id}.jpg`,
  size: 10,
  mime: 'image/jpeg',
  width: 1080,
  height: 1440,
  createdAt: '2026-01-01T00:00:00Z',
  hasAudio: false,
  hasVideo: true,
  proxy: 'not-needed',
  thumbnails: 'ready',
  waveform: 'not-needed',
})
const reel = (o: Partial<ReelStatus> = {}): ReelStatus => ({
  projectId: 'p1',
  run: 'r1',
  state: 'working',
  message: 'Looking at your clips',
  progress: 0.3,
  eta: 38,
  since: '2026-01-01T00:00:00Z',
  ...o,
})

/** The reel before and after the host's edit, as it was saved. */
const edited = () => {
  const before = { ...createProject({ name: 'Reel' }), id: 'p1', revision: 3 }
  for (const id of ['a', 'b', 'c'])
    insertMediaClip(before, { trackId: mainTrack(before).id, asset: photo(id) })
  const after = structuredClone({ ...before, revision: 4 })
  for (const c of mainTrack(after).clips) c.duration = 500_000
  return { before, after }
}

vi.mock(import('@/editor/session.ts'), { spy: true })

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {} }))
  resetUploadsForTests({ upload: () => new Promise(() => {}) } as never)
  reelsStore.setState({}, true)
  autoEditSessions.setState({ session: null })
  aiTasks.cancel('autoedit')
})
afterEach(() => {
  vi.restoreAllMocks()
  editorStore.getState().unload()
})

describe('what is said', () => {
  it('counts down in steps, and owns up when it takes longer', () => {
    expect(timeLeft(reel())).toBe('About 40 s left')
    expect(timeLeft(reel({ eta: 3 }))).toBe('A few seconds left')
    expect(timeLeft(reel({ eta: 130 }))).toBe('About 2 min left')
    expect(timeLeft(reel({ late: true }))).toBe('Taking longer than usual')
    expect(timeLeft(reel({ state: 'ready' }))).toBeUndefined()
  })

  it('the app has to stay open for the files, and not after that', async () => {
    vi.spyOn(api, 'makeReel').mockResolvedValue(
      reel({ state: 'waiting', eta: undefined, clips: { there: 1, of: 3, missing: [0, 2] } }),
    )
    const files = ['x', 'y'].map((n) => new File([n], `${n}.jpg`, { type: 'image/jpeg' }))
    expect(
      await makeFromClips('p1', { target: 5, vibe: 'natural' }, [files[0]!, photo('b'), files[1]!]),
    ).toBe(true)
    expect(uploadsStore.getState().tasks.map((t) => [t.slot, t.addToTimeline])).toEqual([
      [0, false],
      [1, false],
      [2, false],
    ])
    expect(workingOn('p1')).toMatchObject({
      message: 'Sending 2 of 3',
      note: 'Keep the app open until they are sent',
    })
    const line = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    expect(workingOn('p1')).toMatchObject({ message: 'No connection', detail: '1 of 3 sent' })
    line.mockRestore()
    // The last one is sent and the host has not begun: never a moment without a word.
    const { tasks } = uploadsStore.getState()
    uploadsStore.setState({ tasks: tasks.map((t) => ({ ...t, status: 'done' as const })) })
    expect(workingOn('p1')).toEqual({ message: 'Getting ready', progress: 0 })
    noteReel(reel())
    expect(workingOn('p1')).toMatchObject({
      detail: 'About 40 s left',
      note: 'You can close the app',
    })
    noteReel(reel({ state: 'ready', since: '2026-01-01T00:01:00Z' }))
    expect(workingOn('p1')).toBeNull()
  })

  describe('when every file is sent and the host says nothing', () => {
    const sentAll = (state?: ReelStatus['state']) => {
      if (state) noteReel(reel({ state, eta: undefined }))
      const task = { projectId: 'p1', slot: 0, size: 1, loaded: 1, status: 'done' }
      uploadsStore.setState({ tasks: [task] as never })
    }
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => void vi.useRealTimers())

    it('says so for a moment, asks, and then lets go of Play', async () => {
      const ask = vi.spyOn(api, 'reel').mockRejectedValue(new ApiError(0, 'offline'))
      sentAll('waiting')
      const stop = watchWorking('p1')
      expect(editorStore.getState().working?.message).toBe('Getting ready')
      await vi.advanceTimersByTimeAsync(GAP_MS + 10)
      expect(editorStore.getState().working).toBeNull()
      expect(ask).toHaveBeenCalledOnce()
      stop()
    })

    it('hears by asking that the reel is being made after all', async () => {
      vi.spyOn(api, 'reel').mockResolvedValue(reel({ since: '2026-01-01T00:02:00Z' }))
      sentAll('waiting')
      const stop = watchWorking('p1')
      await vi.advanceTimersByTimeAsync(GAP_MS + 10)
      expect(editorStore.getState().working).toMatchObject({ detail: 'About 40 s left' })
      stop()
    })

    it.each([undefined, 'cancelled', 'failed', 'ready'] as const)(
      'says nothing where the host makes no reel (%s)',
      (state) => {
        sentAll(state)
        expect(workingOn('p1')).toBeNull()
      },
    )
  })

  it('is never empty without a word: a finished reel that is not here yet is fetched', async () => {
    vi.useFakeTimers()
    const refresh = vi.spyOn(session, 'refreshProject').mockResolvedValue()
    vi.spyOn(api, 'reel').mockRejectedValue(new ApiError(0, 'offline'))
    vi.spyOn(api, 'reelOutcome').mockRejectedValue(new ApiError(0, 'offline'))
    const { before, after } = edited()
    editorStore.getState().load(before, [])
    const stop = watchHostReel('p1')
    noteReel(reel({ state: 'ready', message: 'Ready', progress: 1, revision: 4 }))
    expect(workingOn('p1')?.message).toBe('Opening your reel')
    // As often as it takes.
    await vi.advanceTimersByTimeAsync(5000)
    expect(refresh).toHaveBeenCalledTimes(2)
    editorStore.getState().load(after, [])
    expect(workingOn('p1')).toBeNull()
    await vi.advanceTimersByTimeAsync(5000)
    expect(refresh).toHaveBeenCalledTimes(2)
    stop()
    vi.useRealTimers()
  })

  it('nor does it keep anyone from work that is not sent yet', () => {
    const { before } = edited()
    editorStore.getState().load(before, [])
    noteReel(reel({ state: 'ready', message: 'Ready', progress: 1, revision: 4 }))
    expect(workingOn('p1')?.message).toBe('Opening your reel')
    editorStore.getState().setSync({ status: 'offline' })
    expect(workingOn('p1')).toBeNull()
    // Nothing to work with yet: then it says so.
    editorStore.getState().load({ ...createProject({ name: 'Reel' }), id: 'p1', revision: 1 }, [])
    editorStore.getState().setSync({ status: 'offline' })
    expect(workingOn('p1')?.message).toBe('Opening your reel')
  })

  it('clips picked again go to the open places, more of them to new ones', async () => {
    vi.spyOn(api, 'addReelClips').mockResolvedValue([7])
    const files = ['x', 'y', 'z'].map((n) => new File([n], `${n}.jpg`, { type: 'image/jpeg' }))
    await sendMissing('p1', [2, 5], files)
    expect(uploadsStore.getState().tasks.map((t) => t.slot)).toEqual([2, 5, 7])
  })

  it('a host that cannot do it leaves the edit to the app', async () => {
    vi.spyOn(api, 'makeReel').mockRejectedValue(new ApiError(404, 'no such route'))
    expect(await makeFromClips('p1', { target: 5, vibe: 'natural' }, [photo('a')])).toBe(false)
    expect(uploadsStore.getState().tasks).toEqual([])
  })
})

describe('going on with it', () => {
  it('playing is stopped by work somebody asked for, not by a photo that comes late', async () => {
    const { after } = edited()
    for (const c of mainTrack(after).clips) c.origin = { by: 'autoedit' } as never
    const with4 = structuredClone({ ...after, revision: 5 })
    mainTrack(with4).clips[0]!.duration = 700_000
    const said = vi.spyOn(api, 'reel').mockResolvedValue(reel({ state: 'ready', revision: 4 }))
    vi.spyOn(api, 'reelOutcome').mockResolvedValue({ revision: 5, options: {}, before: after })
    const s = () => editorStore.getState()
    s().load(after, [photo('a')])
    autoEditSessions.setState({ session: { projectId: 'p1' } as never })
    const stops = [watchHostReel('p1'), watchWorking('p1')]
    await vi.waitFor(() => expect(said).toHaveBeenCalled())
    s().setPlaying(true)
    const heard: unknown[] = []
    stops.push(editorStore.subscribe((x) => void heard.push(x.playing, x.working)))
    // As it comes from the host, step by step.
    noteReel(reel({ adding: true, since: '2026-01-01T00:01:00Z' }))
    expect(aiTasks.store.getState().tasks.autoedit?.status).toBe('running')
    noteReel(reel({ adding: true, progress: 0.8, since: '2026-01-01T00:01:01Z' }))
    noteReel(reel({ state: 'ready', revision: 5, since: '2026-01-01T00:01:02Z' }))
    s().replaceProject(with4)
    await vi.waitFor(() => expect(aiTasks.store.getState().tasks.autoedit).toBeFalsy())
    expect(new Set(heard)).toEqual(new Set([true, null]))
    // Asked for, it does stop.
    aiTasks.start('autoedit', 'Auto edit', () => new Promise(() => undefined))
    expect(s().playing).toBe(false)
    aiTasks.cancel('autoedit')
    // And the same photo while nobody plays: it is said, and Play waits for it.
    noteReel(reel({ adding: true, since: '2026-01-01T00:02:00Z' }))
    expect(s().working).toMatchObject({ message: 'Looking at your clips' })
    for (const stop of stops) stop()
  })

  it('Undo takes the whole edit back, whoever made it', async () => {
    const { before, after } = edited()
    vi.spyOn(api, 'reel').mockResolvedValue(reel({ state: 'ready' }))
    vi.spyOn(api, 'reelOutcome').mockResolvedValue({
      revision: 4,
      options: {},
      before,
      result: {
        style: 'natural',
        seed: 1,
        ranker: 'heuristic',
        variants: [],
        notes: [],
        x: { $bytes: 'AQI=' },
      },
    })
    editorStore.getState().load(after, [photo('a')])
    const saves = vi.fn<() => void>()
    editorStore.getState().subscribeChanges(saves)
    const stop = watchHostReel('p1')
    await vi.waitFor(() => expect(editorStore.getState().history.undoLabel).toBe('Auto edit'))
    expect(saves).not.toHaveBeenCalled()
    const { result } = autoEditSessions.getState().session!
    expect((result as unknown as { x: Uint8Array }).x).toEqual(new Uint8Array([1, 2]))
    expect(result.assets).toHaveProperty('a')
    editorStore.getState().undo()
    expect(editorStore.getState().project!.tracks).toEqual(before.tracks)
    editorStore.getState().redo()
    expect(editorStore.getState().project!.tracks).toEqual(after.tracks)
    stop()
  })

  it('what was done here meanwhile is the first thing Undo brings back', async () => {
    const { before, after } = edited()
    vi.spyOn(api, 'reel').mockResolvedValue(reel({ state: 'ready' }))
    vi.spyOn(api, 'reelOutcome').mockResolvedValue({
      revision: 4,
      options: {},
      before,
      result: { notes: [] },
    })
    const mine = structuredClone(before)
    mainTrack(mine).clips.shift()
    editorStore.getState().load(after, [])
    editorStore.getState().adopt(YOUR_VERSION, mine)
    const stop = watchHostReel('p1')
    await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull())
    editorStore.getState().undo()
    expect(editorStore.getState().project!.tracks).toEqual(mine.tracks)
    stop()
  })

  it('a reel that was changed since keeps its own history', async () => {
    const { before, after } = edited()
    vi.spyOn(api, 'reel').mockResolvedValue(reel({ state: 'ready' }))
    const asked = vi
      .spyOn(api, 'reelOutcome')
      .mockResolvedValue({ revision: 4, options: {}, before, result: { notes: [] } })
    editorStore.getState().load({ ...after, revision: 5 }, [])
    const stop = watchHostReel('p1')
    await vi.waitFor(() => expect(asked).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 20))
    expect(editorStore.getState().history.undoLabel).toBeNull()
    expect(autoEditSessions.getState().session).toBeNull()
    stop()
  })

  it('Cancel ends it on the host; a failed one can be tried again', async () => {
    editorStore.getState().load(edited().before, [])
    const status = vi.spyOn(api, 'reel').mockResolvedValue(reel())
    const act = vi.spyOn(api, 'reelAction').mockResolvedValue()
    noteReel(reel())
    followOnHost('p1')
    expect(aiTasks.store.getState().tasks.autoedit).toMatchObject({ status: 'running' })
    aiTasks.cancel('autoedit')
    expect(act).toHaveBeenCalledWith('p1', 'cancel')
    act.mockClear()

    noteReel(reel({ state: 'failed', error: 'no luck', since: '2026-01-02T00:00:00Z' }))
    followOnHost('p1')
    await vi.waitFor(() =>
      expect(aiTasks.store.getState().tasks.autoedit).toMatchObject({
        status: 'error',
        error: 'no luck',
      }),
    )
    status.mockResolvedValue(reel({ since: '2026-01-03T00:00:00Z' }))
    aiTasks.retry('autoedit')
    await vi.waitFor(() =>
      expect(aiTasks.store.getState().tasks.autoedit).toMatchObject({ status: 'running' }),
    )
    expect(act).toHaveBeenCalledWith('p1', 'again')
  })
})
