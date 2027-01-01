/**
 * Swapping an Auto edit for another take (Remix, Try another, another version, another song)
 * never loses a text, sticker or overlay photo the creator put on the reel.
 */
import {
  TemplatePreset,
  createProject,
  insertMediaClip,
  insertStickerClip,
  insertTextClip,
  mainTrack,
  musicClips,
  reelLength,
  sec,
  validateProject,
} from '@reelforge/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatStore,
  resetChatForTests,
  sendChat,
  undoTurn,
  type ChatDeps,
} from '@/editor/chat/chat.ts'
import type { AutoEditDeps } from '@/editor/panels/ai/autoedit/flow.ts'
import {
  autoEditSessions,
  nextCombination,
  remixAutoEdit,
  startAutoEdit,
  swapSong,
  tryAnother,
} from '@/editor/panels/ai/autoedit/session.ts'
import type { JobApi } from '@/editor/panels/ai/jobs.ts'
import { createAiTasks, type AiTasks } from '@/editor/panels/ai/tasks.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { makeAsset } from '../../fixtures.ts'
import { packsFixture } from './helpers.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(m: string) => void>(), { error: vi.fn<(t: string) => void>() }),
}))

const photos = Array.from({ length: 5 }, (_, i) =>
  makeAsset({ id: `p${i}`, kind: 'image', hasAudio: false }),
)
const inset = makeAsset({ id: 'inset', kind: 'image', hasAudio: false })
const songs = ['one', 'two'].map((id) =>
  makeAsset({ id, kind: 'audio', duration: sec(60), hasVideo: false }),
)
const deps: AutoEditDeps = {
  music: {
    suggest: async () =>
      songs.map((s) => ({ id: s.id, title: s.id, artist: 'A', license: 'CC0', url: '' })),
    import: async (t) => ({
      asset: songs.find((s) => s.id === t.id)!,
      beats: Array.from({ length: 120 }, (_, i) => i * (t.id === 'one' ? 500_000 : 430_000)),
    }),
  },
}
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
const layers = () =>
  project()
    .tracks.filter((t) => t.kind === 'text' || t.kind === 'overlay')
    .flatMap((t) => t.clips)

/** A 40 s reel of photos under 16 short texts, stickers at both ends and an overlay photo. */
beforeEach(() => {
  autoEditSessions.setState({ session: null })
  const p = createProject({ name: 'Own' })
  for (const a of photos)
    insertMediaClip(p, { trackId: mainTrack(p).id, asset: a, duration: sec(40 / 5) })
  for (let i = 0; i < 16; i++)
    insertTextClip(p, { at: i * sec(2.5), duration: sec(1), text: `own ${i}` })
  insertStickerClip(p, { at: sec(1), duration: sec(2), ref: 'trend/fire' })
  insertStickerClip(p, { at: sec(36), duration: sec(4), ref: 'trend/fire' })
  const overlay = p.tracks.find((t) => t.kind === 'overlay')!.id
  insertMediaClip(p, { trackId: overlay, asset: inset, at: sec(30), duration: sec(3) })
  store = createEditorStore()
  store.getState().load(p, [...photos, inset, ...songs])
  tasks = createAiTasks({ store, jobs })
})

const auto = async () => {
  const packs = packsFixture()
  packs.manifests[0]!.id = 'trending-live'
  packs.manifests[0]!.templates = ['quick', 'slow'].map((id, i) =>
    TemplatePreset.parse({
      id,
      name: id,
      slots: (i ? [2, 3, 2] : [1, 1, 2]).map((d) => ({ duration: sec(d) })),
    }),
  )
  startAutoEdit({ target: 15, vibe: 'energetic', language: 'en', llm: false, packs }, deps, tasks)
  await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull())
}
const session = () => autoEditSessions.getState().session!

/** Each of `mine` is still there, inside the reel and long enough to see. */
const lost = (mine: ReturnType<typeof layers>) =>
  mine.flatMap((was) => {
    const c = layers().find((x) => x.id === was.id)
    const name = was.type === 'text' ? was.text : was.type
    if (!c) return [`${name} is gone`]
    if (c.start + c.duration > reelLength(project())) return [`${name} runs past the end`]
    return c.duration < Math.min(was.duration, 500_000) ? [`${name} is a flash`] : []
  })

const another = (): void => {
  expect(tryAnother(store)).toBe(true)
}
const remix = (): void => {
  const { ideaId, ideas } = session().result.creativeChoices!
  expect(remixAutoEdit({ ideaId: ideas.find((i) => i.id !== ideaId)!.id }, store)).toBe(true)
}
const song = async (): Promise<void> => {
  const { music, musicChoices } = session().result
  const next = musicChoices!.find((t) => t.id !== music!.id)!
  swapSong(next, store, deps, tasks)
  await vi.waitFor(() => expect(session().result.music?.id).toBe(next.id))
}

