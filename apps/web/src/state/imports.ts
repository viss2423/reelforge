/**
 * What an import into a project still owes, kept on the device: a phone closes the app while
 * clips are being sent (another app, a call, low memory), and the files and the Auto edit
 * waiting for them live only in memory. Opening the project again places the clips that did
 * arrive, says how many did not, and holds the Auto edit until they are added or let go.
 */
import type { Asset } from '@reelforge/core'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { EditorStoreApi } from './editorStore.ts'
import { enqueueUploads, uploadsStore, type UploadTask } from './uploads.ts'

const KEY = 'rf.imports'
const KEEP_MS = 14 * 86_400_000
const MAX_PROJECTS = 20

interface OwedFile {
  /** Set once the host has the file. */
  assetId?: string
  soundtrack?: UploadTask['soundtrack']
}

interface ImportRecord {
  at: number
  files: OwedFile[]
  /** The Auto edit to run when every clip is in (see editor/panels/ai/autoedit/session.ts). */
  edit?: unknown
}

type Records = Record<string, ImportRecord>

const read = (): Records => {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Records
    return all && typeof all === 'object' ? all : {}
  } catch {
    return {}
  }
}

const change = (projectId: string, recipe: (r: ImportRecord) => void): void => {
  const all = read()
  const now = Date.now()
  const rec = all[projectId] ?? { at: now, files: [] }
  recipe(rec)
  delete all[projectId]
  const kept = Object.entries(all)
    .filter(([, r]) => now - r.at < KEEP_MS)
    .slice(1 - MAX_PROJECTS)
  if (rec.files.length || rec.edit) kept.push([projectId, { ...rec, at: now }])
  try {
    if (kept.length) localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)))
    else localStorage.removeItem(KEY)
  } catch {
    // Storage is off or full: the import just can't be picked up after a restart.
  }
}

/** Clips that never arrived because the app was closed, by project (this visit). */
const lostStore = createStore<Record<string, number>>()(() => ({}))

export const lostClips = (projectId: string): number => lostStore.getState()[projectId] ?? 0
export const useLostClips = (projectId: string | null | undefined): number =>
  useStore(lostStore, (s) => (projectId ? (s[projectId] ?? 0) : 0))
/** The missing clips were picked again, or the reel goes on without them. */
export const settleLostClips = (projectId: string): void => {
  lostStore.setState({ [projectId]: 0 })
  note(projectId)
}
export const onLostClips = (cb: () => void): (() => void) => lostStore.subscribe(cb)

/** True when a project was left before all of its clips had arrived. */
export const hasOpenImport = (projectId: string): boolean => projectId in read()

export const rememberEdit = (projectId: string, edit: unknown): void =>
  change(projectId, (r) => {
    if (edit === undefined) delete r.edit
    else r.edit = edit
  })
export const rememberedEdit = (projectId: string): unknown => read()[projectId]?.edit

/** Placed clips whose place in the reel the host has saved. */
const saved = new Set<string>()

const isOpen = (t: UploadTask): boolean =>
  t.addToTimeline &&
  !!t.projectId &&
  t.status !== 'cancelled' &&
  !(t.inserted && (saved.has(t.id) || t.placementError !== undefined))

const owed = (tasks: readonly UploadTask[], projectId: string): OwedFile[] => [
  ...Array.from({ length: lostClips(projectId) }, () => ({})),
  ...tasks
    .filter((t) => t.projectId === projectId && isOpen(t))
    .map((t) => ({
      ...(t.asset ? { assetId: t.asset.id } : {}),
      ...(t.soundtrack ? { soundtrack: t.soundtrack } : {}),
    })),
]

/** Projects whose uploads this page has seen: only their records are its to rewrite. */
const written = new Map<string, string>()

const note = (projectId: string): void => {
  const files = owed(uploadsStore.getState().tasks, projectId)
  const text = JSON.stringify(files)
  if (written.get(projectId) === text) return
  written.set(projectId, text)
  change(projectId, (r) => {
    r.files = files
  })
}

/**
 * Keeps the record in step with the upload queue (progress alone writes nothing). A clip is
 * owed until the reel holding it is saved: the app can be closed right after placing it.
 */
export const watchImports = (): (() => void) =>
  uploadsStore.subscribe((s) => {
    const ids = new Set(written.keys())
    for (const t of s.tasks) if (isOpen(t)) ids.add(t.projectId!)
    for (const id of ids) note(id)
  })

/** The other half, for the open editor (whose code is not part of the first screen). */
export const watchSaved = (editor: EditorStoreApi): (() => void) =>
  editor.subscribe((s, prev) => {
    const id = s.project?.id
    if (!id || s.sync.status !== 'saved' || prev.sync.status === 'saved') return
    for (const t of uploadsStore.getState().tasks)
      if (t.projectId === id && t.inserted) saved.add(t.id)
    if (written.has(id)) note(id)
  })

/** True until `resumeImport` has looked at what an earlier visit left behind. */
export const waitingToResume = (projectId: string): boolean =>
  !written.has(projectId) && !!read()[projectId]?.files.length

/**
 * Picks an interrupted import up again: clips the host has go into the reel, the others are
 * reported by `useLostClips`. Does nothing for an import this page is still running. Call it
 * with the project open, `placed` being the assets already in it.
 */
export const resumeImport = async (
  projectId: string,
  placed: () => ReadonlySet<string>,
  asset: (id: string) => Promise<Asset>,
): Promise<void> => {
  if (!waitingToResume(projectId)) return
  const found = await Promise.all(
    read()[projectId]!.files.map(async (f) => ({
      ...f,
      asset: f.assetId ? await asset(f.assetId).catch(() => undefined) : undefined,
    })),
  )
  if (!waitingToResume(projectId)) return
  written.set(projectId, '')
  const there = placed()
  const open = found.filter((f) => !f.assetId || !there.has(f.assetId))
  lostStore.setState({ [projectId]: open.filter((f) => !f.asset).length })
  const clips = open.flatMap((f) => (f.asset && !f.soundtrack ? [f.asset] : []))
  const o = { projectId, addToTimeline: true }
  if (clips.length) enqueueUploads(clips, o)
  for (const f of open)
    if (f.asset && f.soundtrack) enqueueUploads([f.asset], { ...o, soundtrack: f.soundtrack })
  note(projectId)
}

/** Test hook. */
export const resetImportsForTests = (): void => {
  written.clear()
  saved.clear()
  lostStore.setState({}, true)
}
