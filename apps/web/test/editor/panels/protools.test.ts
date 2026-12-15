/**
 * Pro AI tools against the REAL core ops with a faked host: Auto zoom, caption translation,
 * shorts, Ask to edit (keyword and model plans, one undo step), cover save/render and the
 * transcript cut helpers the panel uses. Every resulting project must validate.
 */
import {
  fillerCutRanges,
  removeTimelineRanges,
  sec,
  validateProject,
  wordsCutRange,
  type Job,
  type MediaClip,
  type Project,
} from '@reelforge/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { coverRenders, renderCover, saveCover } from '@/editor/cover/cover.ts'
import { postText } from '@/editor/export/ShareStep.tsx'
import type { JobDeps, JobInput } from '@/editor/panels/ai/jobs.ts'
import { DEFAULT_CAPTION_STYLE } from '@/editor/panels/ai/launch.ts'
import {
  openShortAsProject,
  orderActions,
  readPlan,
  readShorts,
  shortsResults,
  startAsk,
  startAutoZoom,
  startShorts,
  startTranslate,
} from '@/editor/panels/ai/protools.ts'
import { createAiTasks, type AiTasks, type AiTaskId } from '@/editor/panels/ai/tasks.ts'
import type { EditorStoreApi } from '@/state/editorStore.ts'
import { api } from '@/api/index.ts'
import { makeJob, richAssets, richStore } from './helpers.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(title: string) => number>(), {
    error: vi.fn<(title: string, description?: string) => number>(),
    success: vi.fn<(title: string) => number>(),
  }),
}))

const word = (text: string, start: number, end: number, emphasis = false) => ({
  text,
  start,
  end,
  confidence: 1,
  filler: false,
  emphasis,
})

type Results = Partial<Record<Job['kind'], (input: JobInput) => unknown>>

const host = (results: Results) => {
  const calls: JobInput[] = []
  let n = 0
  const deps: JobDeps = {
    api: {
      createJob: async (input: JobInput) => {
        calls.push(input)
        return makeJob({
          id: `j${++n}`,
          kind: input.kind,
          status: 'done',
          progress: 1,
          result: results[input.kind]?.(input),
        })
      },
      job: async (id: string) => makeJob({ id, status: 'running' }),
      cancelJob: async () => undefined,
    },
    events: { on: () => () => undefined },
    pollMs: 60_000,
  }
  return { deps, calls }
}

const TRANSCRIPT = {
  words: [
    word('This', 0, sec(0.3)),
    word('is', sec(0.4), sec(0.6)),
    word('HUGE', sec(0.7), sec(1.1)),
    word('news', sec(1.2), sec(1.6)),
  ],
}

let store: EditorStoreApi
let tasks: AiTasks
const s = () => store.getState()
const project = (): Project => s().project!
const mainClips = () => project().tracks.find((t) => t.kind === 'main')!.clips as MediaClip[]
const valid = () => expect(validateProject(project())).toEqual([])

/** Waits for a task to leave `running`. */
const settle = async (id: AiTaskId) => {
  await vi.waitFor(() => expect(tasks.store.getState().tasks[id]?.status).not.toBe('running'))
  return tasks.store.getState().tasks[id]
}

const withCaptions = () =>
  s().dispatch('captions', (d) => {
    d.captions = {
      enabled: true,
      language: 'en',
      style: DEFAULT_CAPTION_STYLE,
      words: [
        word('This', 0, sec(0.3)),
        word('is', sec(0.4), sec(0.6)),
        word('HUGE', sec(0.7), sec(1.1), true),
        word('news.', sec(1.2), sec(1.6)),
        word('Second', sec(2.5), sec(2.9)),
        word('clip', sec(3), sec(3.4), true),
      ],
    }
  })

beforeEach(() => {
  store = richStore()
  shortsResults.setState({ current: null })
  coverRenders.setState({ current: null })
})