it('keeps the saved cut and song if the new recording cannot be loaded', async () => {
  await auto()
  const current = project()
  const before = session()
  const choices = before.result.creativeChoices!
  const next = nextCombination(before, choices.ideaId)!
  swapSong(
    next.track,
    store,
    {
      music: {
        ...deps.music!,
        import: async () => {
          throw new Error('gone')
        },
      },
    },
    tasks,
    { ...choices, ideaId: next.ideaId, templateRef: next.templateRef },
  )
  await vi.waitFor(() => expect(tasks.store.getState().tasks.autoedit?.error).toBeTruthy())
  expect(project()).toBe(current)
  expect(session()).toBe(before)
})

it('previews another idea and sound, then applies both on one undo step', async () => {
  const original = project()
  await auto()
  const before = session()
  const choices = before.result.creativeChoices!
  const next = nextCombination(before, choices.ideaId)!
  expect(next.ideaId).not.toBe(choices.ideaId)
  expect(next.track.id).not.toBe(before.result.music?.id)
  expect(session()).toBe(before)
  expect(
    nextCombination(
      {
        ...before,
        result: { ...before.result, creativeChoices: { ...choices, preserveOrder: true } },
      },
      choices.ideaId,
    ),
  ).toBeUndefined()
  swapSong(next.track, store, deps, tasks, {
    ...choices,
    ideaId: next.ideaId,
    templateRef: next.templateRef,
  })
  await vi.waitFor(() => expect(session().result.music?.id).toBe(next.track.id))
  expect(session().result.creativeChoices?.ideaId).toBe(next.ideaId)
  expect(musicClips(project())).toHaveLength(1)
  expect(session().previousCombination?.ideaId).toBe(choices.ideaId)
  store.getState().undo()
  expect(project().tracks).toEqual(original.tracks)
})

it.each<[string, () => void | Promise<void>]>([
  ['Auto edit', () => undefined],
  ['Try another', another],
  ['Remix', remix],
  ['Swap song', song],
])('%s keeps every own text, sticker and overlay photo, in one undo step', async (name, act) => {
  const before = project()
  const mine = layers()
  await auto()
  for (let i = 0; i < 3; i++) {
    const shown = project()
    // eslint-disable-next-line no-await-in-loop
    await act()
    expect(project() === shown).toBe(name === 'Auto edit')
    expect(lost(mine)).toEqual([])
    expect(validateProject(project(), store.getState().assets)).toEqual([])
    if (name === 'Swap song') break
  }
  expect(store.getState().history.undoLabel).toBe('Auto edit')
  store.getState().undo()
  expect(project()).toEqual(before)
  expect(store.getState().history.canUndo).toBe(false)
})

describe('“Try another” after a chat change was taken back', () => {
  const chat = (): ChatDeps => ({
    store,
    jobs: { api: {} as never, events: {} as never },
    host: {
      load: async () => [],
      append: async () => undefined,
      patch: async () => undefined,
    },
    music: deps.music!,
  })
  const say = async (text: string): Promise<string> => {
    await sendChat(text, { llm: false }, chat())
    return chatStore.getState().messages.at(-1)!.id
  }
  const onTop = () => store.getState().history.undoLabel === 'Auto edit'
  beforeEach(() => resetChatForTests())

  it.each<[string, () => Promise<void>]>([
    ['its Undo button', async () => undoTurn(await say('brighter'), chat())],
    [
      '“undo” in the chat',
      async () => {
        await say('brighter')
        await say('undo')
      },
    ],
    [
      'two turns, the first one first',
      async () => {
        const first = await say('brighter')
        const second = await say('mute the music')
        undoTurn(first, chat())
        expect(onTop()).toBe(false)
        undoTurn(second, chat())
      },
    ],
  ])('is there again: %s', async (_name, takeBack) => {
    const before = project()
    await auto()
    const edited = project()
    await takeBack()
    expect(project().tracks).toEqual(edited.tracks)
    expect(onTop()).toBe(true)
    expect(tryAnother(store)).toBe(true)
    // Still one step, over the reel as it was before the Auto edit.
    store.getState().undo()
    expect(project()).toEqual(before)
    expect(store.getState().history.canUndo).toBe(false)
  })

  it('stays away while another edit is on top', async () => {
    await auto()
    const turn = await say('brighter')
    store.getState().dispatch('Rename', (d) => {
      d.name = 'Mine'
    })
    undoTurn(turn, chat())
    expect(onTop()).toBe(false)
    expect(tryAnother(store)).toBe(false)
    expect(project().name).toBe('Mine')
  })
})
