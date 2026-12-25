/**
 * A reel made the way people make one: photos just picked, edited at once, and the phone put
 * away in the middle of it. The pictures are not read yet, the song is not there yet.
 */
import {
  createProject,
  insertMediaClip,
  mainTrack,
  mainTrackLayout,
  READ_VERSION,
  sec,
  type Asset,
  type PictureRead,
} from '@reelforge/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AutoEditDeps } from '@/editor/panels/ai/autoedit/flow.ts'
import { autoEditSessions, startAutoEdit } from '@/editor/panels/ai/autoedit/session.ts'
import type { JobApi } from '@/editor/panels/ai/jobs.ts'
import { createAiTasks, type AiTasks } from '@/editor/panels/ai/tasks.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { isEdited } from '@/editor/panels/ai/autoedit/flow.ts'
import { rememberedEdit, resetImportsForTests } from '@/state/imports.ts'
import { makeAsset } from '../../fixtures.ts'
import { packsFixture } from './helpers.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(m: string) => void>(), { error: vi.fn<(t: string) => void>() }),
}))

const read = (i: number): PictureRead => ({
  v: READ_VERSION,
  seen: true,
  palette: [{ hex: i % 2 ? '#406080' : '#608040', share: 1 }],
  warmth: 0,
  contrast: 0.5,
  brightness: 0.4 + (i % 7) * 0.03,
  colour: 0.4,
  light: 'day',
  shot: i % 3 ? 'medium' : 'wide',
  motion: i % 2 ? 0.8 : 0,
  moods: { adventurous: 0.8 },
  subjects: ['mountains'],
  occasions: { hike: 0.95 },
  stages: { hike: [0.9, 0.1, 0.7, 0.2, 0.98, 0.45, 0][i % 7]! },
  quality: 0.6,
})
const N = 21
const fresh = Array.from({ length: N }, (_, i) =>
  makeAsset({ id: `p${i}`, kind: 'image', hasAudio: false, thumbnails: 'pending' }),
)
const beats = Array.from({ length: 120 }, (_, i) => i * 500_000)
const song = (id: string, extra: Partial<Asset> = {}): Asset =>
  makeAsset({
    id,
    kind: 'audio',
    hasVideo: false,
    duration: sec(60),
    beats,
    music: {
      trackId: `t:${id}`,
      source: 'test',
      title: `Song ${id}`,
      artist: '',
      licence: { code: 'cc0', name: 'CC0 1.0', attributionRequired: false },
    },
    ...extra,
  })

const jobs = {
  api: {
    createJob: vi.fn<JobApi['createJob']>(async () => Promise.reject(new Error('no host'))),
    job: vi.fn<JobApi['job']>(),
    cancelJob: vi.fn<JobApi['cancelJob']>(async () => undefined),
  },
  events: { on: () => () => undefined },
  pollMs: 60_000,
}

