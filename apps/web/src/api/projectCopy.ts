/**
 * The projects opened last on this device, as the host saved them, so that tapping one opens it
 * at once instead of after a round trip or two. A copy is used only when it is at least as new
 * as the project list says; the editor then compares it with the host's and merges what changed
 * (state/sync.ts). It never holds edits the host does not have: those are drafts.
 */
import type { Project } from '@reelforge/core'
import { idbDelete, idbGet, idbSet } from '@/lib/idb.ts'
import { auth } from './auth.ts'
import { api } from './index.ts'

const MAX_COPIES = 8
const ORDER = 'projects'
const keyOf = (id: string) => `project:${id}`

interface Copy {
  /** A new app version may read a project differently: its predecessor's copies are not used. */
  build: string
  project: Project
}

/** One write at a time: the list of copies is read and written back. */
let writing: Promise<unknown> = Promise.resolve()

export const readCopy = async (id: string): Promise<Project | undefined> => {
  const copy = await idbGet<Copy>('cache', keyOf(id)).catch(() => undefined)
  return copy?.build === __APP_BUILD__ && copy.project.id === id ? copy.project : undefined
}

export const writeCopy = (project: Project): Promise<unknown> =>
  (writing = writing
    .then(async () => {
      // Unpaired meanwhile: nothing of the host stays behind.
      if (!auth.token) return
      const order = (await idbGet<string[]>('cache', ORDER)) ?? []
      const next = [project.id, ...order.filter((x) => x !== project.id)]
      await idbSet('cache', keyOf(project.id), { build: __APP_BUILD__, project } satisfies Copy)
      await Promise.all(next.slice(MAX_COPIES).map((x) => idbDelete('cache', keyOf(x))))
      await idbSet('cache', ORDER, next.slice(0, MAX_COPIES))
    })
    .catch(() => undefined))

export const dropCopy = (id: string): Promise<unknown> =>
  (writing = writing.then(() => idbDelete('cache', keyOf(id))).catch(() => undefined))

/* ------------------------------------------------------------------ opening */

/** A project just left whose last edits are on their way to the host. */
const closing = new Map<string, Promise<void>>()
const CLOSING_MS = 4_000

/**
 * Opened again at once, it must not be read as it was before those edits: opening waits for
 * them, for a moment. (Out of reach they are a draft, which the editor brings back.)
 */
export const closeProject = (id: string, saved: Promise<unknown>): void => {
  early.delete(id)
  const done = Promise.race([
    saved.catch(() => undefined),
    new Promise((r) => setTimeout(r, CLOSING_MS)),
  ]).then(() => {
    if (closing.get(id) === done) closing.delete(id)
  })
  closing.set(id, done)
}

const EARLY_MS = 10_000
const early = new Map<string, { at: number; project: Promise<Project> }>()

/** Asks for a project the moment it is tapped, while the editor's code is still loading. */
export const requestProject = (id: string): void => {
  const project = closing.get(id)?.then(() => api.project(id)) ?? api.project(id)
  project.catch(() => undefined)
  early.set(id, { at: Date.now(), project })
}

/** The host's version: the answer to `requestProject` when there is one, else a new request. */
export const latestProject = (id: string, signal?: AbortSignal): Promise<Project> => {
  const asked = early.get(id)
  early.delete(id)
  return asked && Date.now() - asked.at < EARLY_MS ? asked.project : api.project(id, signal)
}

const copies = new WeakSet<Project>()
/** Opened from this device: the host's version has yet to be compared with it. */
export const isCopy = (project: Project): boolean => copies.has(project)

/** `listed`: the project's revision according to the project list. */
export const openProject = async (
  id: string,
  listed: number | undefined,
  signal?: AbortSignal,
): Promise<Project> => {
  const left = closing.get(id)
  if (left) {
    // The list may not know of that save yet either: only the host does.
    await left
    return latestProject(id, signal)
  }
  const copy = listed === undefined ? undefined : await readCopy(id)
  if (!copy || copy.revision < listed!) return latestProject(id, signal)
  copies.add(copy)
  return copy
}
