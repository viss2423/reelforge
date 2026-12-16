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
import { makeJob } from './panels/helpers.ts'

const PHOTOS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
const BEATS = Array.from({ length: 140 }, (_, i) => i * 430_000)
const photo = (id: string) =>
  makeAsset({ id, kind: 'image', mime: 'image/jpeg', duration: undefined, hasAudio: false })
const song = (id: string) =>
  makeAsset({ id, kind: 'audio', mime: 'audio/mpeg', duration: sec(60), hasVideo: false })

let store: EditorStoreApi
let deps: ChatDeps
const createJob = vi.fn<() => Promise<never>>(() =>
  Promise.reject(new Error('the model must not be needed')),
)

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
  // The time asked for is used, and shared fairly: no photo flashes by next to a long one.
  expect(reelLength(project())).toBeGreaterThan(sec(4.5))
  const each = shots().map((c) => c.duration)
  expect(Math.max(...each) / Math.min(...each)).toBeLessThan(1.8)
  expect(beds()[0]!.assetId).toBe('song2')
  tidy()
})

it('adds music and cuts on its beat when the reel has none', async () => {
  setup(false)
  const r = await ask('Add music and sync to the beats pls')
  expect(r.error).toBeFalsy()
  expect(beds()[0]!.assetId).toBe('song2')
  expect(shots()).toHaveLength(6)
  // Every cut; the end of the reel stays where it was (13.2 s), between two beats.
  expect(reelLength(project())).toBe(sec(13.2))
  const off = shots()
    .slice(0, -1)
    .map((c) => {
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

it('makes a short reel longer when asked for a longer length, but not for a limit', async () => {
  await ask(FIVE)
  await ask('under 12 seconds')
  expect(reelLength(project())).toBeLessThanOrEqual(sec(5))
  const r = await ask('make it 12 seconds')
  expect(r.error).toBeFalsy()
  expect(reelLength(project())).toBeGreaterThan(sec(11))
  expect(reelLength(project())).toBeLessThanOrEqual(sec(12))
  expect(shots().map((c) => c.assetId)).toEqual(PHOTOS)
  tidy()
})

it('cuts on the beat without making the reel shorter, however often it is asked', async () => {
  setup(false)
  const before = reelLength(project())
  for (let k = 0; k < 4; k++) await ask('Add music and sync to the beats pls')
  for (let k = 0; k < 4; k++) await ask('sync to the beats')
  expect(Math.abs(reelLength(project()) - before)).toBeLessThan(500_000)
  tidy()
})

it('resizes the title, not the end card', async () => {
  await ask('add a title saying Summer in Goa')
  const size = () =>
    Object.fromEntries(textSpans(project()).map((t) => [t.clip.text, t.clip.style.fontSize]))
  const before = size()
  const r = await ask('make the title smaller')
  expect(r.error).toBeFalsy()
  expect(size()['Summer in Goa']).toBeLessThan(before['Summer in Goa']!)
  expect(size()['follow for more']).toBe(before['follow for more'])
})

it('keeps the song and the end card to the picture after an edit by hand', () => {
  store.getState().dispatch('Style', (d) => {
    const main = d.tracks.find((t) => t.kind === 'main')!.clips as MediaClip[]
    main[2]!.transitionIn = { type: 'flash', duration: 600_000 }
    main[4]!.transitionIn = { type: 'flash', duration: 600_000 }
    for (const t of d.tracks)
      for (const c of t.clips) if (c.type === 'text') c.origin = { by: 'autoedit' }
  })
  tidy()
  const short = reelLength(project())
  store.getState().dispatch('Remove transition', (d) => {
    delete (d.tracks.find((t) => t.kind === 'main')!.clips[2] as MediaClip).transitionIn
  })
  expect(reelLength(project())).toBeGreaterThan(short)
  tidy()
  const card = textSpans(project())[0]!.clip
  expect(card.start + card.duration).toBe(reelLength(project()))
  store.getState().undo()
  expect(reelLength(project())).toBe(short)
  tidy()
})

it('leaves a song the creator cut short alone', () => {
  store.getState().dispatch('Trim song', (d) => {
    for (const t of d.tracks) for (const c of t.clips) if (c.type === 'audio') c.duration = sec(5)
  })
  store.getState().dispatch('Delete', (d) => {
    const main = d.tracks.find((t) => t.kind === 'main')!.clips as MediaClip[]
    main[5]!.duration = sec(1)
  })
  expect(beds()[0]!.duration).toBe(sec(5))
})

it('one Undo takes the whole request back', async () => {
  const before = structuredClone(project().tracks)
  await ask(FIVE)
  await ask('undo')
  expect(project().tracks).toEqual(before)
})

it('looks for a song that has a beat when the cuts should follow it', async () => {
  const beatless = { ...song('song2'), beats: [], id: 'flat' }
  const tried: string[] = []
  deps.music.suggest = async () =>
    ['flat', 'song2'].map((id) => ({ id, title: id, duration: sec(60) }) as never)
  deps.music.import = async (t) => {
    tried.push(t.id)
    return t.id === 'flat'
      ? // A few hits at the very start only: nothing to cut on.
        { asset: beatless as never, beats: [100_000, 600_000] }
      : { asset: song('song2') as never, beats: BEATS }
  }
  const r = await ask('Add music and sync to the beats pls')
  expect(tried).toEqual(['flat', 'song2'])
  expect(beds().map((b) => b.assetId)).toEqual(['song2'])
  expect(r.text).not.toContain('No clear beat')
  tidy()
})

it('does not claim cuts on the beat when no song had one', async () => {
  deps.music.import = async () => ({
    asset: { ...song('song2'), beats: [] } as never,
    beats: [100_000, 600_000],
  })
  const r = await ask('Add music and sync to the beats pls')
  expect(r.text).toContain('No clear beat')
  expect(r.text).not.toMatch(/Done:[^.]*beat/)
})

it('"fill 6 seconds equally" is six seconds, however short the photos were', async () => {
  // The model's own plan for it: the photos, the total, and "equal" (a clip length of 0).
  const result = {
    think: '',
    steps: [
      { do: 'keep', clips: [2, 3, 4] },
      { do: 'length', value: 6, text: 'exact' },
      { do: 'clip_length', clips: [2, 3, 4], value: 0 },
    ],
    reply: '',
    cannot: '',
  }
  deps.jobs = {
    api: {
      createJob: async (input) =>
        makeJob({ id: 'j1', kind: input.kind, status: 'done', progress: 1, result }),
      job: async (id) => makeJob({ id, status: 'running' }),
      cancelJob: async () => undefined,
    },
    events: { on: () => () => undefined },
    pollMs: 60_000,
  }
  await sendChat('only use photos 2 to 4 and make them fill 6 seconds equally', { llm: true }, deps)
  expect(shots().map((c) => c.assetId)).toEqual(['p2', 'p3', 'p4'])
  expect(reelLength(project()) / 1e6).toBeCloseTo(6, 1)
  const each = shots().map((c) => c.duration)
  expect(Math.max(...each) - Math.min(...each)).toBeLessThan(100_000)
  tidy()
})
