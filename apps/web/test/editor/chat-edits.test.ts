/**
 * Chat edits over several turns never pile up: a new text goes to a free slot and leaves
 * the others as they are, a hook replaces the opening text, and the music and texts
 * keep to the picture after a turn changes its length.
 */
import { sec, Clip, type ChatMessage, type Project, type TextClip } from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chatStore,
  resetChatForTests,
  sendChat,
  undoTurn,
  withoutClaims,
  type ChatDeps,
} from '@/editor/chat/chat.ts'
import type { MusicPort } from '@/editor/panels/ai/autoedit/ports.ts'
import type { JobInput } from '@/editor/panels/ai/jobs.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { makeAsset, makeProject, videoClip } from '../fixtures.ts'
import { audioClip, makeJob, packsFixture, richStore, textClip } from './panels/helpers.ts'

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
        clips: [
          textClip(0, 1_500_000, {
            id: 'hook',
            text: 'quiet luxury edit',
            origin: { by: 'autoedit' },
          }),
        ],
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

  it('"take that text away" removes the hook; it never adds another (the user’s second hook)', async () => {
    const store = photoStore()
    const { jobs, kinds } = fakeJobs({ copywriter: { hooks: ['watch till the end'] } })
    deps = withStore(store, jobs)
    await sendChat('take that text away', { llm: true }, deps)
    expect(last().error).toBeFalsy()
    expect(texts(store.getState().project)).toEqual([])
    expect(kinds).not.toContain('copywriter')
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

const withCaptions = (store: EditorStoreApi, y = 1300) =>
  store.getState().dispatch('captions', (d) => {
    d.captions = {
      enabled: true,
      language: 'en',
      words: [{ text: 'hi', start: 0, end: 500_000 }],
      style: { base: { fontSize: 60 }, y },
    } as never
  })

describe('text by chat', () => {
  const opts = { llm: false, packs: packsFixture() }

  it('a text at the end goes in the free slot; another one goes beside it and none is lost', async () => {
    const store = photoStore()
    deps = withStore(store)
    await sendChat('add text "Thanks for watching" at the end', opts, deps)
    expect(last().error).toBeFalsy()
    expect(last().changes).toEqual(['Text “Thanks for watching” at the end'])
    let p = store.getState().project
    expect(texts(p).map((t) => [t.text, t.start, t.duration])).toEqual([
      ['quiet luxury edit', 0, 1_500_000],
      ['Thanks for watching', sec(5), sec(3)],
    ])
    await sendChat('add text "Follow for more" at the end', opts, deps)
    p = store.getState().project
    const all = ['quiet luxury edit', 'Thanks for watching', 'Follow for more']
    expect(texts(p).map((t) => t.text)).toEqual(all)
    const [, one, two] = texts(p)
    expect(Math.abs(one!.transform.y.value - two!.transform.y.value)).toBeGreaterThanOrEqual(300)
    // The same request twice changes nothing more.
    await sendChat('add text "Follow for more" at the end', opts, deps)
    expect(texts(store.getState().project).map((t) => t.text)).toEqual(all)
  })

  it('an added text never costs one that is there; a change does replace it', async () => {
    const store = photoStore()
    deps = withStore(store)
    const kept = JSON.stringify(texts(store.getState().project)[0])
    await sendChat('add text "Kept line" at the start', opts, deps)
    const p = store.getState().project
    expect(JSON.stringify(texts(p).find((t) => t.id === 'hook'))).toBe(kept)
    expect(last().changes).toEqual(['Text “Kept line” at the start'])
    for (const words of ['One', 'Two', 'Three', 'Four'])
      await sendChat(`add text "${words}"`, opts, deps)
    expect(
      texts(store.getState().project)
        .map((t) => t.text)
        .toSorted(),
    ).toEqual(['Four', 'Kept line', 'One', 'Three', 'Two', 'quiet luxury edit'].toSorted())
    await sendChat('change the text "Kept line" to "New line"', opts, deps)
    const now = texts(store.getState().project).map((t) => t.text)
    expect(now).toContain('New line')
    expect(now).not.toContain('Kept line')
    expect(now).toHaveLength(6)
  })

  it('an end card follows the end when a clip is removed', async () => {
    const store = photoStore()
    deps = withStore(store)
    await sendChat('add text "The end" at the end', opts, deps)
    await sendChat('remove the last clip', opts, deps)
    const p = store.getState().project
    expect(mainEnd(p)).toBe(sec(6))
    expect(texts(p).find((t) => t.text === 'The end')).toMatchObject({ start: sec(3) })
    expect(music(p).duration).toBe(sec(6))
  })

  it('"add a title" asks what it should say and changes nothing', async () => {
    const store = photoStore()
    deps = withStore(store)
    const before = store.getState().project
    await sendChat('add a title', opts, deps)
    expect(store.getState().project).toBe(before)
    expect(last().text).toMatch(/What should the text say/)
    expect(last().chips?.[0]).toMatchObject({ fill: 'add text at the start saying ' })
  })

  it('"make it bigger" with a title and captions asks which; the chip resizes only that', async () => {
    const store = richStore()
    withCaptions(store)
    deps = withStore(store)
    const before = store.getState().project
    await sendChat('make it bigger', opts, deps)
    expect(store.getState().project).toBe(before)
    expect(last().chips?.map((c) => c.label)).toEqual(['Bigger title', 'Bigger captions'])
    await sendChat(last().chips![0]!.send!, opts, deps)
    const p = store.getState().project!
    expect(texts(p)[0]!.style.fontSize).toBeGreaterThan(texts(before)[0]!.style.fontSize)
    expect(p.captions!.style.base.fontSize).toBe(60)
  })

  it('moving "the text" with two texts asks which one; the chip moves only that one', async () => {
    const store = photoStore()
    deps = withStore(store)
    await sendChat('add text "Thanks" at the end', opts, deps)
    await sendChat('move the text to the bottom', opts, deps)
    const chips = last().chips!
    expect(chips.map((c) => c.label)).toEqual([
      'Move “quiet luxury edit”',
      'Move “Thanks”',
      'Move all',
    ])
    await sendChat(chips[1]!.send!, opts, deps)
    const p = store.getState().project
    expect(texts(p).map((t) => [t.text, t.transform.y.value])).toEqual([
      ['quiet luxury edit', 960],
      ['Thanks', 1440],
    ])
  })

  it('a per-turn Undo takes back only that turn, after later turns', async () => {
    const store = photoStore()
    deps = withStore(store)
    await sendChat('add text "Thanks" at the end', opts, deps)
    const textTurn = last()
    await sendChat('brighter', opts, deps)
    const bright = store.getState().project!.tracks.find((t) => t.kind === 'main')!.clips[0]!
    undoTurn(textTurn.id, deps)
    const p = store.getState().project!
    expect(texts(p).map((t) => t.text)).toEqual(['quiet luxury edit'])
    expect(p.tracks.find((t) => t.kind === 'main')!.clips[0]).toEqual(bright)
    expect(chatStore.getState().messages.find((m) => m.id === textTurn.id)!.undone).toBe(true)
  })

  it('caption style twice: each time the next style, never piled', async () => {
    const store = richStore()
    withCaptions(store, 1500)
    deps = withStore(store)
    await sendChat('change the caption style', opts, deps)
    const a = store.getState().project!.captions!.styleRef
    await sendChat('change the caption style', opts, deps)
    const b = store.getState().project!.captions!.styleRef
    expect(a).toBeTruthy()
    expect(b).toBeTruthy()
    expect(a).not.toBe(b)
    // The creator's caption position stays.
    expect(store.getState().project!.captions!.style.y).toBe(1500)
  })

  it('a request chat cannot do offers asks that work on this reel', async () => {
    const store = photoStore()
    deps = withStore(store)
    await sendChat('what do you reckon', opts, deps)
    expect(last().error).toBe(true)
    expect(last().chips?.length).toBeGreaterThan(0)
    expect(last().chips!.length).toBeLessThanOrEqual(3)
  })
})

describe('nothing is lost or claimed', () => {
  const plan = (p: object) =>
    fakeJobs({ assistant: { think: '', steps: [], reply: '', cannot: '', ranker: 'llm', ...p } })
      .jobs
  const order = (store: EditorStoreApi) =>
    store
      .getState()
      .project!.tracks.find((t) => t.kind === 'main')!
      .clips.map((c) => c.id)

  it('a hook goes beside a title the creator typed, and replaces only an earlier hook', async () => {
    const store = photoStore()
    const hook = (words: string) =>
      withStore(store, fakeJobs({ copywriter: { hooks: [words] } }).jobs)
    await sendChat('add a title saying our trip', { llm: false }, withStore(store))
    await sendChat('add a hook', { llm: true }, hook('wait for it'))
    expect(
      texts(store.getState().project)
        .map((t) => t.text)
        .toSorted(),
    ).toEqual(['our trip', 'wait for it'].toSorted())
    await sendChat('add a hook', { llm: true }, hook('watch this'))
    expect(
      texts(store.getState().project)
        .map((t) => t.text)
        .toSorted(),
    ).toEqual(['our trip', 'watch this'].toSorted())
  })

  it('a plan that drops clips nobody gave up leaves them all, in the order asked', async () => {
    const store = photoStore()
    const jobs = plan({
      steps: [{ do: 'order', clips: [3] }, { do: 'keep', clips: [3, 1] }, { do: 'remove_text' }],
    })
    await sendChat(
      'the third one opens it, whatever after that',
      { llm: true },
      withStore(store, jobs),
    )
    expect(order(store)).toEqual(['p3', 'p1', 'p2', 'p4'])
    expect(texts(store.getState().project)).toHaveLength(1)
  })

  it.each([
    'dont remove anything, just make it fun',
    'koi photo mat hatao, thoda fun karo',
    'never drop a photo',
  ])('%s: every photo stays, whatever is planned', async (q) => {
    const store = photoStore()
    const jobs = plan({ steps: [{ do: 'remove', clips: [3, 4] }, { do: 'remove_text' }] })
    await sendChat(q, { llm: true }, withStore(store, jobs))
    expect(order(store)).toEqual(['p1', 'p2', 'p3', 'p4'])
    expect(texts(store.getState().project)).toHaveLength(1)
  })

  it('says that nothing changed when the model claims a change it did not plan', async () => {
    const store = photoStore()
    const before = store.getState().project
    const jobs = plan({ reply: "I've made the colours pop and kept the rest." })
    await sendChat('give the colours some pop maybe', { llm: true }, withStore(store, jobs))
    expect(store.getState().project).toBe(before)
    expect(last().text).toMatch(/nothing in the reel has changed/i)
    expect(last().text).not.toMatch(/pop/)
    expect(last().changes ?? []).toEqual([])
  })

  it('does not call the same order a new one', async () => {
    const store = photoStore()
    const jobs = plan({ steps: [{ do: 'order', clips: [1, 2, 3, 4] }] })
    await sendChat('can the clips go in whatever way flows', { llm: true }, withStore(store, jobs))
    expect(last().text).toMatch(/nothing needed changing/i)
    expect(last().text).not.toMatch(/new order/i)
    expect(last().changes ?? []).toEqual([])
  })

  it('passes answers and advice on as they are', () => {
    for (const s of [
      'Your reel is 8 s long with 4 photos.',
      'Cut the first photo shorter and start on the market.',
      "I can't add a famous song.",
    ])
      expect(withoutClaims(s)).toBe(s)
    expect(withoutClaims("I can't do that, so I added a sticker instead.")).toBe("I can't do that.")
    expect(withoutClaims('Done! The music has been swapped. It is 8 s long.')).toBe(
      'It is 8 s long.',
    )
  })
})

describe('a length alone', () => {
  it('keeps every shot and the order of a reel with photos and a video', async () => {
    const store = photoStore()
    store.getState().upsertAsset(makeAsset({ id: 'vid', duration: sec(20) }))
    store.getState().dispatch('video', (d) => {
      const main = d.tracks.find((t) => t.kind === 'main')!
      main.clips.splice(
        2,
        0,
        videoClip(sec(4), sec(8), {
          id: 'v1',
          assetId: 'vid',
          audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0 },
        } as never),
      )
      main.clips.forEach((c, i) => (c.start = i < 3 ? i * sec(2) : sec(8) + (i - 1) * sec(2)))
      main.clips = main.clips.map((c) => Clip.parse(JSON.parse(JSON.stringify(c))))
    })
    const { jobs, kinds } = fakeJobs({})
    deps = withStore(store, jobs)
    const order = () =>
      store
        .getState()
        .project!.tracks.find((t) => t.kind === 'main')!
        .clips.map((c) => c.id)
    const before = order()
    await sendChat('make it 10 seconds', { llm: false }, deps)
    expect(last().error ? last().text : '').toBe('')
    expect(order()).toEqual(before)
    expect(mainEnd(store.getState().project)).toBe(sec(10))
    // Nothing is picked, so nothing is analysed.
    expect(kinds).toEqual([])
    // Photos that were as long as each other still are.
    const photos = store
      .getState()
      .project!.tracks.find((t) => t.kind === 'main')!
      .clips.filter((c) => c.type === 'image')
      .map((c) => c.duration)
    expect(Math.max(...photos) - Math.min(...photos)).toBeLessThan(200_000)
  })
})