describe('auto zoom', () => {
  it('zooms on the caption emphasis in one undo step', async () => {
    withCaptions()
    const h = host({})
    tasks = createAiTasks({ store, jobs: h.deps })
    startAutoZoom({ intensity: 0.5, llm: false }, tasks)
    await vi.waitFor(() => expect(s().history.undoLabel).toBe('Auto zoom'))
    expect(mainClips().every((c) => c.autoZoom?.intensity === 0.5)).toBe(true)
    expect(mainClips()[0]!.transform.scale.keyframes.length).toBe(4)
    expect(h.calls).toEqual([]) // captions already there, no model asked
    valid()
    s().undo()
    expect(mainClips().every((c) => !c.autoZoom && !c.transform.scale.keyframes.length)).toBe(true)
  })

  it('asks the emphasis job when the model is installed and nothing is emphasised', async () => {
    withCaptions()
    s().dispatch('plain', (d) => {
      for (const w of d.captions!.words) w.emphasis = false
    })
    const h = host({ emphasis: () => ({ marks: [{ index: 3 }], chapters: [] }) })
    tasks = createAiTasks({ store, jobs: h.deps })
    startAutoZoom({ intensity: 1, llm: true }, tasks)
    await vi.waitFor(() => expect(s().history.undoLabel).toBe('Auto zoom'))
    expect(h.calls.map((c) => c.kind)).toEqual(['emphasis'])
    expect(project().captions!.words[3]!.emphasis).toBe(true)
    expect(mainClips()[0]!.autoZoom).toEqual({ intensity: 1 })
  })

  it('transcribes when there are no captions, without adding captions', async () => {
    const h = host({ transcribe: () => TRANSCRIPT })
    tasks = createAiTasks({ store, jobs: h.deps })
    startAutoZoom({ intensity: 0.5, llm: false }, tasks)
    await vi.waitFor(() => expect(s().history.undoLabel).toBe('Auto zoom'))
    expect(h.calls.some((c) => c.kind === 'transcribe')).toBe(true)
    expect(project().captions).toBeUndefined()
    expect(mainClips()[0]!.autoZoom).toBeDefined()
  })
})

describe('translate captions', () => {
  it('adds the translation as the shown track and keeps the original', async () => {
    withCaptions()
    const h = host({
      translate: (input) => ({
        lines: (input.payload as { phrases: string[] }).phrases.map((p) => `ES ${p}`),
      }),
    })
    tasks = createAiTasks({ store, jobs: h.deps })
    startTranslate('es', tasks)
    await vi.waitFor(() => expect(s().history.undoLabel).toBe('Translate captions'))
    expect(project().captions!.language).toBe('es')
    expect(project().captions!.words[0]!.text).toBe('ES')
    expect(project().captions!.words.at(-1)!.end).toBe(sec(3.4))
    expect(project().captionTracks!.map((t) => t.language)).toEqual(['en'])
    expect((h.calls[0]!.payload as { phrases: string[] }).phrases[0]).toBe('This is HUGE news.')
    valid()
  })

  it('refuses the language already shown', async () => {
    withCaptions()
    tasks = createAiTasks({ store, jobs: host({}).deps })
    startTranslate('en', tasks)
    expect((await settle('translate'))?.error).toMatch(/already in English/)
  })
})

