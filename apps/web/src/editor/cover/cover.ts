/**
 * Reel cover: rendering the chosen frame + title on the host (job `cover`, the export
 * pipeline) and remembering the latest render per project so the share screen and the
 * cover panel show the same image. Saving the cover itself is an ordinary undoable edit.
 */
import { setCover, type Project, type ProjectCover } from '@reelforge/core'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { api, events } from '@/api/index.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { edit } from '../panels/model/commands.ts'
import { runJob, type JobDeps } from '../panels/ai/jobs.ts'
import { flushProject } from '../session.ts'

export interface CoverRender {
  projectId: string
  status: 'rendering' | 'ready' | 'failed'
  /** Cache buster of the latest finished render. */
  version?: number
  /** The cover the render shows (to know when it is stale). */
  cover?: ProjectCover
  error?: string
}

export const coverRenders = createStore<{ current: CoverRender | null }>()(() => ({
  current: null,
}))

export const useCoverRender = (projectId: string | undefined): CoverRender | null =>
  useStore(coverRenders, (s) => (s.current?.projectId === projectId ? s.current : null))

const defaultDeps: JobDeps = { api, events }

/** Renders the stored project's cover on the host. Resolves with the cache buster. */
export const renderCover = async (
  projectId: string,
  cover: ProjectCover | undefined,
  deps: JobDeps = defaultDeps,
  flush: () => Promise<void> = flushProject,
): Promise<number> => {
  coverRenders.setState({
    current: { projectId, status: 'rendering', ...(cover ? { cover } : {}) },
  })
  try {
    // The host renders what it has stored.
    await flush()
    const job = await runJob(deps, { kind: 'cover', projectId, payload: { projectId } })
    const r = job.result as { version?: unknown } | undefined
    const version = typeof r?.version === 'number' ? r.version : Date.now()
    coverRenders.setState({
      current: { projectId, status: 'ready', version, ...(cover ? { cover } : {}) },
    })
    return version
  } catch (err) {
    coverRenders.setState({
      current: {
        projectId,
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
      },
    })
    throw err
  }
}

/** Same cover (frame, title and look)? */
export const sameCover = (a: ProjectCover | undefined, b: ProjectCover | undefined): boolean =>
  a?.t === b?.t &&
  (a?.title ?? '') === (b?.title ?? '') &&
  a?.style === b?.style &&
  a?.position === b?.position

/** Saves the cover as one undo step. Returns false when nothing changed. */
export const saveCover = (cover: ProjectCover, store: EditorStoreApi = editorStore): boolean => {
  const before = store.getState().project?.cover
  if (sameCover(before, cover)) return false
  edit('Set cover', (d: Project) => setCover(d, cover), { store })
  return true
}
