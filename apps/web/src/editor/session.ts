/**
 * Editor session: loads a project into the editor store and keeps it saved and in sync
 * with other devices for as long as the editor is open.
 */
import type { Asset, Project } from '@reelforge/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, ApiError, deviceId, events } from '@/api/index.ts'
import { cacheRestored } from '@/api/persist.ts'
import {
  closeProject,
  dropCopy,
  isCopy,
  latestProject,
  openProject,
  writeCopy,
} from '@/api/projectCopy.ts'
import type { ProjectSummary } from '@/api/schemas.ts'
import { qk, useAssets } from '@/api/queries.ts'
import { toast } from '@/components/Toast.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { resumeImport, watchSaved } from '@/state/imports.ts'
import { reelOf } from '@/state/reels.ts'
import {
  createProjectSync,
  idbDraftStore,
  type ProjectSync,
  type SyncNotice,
} from '@/state/sync.ts'
import { afterUpload, onAssetUploaded } from '@/state/uploads.ts'

let current: ProjectSync | null = null

const placedAssets = (project: Project | null): Set<string> =>
  new Set(
    project?.tracks.flatMap((t) =>
      t.clips.flatMap((c) => ('assetId' in c && c.assetId ? [c.assetId] : [])),
    ),
  )

/**
 * Makes sure the host has every local edit (e.g. before exporting or running an AI job on
 * the project). Resolves immediately when nothing is pending or no editor is open.
 */
export const flushProject = (): Promise<void> => current?.flush() ?? Promise.resolve()

/** Asks the host for the newest version of the open project. */
export const refreshProject = (): Promise<void> =>
  current?.refresh().catch(() => undefined) ?? Promise.resolve()

/** True while local edits have not reached the host yet. */
export const hasPendingChanges = (): boolean => current?.pending ?? false

const NOTICES: Record<SyncNotice, string | null> = {
  'remote-applied': null,
  merged: 'Merged changes from another device',
  'local-discarded': 'Another device changed this project — your last edits were replaced',
  'draft-restored': 'Recovered unsaved edits',
}

export type SessionState =
  { status: 'loading' } | { status: 'error'; error: Error } | { status: 'ready'; projectId: string }

const COPY_DELAY_MS = 1_000

/** Keeps what the host has saved for the next time this project is opened (projectCopy.ts). */
const keepCopies = (sync: ProjectSync) => {
  const { sessionToken } = editorStore.getState()
  let timer: ReturnType<typeof setTimeout> | undefined
  const now = () => {
    const s = editorStore.getState()
    if (s.sessionToken === sessionToken && s.project && !sync.pending && !s.transaction)
      void writeCopy(s.project)
  }
  const off = editorStore.subscribe((s, prev) => {
    if (s.sync.revision === prev.sync.revision || s.sessionToken !== sessionToken) return
    clearTimeout(timer)
    timer = setTimeout(now, COPY_DELAY_MS)
  })
  const stop = () => {
    off()
    clearTimeout(timer)
  }
  return { now, stop }
}

/**
 * Opens `projectId` in the editor store: from this device's copy when that is as new as the
 * project list says (then compared with the host's), else fetched once. After that the store
 * is the source of truth and the sync engine (autosave + live sync) keeps the host in step.
 */
