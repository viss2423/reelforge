/**
 * A reel made to a trending song, by the AI and in Pro, with either use of the song; and the
 * hook text that arrives after the edit is already on screen.
 */
import { insertMediaClip, reelLength, sec, type Asset, type Job } from '@reelforge/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutoEditDeps } from '@/editor/panels/ai/autoedit/flow.ts'
import type { MusicPort } from '@/editor/panels/ai/autoedit/ports.ts'
import {
  autoEditSessions,
  startAutoEdit,
  startProReel,
} from '@/editor/panels/ai/autoedit/session.ts'
import { songHere, type ReelSong } from '@/editor/panels/ai/autoedit/song.ts'
import type { JobApi, JobDeps, JobInput } from '@/editor/panels/ai/jobs.ts'
import { createAiTasks, type AiTasks } from '@/editor/panels/ai/tasks.ts'
import { modeStore, setEditorMode } from '@/editor/mode.ts'
import { soundPreviewStore } from '@/editor/soundPreview.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { makeAsset, makeProject } from '../../fixtures.ts'
import { makeJob } from './helpers.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(m: string) => void>(), { error: vi.fn<(t: string) => void>() }),
}))

const PHOTOS = 15
const photos = Array.from({ length: PHOTOS }, (_, i) => `photo${i}`)
const every = (us: number, n: number) => Array.from({ length: n }, (_, i) => i * us)
const dracula: Omit<ReelSong, 'use'> = { title: 'Dracula', artist: 'Tame Impala', bpm: 115 }

let store: EditorStoreApi
let tasks: AiTasks
let deps: AutoEditDeps
let suggest: ReturnType<typeof vi.fn<MusicPort['suggest']>>
let writeCopy: () => Promise<unknown>

beforeEach(() => {
  store = createEditorStore()
  const p = makeProject()
  const main = p.tracks.find((t) => t.kind === 'main')!
  main.clips = []
  const assets: Asset[] = photos.map((id) => makeAsset({ id, kind: 'image', mime: 'image/jpeg' }))
  for (const [index, asset] of assets.entries())
    insertMediaClip(p, { trackId: main.id, asset, index, duration: sec(3) })
  store.getState().load(p, assets)
  writeCopy = async () => ({ hooks: ['Nobody tells you this'], caption: 'c', hashtags: ['#a'] })
  let n = 0
  const api: JobApi = {
    createJob: async (input: JobInput) => {
      const result =
        input.kind === 'copywriter'
          ? await writeCopy()
          : {
              ranker: 'heuristic',
              // The host only has room for 8: the others must be in the reel all the same.
              variants: [
                {
                  id: 'story',
                  label: 'Story',
                  moments: photos
                    .slice(0, 8)
                    .map((assetId) => ({ assetId, start: 0, end: sec(2), role: 'value' })),
                },
              ],
            }
      return makeJob({ id: `j${++n}`, kind: input.kind as Job['kind'], status: 'done', result })
    },
    job: async (id) => makeJob({ id, status: 'running' }),
    cancelJob: async () => undefined,
  }
  const jobs: JobDeps = { api, events: { on: () => () => undefined }, pollMs: 60_000 }
  tasks = createAiTasks({ store, jobs })
  suggest = vi.fn<MusicPort['suggest']>(async () => [{ id: 'free:1', title: 'Night Drive' }])
  deps = {
    music: {
      suggest,
      import: async () => ({
        asset: makeAsset({ id: 'song', kind: 'audio', mime: 'audio/mpeg', duration: sec(60) }),
        beats: every(500_000, 120),
        section: { start: sec(20), end: sec(40) },
      }),
    },
    soundBeats: async () => ({
      beats: every(520_000, 57),
      downbeats: every(2_080_000, 14),
      duration: sec(30),
    }),
  }
  autoEditSessions.setState({ session: null })
  soundPreviewStore.setState({ soundPicked: false })
  setEditorMode('ai')
})

const project = () => store.getState().project!
const clips = (kind: string) =>
  project()
    .tracks.filter((t) => t.kind === kind)
    .flatMap((t) => t.clips)
const shown = () => new Set(clips('main').map((c) => (c.type === 'image' ? c.assetId : ''))).size
const texts = () =>
  project()
    .tracks.flatMap((t) => t.clips)
    .flatMap((c) => (c.type === 'text' ? [c.text] : []))
const done = () => vi.waitFor(() => expect(tasks.store.getState().tasks.autoedit).toBeUndefined())
const ai = { target: 5, vibe: 'energetic', language: 'en', llm: false } as const

