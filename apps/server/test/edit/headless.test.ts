/** The app's Auto edit runs in the host's process: no page, no React, no browser storage. */
import { createProject, insertMediaClip, mainTrack, reelLength, type Asset } from '@reelforge/core'
import { beforeEach, expect, it } from 'vitest'
import {
  AUTO_EDIT_LABEL,
  autoEdit,
  createEditorStore,
  musicOver,
  RECENT_KEY,
  rememberIn,
  type Request,
} from '../../../web/src/headless.ts'

const photo = (i: number): Asset => ({
  id: `p${i}`,
  kind: 'image',
  name: `${i}.jpg`,
  size: 1,
  mime: 'image/jpeg',
  width: 1080,
  height: 1440,
  createdAt: '2026-01-01T00:00:00Z',
  hasAudio: false,
  hasVideo: true,
  proxy: 'not-needed',
  thumbnails: 'ready',
  waveform: 'not-needed',
})

let kept: Record<string, unknown>
beforeEach(() => {
  kept = {}
  rememberIn({
    get: (k) => kept[k] ?? [],
    set: (k, v) => {
      kept[k] = v
    },
  })
})

it('edits fifteen photos into five seconds with a song, all of them in', async () => {
  const beats = Array.from({ length: 60 }, (_, i) => i * 500_000)
  const song = {
    ...photo(99),
    id: 'song',
    kind: 'audio',
    mime: 'audio/mpeg',
    duration: 30_000_000,
    hasAudio: true,
    beats,
  }
  const asked: string[] = []
  const request = (async (_method: string, path: string) => {
    asked.push(path)
    return path.endsWith('/suggest')
      ? { tracks: [{ id: 't1', title: 'One' }] }
      : { asset: song, beats }
  }) as Request
  const project = createProject({ name: 'Reel' })
  const photos = Array.from({ length: 15 }, (_, i) => photo(i))
  for (const asset of photos) insertMediaClip(project, { trackId: mainTrack(project).id, asset })
  const store = createEditorStore()
  store.getState().load(project, photos)
  await autoEdit(
    {
      store,
      jobs: {
        api: {
          createJob: () => Promise.reject(new Error('none')),
          job: () => Promise.reject(new Error('none')),
          cancelJob: () => Promise.resolve(),
        },
        events: { on: () => () => undefined },
      },
      signal: new AbortController().signal,
      report: () => undefined,
    },
    { target: 5, vibe: 'natural', language: 'en', llm: false },
    { music: musicOver(request) },
  )
  const made = store.getState().project!
  expect(store.getState().history.undoLabel).toBe(AUTO_EDIT_LABEL)
  expect(reelLength(made)).toBe(5_000_000)
  const used = new Set(
    made.tracks.flatMap((t) => t.clips.flatMap((c) => ('assetId' in c ? [c.assetId] : []))),
  )
  for (const p of photos) expect(used).toContain(p.id)
  expect(used).toContain('song')
  expect(asked).toEqual(['/api/music/suggest', '/api/music/import'])
  expect(kept[RECENT_KEY]).toEqual(['t1'])
})