let store: EditorStoreApi
let tasks: AiTasks
const project = () => store.getState().project!
const open = (more: Asset[] = []) => {
  autoEditSessions.setState({ session: null })
  localStorage.clear()
  resetImportsForTests()
  const p = createProject({ name: 'Fresh' })
  for (const a of fresh)
    insertMediaClip(p, { trackId: mainTrack(p).id, asset: a, duration: sec(2) })
  store = createEditorStore()
  store.getState().load(p, [...fresh, ...more])
  tasks = createAiTasks({ store, jobs })
}
beforeEach(() => {
  open()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => vi.useRealTimers())

const suggest = vi.fn<NonNullable<AutoEditDeps['music']>['suggest']>()
const library: AutoEditDeps = {
  music: { suggest, import: async () => ({ asset: song('lib'), beats }) },
}
beforeEach(() => {
  suggest.mockReset().mockResolvedValue([{ id: 't:lib', title: 'Found' }])
})
const start = (deps = library) =>
  startAutoEdit(
    { target: 5, vibe: 'natural', language: 'en', llm: false, packs: packsFixture() },
    deps,
    tasks,
  )
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const lookAt = (i: number) =>
  store.getState().upsertAsset({ ...fresh[i]!, thumbnails: 'ready', read: read(i) })
const done = async () => {
  for (let i = 0; i < 60 && !autoEditSessions.getState().session; i++) await wait(1000)
  return autoEditSessions.getState().session!.result
}
const songs = () =>
  project()
    .tracks.filter((t) => t.kind === 'audio')
    .flatMap((t) => t.clips.map((c) => ('assetId' in c ? c.assetId : '')))

it('waits for photos picked a moment ago: the edit has an idea and its song', async () => {
  start()
  // As measured: the first thumbnail alone takes sixteen seconds.
  await wait(16_000)
  expect(autoEditSessions.getState().session).toBeNull()
  expect(suggest).not.toHaveBeenCalled()
  const said: (string | undefined)[] = []
  for (let i = 0; i < N; i++) {
    lookAt(i)
    await wait(700)
    said.push(tasks.store.getState().tasks.autoedit?.message)
  }
  expect(said[6]).toMatch(/7 of 21/)
  const r = await done()
  expect(r.creativeChoices?.concepts?.length).toBeGreaterThan(1)
  expect(suggest.mock.calls[0]![0].mood).toBe('inspiring')
  expect(songs()).toEqual(['lib'])
  const cut = mainTrackLayout(project())
  expect(new Set(cut.map((e) => e.clip.assetId)).size).toBe(N)
  expect(cut.at(-1)!.end).toBe(sec(5))
})

it('goes ahead when the last photos cannot be read', async () => {
  start()
  for (let i = 0; i < N - 2; i++) lookAt(i)
  for (const a of fresh.slice(-2)) store.getState().upsertAsset({ ...a, thumbnails: 'failed' })
  await wait(8_000)
  expect((await done()).creativeChoices?.concepts?.length).toBeGreaterThan(1)
})

it('does not wait for ever for a host that reads nothing', async () => {
  const from = Date.now()
  start()
  await done()
  expect(Date.now() - from).toBeLessThan(40_000)
  expect(songs()).toEqual(['lib'])
})

it('has a song of an earlier reel when the library does not answer', async () => {
  open([song('old'), song('nobeat', { beats: [] })])
  start({
    music: {
      suggest: () => Promise.reject(new Error('offline')),
      import: () => Promise.reject(new Error('offline')),
    },
  })
  for (let i = 0; i < N; i++) lookAt(i)
  const r = await done()
  expect(songs()).toEqual(['old'])
  expect(r.music?.title).toBe('Song old')
  expect(r.notes).not.toContain('music library unavailable')
})

it('is still owed when the reel is left in the middle of it', async () => {
  const id = project().id
  start()
  await wait(3_000)
  expect(rememberedEdit(id)).toMatchObject({ target: 5, tries: 1 })
  expect(rememberedEdit(id)).not.toHaveProperty('packs')
  // Another reel is opened: this one's edit has nowhere to go.
  const other = createProject({ name: 'Other' })
  store.getState().load(other, [])
  await wait(70_000)
  expect(rememberedEdit(id)).toMatchObject({ target: 5, tries: 1 })
  expect(mainTrackLayout(project())).toHaveLength(0)
})

it('is owed until the host has it, and is not forgotten because the page went away', async () => {
  const id = project().id
  store.getState().setSync({ status: 'pending' })
  start()
  for (let i = 0; i < N; i++) lookAt(i)
  await done()
  // Made, but the app could be closed right now.
  expect(rememberedEdit(id)).toMatchObject({ target: 5 })
  store.getState().setSync({ status: 'saved' })
  expect(rememberedEdit(id)).toBeUndefined()
})

it('a page that is closing does not finish the edit without its song', async () => {
  // Leaving breaks the request for the song off.
  let breakOff: (e: Error) => void = () => {}
  suggest.mockImplementationOnce(() => new Promise((_, no) => (breakOff = no)))
  start()
  for (let i = 0; i < N; i++) lookAt(i)
  await wait(10_000)
  expect(suggest).toHaveBeenCalledOnce()
  window.dispatchEvent(new Event('beforeunload'))
  window.dispatchEvent(new Event('pagehide'))
  breakOff(new Error('Load failed'))
  await wait(30_000)
  expect(isEdited(project())).toBe(false)
  // The page came back after all (iPhones keep it for a while).
  window.dispatchEvent(new Event('pageshow'))
  await done()
  expect(songs()).toEqual(['lib'])
})

it('goes on when the edit of the page before arrives in the middle of it', async () => {
  // That one, as the host sends it: made, but without a song.
  suggest.mockResolvedValue([])
  start()
  for (let i = 0; i < N; i++) lookAt(i)
  await done()
  const earlier = structuredClone(project())
  expect(songs()).toEqual([])

  open()
  store.getState().load({ ...project(), id: earlier.id }, fresh)
  let answer: (t: { id: string; title: string }[]) => void = () => {}
  suggest.mockReset().mockImplementationOnce(() => new Promise((yes) => (answer = yes)))
  suggest.mockResolvedValue([{ id: 't:lib', title: 'Found' }])
  start()
  for (let i = 0; i < N; i++) lookAt(i)
  await wait(10_000)
  store
    .getState()
    .dispatch('Newer version', (d) => void Object.assign(d, { tracks: earlier.tracks }))
  answer([{ id: 't:lib', title: 'Found' }])
  await done()
  expect(tasks.store.getState().tasks.autoedit?.status).not.toBe('error')
  expect(songs()).toEqual(['lib'])
  expect(new Set(mainTrackLayout(project()).map((e) => e.clip.assetId)).size).toBe(N)
})

it.each([
  ['a failure', false],
  ['a failure because the page is closed', true],
])('after %s, the edit is still owed: %s', async (_, closing) => {
  // No clips: this one cannot be made.
  store.getState().load(createProject({ name: 'Empty' }), [])
  const id = project().id
  if (closing) window.dispatchEvent(new Event('pagehide'))
  start()
  await wait(1_000)
  window.dispatchEvent(new Event('pageshow'))
  expect(tasks.store.getState().tasks.autoedit?.status).toBe('error')
  expect(rememberedEdit(id) !== undefined).toBe(closing)
})

it('is owed no longer once it is done, or cancelled', async () => {
  const id = project().id
  start()
  for (let i = 0; i < N; i++) lookAt(i)
  await done()
  expect(rememberedEdit(id)).toBeUndefined()
  open()
  const next = project().id
  start()
  await wait(1_000)
  expect(rememberedEdit(next)).toBeDefined()
  tasks.cancel('autoedit')
  await wait(1_000)
  expect(rememberedEdit(next)).toBeUndefined()
})
