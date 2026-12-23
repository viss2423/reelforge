/**
 * Places media imported "into this project" on the timeline as uploads complete.
 *
 * Order is preserved per pick batch: a file is placed only once every earlier file of the
 * same batch is placed or failed. A file waits until the host has probed it (duration
 * known) — the `asset` WebSocket event updates the store, which re-runs the check.
 */
import { musicBed, type Asset } from '@reelforge/core'
import { useEffect } from 'react'
import { api } from '@/api/index.ts'
import { toast } from '@/components/Toast.tsx'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { resumeImport } from '@/state/imports.ts'
import { afterUpload, markInserted, uploadsStore, type UploadTask } from '@/state/uploads.ts'
import { addAssetToTimeline, isAssetPlaceable } from './actions.ts'

type Settled = 'error' | 'cancelled'
const settledWithoutAsset = (t: UploadTask): t is UploadTask & { status: Settled } =>
  t.status === 'error' || t.status === 'cancelled'

/**
 * Decides which tasks can be inserted now, in order. Pure (exported for tests): returns the
 * tasks to insert with the freshest asset metadata, and tasks to give up on.
 */
export const planInsertions = (
  tasks: readonly UploadTask[],
  projectId: string,
  assets: Readonly<Record<string, Asset>>,
): {
  insert: Array<{ task: UploadTask; asset: Asset }>
  skip: UploadTask[]
  waiting?: UploadTask
} => {
  const insert: Array<{ task: UploadTask; asset: Asset }> = []
  const skip: UploadTask[] = []
  let waiting: UploadTask | undefined
  const batches = new Map<string, UploadTask[]>()
  for (const t of tasks) {
    if (t.projectId !== projectId || !t.addToTimeline) continue
    const list = batches.get(t.batchId)
    if (list) list.push(t)
    else batches.set(t.batchId, [t])
  }
  for (const list of batches.values()) {
    list.sort((a, b) => a.order - b.order)
    for (const t of list) {
      if (t.inserted || settledWithoutAsset(t)) continue
      if (t.status !== 'done' || !t.asset) break // keep pick order: wait for this one
      let asset = afterUpload(assets[t.asset.id], t.asset)
      // A probe may refine the duration while the import reply carries the
      // section, credits and beat grid. Both are needed for a new soundtrack.
      if (t.soundtrack && asset !== t.asset)
        asset = {
          ...asset,
          ...(t.asset.music && (!asset.music || asset.music.trackId === t.asset.music.trackId)
            ? { music: { ...t.asset.music, ...asset.music } }
            : {}),
          ...(!asset.beats && t.asset.beats ? { beats: t.asset.beats } : {}),
        }
      if (asset.proxy === 'failed' && !isAssetPlaceable(asset)) {
        skip.push(t)
        continue
      }
      if (!isAssetPlaceable(asset)) {
        waiting ??= t
        break
      }
      insert.push({ task: t, asset })
    }
  }
  return { insert, skip, ...(waiting ? { waiting } : {}) }
}

const place = (store: EditorStoreApi, task: UploadTask, asset: Asset) => {
  if (!task.soundtrack) return addAssetToTimeline(store, asset, { position: 'end' })
  const project = store.getState().project
  const current = project && musicBed(project)
  if (current) {
    if (current.assetId === asset.id) return { ok: true as const }
    return { ok: false as const, reason: 'A different song is already on the timeline.' }
  }
  if (asset.kind !== 'audio' && !(asset.kind === 'video' && asset.hasAudio))
    return { ok: false as const, reason: 'The selected file has no audio track.' }
  // Some audio files have a video stream (cover art). Only the editor
  // insertion uses the audio view. The library retains the actual asset.
  return addAssetToTimeline(store, asset.kind === 'audio' ? asset : { ...asset, kind: 'audio' }, {
    position: 'end',
    soundtrack: task.soundtrack,
  })
}

/** A WebSocket update normally wakes insertion immediately. If that update
 * was missed between creating and opening a project, poll just the first
 * blocked asset. Stop on placement, timeout, project change or unmount. */
export const watchTimelineUploads = (
  projectId: string,
  store: EditorStoreApi,
  ask: (id: string, signal: AbortSignal) => Promise<Asset> = (id, signal) => api.asset(id, signal),
): (() => void) => {
  let pending: { task: string; controller: AbortController } | undefined
  let flushing = false
  let again = false
  const watch = (task?: UploadTask) => {
    if (task?.id === pending?.task) return
    pending?.controller.abort()
    pending = undefined
    if (!task?.asset) return
    const id = task.asset.id
    const controller = new AbortController()
    const { signal } = controller
    pending = { task: task.id, controller }
    const poll = async () => {
      try {
        const asset = await ask(id, AbortSignal.any([signal, AbortSignal.timeout(10000)]))
        if (!signal.aborted && (isAssetPlaceable(asset) || asset.proxy === 'failed'))
          store.getState().upsertAsset(asset)
      } catch {
        // A temporary disconnect is recoverable. The overall timeout applies below.
      }
      if (!signal.aborted) timer = setTimeout(() => void poll(), 5000)
    }
    let timer = setTimeout(() => void poll(), 3000)
    const timeout = setTimeout(() => {
      markInserted(task.id, 'The host took too long to read the file')
      toast.error(`Couldn't read ${task.name}`, 'The host took too long to read the file')
    }, 180000)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        clearTimeout(timeout)
      },
      { once: true },
    )
  }
  // Synchronous notifications from dispatch and markInserted must never
  // trigger a second placement while this batch is being processed.
  const flush = () => {
    if (flushing) {
      again = true
      return
    }
    flushing = true
    try {
      do {
        again = false
        const { project, assets } = store.getState()
        if (project?.id !== projectId) {
          watch()
          return
        }
        const { insert, skip, waiting } = planInsertions(
          uploadsStore.getState().tasks,
          projectId,
          assets,
        )
        watch(waiting)
        for (const task of skip) {
          const reason = 'The file may be corrupt or in an unsupported format.'
          markInserted(task.id, reason)
          toast.error(`Couldn't read ${task.name}`, reason)
        }
        for (const { task, asset } of insert) {
          if (store.getState().project?.id !== projectId) break
          store.getState().upsertAsset(asset)
          const r = place(store, task, asset)
          // Subscribers start Auto Edit immediately. Publish failure or success
          // only once the corresponding timeline change is visible.
          markInserted(task.id, r.ok ? undefined : r.reason)
          if (!r.ok) toast.error(`Couldn't add ${task.name}`, r.reason)
        }
      } while (again)
    } finally {
      flushing = false
    }
  }
  const offUploads = uploadsStore.subscribe(flush)
  const offAssets = store.subscribe((s, prev) => {
    if (s.assets !== prev.assets || s.project?.id !== prev.project?.id) flush()
  })
  flush()
  return () => {
    offUploads()
    offAssets()
    watch()
  }
}

/** Runs while the editor for projectId is open. */
export const useAutoInsertUploads = (
  projectId: string,
  store: EditorStoreApi = editorStore,
): void => {
  useEffect(() => {
    // Clips that arrived before the app was closed, but never reached the reel.
    void resumeImport(projectId, (id) => api.asset(id))
    return watchTimelineUploads(projectId, store)
  }, [projectId, store])
}
