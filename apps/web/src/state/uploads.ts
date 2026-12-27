/**
 * Global upload queue. Lives outside any screen so uploads keep going while the user
 * navigates (Home → Editor). Files upload two at a time (each with 3 parallel chunks),
 * in the order they were picked so the first clip is usable first.
 *
 * Tasks flagged `addToTimeline` are picked up by the editor of `projectId`, which inserts
 * them in pick order once they finish (see editor/useAutoInsertUploads.ts).
 */
import type { Asset } from '@reelforge/core'
import { createStore } from 'zustand/vanilla'
import { useStore } from 'zustand'
import { api, events } from '@/api/index.ts'
import { ApiError } from '@/api/client.ts'
import { Uploader } from '@/api/uploader.ts'
import { isAbortError } from '@/lib/backoff.ts'
import { keepAwake, letSleep } from '@/lib/keepAwake.ts'
import { uplinkEstimate } from '@/lib/uplink.ts'

export type UploadStatus = 'queued' | 'uploading' | 'done' | 'error' | 'cancelled'

export interface UploadTask {
  id: string
  /** Files picked together share a batch (keeps their order). */
  batchId: string
  order: number
  name: string
  size: number
  mime: string
  loaded: number
  status: UploadStatus
  error?: string
  asset?: Asset
  projectId?: string
  addToTimeline: boolean
  /** Chosen soundtrack in a new reel, positioned from timeline zero. */
  soundtrack?: { length: number; start: 'start' | 'drop' }
  /** The clip's place in a reel the host makes, which puts it there itself. */
  slot?: number
  /** Set by the editor once timeline placement has finished. */
  inserted: boolean
  placementError?: string
  /** A failed upload that may work later (lost connection, host busy): retried when back online. */
  retryable?: boolean
}

interface UploadsState {
  tasks: UploadTask[]
}

export const MAX_CONCURRENT_FILES = 2

const files = new Map<string, File>()
const controllers = new Map<string, AbortController>()
const uploadedListeners = new Set<(asset: Asset, task: UploadTask) => void>()
let uploader: Uploader | undefined
let running = 0

export const uploadsStore = createStore<UploadsState>()(() => ({ tasks: [] }))

const patch = (id: string, p: Partial<UploadTask>) =>
  uploadsStore.setState((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...p } : t)) }))

/** How fast it goes: what was sent, and the time it took. The latest seconds count most. */
const pace = { bytes: 0, ms: 0, at: 0 }
/** More than this without news is a phone that was put away, not a slow line. */
const PACE_GAP_MS = 3000
const PACE_MS = 15_000

const loadedOf = (id: string): number =>
  uploadsStore.getState().tasks.find((t) => t.id === id)?.loaded ?? 0

const notePace = (bytes: number): void => {
  const now = Date.now()
  pace.ms += Math.min(PACE_GAP_MS, Math.max(0, now - pace.at))
  pace.at = now
  pace.bytes += Math.max(0, bytes)
  if (pace.ms > PACE_MS) {
    pace.ms /= 2
    pace.bytes /= 2
  }
}

/** Seconds that sending so many bytes still takes. Undefined until something was sent. */
export const secondsToSend = (bytes: number): number | undefined => {
  if (pace.ms >= 2000 && pace.bytes > 0) return bytes / (pace.bytes / pace.ms) / 1000
  const usual = uplinkEstimate()
  return usual ? bytes / usual : undefined
}

/** What was told last. It counts down, and follows a new estimate only over some seconds. */
let told: { at: number; s: number } | undefined
const STEADY_MS = 6000

/**
 * `secondsToSend` for people. News comes a whole piece of a file at a time: the bare estimate
 * climbs between two of them and then falls by half.
 */
export const steadySeconds = (bytes: number): number | undefined => {
  const now = secondsToSend(bytes)
  const at = Date.now()
  if (now === undefined) return undefined
  if (!told) told = { at, s: now }
  const past = Math.max(0, at - told.at)
  const s = Math.max(0, told.s - past / 1000)
  told = { at, s: now + (s - now) * Math.exp(-past / STEADY_MS) }
  return told.s
}

