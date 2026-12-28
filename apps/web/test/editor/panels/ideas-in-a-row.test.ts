/** Reel after reel, on the computer and on the phone: never the same look twice running. */
import {
  createProject,
  cutId,
  formOf,
  ideasOf,
  insertMediaClip,
  lastIdeas,
  mainTrack,
  PAPER_SHEETS,
  READ_VERSION,
  reelLength,
  scrapId,
  sec,
  sheetId,
  tornId,
  type Asset,
  type Project,
} from '@reelforge/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { chatStore, resetChatForTests, sendChat } from '@/editor/chat/chat.ts'
import { freshIdea, type CreativeChoices } from '@/editor/panels/ai/autoedit/creative.ts'
import { autoEditSessions, startAutoEdit, tryAnother } from '@/editor/panels/ai/autoedit/session.ts'
import type { JobApi } from '@/editor/panels/ai/jobs.ts'
import { createAiTasks } from '@/editor/panels/ai/tasks.ts'
import { createEditorStore } from '@/state/editorStore.ts'
import { makeAsset } from '../../fixtures.ts'
import { mainMediaClips } from '@/editor/panels/model/draft.ts'
import { packsFixture } from './helpers.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(m: string) => void>(), { error: vi.fn<(t: string) => void>() }),
}))

/** One cat, over and over: near and far, by day and in the evening, on coloured things. */
const cats: Asset[] = Array.from({ length: 10 }, (_, i) =>
  makeAsset({
    id: `p${i}`,
    kind: 'image',
    hasAudio: false,
    width: 3000,
    height: 4000,
    subject: {
      x: 0.25,
      y: 0.3,
      w: 0.5,
      h: 0.45,
      fx: 0.5,
      fy: 0.45,
      source: 'saliency',
      faces: 0,
      confidence: 0.9,
      labels: ['cat'],
    },
    read: {
      v: READ_VERSION,
      seen: true,
      palette: [{ hex: ['#d06030', '#3060c0', '#30a050'][i % 3]!, share: 0.8 }],
      warmth: 0.2,
      contrast: 0.5,
      brightness: i % 2 ? 0.85 : 0.25,
      colour: 0.7,
      light: 'indoor',
      shot: (['wide', 'medium', 'close', 'medium'] as const)[i % 4]!,
      motion: 0.2,
      moods: { cosy: 0.7, playful: 0.4 },
      subjects: ['cat'],
      occasions: { pets: 0.9 },
      stages: {},
      quality: 0.6,
      subject: { x: 0.25, y: 0.3, w: 0.5, h: 0.45 },
    },
  }),
)
const made = (id: string, paper: Asset['paper'], width: number, height: number): Asset =>
  makeAsset({ id, kind: 'image', hasAudio: false, width, height, paper: paper! })
const papers = [
  ...PAPER_SHEETS.flatMap((s) => [
    made(sheetId(s), { as: 'sheet' }, 1080, 1920),
    made(scrapId(s), { as: 'scrap' }, 1152, 672),
  ]),
  ...cats.flatMap((a) => [
    made(tornId(a.id), { as: 'torn', of: a.id }, 1000, 1300),
    made(cutId(a.id, 1), { as: 'cut', of: a.id, box: a.read!.subject! }, 800, 960),
  ]),
]
const jobs = {
  api: {
    createJob: vi.fn<JobApi['createJob']>(async () => Promise.reject(new Error('no host'))),
    job: vi.fn<JobApi['job']>(),
    cancelJob: vi.fn<JobApi['cancelJob']>(async () => undefined),
  },
  events: { on: () => () => undefined },
  pollMs: 60_000,
}
const music = { suggest: async () => [], import: async () => Promise.reject(new Error('none')) }

/** What the host has on disk: text, so that a restart changes nothing. */
let disk = new Map<string, string>()
const save = (p: Project): void => void disk.set(p.id, JSON.stringify(p))
const ideas = async () => lastIdeas([...disk.values()].map((s) => JSON.parse(s) as Project))

