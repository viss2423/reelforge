/** An import cut short by closing the app: what arrived is placed, what did not is reported. */
import type { Asset } from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createStore } from 'zustand/vanilla'
import type { Uploader, UploadFileOptions } from '@/api/uploader.ts'
import type { EditorStoreApi } from '@/state/editorStore.ts'
import {
  hasOpenImport,
  lostClips,
  rememberedEdit,
  rememberEdit,
  resetImportsForTests,
  resumeImport,
  settleLostClips,
  watchImports,
  watchSaved,
} from '@/state/imports.ts'
import {
  enqueueUploads,
  markInserted,
  resetUploadsForTests,
  uploadsStore,
} from '@/state/uploads.ts'
import { makeAsset } from '../fixtures.ts'

const files = (n: number) =>
  Array.from({ length: n }, (_, i) => new File(['x'], `${i}.jpg`, { type: 'image/jpeg' }))
const asset = async (id: string): Promise<Asset> => makeAsset({ id })
const tick = () => new Promise((r) => setTimeout(r, 0))
const tasks = () => uploadsStore.getState().tasks

/** Finishes the first `n` uploads as assets a0, a1 …; the rest never end. */
const uploads = (n: number) => {
  let k = 0
  return {
    upload: (_: File, o: UploadFileOptions) => {
      const i = k++
      return i < n
        ? asset(`a${i}`)
        : new Promise<Asset>((_ok, no) =>
            o.signal?.addEventListener('abort', () => no(o.signal?.reason)),
          )
    },
  } as unknown as Uploader
}

/** The reel on the host: what the resume finds already placed. */
const reel =
  (...ids: string[]) =>
  () =>
    new Set(ids)
const editor = createStore(() => ({ project: { id: 'p1' }, sync: { status: 'saved' } }))
const save = () => {
  editor.setState({ sync: { status: 'saving' } })
  editor.setState({ sync: { status: 'saved' } })
}

let stop = () => undefined as void
const openApp = (n = 0) => {
  stop()
  resetUploadsForTests(uploads(n))
  resetImportsForTests()
  const offs = [watchImports(), watchSaved(editor as unknown as EditorStoreApi)]
  stop = () => offs.forEach((off) => off())
}

beforeEach(() => {
  localStorage.clear()
  openApp()
})
afterEach(() => {
  stop()
  resetUploadsForTests()
})

describe('interrupted imports', () => {
  it('places the clips that arrived and reports the others, edit included', async () => {
    openApp(3)
    rememberEdit('p1', { target: 15 })
    enqueueUploads(files(5), { projectId: 'p1', addToTimeline: true })
    await tick()
    markInserted(tasks()[0]!.id)
    save()

    openApp()
    expect(hasOpenImport('p1')).toBe(true)
    await resumeImport('p1', reel('a0'), asset)
    expect(tasks().map((t) => [t.asset?.id, t.status, t.addToTimeline])).toEqual([
      ['a1', 'done', true],
      ['a2', 'done', true],
    ])
    expect(lostClips('p1')).toBe(2)
    expect(rememberedEdit('p1')).toEqual({ target: 15 })

    // Closed once more before anything was decided: still two missing, nothing twice.
    for (const t of tasks()) markInserted(t.id)
    save()
    openApp()
    await resumeImport('p1', reel('a0', 'a1', 'a2'), asset)
    expect(tasks()).toEqual([])
    expect(lostClips('p1')).toBe(2)

    settleLostClips('p1')
    rememberEdit('p1', undefined)
    expect(hasOpenImport('p1')).toBe(false)
  })

  it('places a clip again when the app was closed before the reel was saved', async () => {
    openApp(2)
    enqueueUploads(files(2), { projectId: 'p1', addToTimeline: true })
    await tick()
    for (const t of tasks()) markInserted(t.id)

    openApp()
    // The first one did reach the host; only its answer was missed.
    await resumeImport('p1', reel('a0'), asset)
    expect(tasks().map((t) => t.asset?.id)).toEqual(['a1'])
    expect(lostClips('p1')).toBe(0)
  })

  it('leaves nothing behind after an import that finished', async () => {
    openApp(2)
    enqueueUploads(files(2), { projectId: 'p1', addToTimeline: true })
    await tick()
    for (const t of tasks()) markInserted(t.id)
    expect(hasOpenImport('p1')).toBe(true)
    save()
    expect(hasOpenImport('p1')).toBe(false)
  })

  it('never touches an import that is still running', async () => {
    openApp(1)
    enqueueUploads(files(3), { projectId: 'p1', addToTimeline: true })
    await tick()
    await resumeImport('p1', reel(), asset)
    expect(tasks()).toHaveLength(3)
    expect(lostClips('p1')).toBe(0)
  })
})
