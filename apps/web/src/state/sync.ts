/**
 * Autosave + multi-device live sync for the open project.
 *
 * Model: `base` is the last project snapshot the server acknowledged (with its revision);
 * `unsaved` are the Immer patches of local edits made since. Saving PUTs the whole project
 * with `expectedRevision = base.revision`.
 *
 * - Debounced (500 ms) after each committed change; never mid-gesture (open transaction).
 * - 409 (someone else saved first) → rebase: re-apply our unsaved patches onto the server's
 *   project; if they no longer apply or the result is invalid, adopt the server version.
 * - WS `project` event from another device → fetch and rebase the same way.
 * - Offline / server down → keep patches, persist them to IndexedDB (survives reloads),
 *   retry with backoff and immediately when the browser comes back online.
 * - A save can reach the server and its answer get lost (network switch, app closed). Those
 *   patches are recognised in the server's project and not applied a second time.
 */
import { Project } from '@reelforge/core'
import { applyPatches, freeze, produce, type Patch } from 'immer'
import { ApiError, RevisionConflict, type ApiClient } from '@/api/client.ts'
import { backoffDelay } from '@/lib/backoff.ts'
import { idbDelete, idbGet, idbSet } from '@/lib/idb.ts'
import { YOUR_VERSION, type EditorStoreApi, type SyncInfo } from './editorStore.ts'

/** A save whose answer never came: the host may or may not have it. */
export interface UnansweredSave {
  project: Project
  /** How many of the patches since `base` it carried. */
  patches: number
}

export interface DraftRecord {
  baseRevision: number
  patches: Patch[]
  savedAt: number
  /** The project they were made on. */
  base?: Project
  /** Saves of (the first of) these patches that got no answer. */
  unanswered?: UnansweredSave[]
}

export interface DraftStore {
  get(projectId: string): Promise<DraftRecord | undefined>
  set(projectId: string, rec: DraftRecord): Promise<void>
  delete(projectId: string): Promise<void>
}

export const idbDraftStore: DraftStore = {
  get: (id) => idbGet<DraftRecord>('drafts', id).catch(() => undefined),
  set: (id, rec) => idbSet('drafts', id, rec).catch(() => undefined),
  delete: (id) => idbDelete('drafts', id).catch(() => undefined),
}

/** What happened when remote changes met local ones (for user-facing notices). */
export type SyncNotice =
  | 'remote-applied' // another device's changes were loaded (no local edits pending)
  | 'merged' // local unsaved edits were re-applied on top of another device's changes
  | 'local-discarded' // local unsaved edits conflicted and were dropped
  | 'draft-restored' // offline edits from a previous session were recovered

export interface ProjectSyncOptions {
  store: EditorStoreApi
  api: Pick<ApiClient, 'saveProject' | 'project'>
  deviceId: string
  debounceMs?: number
  retryBaseMs?: number
  retryMaxMs?: number
  drafts?: DraftStore
  isOnline?: () => boolean
  onNotice?: (notice: SyncNotice) => void
  /** Validates a rebased project before adopting it. Default: core zod schema. */
  validate?: (p: Project) => boolean
  win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | undefined
  doc?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'> | undefined
}

export interface ProjectSync {
  /** Saves now and resolves once the server has every local change; rejects if it can't. */
  flush(): Promise<void>
  /** Handles a WebSocket `project` event. */
  onRemoteRevision(revision: number, origin: string): Promise<void>
  /** Compares with the host now; rejects when the project can't be fetched. */
  refresh(): Promise<void>
  /** Sends unsaved edits now instead of after the current backoff. */
  retry(): void
  /** Re-applies edits persisted by a previous offline session. Resolves true if any. */
  recoverDraft(): Promise<boolean>
  /** True while there are local changes the server doesn't have yet. */
  readonly pending: boolean
  dispose(): void
}

/** The project as text, without what the server changes on every save. */
const content = (p: Project): string => {
  const parsed = Project.safeParse(p)
  return JSON.stringify({ ...(parsed.success ? parsed.data : p), revision: 0, updatedAt: '' })
}

/** The same content; the host may give the fields in another order. */
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>]
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => same(x[k], y[k]))
}
const idOf = (v: unknown): unknown => (v as { id?: unknown } | undefined)?.id

/**
 * Whether patches made on `from` mean the same on `server`. They name a clip by its place, and
 * another device or the host's edit may have put others there. So a list that was reordered or
 * shortened here has to be as it was, and a change inside a clip has to find that clip. (Putting
 * one more at the end is always possible.)
 */
