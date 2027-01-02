/** Auto edit starts from what the pictures show, when the host has looked at them. */
import {
  createProject,
  FILM_VERSION,
  ideasOf,
  insertMediaClip,
  mainTrack,
  mainTrackLayout,
  PAPER_SHEETS,
  READ_VERSION,
  scrapId,
  sec,
  sheetId,
  tornId,
  type Asset,
  type Job,
  type PictureRead,
} from '@reelforge/core'
import { beforeEach, expect, it, vi } from 'vitest'
import { resetChatForTests, sendChat } from '@/editor/chat/chat.ts'
import type { AutoEditDeps, AutoEditOptions } from '@/editor/panels/ai/autoedit/flow.ts'
import { autoEditSessions, startAutoEdit, tryAnother } from '@/editor/panels/ai/autoedit/session.ts'
import type { JobApi } from '@/editor/panels/ai/jobs.ts'
import { createAiTasks, type AiTasks } from '@/editor/panels/ai/tasks.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { makeAsset } from '../../fixtures.ts'
import { packsFixture } from './helpers.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(m: string) => void>(), { error: vi.fn<(t: string) => void>() }),
}))

/** Pictures of a hike, given in the wrong order. */
const read = (i: number): PictureRead => ({
  v: READ_VERSION,
  seen: true,
  palette: [{ hex: i % 2 ? '#406080' : '#608040', share: 1 }],
  warmth: 0,
  contrast: 0.5,
  brightness: 0.4 + i * 0.03,
  colour: 0.4,
  light: 'day',
  shot: i % 3 ? 'medium' : 'wide',
  motion: i % 2 ? 0.8 : 0,
  moods: { adventurous: 0.8 },
  subjects: ['mountains'],
  occasions: { hike: 0.95 },
  stages: { hike: [0.9, 0.1, 0.7, 0.2, 0.98, 0.45, 0][i]! },
  quality: 0.6,
})
const photo = (i: number, r?: PictureRead): Asset =>
  makeAsset({ id: `p${i}`, kind: 'image', hasAudio: false, ...(r ? { read: r } : {}) })
const every = Array.from({ length: 7 }, (_, i) => photo(i, read(i)))

const jobs = {
  api: {
    createJob: vi.fn<JobApi['createJob']>(async () => Promise.reject(new Error('no host'))),
    job: vi.fn<JobApi['job']>(),
    cancelJob: vi.fn<JobApi['cancelJob']>(async () => undefined),
  },
  events: { on: () => () => undefined },
  pollMs: 60_000,
}
const suggest = vi.fn<NonNullable<AutoEditDeps['music']>['suggest']>(async () => [])
const deps: AutoEditDeps = {
  music: { suggest, import: async () => Promise.reject(new Error('none')) },
}

let store: EditorStoreApi
let tasks: AiTasks
const open = (assets: Asset[]) => {
  autoEditSessions.setState({ session: null })
  suggest.mockClear()
  const p = createProject({ name: 'Hike' })
  for (const a of assets)
    insertMediaClip(p, { trackId: mainTrack(p).id, asset: a, duration: sec(2) })
  store = createEditorStore()
  store.getState().load(p, assets)
  tasks = createAiTasks({ store, jobs })
}
beforeEach(() => open(every))

const edit = async (o: Partial<AutoEditOptions> = {}) => {
  startAutoEdit(
    { target: 10, vibe: 'natural', language: 'en', llm: false, packs: packsFixture(), ...o },
    deps,
    tasks,
  )
  await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull(), 6_000)
}
const choices = () => autoEditSessions.getState().session!.result.creativeChoices!
const layout = () => mainTrackLayout(store.getState().project!)
const order = () => layout().map((e) => e.clip.assetId)

it('tells what happened, with every photo and the exact length', async () => {
  await edit()
  expect(choices().ideaId).toBe('chapters')
  expect(order().toSorted()).toEqual(every.map((a) => a.id))
  expect(layout().at(-1)!.end).toBe(sec(10))
  // From the start of the trail to the evening.
  expect(['p6', 'p1', 'p3']).toContain(order()[0])
  expect(['p0', 'p4']).toContain(order().at(-1))
  // Music for the mood of the pictures.
  expect(suggest.mock.calls[0]![0].mood).toBe('inspiring')
})