beforeEach(() => {
  disk = new Map()
  resetChatForTests()
  autoEditSessions.setState({ session: null })
  vi.spyOn(api, 'reelIdeas').mockImplementation(ideas)
  vi.spyOn(api, 'papers').mockResolvedValue(papers)
})
afterEach(() => vi.restoreAllMocks())

const reel = (name: string, of: readonly Asset[] = cats) => {
  const p = createProject({ name })
  for (const a of of) insertMediaClip(p, { trackId: mainTrack(p).id, asset: a, duration: sec(2) })
  const store = createEditorStore()
  store.getState().load(p, [...of])
  return store
}
type Store = ReturnType<typeof reel>
const project = (s: Store): Project => s.getState().project!
/** As the host makes it. */
const byHost = async (s: Store, vibe: 'aesthetic' | 'retro', target = 10): Promise<void> => {
  autoEditSessions.setState({ session: null })
  startAutoEdit(
    { target, vibe, language: 'en', llm: false, packs: packsFixture() },
    { music, ideas, papers: async () => papers },
    createAiTasks({ store: s, jobs }),
  )
  await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull(), 9_000)
  save(project(s))
}
const ask = async (s: Store, words: string): Promise<void> => {
  const host = { load: async () => [], append: async () => undefined, patch: async () => undefined }
  await sendChat(words, { llm: false, packs: packsFixture() }, { store: s, jobs, host, music })
  save(project(s))
}
/** All that is seen of a reel. */
const shape = (s: Store): string =>
  JSON.stringify(
    project(s).tracks.map((t) =>
      t.clips.map((c) => [
        c.type,
        c.start,
        c.duration,
        ...('assetId' in c ? [c.assetId] : []),
        ...('crop' in c ? [c.crop, c.transform] : []),
      ]),
    ),
  )
const idea = (s: Store): string => ideasOf(project(s))[0]!

it('gives twelve reels in a row at least five looks, and never the same twice running', async () => {
  const looks: string[] = []
  for (let i = 0; i < 12; i++) {
    const s = reel(`Cats ${i}`)
    // oxlint-disable no-await-in-loop -- one after the other, as they are made
    if (i % 3 === 1) await ask(s, 'edit this into a 10 second aesthetic reel')
    else await byHost(s, i % 2 ? 'retro' : 'aesthetic')
    // oxlint-enable no-await-in-loop
    looks.push(idea(s))
    // The page is loaded anew, and the computer starts again.
    if (i === 5) resetChatForTests()
  }
  expect(looks.filter((x, i) => x === looks[i + 1])).toEqual([])
  expect(new Set(looks).size).toBeGreaterThan(4)
  expect(looks).toContain('collage')
}, 60_000)

it('"more creative" is neither what the host made last nor what this reel is or was', async () => {
  const before = reel('Before')
  await byHost(before, 'aesthetic')
  const s = reel('Now')
  await byHost(s, 'aesthetic')
  const had = [idea(s)]
  expect(had).not.toContain(idea(before))
  for (const words of ['make it more creative', 'something different please, more creative']) {
    // oxlint-disable-next-line no-await-in-loop
    await ask(s, words)
    expect([idea(before), ...had]).not.toContain(idea(s))
    had.push(idea(s))
    // On another phone, which was not there.
    resetChatForTests()
  }
  // Asked for by name it is that one, also when it was only just there.
  await ask(s, 'make it a handmade collage')
  await ask(s, 'make it a more creative handmade collage')
  expect(idea(s)).toBe('collage')
}, 60_000)

it('"more creative" looks different too, not only by its name', async () => {
  const s = reel('Quick')
  await byHost(s, 'aesthetic')
  const looks = [idea(s)]
  for (let i = 0; i < 2; i++) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as they are asked for
    await ask(s, 'make it more creative')
    looks.push(idea(s))
  }
  expect(new Set(looks.map((x) => formOf(x, sec(1)))).size).toBe(3)
}, 60_000)