export const fits = (from: Project, server: Project, patches: readonly Patch[]): boolean => {
  /** Put at the end of a list by these patches: they are where they were put. */
  const grown = new Map<string, number>()
  return patches.every(({ op, path }) => {
    let a: unknown = from
    let b: unknown = server
    for (const [i, key] of path.entries()) {
      if (Array.isArray(a) && Array.isArray(b)) {
        const list = path.slice(0, i).join('/')
        const size = grown.get(list) ?? a.length
        if (typeof key === 'number' && key >= a.length && key < size) return true
        const last = i === path.length - 1
        const named = a.concat(b).every((x) => idOf(x) !== undefined)
        if (last && op === 'add' && key === size && named) {
          grown.set(list, size + 1)
          return true
        }
        if (last || !named) return same(a, b)
        if (idOf(a[key as number]) !== idOf(b[key as number])) return false
      }
      a = (a as Record<string | number, unknown> | undefined)?.[key]
      b = (b as Record<string | number, unknown> | undefined)?.[key]
      // A whole list is put there.
      if (i === path.length - 1 && Array.isArray(a)) return same(a, b)
    }
    return true
  })
}

const clipIds = (p: Project): Set<string> =>
  new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.id)))

/** Whether a save without an answer did get to the host: the clips it added and removed say so. */
const arrived = (from: Project | undefined, sent: Project, server: Project): boolean => {
  if (!from) return true
  const [was, is, there] = [from, sent, server].map(clipIds)
  const added = [...is!].filter((id) => !was!.has(id))
  return (
    added.length > 0 &&
    added.every((id) => there!.has(id)) &&
    [...was!].every((id) => is!.has(id) || !there!.has(id))
  )
}

const hasTwins = (p: Project): boolean => {
  const ids = p.tracks.flatMap((t) => t.clips.map((c) => c.id))
  return new Set(ids).size < ids.length
}

const defaultValidate = (p: Project): boolean => Project.safeParse(p).success

