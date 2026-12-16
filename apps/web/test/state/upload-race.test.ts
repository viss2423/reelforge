/** The host's news about a file can overtake the reply to its upload: nothing may wait for it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { whenPlaceable } from '@/editor/panels/upload.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { afterUpload } from '@/state/uploads.ts'
import { makeAsset, makeProject } from '../fixtures.ts'

const reply = makeAsset({
  id: 'song',
  kind: 'audio',
  duration: undefined,
  width: undefined,
  height: undefined,
  proxy: 'pending',
  thumbnails: 'pending',
  waveform: 'pending',
})
const read = { ...reply, duration: 16_000_000, proxy: 'not-needed' as const }

let store: EditorStoreApi
beforeEach(() => {
  vi.useFakeTimers()
  store = createEditorStore()
  store.getState().load(makeProject(), [])
})
afterEach(() => vi.useRealTimers())

describe('after an upload', () => {
  it('a late reply never undoes what the host said since', () => {
    expect(afterUpload(undefined, reply)).toBe(reply)
    expect(afterUpload(read, reply)).toBe(read)
    expect(afterUpload(reply, read)).toBe(read)
    const ready = { ...read, waveform: 'ready' as const }
    expect(afterUpload(ready, read)).toBe(ready)
  })

  it('asks the host itself when its message was lost', async () => {
    store.getState().upsertAsset(reply)
    const ask = vi.fn<(id: string) => Promise<typeof read>>(async () => read)
    const got = whenPlaceable('song', store, 60_000, ask)
    await vi.advanceTimersByTimeAsync(5_100)
    expect(await got).toBe(read)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(ask).toHaveBeenCalledOnce()
  })
})