describe('shorts', () => {
  it('reads proposals and opens one as its own trimmed project', async () => {
    const assets = richAssets()
    s().load(project(), [
      ...Object.values(assets),
      { ...assets.a1, id: 'long', duration: sec(600) },
    ])
    s().dispatch('long', (d) => {
      ;(d.tracks[0]!.clips[0] as MediaClip).assetId = 'long'
    })
    const h = host({
      transcribe: () => TRANSCRIPT,
      scenes: () => ({ scenes: [] }),
      shorts: () => ({
        shorts: [
          { start: sec(60), end: sec(90), title: 'Big news', score: 88, reason: 'Hook', hook: 'x' },
          { start: 'bad' },
        ],
      }),
    })
    tasks = createAiTasks({ store, jobs: h.deps })
    startShorts({ targetSeconds: 30, count: 4 }, tasks)
    await settle('shorts')
    const r = shortsResults.getState().current!
    expect(r.assetId).toBe('long')
    expect(r.shorts).toEqual([
      { start: sec(60), end: sec(90), title: 'Big news', score: 88, reason: 'Hook', hook: 'x' },
    ])
    expect(h.calls.find((c) => c.kind === 'shorts')?.payload).toEqual({
      assetId: 'long',
      target: sec(30),
      count: 4,
    })

    const created = { ...project(), id: 'p_short', revision: 1, captions: undefined }
    const create = vi.spyOn(api, 'createProject').mockResolvedValue(created)
    const save = vi.spyOn(api, 'saveProject').mockResolvedValue(2)
    const long = { ...assets.a1, id: 'long', duration: sec(600), transcript: TRANSCRIPT.words }
    const id = await openShortAsProject(long, r.shorts[0]!, {
      name: 'Talk · Big news',
      deviceId: 'd1',
    })
    expect(id).toBe('p_short')
    expect(create).toHaveBeenCalledWith({ name: 'Talk · Big news' })
    const saved = save.mock.calls[0]![0]
    const main = saved.tracks.find((t) => t.kind === 'main')!.clips as MediaClip[]
    expect(main.map((c) => [c.assetId, c.in, c.duration])).toEqual([['long', sec(60), sec(30)]])
    expect(save.mock.calls[0]![1]).toBe(1)
    expect(validateProject(saved)).toEqual([])
    expect(() => readShorts({})).toThrow(/unexpected shorts/)
  })
})

describe('ask to edit', () => {
  it('orders the steps cuts first and re-validates the host plan', () => {
    expect(
      orderActions([
        { op: 'zoom', intensity: 0.5 },
        { op: 'captions' },
        { op: 'length', seconds: 15 },
      ]).map((a) => a.op),
    ).toEqual(['length', 'captions', 'zoom'])
    expect(
      readPlan({
        ranker: 'llm',
        actions: [
          { op: 'zoom', intensity: 0.7 },
          { op: 'nuke' },
          { op: 'translate', language: 'de' },
        ],
      }),
    ).toEqual({
      ranker: 'llm',
      actions: [
        { op: 'zoom', intensity: 0.7 },
        { op: 'translate', language: 'de' },
      ],
    })
  })

  it('without a model: keyword plan → review → one undo step for every step', async () => {
    const h = host({
      silence: () => ({ ranges: [{ start: sec(0.5), end: sec(1) }] }),
      transcribe: () => TRANSCRIPT,
    })
    tasks = createAiTasks({ store, jobs: h.deps })
    const before = project()
    startAsk({ request: 'remove silences and add captions', llm: false }, tasks)
    const t = await settle('assist')
    expect(t?.status).toBe('review')
    expect(t?.review?.detail).toBe('1. Remove silences (tight)\n2. Add captions')
    expect(h.calls.some((c) => c.kind === 'assistant')).toBe(false)
    tasks.apply('assist')
    expect(s().history.undoLabel).toBe('Ask: remove silences and add captions')
    expect(project().captions?.words.length).toBeGreaterThan(0)
    expect(mainClips().reduce((n, c) => n + c.duration, 0)).toBeLessThan(sec(5))
    valid()
    s().undo()
    expect(project()).toEqual(before)
  })

  it('blurs the background of every clip, cleans the voice, and puts the background back', async () => {
    const h = host({ matte: () => ({}), denoise: () => ({}) })
    tasks = createAiTasks({ store, jobs: h.deps })
    const ask = async (request: string) => {
      startAsk({ request, llm: false }, tasks)
      const t = await settle('assist')
      expect(t?.error).toBeUndefined()
      tasks.apply('assist')
      valid()
    }
    await ask('blur the background and clean up my voice')
    expect(mainClips().map((c) => c.background?.mode)).toEqual(mainClips().map(() => 'blur'))
    expect(h.calls.find((c) => c.kind === 'matte')?.payload).toMatchObject({ model: 'auto' })
    expect(mainClips().some((c) => c.audio.cleanVoice)).toBe(true)
    const jobs = h.calls.length
    await ask('put the background back')
    expect(mainClips().every((c) => c.background?.mode === 'keep')).toBe(true)
    expect(h.calls).toHaveLength(jobs)
  })

  it('"back to English" shows the words as spoken, not a second translation', async () => {
    withCaptions()
    const spoken = project().captions!.words.map((w) => w.text)
    const h = host({
      translate: (input) => ({
        lines: (input.payload as { phrases: string[] }).phrases.map((p) => `ES ${p}`),
      }),
    })
    tasks = createAiTasks({ store, jobs: h.deps })
    for (const request of ['translate to spanish', 'translate the captions back to english']) {
      startAsk({ request, llm: false }, tasks)
      expect((await settle('assist'))?.error).toBeUndefined()
      tasks.apply('assist')
    }
    expect(project().captions!.words.map((w) => w.text)).toEqual(spoken)
    expect(h.calls.filter((c) => c.kind === 'translate')).toHaveLength(1)
    valid()
  })

  it('with the model: the host plan runs (zoom + hook title) and unknown asks fail clearly', async () => {
    withCaptions()
    const h = host({
      assistant: () => ({
        ranker: 'llm',
        actions: [{ op: 'hook' }, { op: 'zoom', intensity: 0.6 }],
      }),
      copywriter: () => ({ hooks: ['Wait for it'], caption: 'c', hashtags: ['#a'] }),
    })
    tasks = createAiTasks({ store, jobs: h.deps })
    startAsk({ request: 'ponle más gancho al inicio', llm: true }, tasks)
    expect((await settle('assist'))?.review?.detail).toBe(
      '1. Zoom in on key words (60 %)\n2. Stronger hook: title on the opening and a punch-in',
    )
    tasks.apply('assist')
    const texts = project()
      .tracks.flatMap((tr) => tr.clips)
      .filter((c) => c.type === 'text')
    expect(texts.some((c) => c.type === 'text' && c.text === 'Wait for it')).toBe(true)
    // The hook adds a punch-in at the very start on top of the key-word zooms.
    const keys = mainClips()[0]!.transform.scale.keyframes
    expect(keys[0]!.t).toBeLessThanOrEqual(50_000)
    expect(keys[1]!.t).toBeLessThan(sec(0.5))
    valid()

    tasks = createAiTasks({ store, jobs: host({}).deps })
    startAsk({ request: 'what is the weather', llm: false }, tasks)
    expect((await settle('assist'))?.error).toMatch(/Try "make it 15 s"/)
  })
})