it('takes the idea that looks like none of those before, and by name where each has its form', () => {
  const ids = ['collage', 'chapters', 'pulse', 'daylight', 'closer', 'match', 'colours']
  const c = {
    ideaId: 'collage',
    preserveOrder: false,
    ideas: ids.map((id) => ({ id })),
    concepts: ids.map((id) => ({ id })),
  } as unknown as CreativeChoices
  const row = (each: number): string[] => {
    const had: string[] = ['collage']
    while (had.length < ids.length)
      had.unshift(freshIdea(c, had, undefined, (id) => formOf(id, each)).ideaId)
    return had.toReversed()
  }
  const quick = row(sec(0.7))
  expect(new Set(quick)).toEqual(new Set(ids))
  expect(quick.slice(0, 4)).toEqual(['collage', 'chapters', 'pulse', 'closer'])
  const forms = quick.map((id) => formOf(id, sec(0.7)))
  expect(forms.filter((x, i) => x === forms[i + 1])).toEqual([])
  expect(row(sec(2))).toEqual(ids)
})

it('another version is another idea, and the reel keeps what it has had', async () => {
  const s = reel('Cats')
  await byHost(s, 'retro')
  const first = idea(s)
  expect(tryAnother(s)).toBe(true)
  expect(idea(s)).not.toBe(first)
  expect(ideasOf(project(s))).toContain(first)
}, 30_000)

it('sees a handmade reel from before ideas were noted', async () => {
  const s = reel('Old')
  await ask(s, 'make it a handmade collage')
  const { ideas: _none, ...old } = project(s)
  save({ ...old, id: 'old' })
  disk.delete(project(s).id)
  const next = reel('New')
  await byHost(next, 'aesthetic')
  expect(idea(next)).not.toBe('collage')
}, 30_000)

it.each([1, 2, 3])(
  '%i photos: every "more creative" is another reel',
  async (n) => {
    const s = reel('Few', cats.slice(0, n))
    await byHost(s, 'aesthetic')
    const seen = [shape(s)]
    const looks = [idea(s)]
    for (let i = 0; i < 5; i++) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, as they are asked for
      await ask(s, 'make it more creative')
      seen.push(shape(s))
      looks.push(idea(s))
      // Every photo is there, in four to eight pictures, and the length is the one asked for.
      const clips = mainMediaClips(project(s))
      expect(new Set(clips.map((c) => c.assetId)).size).toBe(n)
      expect(clips.length).toBeGreaterThanOrEqual(4)
      expect(clips.length).toBeLessThanOrEqual(8)
      // Not the same picture four times over.
      expect(new Set(clips.map((c) => JSON.stringify([c.assetId, c.crop]))).size).toBeGreaterThan(n)
      expect(reelLength(project(s)) / sec(1)).toBeCloseTo(10, 1)
      if (i === 2) resetChatForTests()
    }
    expect(new Set(seen).size).toBe(seen.length)
    expect(looks.filter((x, i) => x === looks[i + 1])).toEqual([])
    expect(new Set(looks).size).toBeGreaterThanOrEqual(3)
  },
  60_000,
)

it('says so when a look asked for by name cannot be made', async () => {
  vi.spyOn(api, 'papers').mockResolvedValue([])
  const s = reel('Few', cats.slice(0, 2))
  await ask(s, 'make it a handmade collage')
  const said = () => chatStore.getState().messages.at(-1)!
  expect(JSON.stringify(said())).toContain('not enough for a handmade reel')
  await ask(s, 'edit this into a 10 second aesthetic reel')
  expect(JSON.stringify(said())).not.toContain('not enough')
}, 30_000)

it('does not blame the photos when the computer could not look at them or cut them out', async () => {
  vi.spyOn(api, 'papers').mockResolvedValue([])
  const said = () => JSON.stringify(chatStore.getState().messages.at(-1)!)
  await ask(reel('Uncut'), 'make it a handmade collage')
  expect(said()).toContain('could not cut out the photos')
  expect(said()).not.toContain('not enough')
  resetChatForTests()
  // The model that looks at pictures is not there.
  const unread = cats.map((a, i) => ({ ...a, id: `u${i}`, read: { ...a.read!, seen: false } }))
  await ask(reel('Unread', unread), 'make it a handmade collage')
  expect(said()).toContain('could not look at the photos')
  expect(said()).not.toContain('not enough')
}, 60_000)