const pump = () => {
  while (running < MAX_CONCURRENT_FILES) {
    const next = uploadsStore.getState().tasks.find((t) => t.status === 'queued')
    if (!next) {
      if (running === 0) letSleep('upload')
      return
    }
    if (running++ === 0) {
      Object.assign(pace, { bytes: 0, ms: 0, at: Date.now() })
      told = undefined
    }
    // Phones stop sending when the screen locks.
    keepAwake('upload')
    patch(next.id, { status: 'uploading', loaded: 0 })
    void run(next.id).finally(() => {
      running--
      pump()
    })
  }
}

const run = async (id: string): Promise<void> => {
  const file = files.get(id)
  if (!file) return
  const ctrl = new AbortController()
  controllers.set(id, ctrl)
  uploader ??= new Uploader({ api })
  // Progress events can arrive hundreds of times per second; coalesce to one store
  // update per animation frame so the library grid doesn't re-render needlessly.
  let pendingLoaded = -1
  let raf = 0
  const flush = () => {
    raf = 0
    if (pendingLoaded < 0) return
    keepAwake('upload')
    notePace(pendingLoaded - loadedOf(id))
    patch(id, { loaded: pendingLoaded })
  }
  try {
    const { projectId, slot } = uploadsStore.getState().tasks.find((t) => t.id === id) ?? {}
    const asset = await uploader.upload(file, {
      signal: ctrl.signal,
      ...(projectId && slot !== undefined ? { reel: { projectId, slot } } : {}),
      onProgress: ({ loaded }) => {
        pendingLoaded = loaded
        if (!raf) raf = requestAnimationFrame(flush)
      },
    })
    ctrl.signal.throwIfAborted()
    cancelAnimationFrame(raf)
    notePace(file.size - loadedOf(id))
    patch(id, { status: 'done', loaded: file.size, asset })
    files.delete(id)
    const task = uploadsStore.getState().tasks.find((t) => t.id === id)
    if (task) for (const l of uploadedListeners) l(asset, task)
  } catch (err) {
    cancelAnimationFrame(raf)
    if (isAbortError(err)) patch(id, { status: 'cancelled' })
    else
      patch(id, {
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
        retryable: !(err instanceof ApiError) || err.retryable,
      })
  } finally {
    controllers.delete(id)
  }
}

const isFile = (x: File | Asset): x is File => typeof Blob !== 'undefined' && x instanceof Blob

/**
 * Queues files for upload. Returns task ids in the same order. Library assets may be mixed
 * in ("From your library"): they are already on the host, so their tasks start out done and
 * keep their place in the pick order without sending anything.
 */
export const enqueueUploads = (
  list: Iterable<File | Asset>,
  opts: {
    projectId?: string
    addToTimeline?: boolean
    soundtrack?: UploadTask['soundtrack']
    /** Places in a reel the host makes, one for each. */
    slots?: readonly number[]
  } = {},
): string[] => {
  const batchId = crypto.randomUUID()
  const tasks: UploadTask[] = []
  let order = 0
  for (const file of list) {
    const id = crypto.randomUUID()
    if (!isFile(file)) {
      tasks.push({
        id,
        batchId,
        order: order++,
        name: file.name,
        size: file.size,
        mime: file.mime,
        loaded: file.size,
        status: 'done',
        asset: file,
        ...(opts.projectId ? { projectId: opts.projectId } : {}),
        addToTimeline: opts.addToTimeline ?? false,
        inserted: false,
      })
      continue
    }
    files.set(id, file)
    tasks.push({
      id,
      batchId,
      order: order++,
      name: file.name,
      size: file.size,
      mime: file.type,
      loaded: 0,
      status: 'queued',
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      addToTimeline: opts.addToTimeline ?? false,
      inserted: false,
    })
  }
  if (opts.slots) for (const [i, t] of tasks.entries()) t.slot = opts.slots[i]!
  // Home appends the chosen song after the visuals. Never treat a video
  // with its own sound as the song just because they share an upload batch.
  const last = tasks.at(-1)
  if (opts.soundtrack && last) {
    last.soundtrack = opts.soundtrack
    if (last.projectId) dismissedSoundtracks.delete(last.projectId)
  }
  uploadsStore.setState((s) => ({ tasks: [...s.tasks, ...tasks] }))
  pump()
  return tasks.map((t) => t.id)
}

export const cancelUpload = (id: string): void => {
  const ctrl = controllers.get(id)
  if (ctrl) ctrl.abort(new DOMException('Upload cancelled', 'AbortError'))
  else patch(id, { status: 'cancelled' })
}