it('has another idea for the same photos on "Try another", as one step', async () => {
  await edit()
  const seen = new Set([choices().ideaId])
  const first = order().join()
  expect(tryAnother(store)).toBe(true)
  seen.add(choices().ideaId)
  expect(seen.size).toBe(2)
  expect(order().join()).not.toBe(first)
  expect(order().toSorted()).toEqual(every.map((a) => a.id))
  expect(layout().at(-1)!.end).toBe(sec(10))
  store.getState().undo()
  expect(order()).toEqual(every.map((a) => a.id))
})

it('keeps to a format or an order the person chose', async () => {
  await edit({ topic: 'our hike, in order' })
  expect(choices().concepts).toBeUndefined()
  open(every)
  await edit({ words: 'make a reel but keep the order' })
  expect(choices().concepts).toBeUndefined()
  open(every)
  await edit({ trendHook: 'the view though' })
  expect(choices().concepts).toBeUndefined()
})

it('puts what the person says before what the pictures suggest', async () => {
  await edit({ words: 'make a wild reel of these' })
  expect(choices().concepts![0]!.mood).toBe('energetic')
  expect(suggest.mock.calls[0]![0].mood).toBe('energetic')
  // Their words set the mood; they are not a title.
  const texts = store.getState().project!.tracks.filter((t) => t.kind === 'text')
  expect(texts.flatMap((t) => t.clips)).toEqual([])
})

const texts = () =>
  store
    .getState()
    .project!.tracks.filter((t) => t.kind === 'text')
    .flatMap((t) => t.clips.map((c) => c.type === 'text' && c.text))
/** The same hike, up into the snow. */
const upward = every.map((a, i) => ({
  ...a,
  read: { ...a.read!, subjects: [read(i).stages.hike! > 0.65 ? 'snow' : 'forest'] },
}))

it('gives no title that only says what everybody sees, and asks no model for one', async () => {
  open(upward)
  const model = jobs.api.createJob
  model.mockClear()
  await edit({ llm: true, vibe: 'cinematic' })
  expect(texts()).toEqual([])
  expect(model.mock.calls.filter(([j]) => j.kind === 'copywriter')).toEqual([])
})

const word = (text: string, start: number, confidence: number) => ({
  text,
  start: sec(start),
  end: sec(start + 0.4),
  confidence,
  filler: false,
  emphasis: false,
})
const clip = (i: number, words: ReturnType<typeof word>[]): Asset => ({
  ...photo(i, read(i)),
  kind: 'video',
  duration: sec(8),
  hasAudio: true,
  transcript: words,
})

it('takes the noise of a café for no talk: the reel gets a form and no invented words', async () => {
  // What the recogniser really heard in two videos of a visit to a café.
  const noise = [
    clip(0, [word('Okay.', 1, 0.69)]),
    clip(6, [word('Dá', 2, 0.61), word('mais', 2.5, 0.97), word('nada.', 4, 0.49)]),
  ]
  const model = jobs.api.createJob
  for (const llm of [true, false]) {
    model.mockClear()
    open([noise[0]!, ...every.slice(1, 6), noise[1]!])
    await edit({ llm, target: 15, vibe: 'retro', language: 'auto' })
    expect(choices().concepts?.length).toBeGreaterThan(0)
    expect(texts()).toEqual([])
    expect(model.mock.calls.map(([j]) => j.kind)).not.toContain('copywriter')
  }
})

const chatting = () => ({
  store,
  jobs,
  host: { load: async () => [], append: async () => undefined, patch: async () => undefined },
  music: deps.music!,
})

it('"remove the wordings, more aesthetic, it looks like a slide show" is another edit', async () => {
  const chat = chatting()
  await edit({ topic: 'just another cup', target: 15 })
  resetChatForTests()
  expect(texts()).toEqual(['just another cup'])
  const [before, first] = [order().join(), ideasOf(store.getState().project!)[0]]
  const ask =
    'Please remove all the wordings in every frame and make it more aesthetic as well please it looks like a slide show'
  await sendChat(ask, { llm: true, packs: packsFixture() }, chat)
  await vi.waitFor(() => expect(order().join()).not.toBe(before), 6_000)
  const p = store.getState().project!
  expect(ideasOf(p)[0]).not.toBe(first)
  expect(texts()).toEqual([])
  // No filter on the photos, and the length it had.
  expect(p.look).toBeUndefined()
  expect(layout().every((e) => !e.clip.filter)).toBe(true)
  expect(layout().at(-1)!.end).toBe(sec(15))
})

