/**
 * Auto edit on the host: it goes on while the app is closed. The app asks for it, follows it
 * while the reel is open, and takes the finished edit over, so that Undo, "Try another" and
 * another song work as if it had been made here. A host that cannot do it says so (404/501),
 * and the app makes the edit itself (session.ts).
 */
import { reelLength, type Asset, type Project, type ReelStatus } from '@reelforge/core'
import { useEffect } from 'react'
import { api, ApiError, events } from '@/api/index.ts'
import type { MakeClip, ReelOutcome } from '@/api/client.ts'
import { toast } from '@/components/Toast.tsx'
import { sleep } from '@/lib/backoff.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { isBehind, noteReel, reelOf, reelsStore } from '@/state/reels.ts'
import { enqueueUploads, type UploadTask } from '@/state/uploads.ts'
import { flushProject, refreshProject } from '../../../session.ts'
import { previewSong, soundPreviewStore } from '../../../soundPreview.ts'
import type { FlowContext } from '../flows.ts'
import { aiTasks, type AiTasks, type TaskOutcome } from '../tasks.ts'
import { AUTO_EDIT_LABEL, speechNote, type AutoEditOptions, type AutoEditResult } from './flow.ts'
import type { ReelSong } from './song.ts'
import { autoEditSessions, everyClip, startAutoEdit, type PendingAutoEdit } from './session.ts'

const TRIES = 3
/** Missed events (the phone slept): asked again this often while following. */
const ASK_MS = 10_000
const ARRIVE_MS = 15_000
/** The news of the finished reel did not get here: fetched, until it is here. */
const CATCH_UP_MS = 2_000

const status = (err: unknown): number => (err instanceof ApiError ? err.status : 0)

/** Asks the host for the reel; false: it cannot, or is not to be reached. */
export const makeOnHost = async (
  projectId: string,
  o: PendingAutoEdit | AutoEditOptions,
  clips: readonly MakeClip[] = [],
): Promise<boolean> => {
  const {
    packs: _packs,
    llm: _llm,
    tries: _tries,
    ...options
  } = o as Partial<AutoEditOptions> & PendingAutoEdit
  for (let i = 1; ; i++)
    try {
      noteReel(await api.makeReel(projectId, options, clips))
      return true
    } catch (err) {
      // (Asking again replaces the first wish: an answer that got lost does no harm.)
      if (status(err) === 0 && i < TRIES) await sleep(500 * i)
      else return false
    }
}

/** The host makes the reel from these, in this order; the files are sent from here. */
export const makeFromClips = async (
  projectId: string,
  o: PendingAutoEdit,
  clips: readonly (File | Asset)[],
  soundtrack?: UploadTask['soundtrack'],
): Promise<boolean> => {
  const asked = await makeOnHost(
    projectId,
    o,
    clips.map((c, i) => ({
      ...(c instanceof File ? {} : { assetId: c.id }),
      ...(soundtrack && i === clips.length - 1 ? { soundtrack } : {}),
    })),
  )
  if (asked) enqueueUploads(clips, { projectId, slots: clips.map((_, i) => i) })
  return asked
}

/** Files for the places that are still open; more than those are added at the end. */
export const sendMissing = async (
  projectId: string,
  missing: readonly number[],
  files: File[],
): Promise<void> => {
  // (Said also without more: a reel made without them waits for these again.)
  const more = await api.addReelClips(projectId, Math.max(0, files.length - missing.length))
  const slots = [...missing, ...more]
  enqueueUploads(files.slice(0, slots.length), { projectId, slots })
}

const unpacked = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(unpacked)
  if (!v || typeof v !== 'object') return v
  const o = v as Record<string, unknown>
  if (typeof o.$bytes === 'string') return Uint8Array.from(atob(o.$bytes), (c) => c.charCodeAt(0))
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, unpacked(x)]))
}

/** The host's edit becomes the last step here. Undefined when the reel has moved on since. */
const takeOver = async (
  projectId: string,
  store: EditorStoreApi,
  signal?: AbortSignal,
  anew = false,
): Promise<ReelOutcome | undefined> => {
  const got = await api.reelOutcome(projectId, signal)
  const until = Date.now() + ARRIVE_MS
  // The news of the edit can be faster than the edit.
  while (
    store.getState().project?.id === projectId &&
    store.getState().project!.revision < got.revision &&
    Date.now() < until
  )
    await sleep(100, signal)
  const s = store.getState()
  if (
    s.project?.id !== projectId ||
    s.project.revision !== got.revision ||
    (s.sync.status !== 'saved' && s.sync.status !== 'idle') ||
    (!anew && autoEditSessions.getState().session?.projectId === projectId) ||
    !s.adopt(got.result ? AUTO_EDIT_LABEL : 'New reel', got.before)
  )
    return undefined
  const song = got.options.song as ReelSong | undefined
  if (song?.use === 'song') soundPreviewStore.getState().pick(song)
  if (got.result)
    autoEditSessions.setState({
      session: {
        projectId,
        active: 0,
        result: {
          ...(unpacked(got.result) as Omit<AutoEditResult, 'assets'>),
          assets: { ...s.assets },
        },
      },
    })
  return got
}