export const retryUpload = (id: string): void => {
  const task = uploadsStore.getState().tasks.find((t) => t.id === id)
  if (!files.has(id) || !task || (task.status !== 'cancelled' && task.status !== 'error')) return
  patch(id, { status: 'queued', error: undefined })
  pump()
}

/**
 * Requeues uploads that failed for a reason that may have passed (connection lost for
 * longer than the uploader waits). They resume from the chunks the host already has.
 */
export const retryFailedUploads = (): void => {
  for (const t of uploadsStore.getState().tasks)
    if (t.status === 'error' && t.retryable && files.has(t.id))
      patch(t.id, { status: 'queued', error: undefined })
  pump()
}

if (typeof window !== 'undefined') window.addEventListener('online', retryFailedUploads)
// The computer was out of reach while the phone itself had a signal all along.
events.onReconnect(retryFailedUploads)
// A phone that was put away mid-upload never went "offline".
if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') retryFailedUploads()
  })

// Dismissing an upload error while the other clips are pending must not
// silently grant permission to substitute a different recording.
const dismissedSoundtracks = new Map<string, string>()
export const soundtrackFailure = (projectId: string): string | undefined => {
  const t = uploadsStore
    .getState()
    .tasks.findLast((t) => t.projectId === projectId && t.addToTimeline && !!t.soundtrack)
  if (!t) return dismissedSoundtracks.get(projectId)
  if (t.status === 'cancelled') return 'Soundtrack upload cancelled'
  if (t.status === 'error') return t.error || 'Soundtrack upload failed'
  return t.placementError
}

/** Removes finished/cancelled/failed tasks from the list. */
export const dismissUpload = (id: string): void => {
  const task = uploadsStore.getState().tasks.find((t) => t.id === id)
  if (task?.soundtrack && task.projectId) {
    const error = soundtrackFailure(task.projectId)
    if (error) {
      dismissedSoundtracks.set(task.projectId, error)
      if (dismissedSoundtracks.size > 32)
        dismissedSoundtracks.delete(dismissedSoundtracks.keys().next().value!)
    }
  }
  files.delete(id)
  uploadsStore.setState((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) }))
}

export const markInserted = (id: string, placementError?: string): void =>
  patch(id, { inserted: true, ...(placementError ? { placementError } : {}) })

/**
 * The asset to keep when an upload's reply arrives: `known`, if the host has reported on the
 * file since. The reply is written before the file is read, but the news that it was read can
 * overtake it; taking the reply then would leave the app waiting for news it already had.
 */
export const afterUpload = (known: Asset | undefined, reply: Asset): Asset => {
  if (!known) return reply
  const read = (a: Asset) => (a.duration ?? 0) > 0 || (a.kind === 'image' && a.width !== undefined)
  const waiting = (a: Asset) =>
    [a.proxy, a.thumbnails, a.waveform].filter((s) => s === 'pending').length
  return read(reply) === read(known)
    ? waiting(reply) < waiting(known)
      ? reply
      : known
    : read(known)
      ? known
      : reply
}

/** Called for every completed upload (e.g. to update the assets query cache). */
export const onAssetUploaded = (cb: (asset: Asset, task: UploadTask) => void): (() => void) => {
  uploadedListeners.add(cb)
  return () => uploadedListeners.delete(cb)
}

/** Resolves when all given tasks are done/failed/cancelled. */
export const whenSettled = (ids: readonly string[]): Promise<UploadTask[]> =>
  new Promise((resolve) => {
    const check = () => {
      const tasks = ids
        .map((id) => uploadsStore.getState().tasks.find((t) => t.id === id))
        .filter((t): t is UploadTask => !!t)
      if (
        tasks.every((t) => t.status === 'done' || t.status === 'error' || t.status === 'cancelled')
      ) {
        unsub()
        resolve(tasks)
        return true
      }
      return false
    }
    const unsub = uploadsStore.subscribe(check)
    check()
  })

export const useUploads = <T>(selector: (s: UploadsState) => T): T =>
  useStore(uploadsStore, selector)

/** Test hook: clears all tasks and swaps the uploader. */
export const resetUploadsForTests = (u?: Uploader): void => {
  for (const c of controllers.values()) c.abort()
  dismissedSoundtracks.clear()
  files.clear()
  controllers.clear()
  uploadedListeners.clear()
  running = 0
  uploader = u
  uploadsStore.setState({ tasks: [] })
}