it('keeps the length of an edit when a look is asked for', async () => {
  const chat = chatting()
  await edit({ target: 10 })
  resetChatForTests()
  await sendChat('make it cozy', { llm: false, packs: packsFixture() }, chat)
  expect(store.getState().project!.look).toBeDefined()
  expect(layout().at(-1)!.end).toBe(sec(10))
})

it('leaves a clip in which somebody does say something to its words', async () => {
  const said = ['Happy', 'birthday', 'Mum!'].map((t, i) => word(t, 1 + i / 2, 0.95))
  open([clip(0, said), ...every.slice(1, 6)])
  await edit({ target: 15, language: 'auto' })
  expect(autoEditSessions.getState().session!.result.creativeChoices?.concepts).toBeUndefined()
})

it('gives no title in a language it cannot write, nor over the words of the person', async () => {
  open(upward)
  await edit({ language: 'de' })
  expect(texts()).toEqual([])
  open(upward)
  await edit({ topic: 'us, up there' })
  expect(texts()).toEqual(['us, up there'])
})

it('asks for a faster song when there are many photos for the time', async () => {
  await edit({ target: 3 })
  expect(suggest.mock.calls[0]![0].targetBpm).toBe(140)
})

it('waits a moment for the last pictures the host is looking at', async () => {
  open(every.map((a, i) => (i === 6 ? photo(6) : a)))
  const done = edit()
  setTimeout(() => store.getState().upsertAsset(every[6]!), 300)
  await done
  expect(choices().ideaId).toBe('chapters')
})

it('works as before when the host cannot see pictures', async () => {
  open(every.map((a, i) => photo(i, { ...a.read!, seen: false })))
  await edit()
  expect(choices().concepts).toBeUndefined()
  expect(order().toSorted()).toEqual(every.map((a) => a.id))
})

it('follows the same ideas when a recording is shown in parts', async () => {
  const part = (start: number, i: number) => ({
    start: sec(start),
    end: sec(start + 3),
    take: 0,
    score: 0.8,
    read: read(i),
  })
  const video = makeAsset({
    id: 'v',
    kind: 'video',
    duration: sec(12),
    hasAudio: false,
    scenes: [],
    read: read(1),
    film: { v: FILM_VERSION, parts: [part(0, 1), part(6, 4)], bad: [] },
  })
  const photos = [photo(0, read(0)), photo(2, read(2)), photo(3, read(3))]
  open([video, ...photos])
  const moment = (assetId: string, start: number, i: number) => ({
    assetId,
    start: sec(start),
    end: sec(start + 2.5),
    role: i ? 'value' : 'hook',
    reason: '',
    score: 0.7,
    segment: i,
  })
  const result = {
    ranker: 'heuristic',
    target: sec(10),
    segments: 5,
    ms: 1,
    variants: [
      {
        id: 'story',
        label: 'Story',
        duration: sec(12.5),
        moments: [
          moment('v', 6, 0),
          moment('p0', 0, 1),
          moment('p2', 0, 2),
          moment('v', 0, 3),
          moment('p3', 0, 4),
        ],
      },
    ],
  }
  jobs.api.createJob.mockImplementation(async (j) => {
    if (j.kind !== 'highlights') throw new Error('no host')
    return { id: 'j', kind: j.kind, status: 'done', progress: 1, result } as unknown as Job
  })
  // A fixed seed: the project's own is random, and an idea led by colour may turn time round.
  await edit({ seed: 7919 })
  expect(choices().ideaId).toBe('pulse')
  expect(choices().concepts?.length).toBeGreaterThan(0)
  expect(choices().ideaId).toBe(choices().concepts![0]!.id)
  expect(order().toSorted()).toEqual(['p0', 'p2', 'p3', 'v', 'v'])
  expect(layout().at(-1)!.end).toBe(sec(10))
  // The trail at the start of the recording comes before the evening at its end.
  const parts = layout().flatMap((e) => (e.clip.type === 'video' ? [e.clip.in] : []))
  expect(parts).toEqual(parts.toSorted((a, b) => a - b))
  expect(tryAnother(store)).toBe(true)
  expect(order().toSorted()).toEqual(['p0', 'p2', 'p3', 'v', 'v'])
})