describe('cover', () => {
  it('saves the cover as one undo step and renders it on the host', async () => {
    expect(saveCover({ t: sec(1), title: 'Hi', style: 'box', position: 'top' }, store)).toBe(true)
    expect(s().history.undoLabel).toBe('Set cover')
    expect(saveCover({ t: sec(1), title: 'Hi', style: 'box', position: 'top' }, store)).toBe(false)
    const h = host({ cover: () => ({ version: 42 }) })
    const flush = vi.fn<() => Promise<void>>(async () => undefined)
    const v = await renderCover('p1', project().cover, h.deps, flush)
    expect(v).toBe(42)
    expect(flush).toHaveBeenCalled()
    expect(h.calls).toEqual([{ kind: 'cover', projectId: 'p1', payload: { projectId: 'p1' } }])
    expect(coverRenders.getState().current).toMatchObject({ status: 'ready', version: 42 })
  })
})

describe('share kit and transcript helpers', () => {
  it('joins caption and hashtags into one paste-ready block', () => {
    expect(postText(' Big day ', ['#a', '#b'])).toBe('Big day\n\n#a #b')
    expect(postText('', ['#a'])).toBe('#a')
  })

  it('deleting words and fillers ripple-cuts the main track', () => {
    withCaptions()
    const words = project().captions!.words
    s().dispatch('Delete words', (d) => removeTimelineRanges(d, [wordsCutRange(words, 1, 2)]))
    expect(project().captions!.words.map((w) => w.text)).toEqual([
      'This',
      'news.',
      'Second',
      'clip',
    ])
    expect(mainClips().reduce((n, c) => n + c.duration, 0)).toBe(sec(5) - sec(0.8))
    valid()
    expect(fillerCutRanges(project().captions!.words)).toEqual([])
  })
})