export const useProjectSession = (projectId: string): SessionState => {
  const qc = useQueryClient()
  const query = useQuery({
    queryKey: qk.project(projectId),
    queryFn: async ({ signal }) => {
      await cacheRestored()
      const listed = qc
        .getQueryData<ProjectSummary[]>(qk.projects)
        ?.find((p) => p.id === projectId)?.revision
      // Unsent edits belong on the revision they were made on: an older copy does not do.
      const draft = await idbDraftStore.get(projectId).catch(() => undefined)
      const least = listed && Math.max(listed, draft?.baseRevision ?? 0)
      return openProject(projectId, least, signal)
    },
    // The editor owns the project once loaded; background refetches would fight local edits.
    // Dropped when the editor closes so reopening always starts from the host's latest.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const assets = useAssets()
  const [gone, setGone] = useState<{ id: string; error: Error } | null>(null)
  const [readyId, setReadyId] = useState<string | null>(null)
  const loaded: Project | undefined = query.data

  useEffect(() => {
    if (!loaded) return
    editorStore.getState().load(loaded, qc.getQueryData<Asset[]>(qk.assets) ?? [])
    const { sessionToken } = editorStore.getState()
    const sync = createProjectSync({
      store: editorStore,
      api: {
        saveProject: (...args) => api.saveProject(...args),
        project: (id) => latestProject(id),
      },
      deviceId: deviceId(),
      onNotice: (n) => {
        const msg = NOTICES[n]
        if (msg) toast(msg)
      },
    })
    current = sync
    const recovered = sync.recoverDraft().catch(() => false)
    const copies = keepCopies(sync)
    // False while this is a copy the host has not confirmed.
    let compared = Promise.resolve(true)
    if (isCopy(loaded))
      compared = sync.refresh().then(
        () => true,
        (err: unknown) => {
          // Deleted on another device. (Out of reach: the next reconnect compares them.)
          if (!(err instanceof ApiError) || err.status !== 404) return false
          void dropCopy(loaded.id)
          setGone({ id: loaded.id, error: err })
          return false
        },
      )
    else {
      void writeCopy(loaded)
      // Opened as it was created here: with photos it knows, the host may have finished the reel
      // before this listened to it.
      if (reelOf(projectId)) void sync.refresh().catch(() => undefined)
    }
    // With the unsaved edits back, clips of an import that was cut short go in as well. A copy
    // may lack clips the host has already placed: they are only looked for once it is compared.
    const resume = () => {
      if (editorStore.getState().sessionToken !== sessionToken) return
      return resumeImport(
        projectId,
        () => placedAssets(editorStore.getState().project),
        (id) => api.asset(id),
      )
    }
    void Promise.all([recovered, compared]).then(([, ok]) => (ok ? resume() : undefined))
    const offSavedClips = watchSaved(editorStore)
    const offAssets = events.on('asset', (e) => editorStore.getState().upsertAsset(e.asset))
    const offUploaded = onAssetUploaded((asset) => {
      const s = editorStore.getState()
      s.upsertAsset(afterUpload(s.assets[asset.id], asset))
    })
    const offProject = events.on('project', (e) => {
      if (e.projectId === projectId) void sync.onRemoteRevision(e.revision, e.origin)
    })
    // Missed events while disconnected: ask for the latest revision on reconnect.
    const offReconnect = events.onReconnect(() => {
      sync.retry()
      void sync.refresh().then(resume, () => undefined)
    })
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (sync.pending) e.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    // "Ready" means the sync engine above is attached, which only this effect knows.
    // oxlint-disable-next-line react/set-state-in-effect
    setReadyId(loaded.id)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      offProject()
      offAssets()
      offUploaded()
      copies.stop()
      offReconnect()
      if (current === sync) current = null
      setReadyId(null)
      // Push the last edits before closing; the project stays in the store until then (the
      // sync engine ignores it once another project is loaded). Anything still unsent is
      // persisted as a draft by dispose() and recovered next time.
      const finish = () => {
        copies.now()
        offSavedClips()
        sync.dispose()
        if (editorStore.getState().sessionToken === sessionToken) editorStore.getState().unload()
      }
      if (sync.pending)
        closeProject(
          loaded.id,
          sync
            .flush()
            .catch(() => undefined)
            .finally(finish),
        )
      else finish()
    }
  }, [loaded, projectId, qc])

  // Asset metadata (proxy ready, probe results…) changes independently of the project.
  useEffect(() => {
    if (assets.data && editorStore.getState().project) editorStore.getState().setAssets(assets.data)
  }, [assets.data, readyId])

  if (gone?.id === projectId) return { status: 'error', error: gone.error }
  if (query.isError) return { status: 'error', error: query.error }
  if (readyId === projectId) return { status: 'ready', projectId }
  return { status: 'loading' }
}