/** Prints of the photos and the sheets, as the host makes them. */
const paper = (): Asset[] => {
  const made = (id: string, of: Asset['paper']) =>
    makeAsset({ id, kind: 'image', hasAudio: false, width: 1000, height: 800, paper: of })
  return [
    ...PAPER_SHEETS.flatMap((n) => [
      made(sheetId(n), { as: 'sheet' }),
      made(scrapId(n), { as: 'scrap' }),
    ]),
    ...every.map((a) => made(tornId(a.id), { as: 'torn', of: a.id })),
  ]
}
const edited = async (papers: AutoEditDeps['papers'], words = 'a handmade collage') => {
  startAutoEdit(
    {
      target: 10,
      vibe: 'natural',
      language: 'en',
      llm: false,
      packs: packsFixture(),
      words,
    },
    { ...deps, ...(papers ? { papers } : {}) },
    tasks,
  )
  await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull(), 9_000)
}
const laid = () =>
  store
    .getState()
    .project!.tracks.flatMap((t) => (t.kind === 'overlay' ? t.clips : []))
    .filter((c) => 'assetId' in c && c.assetId?.startsWith('paper-'))

it('makes the reel of paper when the host has made some', async () => {
  const papers = vi.fn<NonNullable<AutoEditDeps['papers']>>(async () => paper())
  await edited(papers)
  expect(papers.mock.calls[0]![0].toSorted()).toEqual(every.map((a) => a.id))
  expect(choices().ideaId).toBe('collage')
  expect(laid().length).toBeGreaterThan(5)
})

it('does without when there is none, or it never comes', async () => {
  await edited(async () => Promise.reject(new Error('no host')))
  expect(choices().ideaId).not.toBe('collage')
  open(every)
  await edited(() => new Promise(() => undefined), 'something nice')
  expect(laid()).toEqual([])
}, 20_000)

it('says that it waits for the photos, and not for a song that is there', async () => {
  const said: string[] = []
  const off = tasks.store.subscribe((s) => said.push(s.tasks.autoedit?.message ?? ''))
  let give = () => {}
  const wait = edited(() => new Promise((r) => (give = () => r(paper()))))
  await vi.waitFor(() => expect(said.at(-1)).toBe('Cutting out your photos'), 9_000)
  give()
  await wait
  off()
})

it('does not wait for paper that another idea would beat, and stops asking for it', async () => {
  let asked: AbortSignal | undefined
  const said: string[] = []
  const off = tasks.store.subscribe((s) => said.push(s.tasks.autoedit?.message ?? ''))
  await edited((_, signal) => new Promise(() => (asked = signal)), 'something nice')
  off()
  expect(said).not.toContain('Cutting out your photos')
  expect(asked?.aborted).toBe(true)
})

it('has a new idea each time the chat is asked for more creativity', async () => {
  await edit()
  resetChatForTests()
  const chat = {
    store,
    jobs,
    host: { load: async () => [], append: async () => undefined, patch: async () => undefined },
    music: deps.music!,
  }
  const seen = [order().join()]
  const names = new Set<string>()
  for (const ask of ['make it more creative', '0 creativity', 'be more creative pls']) {
    // One after the other, as a person asks.
    // oxlint-disable-next-line no-await-in-loop
    await sendChat(ask, { llm: false, packs: packsFixture() }, chat)
    const text = store.getState().history.undoLabel
    expect(text).toMatch(/^Chat: /)
    seen.push(order().join())
    names.add(ideasOf(store.getState().project!)[0]!)
    expect(order().toSorted()).toEqual(every.map((a) => a.id))
    // The length they chose stays.
    expect(layout().at(-1)!.end).toBe(sec(10))
  }
  expect(names.size).toBe(3)
  expect(new Set(seen).size).toBeGreaterThan(2)
})
