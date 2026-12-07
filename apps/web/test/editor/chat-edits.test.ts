/**
 * Chat edits over several turns never pile up: a new text goes to a free slot or replaces
 * the one it conflicts with, a hook replaces the opening text, and the music and texts
 * keep to the picture after a turn changes its length.
 */
import { sec, type Clip, type ChatMessage, type Project, type TextClip } from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chatStore, resetChatForTests, sendChat, type ChatDeps } from '@/editor/chat/chat.ts'
import type { MusicPort } from '@/editor/panels/ai/autoedit/ports.ts'
import type { JobInput } from '@/editor/panels/ai/jobs.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { makeAsset, makeProject } from '../fixtures.ts'
import { audioClip, makeJob, richStore, textClip } from './panels/helpers.ts'

const noMusic: MusicPort = {
  suggest: async () => [],
  import: async () => {
    throw new Error('unused')
  },
}

/** Jobs answered by kind (copywriter hooks, beats…); records the kinds asked. */
const fakeJobs = (results: Record<string, unknown>) => {
  const kinds: string[] = []
  const jobs: ChatDeps['jobs'] = {
    api: {
      createJob: async (input: JobInput) => {
        kinds.push(input.kind)
        return makeJob({
          id: `j${kinds.length}`,
          kind: input.kind,
          status: 'done',
          progress: 1,
          result: results[input.kind] ?? {},
        })
      },
      job: async (id: string) => makeJob({ id, status: 'running' }),
      cancelJob: async () => undefined,
    },
    events: { on: () => () => undefined },
    pollMs: 60_000,
  } as never
  return { kinds, jobs }
}

const image = (id: string, start: number) =>
  ({
    id,
    type: 'image',
    assetId: `img${id}`,
    start,
    duration: sec(2),
    in: 0,
    speed: 1,
    fit: 'cover',
  }) as unknown as Clip

/** 4 photos of 2 s, an Auto edit hook over the opening, and an 8 s music bed. */
const photoStore = (): EditorStoreApi => {
  const store = createEditorStore()
  const project = makeProject({
    tracks: [
      {
        id: 'main',
        kind: 'main',
        clips: [image('p1', 0), image('p2', sec(2)), image('p3', sec(4)), image('p4', sec(6))],
      },
      {
        id: 'text',
        kind: 'text',
        clips: [textClip(0, 1_500_000, { id: 'hook', text: 'quiet luxury edit' })],
      },
      { id: 'audio', kind: 'audio', clips: [audioClip(0, sec(8))] },
    ],
  })
  const assets = [
    ...['p1', 'p2', 'p3', 'p4'].map((id) =>
      makeAsset({ id: `img${id}`, kind: 'image', mime: 'image/jpeg', duration: undefined }),
    ),
    makeAsset({
      id: 'music',
      kind: 'audio',
      mime: 'audio/mpeg',
      duration: sec(30),
      hasVideo: false,
    }),
  ]
  store.getState().load(project, assets)
  return store
}

const texts = (p: Project | null): TextClip[] =>
  p!.tracks.flatMap((t) => t.clips.filter((c): c is TextClip => c.type === 'text'))
const mainEnd = (p: Project | null): number =>
  p!.tracks.find((t) => t.kind === 'main')!.clips.reduce((n, c) => n + c.duration, 0)
const music = (p: Project | null) =>
  p!.tracks.flatMap((t) => t.clips).find((c) => c.type === 'audio')!
/** Pairs of text clips on screen at the same time. */
const overlapping = (p: Project | null) => {
  const all = texts(p)
  const out: string[] = []
  for (const [i, a] of all.entries())
    for (const b of all.slice(i + 1))
      if (a.start < b.start + b.duration && b.start < a.start + a.duration)
        out.push(`${a.text} / ${b.text}`)
  return out
}
const last = (): ChatMessage => chatStore.getState().messages.at(-1)!

let deps: ChatDeps
const withStore = (store: EditorStoreApi, jobs?: ChatDeps['jobs']): ChatDeps => ({
  store,
  jobs: jobs ?? fakeJobs({}).jobs,
  host: { load: async () => [], append: async () => undefined, patch: async () => undefined },
  music: noMusic,
})
beforeEach(() => resetChatForTests())
afterEach(() => resetChatForTests())

describe('chat edits do not stack', () => {
  it('a hook replaces the opening text instead of stacking a second one on it', async () => {
    const store = photoStore()
    const { jobs } = fakeJobs({ copywriter: { hooks: ['watch till the end'] } })
    deps = withStore(store, jobs)
    await sendChat('add a hook', { llm: true }, deps)
    expect(last().error).toBeFalsy()
    let p = store.getState().project
    expect(overlapping(p)).toEqual([])
    expect(texts(p).map((t) => t.text)).toEqual(['watch till the end'])
    expect(p!.tracks.filter((t) => t.kind === 'text')).toHaveLength(1)

    // Asking again rewrites the same hook.
    await sendChat(
      'make the hook stronger',
      { llm: true },
      withStore(store, fakeJobs({ copywriter: { hooks: ['wait for it'] } }).jobs),
    )
    p = store.getState().project
    expect(texts(p).map((t) => t.text)).toEqual(['wait for it'])
    expect(overlapping(p)).toEqual([])
  })

  it('whole-reel speed keeps the music as long as the picture', async () => {
    const store = richStore()
    deps = withStore(store)
    await sendChat('play it at 2x', { llm: false }, deps)
    const p = store.getState().project
    expect(mainEnd(p)).toBe(2_500_000)
    expect(music(p).duration).toBe(mainEnd(p))
  })
})
