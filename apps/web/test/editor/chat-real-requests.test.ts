/**
 * The creator's own requests, word for word, on a reel like theirs (six photos, a song, an
 * Auto edit end card): what the reel looks like afterwards, with a host whose model never
 * answers. Nothing here may need it.
 */
import {
  insertMediaClip,
  insertMusicClip,
  putText,
  reelLength,
  sec,
  textSpans,
  validateProject,
  type AudioClip,
  type MediaClip,
  type Project,
} from '@reelforge/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chatStore, resetChatForTests, sendChat, type ChatDeps } from '@/editor/chat/chat.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { makeAsset, makeProject } from '../fixtures.ts'

const PHOTOS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
const BEATS = Array.from({ length: 140 }, (_, i) => i * 430_000)
const photo = (id: string) =>
  makeAsset({ id, kind: 'image', mime: 'image/jpeg', duration: undefined, hasAudio: false })
const song = (id: string) =>
  makeAsset({ id, kind: 'audio', mime: 'audio/mpeg', duration: sec(60), hasVideo: false })

let store: EditorStoreApi
let deps: ChatDeps
const createJob = vi.fn(() => Promise.reject(new Error('the model must not be needed')))

const setup = (withMusic: boolean, reachable = true) => {
  resetChatForTests()
  createJob.mockClear()
  store = createEditorStore()
  const assets = [...PHOTOS.map(photo), song('song1')]
  store.getState().load(
    makeProject({
      tracks: [
        { id: 'main', kind: 'main', clips: [] },
        { id: 'audio', kind: 'audio', clips: [] },
      ],
    }),
    assets,
  )
  store.getState().dispatch('Setup', (d) => {
    for (const a of assets.slice(0, 6))
      insertMediaClip(d, { trackId: 'main', asset: a, duration: 2_200_000 })
    if (withMusic) insertMusicClip(d, { asset: assets[6]! })
    putText(d, { text: 'follow for more', at: 'end', duration: 1_200_000 })
  })
  deps = {
    store,
    jobs: { api: { createJob } as never, events: {} as never },
    host: { load: async () => [], append: async () => {}, patch: async () => {} },
    music: {
      suggest: async () => {
        if (!reachable) throw new Error('offline')
        return [{ id: 'lib-1', title: 'Other song', duration: sec(60) } as never]
      },
      import: async () => ({
        asset: { ...song('song2'), music: { source: 'test', trackId: 'lib-1' } } as never,
        beats: BEATS,
        downbeats: BEATS.filter((_, i) => i % 4 === 0),
      }),
    },
  }
}
beforeEach(() => setup(true))
afterEach(() => resetChatForTests())

const project = (): Project => store.getState().project!
const shots = () => project().tracks.find((t) => t.kind === 'main')!.clips as MediaClip[]
const beds = () =>
  project()
    .tracks.flatMap((t) => t.clips)
    .filter((c): c is AudioClip => c.type === 'audio')
const ask = async (q: string) => {
  await sendChat(q, { llm: true }, deps)
  expect(createJob).not.toHaveBeenCalled()
  expect(validateProject(project(), store.getState().assets)).toEqual([])
  return chatStore.getState().messages.at(-1)!
}
/** One song, exactly as long as the picture, and no text past it. */
const tidy = () => {
  const end = reelLength(project())
  expect(beds()).toHaveLength(1)
  expect(beds()[0]!.start).toBe(0)
  expect(Math.abs(beds()[0]!.duration - end)).toBeLessThan(40_000)
  for (const s of textSpans(project()))
    expect(s.clip.start + s.clip.duration).toBeLessThanOrEqual(end)
}

const FIVE =
  'Can you make the clip within like 5 seconds please i do not want to cut any images all these images should fit under 5 seconds. I need some other songs as well'

it('fits every photo under 5 s and changes the song', async () => {
  const r = await ask(FIVE)
  expect(r.error).toBeFalsy()
  expect(shots().map((c) => c.assetId)).toEqual(PHOTOS)
  expect(reelLength(project())).toBeLessThanOrEqual(sec(5))
  expect(reelLength(project())).toBeGreaterThan(sec(3.5))
  expect(beds()[0]!.assetId).toBe('song2')
  tidy()
})

it('adds music and cuts on its beat when the reel has none', async () => {
  setup(false)
  const r = await ask('Add music and sync to the beats pls')
  expect(r.error).toBeFalsy()
  expect(beds()[0]!.assetId).toBe('song2')
  expect(shots()).toHaveLength(6)
  const off = shots().map((c) => {
    const cut = c.start + c.duration
    return Math.min(...BEATS.map((b) => Math.abs(b - (beds()[0]!.in + cut))))
  })
  expect(Math.max(...off)).toBeLessThan(40_000)
  tidy()
})

it('syncs a reel without music by giving it a song, and takes the texts off', async () => {
  setup(false)
  const r = await ask('Sync to the beats and no texts on the reel please')
  expect(r.error).toBeFalsy()
  expect(textSpans(project())).toEqual([])
  expect(beds()).toHaveLength(1)
})

it('"no texts" on a reel without any does not stop the rest', async () => {
  await ask('no texts')
  const r = await ask('no texts and under 10 seconds')
  expect(r.error).toBeFalsy()
  expect(reelLength(project())).toBeLessThanOrEqual(sec(10))
})

it('takes the tighter of two lengths and keeps the photos', async () => {
  await ask('Make it below 15 seconds please , under 10 seconds would be ideal')
  expect(reelLength(project())).toBeLessThanOrEqual(sec(10))
  expect(shots()).toHaveLength(6)
  tidy()
})

it('says so when no song could be had, and still does the rest', async () => {
  setup(true, false)
  const r = await ask(FIVE)
  expect(r.text).toContain('music library is not reachable')
  expect(r.text).not.toMatch(/new (track|music|song)/i)
  expect(reelLength(project())).toBeLessThanOrEqual(sec(5))
  expect(beds()[0]!.assetId).toBe('song1')
})

it('one Undo takes the whole request back', async () => {
  const before = structuredClone(project().tracks)
  await ask(FIVE)
  await ask('undo')
  expect(project().tracks).toEqual(before)
})