describe.each(['similar', 'song'] as const)('a trending song, used as "%s"', (use) => {
  it('AI: all 15 photos in exactly 5 s', async () => {
    startAutoEdit({ ...ai, song: { ...dracula, use } }, deps, tasks)
    await done()
    expect(shown()).toBe(PHOTOS)
    expect(reelLength(project()) / 1e6).toBeCloseTo(5, 1)
    expect(modeStore.getState().mode).toBe('ai')
  })

  it('Pro: all 15 photos in exactly 5 s, nothing added, and one undo', async () => {
    startProReel({ target: 5, song: { ...dracula, use } }, deps, tasks)
    await done()
    expect(shown()).toBe(PHOTOS)
    expect(reelLength(project()) / 1e6).toBeCloseTo(5, 1)
    expect(modeStore.getState().mode).toBe('pro')
    expect(texts()).toEqual([])
    store.getState().undo()
    expect(reelLength(project())).toBe(sec(45))
  })
})

describe.each(['ai', 'pro'] as const)('%s puts the right song in', (by) => {
  const make = async (use: 'similar' | 'song') => {
    const song = { ...dracula, use }
    if (by === 'ai') startAutoEdit({ ...ai, song }, deps, tasks)
    else startProReel({ target: 5, song }, deps, tasks)
    await done()
  }

  it('a free one like it', async () => {
    await make('similar')
    expect(suggest.mock.calls[0]![0].sound).toEqual(dracula)
    expect(clips('audio')).toHaveLength(1)
  })

  it('none for the exact one: chart songs are added in Instagram', async () => {
    await make('song')
    expect(suggest).not.toHaveBeenCalled()
    expect(clips('audio')).toHaveLength(0)
    expect(soundPreviewStore.getState().soundPicked).toBe(true)
  })
})

it('cuts to the beat of the exact song', async () => {
  startProReel({ target: 10, song: { ...dracula, use: 'song' } }, deps, tasks)
  await done()
  const cuts = clips('main').map((c) => c.start)
  const off = cuts.filter((t) => Math.min(t % 260_000, 260_000 - (t % 260_000)) > 40_000)
  expect(off).toEqual([])
})

it('still makes the reel when no song can be found', async () => {
  suggest.mockRejectedValue(new Error('offline'))
  startProReel({ target: 5, song: { ...dracula, use: 'similar' } }, deps, tasks)
  await done()
  expect(shown()).toBe(PHOTOS)
})

it.each(['', 'The Wicklow coast'])(
  'Natural uses only the supplied opening title "%s" and does not request late copy',
  async (topic) => {
    const writer = vi.fn<() => Promise<unknown>>(async () => ({ hooks: ['not requested'] }))
    writeCopy = writer
    startAutoEdit({ ...ai, vibe: 'natural', topic, llm: true }, deps, tasks)
    await done()
    expect(writer).not.toHaveBeenCalled()
    expect(shown()).toBe(PHOTOS)
    expect(texts()).toEqual(topic ? [topic] : [])
  },
)
describe('a song of an earlier reel, when the library does not answer', () => {
  it('is the one heard longest ago that the library still offers', () => {
    const song = (id: string, createdAt: string, leftOut?: true) =>
      makeAsset({
        id,
        kind: 'audio',
        createdAt,
        duration: sec(60),
        beats: every(500_000, 100),
        music: {
          source: 'fake',
          trackId: `fake:${id}`,
          title: id,
          artist: 'x',
          licence: { code: 'cc0', name: 'CC0', attributionRequired: false },
          ...(leftOut ? { leftOut } : {}),
        },
      })
    const gone = song('gone', '2026-12-16T00:00:00Z', true)
    const kept = song('kept', '2026-12-20T00:00:00Z')
    expect(songHere([gone, kept])?.id).toBe('kept')
    expect(songHere([gone])).toBeUndefined()
  })
})

describe('hook text that comes later', () => {
  let finish: (v: unknown) => void
  beforeEach(() => {
    writeCopy = () => new Promise((resolve) => (finish = resolve))
  })
  const copy = { hooks: ['Nobody tells you this'], caption: 'c', hashtags: ['#a'] }

  it('shows the edit first and adds the words to the same undo step', async () => {
    startAutoEdit({ ...ai, llm: true, words: 'with a title' }, deps, tasks)
    await done()
    expect(shown()).toBe(PHOTOS)
    expect(texts()).toEqual([])
    finish(copy)
    await vi.waitFor(() => expect(texts().length).toBeGreaterThan(0))
    expect(shown()).toBe(PHOTOS)
    store.getState().undo()
    expect(reelLength(project())).toBe(sec(45))
  })

  it('leaves the reel alone once the creator has edited it', async () => {
    startAutoEdit({ ...ai, llm: true, words: 'with a title' }, deps, tasks)
    await done()
    store.getState().dispatch('Trim', (d) => {
      d.tracks.find((t) => t.kind === 'main')!.clips[0]!.duration -= 33_333
    })
    const before = project()
    finish(copy)
    await new Promise((r) => setTimeout(r, 50))
    expect(project()).toBe(before)
  })
})