/** Starts syncing the project currently loaded in `store`. */
export const createProjectSync = (opts: ProjectSyncOptions): ProjectSync => {
  const {
    store,
    api,
    deviceId,
    debounceMs = 500,
    retryBaseMs = 1000,
    retryMaxMs = 30_000,
    drafts = idbDraftStore,
    isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine),
    onNotice,
    validate = defaultValidate,
    win = typeof window === 'undefined' ? undefined : window,
    doc = typeof document === 'undefined' ? undefined : document,
  } = opts

  const initial = store.getState().project
  if (!initial) throw new Error('createProjectSync: no project loaded')
  const projectId = initial.id
  const { sessionToken } = store.getState()

  let base: Project = initial
  let unsaved: Patch[] = []
  /** The patches in the save that is under way. */
  let sending: Patch[] = []
  let sent: Project | undefined
  let unanswered: UnansweredSave[] = []
  let inflight: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retryAttempt = 0
  let queuedRemote = 0
  let disposed = false

  // Closing a route flushes asynchronously. The shared store may already belong
  // to a new session by the time a request finishes, even for the same project.
  const isCurrent = () => !disposed && store.getState().sessionToken === sessionToken

  const setSync = (patch: Partial<SyncInfo>) => store.getState().setSync(patch)

  const schedule = (delay = debounceMs) => {
    if (!isCurrent()) return
    clearTimeout(timer)
    timer = setTimeout(() => void save(), delay)
  }

  const persistDraft = () => {
    const patches = [...sending, ...unsaved]
    if (patches.length === 0) return
    const open = sent
      ? [...unanswered, { project: sent, patches: sending.length }]
      : [...unanswered]
    // The next save holds exactly this. The app may be closed between that save leaving and a
    // new draft being written, so what it would hold is noted beforehand.
    const now = store.getState().project
    if (now && now !== sent && now.id === projectId && isCurrent())
      open.push({ project: now, patches: patches.length })
    void drafts.set(projectId, {
      baseRevision: base.revision,
      base,
      patches,
      savedAt: Date.now(),
      unanswered: open,
    })
  }

  /** Our patches the server's project does not hold yet, and what they were made on. */
  const notYetIn = (server: Project, from: Project | undefined): [Patch[], Project | undefined] => {
    if (unanswered.length === 0) return [unsaved, from]
    const now = content(server)
    const landed = unanswered.findLast((u) => content(u.project) === now)
    if (landed) return [unsaved.slice(landed.patches), landed.project]
    // Saved, then edited on another device: applying ours again would add our clips twice.
    const twice = (patches: Patch[]): boolean => {
      try {
        return hasTwins(applyPatches(server, patches))
      } catch {
        return false // They no longer apply: the caller finds out and says so.
      }
    }
    if (hasTwins(server) || !twice(unsaved)) return [unsaved, from]
    for (const u of unanswered) {
      const rest = unsaved.slice(u.patches)
      if (arrived(from, u.project, server) && !twice(rest)) return [rest, u.project]
    }
    return [unsaved, from]
  }

  /** Replace local state with `server` + our unsaved patches (if they still apply). */
  const rebaseOnto = (server: Project, draft?: DraftRecord): SyncNotice => {
    const mine = draft ? draft.unanswered?.at(-1)?.project : store.getState().project
    const [left, from] = notYetIn(server, draft ? draft.base : base)
    // (The same was done there.)
    const local = left.length && mine && content(mine) === content(server) ? [] : left
    unanswered = []
    let next = server
    let discarded = false
    if (local.length) {
      try {
        const candidate = applyPatches(server, local)
        // (Drafts of earlier versions do not say what they were made on.)
        const ok = from
          ? fits(from, server, local)
          : draft?.baseRevision === server.revision || local.every((p) => p.path.length === 1)
        if (ok && validate(candidate)) next = candidate
        else discarded = true
      } catch {
        discarded = true
      }
    }
    base = freeze(server, true)
    unsaved = discarded ? [] : local
    store.getState().replaceProject(next)
    // What was done here is not lost for that: one Undo away.
    if (discarded && mine) store.getState().adopt(YOUR_VERSION, mine)
    setSync({
      revision: server.revision,
      status: unsaved.length ? 'pending' : 'saved',
      error: null,
    })
    if (unsaved.length === 0) void drafts.delete(projectId)
    else schedule(0)
    return discarded ? 'local-discarded' : local.length ? 'merged' : 'remote-applied'
  }

  const save = (): Promise<void> => {
    if (!isCurrent()) return Promise.resolve()
    if (inflight) return inflight
    // Mid-gesture: the transaction commit reschedules us.
    if (store.getState().transaction !== null) return Promise.resolve()
    const project = store.getState().project
    // Another project may have been opened while this session was closing.
    if (!project || project.id !== projectId || unsaved.length === 0) return Promise.resolve()
    clearTimeout(timer)
    clearTimeout(retryTimer)
    sending = unsaved
    sent = project
    unsaved = []
    persistDraft()
    setSync({ status: 'saving' })
    inflight = (async () => {
      try {
        const revision = await api.saveProject(project, base.revision, deviceId)
        base = produce(project, (d) => {
          d.revision = revision
        })
        sending = []
        sent = undefined
        unanswered = []
        if (!isCurrent()) {
          if (!unsaved.length && store.getState().project?.id !== projectId)
            void drafts.delete(projectId)
          return
        }
        retryAttempt = 0
        store.getState().setRevision(revision)
        if (unsaved.length) {
          setSync({ status: 'pending', error: null })
          schedule()
        } else {
          setSync({ status: 'saved', lastSavedAt: Date.now(), error: null })
          void drafts.delete(projectId)
        }
      } catch (err) {
        // A refusal means it was not saved; silence means nobody knows.
        const refused =
          err instanceof RevisionConflict ||
          (err instanceof ApiError && err.status >= 400 && err.status < 500)
        if (!refused) unanswered = [...unanswered.slice(-4), { project, patches: sending.length }]
        unsaved = [...sending, ...unsaved]
        sending = []
        sent = undefined
        if (!isCurrent()) {
          persistDraft()
          return
        }
        if (err instanceof RevisionConflict) {
          // Gesture patches only join the queue on commit. Rebasing now would
          // replace the live drag and silently undo the user's pointer moves.
          if (store.getState().transaction !== null) {
            queuedRemote = Math.max(queuedRemote, err.project.revision)
            setSync({ status: 'pending' })
          } else onNotice?.(rebaseOnto(err.project))
        } else {
          persistDraft()
          const message = err instanceof Error ? err.message : String(err)
          const transient = !(err instanceof ApiError) || err.retryable
          setSync({ status: transient && !isOnline() ? 'offline' : 'error', error: message })
          if (transient) {
            clearTimeout(retryTimer)
            retryTimer = setTimeout(
              () => void save(),
              backoffDelay(retryAttempt++, { base: retryBaseMs, max: retryMaxMs }),
            )
          }
        }
      } finally {
        inflight = null
      }
      if (queuedRemote > base.revision) {
        const rev = queuedRemote
        queuedRemote = 0
        await onRemoteRevision(rev, '')
      }
    })()
    return inflight
  }

  const onRemoteRevision = async (revision: number, origin: string): Promise<void> => {
    if (!isCurrent() || origin === deviceId || revision <= base.revision) return
    if (inflight || store.getState().transaction !== null) {
      queuedRemote = Math.max(queuedRemote, revision)
      return
    }
    // When it fails, the next save will hit a 409 and rebase then.
    await refresh().catch(() => undefined)
  }

  const refresh = async (): Promise<void> => {
    const server = await api.project(projectId)
    if (!isCurrent() || server.revision <= base.revision) return
    if (store.getState().project?.id !== projectId) return
    if (inflight || store.getState().transaction !== null) {
      queuedRemote = Math.max(queuedRemote, server.revision)
      return
    }
    onNotice?.(rebaseOnto(server))
  }

  const unsubChanges = store.getState().subscribeChanges((change) => {
    if (!isCurrent() || store.getState().project?.id !== projectId) return
    // Revision bumps are bookkeeping, never user edits.
    for (const p of change.patches) if (p.path[0] !== 'revision') unsaved.push(p)
    if (unsaved.length === 0) return
    // On the device at once, until the host has it: the app can be gone without a warning,
    // and WebKit does not finish a write begun while the page goes away.
    persistDraft()
    setSync({ status: 'pending' })
    schedule()
  })

  const unsubStore = store.subscribe((s, prev) => {
    if (!isCurrent()) return
    if (prev.transaction !== null && s.transaction === null) {
      if (unsaved.length) schedule()
      if (queuedRemote > base.revision) {
        const rev = queuedRemote
        queuedRemote = 0
        void onRemoteRevision(rev, '')
      }
    }
  })

  const retry = () => {
    if (unsaved.length && !inflight) {
      retryAttempt = 0
      schedule(0)
    }
  }
  const onHide = () => {
    // Also a save under way: an iPhone may close the app before it gets through.
    if (doc?.visibilityState === 'hidden' && unsaved.length + sending.length > 0) {
      persistDraft()
      void save()
    } else if (doc?.visibilityState === 'visible') retry()
  }
  win?.addEventListener('online', retry)
  doc?.addEventListener('visibilitychange', onHide)

  return {
    get pending() {
      return unsaved.length > 0 || inflight !== null
    },

    async flush() {
      // Bounded: each pass either saves, rebases (then saves again) or fails.
      clearTimeout(timer)
      for (let i = 0; i < 5 && (unsaved.length > 0 || inflight); i++) {
        if (!isCurrent() || store.getState().transaction !== null) break
        await (inflight ?? save())
        if (!isCurrent()) break
        const { status, error } = store.getState().sync
        if (status === 'error' || status === 'offline') {
          throw new Error(error ?? 'Could not save the project')
        }
      }
      if (unsaved.length > 0 || inflight) throw new Error('Could not save the project')
    },

    onRemoteRevision,
    refresh,
    retry,

    async recoverDraft() {
      const draft = await drafts.get(projectId)
      if (!draft || draft.patches.length === 0 || !isCurrent()) return false
      unsaved = [...draft.patches, ...unsaved]
      const open = draft.unanswered ?? []
      const same = draft.baseRevision === base.revision
      if (!same) unanswered = open
      const notice = rebaseOnto(base, draft)
      // That save may still be on its way and land after this: then ours are not applied again.
      if (same && notice === 'merged') unanswered = open
      if (notice === 'local-discarded') {
        onNotice?.(notice)
        return false
      }
      // The save had reached the host after all.
      if (notice === 'remote-applied') return false
      onNotice?.('draft-restored')
      return true
    },

    dispose() {
      if (unsaved.length) persistDraft()
      disposed = true
      clearTimeout(timer)
      clearTimeout(retryTimer)
      unsubChanges()
      unsubStore()
      win?.removeEventListener('online', retry)
      doc?.removeEventListener('visibilitychange', onHide)
    },
  }
}