const summary = (p: Project | null, s: ReelStatus, r?: AutoEditResult): string =>
  [
    everyClip(p),
    p && `${Math.round(reelLength(p) / 1_000_000)} s`,
    r && !r.music && 'no song found',
    r && speechNote(r),
    s.message !== 'Ready' && s.message,
  ]
    .filter(Boolean)
    .join(' · ')

/** Until the host is done with it one way or the other. */
const followed = (projectId: string, ctx: FlowContext): Promise<ReelStatus> =>
  new Promise((resolve, reject) => {
    const end = (fn: () => void) => {
      off()
      clearInterval(ask)
      ctx.signal.removeEventListener('abort', aborted)
      fn()
    }
    const look = () => {
      const s = reelOf(projectId)
      if (s?.state === 'working') ctx.report(s.progress, s.message)
      else if (s && s.state !== 'waiting') end(() => resolve(s))
    }
    const aborted = () => end(() => reject(ctx.signal.reason as Error))
    const off = reelsStore.subscribe(look)
    const ask = setInterval(() => void refreshReel(projectId), ASK_MS)
    ctx.signal.addEventListener('abort', aborted, { once: true })
    look()
  })

const refreshReel = async (projectId: string): Promise<void> => {
  const s = await api.reel(projectId).catch(() => undefined)
  if (s) noteReel(s)
}

/** Shows the host's work as the running Auto edit. Cancel ends it there; leaving does not. */
export const followOnHost = (
  projectId: string,
  begin?: () => Promise<boolean>,
  here?: () => void,
  tasks: AiTasks = aiTasks,
  store: EditorStoreApi = editorStore,
): void => {
  let first = true
  tasks.start('autoedit', 'Auto edit', async (ctx): Promise<TaskOutcome> => {
    const reason = () => (ctx.signal.reason as Error | undefined)?.message
    ctx.signal.addEventListener(
      'abort',
      () => {
        if (reason() === 'Cancelled')
          void api.reelAction(projectId, 'cancel').catch(() => undefined)
      },
      { once: true },
    )
    // "Try again" runs this once more.
    if (!first || begin) {
      if (begin && first) {
        if (!(await begin())) {
          here?.()
          throw new DOMException('Made here', 'AbortError')
        }
      } else await api.reelAction(projectId, 'again')
      await refreshReel(projectId)
    }
    first = false
    const s = await followed(projectId, ctx)
    if (s.state === 'cancelled') throw new DOMException('Cancelled', 'AbortError')
    if (s.state === 'failed') throw new Error(s.error ?? 'The reel could not be made')
    const got = await takeOver(projectId, store, ctx.signal, true).catch(() => undefined)
    const song = got?.options.song as ReelSong | undefined
    if (song?.use === 'song') {
      ctx.report(0.99, 'Loading the song')
      await previewSong(song, AbortSignal.any([ctx.signal, AbortSignal.timeout(12_000)])).catch(
        () => undefined,
      )
    }
    const { session } = autoEditSessions.getState()
    return {
      kind: 'done',
      message: summary(
        store.getState().project,
        s,
        session?.projectId === projectId ? session.result : undefined,
      ),
      undoable: got !== undefined,
    }
  })
}

const following = (projectId: string): boolean => {
  const t = aiTasks.store.getState().tasks.autoedit
  return t?.projectId === projectId && t.status !== 'review'
}

/** Auto edit of the open reel: on the host, or here when that cannot. */
export const startReel = (o: AutoEditOptions): void => {
  const id = editorStore.getState().project?.id
  if (!id) return
  followOnHost(
    id,
    async () => {
      // The host edits what it has.
      await flushProject()
      return makeOnHost(id, o)
    },
    () => startAutoEdit(o),
  )
}

/** Keeps to what the host is doing with the open reel. Returns the stop. */
export const watchHostReel = (projectId: string): (() => void) => {
  let taken = false
  const check = () => {
    const s = reelOf(projectId)
    if (!s || following(projectId)) return
    if (s.state === 'working' || s.state === 'failed') followOnHost(projectId)
    else if (s.state === 'ready' && !taken) {
      taken = true
      void takeOver(projectId, editorStore).catch(() => undefined)
    }
  }
  void refreshReel(projectId).then(check)
  const offs = [reelsStore.subscribe(check), events.onReconnect(() => void refreshReel(projectId))]
  const catchUp = setInterval(() => {
    if (isBehind(editorStore.getState().project)) void refreshProject()
  }, CATCH_UP_MS)
  return () => {
    clearInterval(catchUp)
    for (const off of offs) off()
  }
}

export const useHostReel = (projectId: string, ready: boolean): void =>
  useEffect(() => (ready ? watchHostReel(projectId) : undefined), [projectId, ready])

/** Without the clips that did not arrive, for good. */
export const goOnWithout = (projectId: string): void =>
  void api
    .reelAction(projectId, 'go')
    .catch((err: unknown) =>
      toast.error('Could not go on', err instanceof Error ? err.message : undefined),
    )
