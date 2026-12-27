/** What the person gets from "Edit my reel", through the whole flow: never bare cuts. */
import {
  createProject,
  insertMediaClip,
  mainTrack,
  mainTrackLayout,
  SOUND_KIT_DURATION,
  SOUND_KIT_ID,
  READ_VERSION,
  sec,
  type Asset,
  type Job,
  type PictureRead,
} from '@reelforge/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutoEditDeps } from '@/editor/panels/ai/autoedit/flow.ts'
import { autoEditSessions, startAutoEdit } from '@/editor/panels/ai/autoedit/session.ts'
import type { JobApi } from '@/editor/panels/ai/jobs.ts'
import { createAiTasks } from '@/editor/panels/ai/tasks.ts'
import { createEditorStore } from '@/state/editorStore.ts'
import { makeAsset } from '../../fixtures.ts'
import { packsFixture } from './helpers.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(m: string) => void>(), { error: vi.fn<(t: string) => void>() }),
}))

const cat = (i: number): PictureRead => ({
  v: READ_VERSION,
  seen: true,
  palette: [{ hex: i % 2 ? '#806040' : '#b09878', share: 1 }],
  warmth: 0.2,
  contrast: 0.5,
  brightness: 0.5,
  colour: 0.4,
  light: i % 3 ? 'golden' : 'indoor',
  shot: 'close',
  subject: { x: 0.3, y: 0.3, w: 0.4, h: 0.4 },
  motion: 0.2,
  moods: { playful: 0.6, cosy: 0.5 },
  subjects: [i < 6 ? 'cat' : 'dog'],
  occasions: { pets: 1 },
  stages: {},
  quality: 0.56,
})
const jobs = {
  api: {
    createJob: vi.fn<JobApi['createJob']>(async (): Promise<Job> =>
      Promise.reject(new Error('no host')),
    ),
    job: vi.fn<JobApi['job']>(),
    cancelJob: vi.fn<JobApi['cancelJob']>(async () => undefined),
  },
  events: { on: () => () => undefined },
  pollMs: 60_000,
}

/** The song comes with its beats, as from the library. */
const song = (bpm: number): AutoEditDeps['music'] => {
  const beats = Array.from({ length: 120 }, (_, i) => Math.round((i * 60e6) / bpm))
  const asset = makeAsset({ id: 'song', kind: 'audio', duration: sec(120), beats })
  return {
    suggest: async () => [{ id: 't', title: 'Song', artist: 'A', bpm, startAt: 0 }] as never,
    import: async () =>
      ({
        asset,
        beats,
        downbeats: beats.filter((_, i) => i % 4 === 0),
        section: { start: 0 },
      }) as never,
  }
}

beforeEach(() => {
  autoEditSessions.setState({ session: null })
  localStorage.removeItem('rf.recentIdeas')
})

describe('Edit my reel', () => {
  it.each(
    [5, 10, 15].flatMap((seconds) =>
      [60, 120].flatMap((bpm) =>
        (['natural', 'aesthetic', 'energetic'] as const).map((vibe) => ({ seconds, bpm, vibe })),
      ),
    ),
  )(
    'has a look of its own: 8 photos, $seconds s, $bpm BPM, $vibe',
    async ({ seconds, bpm, vibe }) => {
      const media: Asset[] = Array.from({ length: 8 }, (_, i) =>
        makeAsset({
          id: `p${i}`,
          kind: 'image',
          hasAudio: false,
          width: 960,
          height: 1280,
          read: cat(i),
        }),
      )
      const p = createProject({ name: 'Cats' })
      for (const a of media)
        insertMediaClip(p, { trackId: mainTrack(p).id, asset: a, duration: sec(2) })
      const store = createEditorStore()
      const kit = makeAsset({
        id: SOUND_KIT_ID,
        kind: 'audio',
        hasVideo: false,
        duration: SOUND_KIT_DURATION,
      })
      store.getState().load(p, [...media, kit])
      startAutoEdit(
        { target: seconds, vibe, language: 'en', llm: false, packs: packsFixture() },
        { music: song(bpm) },
        createAiTasks({ store, jobs }),
      )
      await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull(), 6_000)
      const done = store.getState().project!
      expect(mainTrackLayout(done).at(-1)!.end).toBe(sec(seconds))
      expect(new Set(mainTrackLayout(done).map((e) => e.clip.assetId)).size).toBe(8)
      const laid = done.tracks.filter((t) => t.kind === 'overlay').flatMap((t) => t.clips)
      expect(laid.length).toBeGreaterThan(0)
      // What moves is heard, and undoing the edit takes that back as well.
      const heard = (q: typeof done) =>
        q.tracks.flatMap((t) => t.clips.filter((c) => c.type === 'audio' && c.role === 'sfx'))
      expect(heard(done).length).toBeGreaterThan(0)
      // Nobody asked for a title, and that these are cats everybody sees.
      expect(done.tracks.some((t) => t.kind === 'text' && t.clips.length)).toBe(false)
      store.getState().undo()
      expect(heard(store.getState().project!)).toEqual([])
    },
  )
})
