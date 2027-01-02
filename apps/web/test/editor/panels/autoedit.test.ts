/**
 * Auto Edit and the language-model tools against a fake host (jobs finish immediately with
 * canned results) and fake music/trends ports, with the real core assembler: what gets
 * analysed, what the host is asked, the resulting timeline, one undo step, variants, music
 * fallbacks, and the vibe → pack style mapping.
 */
import {
  TemplatePreset,
  deleteClips,
  insertTextClip,
  moveClip,
  origin,
  sec,
  type Asset,
  type Job,
  type Project,
} from '@reelforge/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyAutoEdit,
  autoEdit,
  buildPlan,
  fallbackHookText,
  planAutoEdit,
  speechNote,
  type AutoEditDeps,
} from '@/editor/panels/ai/autoedit/flow.ts'
import { parseTracks, parseTrends, type MusicPort } from '@/editor/panels/ai/autoedit/ports.ts'
import {
  autoEditSessions,
  remixAutoEdit,
  switchVariant,
  tryAnother,
  uploadsLanded,
} from '@/editor/panels/ai/autoedit/session.ts'
import { pickStyle, trendBoosts, vibeById } from '@/editor/panels/ai/autoedit/style.ts'
import type { FlowContext } from '@/editor/panels/ai/flows.ts'
import {
  JobFailedError,
  type JobApi,
  type JobDeps,
  type JobInput,
} from '@/editor/panels/ai/jobs.ts'
import {
  copyResults,
  insertHookText,
  startBestMoments,
  startCopywriter,
  startImproveCaptions,
} from '@/editor/panels/ai/llmtools.ts'
import { readCopy, readEmphasis, readHighlights } from '@/editor/panels/ai/results.ts'
import { createAiTasks, type AiTasks } from '@/editor/panels/ai/tasks.ts'
import { toast } from '@/components/Toast.tsx'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { flushMicrotasks, makeAsset, makeProject, videoClip } from '../../fixtures.ts'
import { makeJob, packsFixture, richStore } from './helpers.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(m: string) => void>(), { error: vi.fn<(t: string) => void>() }),
}))

const word = (text: string, start: number, end: number) => ({
  text,
  start,
  end,
  confidence: 1,
  filler: false,
  emphasis: false,
})

/** 12 words, 0.3 s apart from 0. */
const speech = (prefix: string) =>
  Array.from({ length: 12 }, (_, i) => word(`${prefix}${i}`, i * 300_000, i * 300_000 + 250_000))

type Results = Partial<Record<Job['kind'], (input: JobInput) => unknown>>

const highlightResult = (a: string, b: string) => ({
  ranker: 'llm',
  variants: [
    {
      id: 'story',
      label: 'Story',
      moments: [
        { assetId: b, start: sec(1), end: sec(2), role: 'hook', reason: 'bold claim' },
        { assetId: a, start: 0, end: sec(1.5), role: 'value', reason: 'tip' },
      ],
    },
    {
      id: 'chrono',
      label: 'In order',
      moments: [
        { assetId: a, start: 0, end: sec(1), role: 'hook', reason: 'x' },
        { assetId: b, start: 0, end: sec(1), role: 'payoff', reason: 'y' },
      ],
    },
  ],
})

const fakeHost = (results: Results) => {
  const inputs: JobInput[] = []
  let n = 0
  const api: JobApi = {
    createJob: vi.fn<JobApi['createJob']>(async (input: JobInput) => {
      inputs.push(input)
      return makeJob({
        id: `j${++n}`,
        kind: input.kind,
        status: 'done',
        progress: 1,
        result: results[input.kind]?.(input),
      })
    }),
    job: vi.fn<JobApi['job']>(async (id: string) => makeJob({ id, status: 'running' })),
    cancelJob: vi.fn<JobApi['cancelJob']>(async () => undefined),
  }
  const deps: JobDeps = { api, events: { on: () => () => undefined }, pollMs: 60_000 }
  return { deps, inputs, kinds: () => inputs.map((i) => i.kind) }
}

const baseResults = (): Results => ({
  transcribe: (i) => ({ words: speech(i.assetId ?? '') }),
  scenes: () => ({ scenes: [sec(1)] }),
  beats: () => ({ beats: Array.from({ length: 60 }, (_, k) => k * 500_000), bpm: 120 }),
  highlights: () => highlightResult('a1', 'a2'),
  copywriter: () => ({
    hooks: ['Nobody tells you this', 'B', 'C'],
    caption: 'Cap',
    hashtags: ['#a'],
  }),
  emphasis: () => ({
    marks: [{ index: 1, emoji: '🔥' }],
    chapters: [{ index: 0, title: 'Intro' }],
  }),
})

let store: EditorStoreApi
let host: ReturnType<typeof fakeHost>
const ctx = (): FlowContext => ({
  store,
  jobs: host.deps,
  signal: new AbortController().signal,
  report: () => undefined,
})
const project = () => store.getState().project!
const mainOf = (p: Project) => p.tracks.find((t) => t.kind === 'main')!.clips
const allClips = (p: Project) => p.tracks.flatMap((t) => t.clips)

beforeEach(() => {
  store = richStore()
  host = fakeHost(baseResults())
  autoEditSessions.setState({ session: null })
})

/** Makes the text over the opening one that an earlier Auto edit left. */
const earlierHook = () => {
  const p = structuredClone(project())
  allClips(p).find((c) => c.id === 'txt')!.name = 'Auto edit · hook'
  store.getState().replaceProject(p)
}

describe('Auto edit flow', () => {
  it('applies a matching live template and its song, then recuts and restores without more jobs', async () => {
    const packs = packsFixture()
    const live = packs.manifests[0]!
    live.id = 'trending-live'
    live.templates = ['portrait', 'coast'].map((id, i) =>
      TemplatePreset.parse({
        id,
        name: id,
        tags: [id],
        musicHint: { title: i ? 'Sun — Bay' : 'Other — Artist', bpm: 120 },
        slots: (i ? [1, 3] : [3, 1]).map((d) => ({ duration: sec(d) })),
      }),
    )
    const ids = ['a1', 'a2']
    store = createEditorStore()
    store.getState().load(
      makeProject({
        tracks: [
          {
            id: 'main',
            kind: 'main',
            clips: ids.map((assetId, i) => videoClip(sec(4 * i), sec(4), { assetId, id: 'v' + i })),
          },
          { id: 'audio', kind: 'audio', clips: [] },
        ],
      }),
      ids.map((id) => makeAsset({ id, duration: sec(12), hasAudio: false })),
    )
    const suggest = vi.fn<MusicPort['suggest']>(async () => [
      { id: 'song', title: 'Sun', artist: 'Bay', license: 'CC0' },
    ])
    const { result } = await autoEdit(
      ctx(),
      { target: 6, vibe: 'natural', topic: 'coast', language: 'auto', llm: true, packs },
      {
        music: {
          suggest,
          import: async () => ({
            asset: makeAsset({ id: 'bed', kind: 'audio', duration: sec(30), hasVideo: false }),
            beats: Array.from({ length: 60 }, (_, i) => i * 500000),
          }),
        },
      },
    )
    expect(result.creativeChoices?.templateRef).toBe('trending-live/coast')
    expect(suggest).toHaveBeenCalledWith(
      expect.objectContaining({ sound: expect.objectContaining({ title: 'Sun', artist: 'Bay' }) }),
      expect.anything(),
    )
    expect(result.music?.exactMatch).toBe(true)
    expect(host.inputs.find((j) => j.kind === 'highlights')?.payload).toMatchObject({
      vibe: expect.stringContaining('save strongest reveal'),
    })
    autoEditSessions.setState({ session: { projectId: project().id, result, active: 0 } })
    const order = () =>
      mainOf(project()).flatMap((c) => (c.type === 'video' ? [[c.assetId, c.duration]] : []))
    const before = order()
    expect(remixAutoEdit({ templateRef: 'missing' }, store)).toBe(false)
    expect(remixAutoEdit({ templateRef: 'trending-live/portrait', ideaId: 'reveal' }, store)).toBe(
      true,
    )
    expect(order().map((row) => row[0])).toEqual(['a1', 'a2'])
    expect(order()).not.toEqual(before)
    expect(allClips(project()).filter((c) => c.type === 'audio')).toMatchObject([
      { assetId: 'bed' },
    ])
    expect(remixAutoEdit(autoEditSessions.getState().session!.previousCombination!, store)).toBe(
      true,
    )
    expect(order()).toEqual(before)
    expect(suggest).toHaveBeenCalledTimes(1)
    store.getState().dispatch('Manual trim', (d) => {
      d.tracks[0]!.clips[0]!.duration -= 100000
    })
    expect(remixAutoEdit({ ideaId: 'contrast' }, store)).toBe(false)
    expect(store.getState().history.undoLabel).toBe('Manual trim')
  })
  it('preserves a manual change made while highlights are being prepared', async () => {
    host = fakeHost({
      ...baseResults(),
      highlights: () => {
        store.getState().dispatch('Manual trim', (draft) => {
          draft.tracks.find((track) => track.kind === 'main')!.clips[0]!.duration -= sec(0.5)
        })
        return highlightResult('a1', 'a2')
      },
    })
    await expect(
      autoEdit(ctx(), { target: 15, vibe: 'story', language: 'en', llm: false }),
    ).rejects.toThrow('The timeline changed')
    expect(mainOf(project())[0]?.duration).toBe(sec(1.5))
    expect(store.getState().history.undoLabel).toBe('Manual trim')
    expect(host.inputs.find((job) => job.kind === 'highlights')?.payload).toMatchObject({
      useLlm: false,
    })
  })

  /** Runs Auto edit with `change` made while the moments are being chosen (the first time). */
  const editedMeanwhile = async (change: (d: Project) => void) => {
    let done = false
    host = fakeHost({
      ...baseResults(),
      highlights: () => {
        if (!done) store.getState().dispatch('Chat', change)
        done = true
        const left = mainOf(project()).flatMap((c) => (c.type === 'video' ? [c.assetId] : []))
        return highlightResult('a1', left.includes('a2') ? 'a2' : 'a1')
      },
    })
    await autoEdit(ctx(), { target: 15, vibe: 'story', language: 'en', llm: false })
    return host.kinds().filter((k) => k === 'highlights').length
  }

  it('goes on when only a text was added meanwhile, and keeps that text', async () => {
    const plans = await editedMeanwhile((d) => {
      insertTextClip(d, { at: 0, duration: sec(2), text: 'Goa 2026' }).origin = origin('chat')
    })
    expect(plans).toBe(1)
    expect(store.getState().history.undoLabel).toBe('Auto edit')
    expect(allClips(project())).toContainEqual(expect.objectContaining({ text: 'Goa 2026' }))
    store.getState().undo()
    expect(allClips(project())).toContainEqual(expect.objectContaining({ text: 'Goa 2026' }))
  })

  it('goes on when a text was put over the opening by hand, and adds no hook there', async () => {
    await editedMeanwhile((d) => {
      insertTextClip(d, { at: 0, duration: sec(2), text: 'by hand' })
    })
    const opening = allClips(project()).filter((c) => c.type === 'text' && c.start < sec(1))
    expect(new Set(opening.map((c) => c.type === 'text' && c.text))).toEqual(
      new Set(['Hello', 'by hand']),
    )
  })

  it('plans anew when a clip was taken out meanwhile, and leaves it out', async () => {
    const gone = mainOf(project()).find((c) => c.type === 'video' && c.assetId === 'a2')!.id
    const plans = await editedMeanwhile((d) => {
      deleteClips(d, [gone])
    })
    expect(plans).toBe(2)
    expect(store.getState().history.undoLabel).toBe('Auto edit')
    expect(mainOf(project()).every((c) => c.type === 'video' && c.assetId === 'a1')).toBe(true)
  })

  it.each<[string, (d: Project) => void]>([
    ['the order', (d) => moveClip(d, mainOf(d)[0]!.id, { index: 1 })],
    [
      'the colours',
      (d) => {
        for (const c of mainOf(d)) if (c.type === 'video') c.adjustments.brightness = 20
      },
    ],
    [
      'the song taken off',
      (d) => {
        for (const t of d.tracks) t.clips = t.clips.filter((c) => c.type !== 'audio')
      },
    ],
  ])('stops rather than undo %s changed meanwhile', async (_name, change) => {
    await expect(editedMeanwhile(change)).rejects.toThrow('The timeline changed')
    expect(store.getState().history.undoLabel).toBe('Chat')
  })

  it('applies usable cuts without sending another model request after heuristic fallback', async () => {
    host = fakeHost({
      ...baseResults(),
      highlights: () => ({ ...highlightResult('a1', 'a2'), ranker: 'heuristic' }),
    })
    const { result, stats } = await autoEdit(ctx(), {
      target: 15,
      vibe: 'story',
      language: 'en',
      llm: true,
    })
    expect(result.ranker).toBe('heuristic')
    expect(stats.clips).toBeGreaterThan(0)
    expect(host.kinds()).not.toContain('copywriter')
  })

  it('analyses the main clips, asks for highlights + copy, and applies one undo step', async () => {
    earlierHook()
    const before = store.getState().history
    const { result, stats } = await autoEdit(ctx(), {
      target: 30,
      vibe: 'energetic',
      language: 'en',
      llm: true,
      packs: packsFixture(),
    })
    expect(new Set(host.kinds())).toEqual(
      new Set(['transcribe', 'scenes', 'beats', 'highlights', 'copywriter']),
    )
    const hl = host.inputs.find((i) => i.kind === 'highlights')!
    expect(hl.payload).toMatchObject({
      target: sec(30),
      vibe: 'energetic',
      sources: [
        { assetId: 'a1', start: 0, end: sec(2) },
        { assetId: 'a2', start: 0, end: sec(3) },
      ],
    })
    expect(result.variants.map((v) => v.id)).toEqual(['story', 'chrono'])
    const p = project()
    expect(mainOf(p).map((c) => (c.type === 'video' ? [c.assetId, c.in] : null))).toEqual([
      ['a2', sec(1)],
      ['a1', 0],
    ])
    // Somebody talks in these clips: the cuts follow the sentences, the music lies under them.
    expect(stats.beatSynced).toBe(false)
    expect(stats.musicClipId).toBe('mus')
    const hook = allClips(p).find((c) => c.type === 'text' && c.text === 'Nobody tells you this')
    expect(hook).toBeDefined()
    expect(allClips(p).some((c) => c.type === 'text' && c.text === 'Hello')).toBe(false)
    expect(p.captions?.words.length).toBeGreaterThan(0)
    expect(p.captions?.styleRef).toBe('trend/hormozi')
    expect(store.getState().history.undoLabel).toBe('Auto edit')
    store.getState().undo()
    expect(store.getState().history.canUndo).toBe(before.canUndo)
  })

  it('works without the language model: no copywriter, hook text from the hook moment', async () => {
    const r = await planAutoEdit(ctx(), { target: 15, vibe: 'fun', language: 'auto', llm: false })
    expect(host.kinds()).not.toContain('copywriter')
    expect(r.variants[0]!.plan.hookText?.text).toBe('a23 a24 a25 a26')
  })

  it('asks no model for words when nothing is said and nobody wants any', async () => {
    const opts = { target: 5, vibe: 'fun', language: 'en', llm: true } as const
    host = fakeHost({ ...baseResults(), transcribe: () => ({ words: [] }) })
    const r = await planAutoEdit(ctx(), opts)
    expect(host.kinds()).not.toContain('copywriter')
    expect(r.variants[0]!.plan.hookText).toBeUndefined()
    await planAutoEdit(ctx(), { ...opts, words: 'with a title' })
    expect(host.kinds()).toContain('copywriter')
  })

  it('asks for cut-outs last, after the jobs the edit waits for, and not for a talking reel', async () => {
    const opts = { target: 5, vibe: 'fun', language: 'en', llm: true } as const
    const asked: string[][] = []
    const cutOut = () => void asked.push(host.kinds())
    await planAutoEdit(ctx(), opts, { cutOut })
    expect(asked).toEqual([])
    host = fakeHost({ ...baseResults(), transcribe: () => ({ words: [] }) })
    await planAutoEdit(ctx(), { ...opts, topic: 'a day out' }, { cutOut })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('copywriter')
    expect(host.kinds()).toEqual(asked[0])
  })

  it('uses the visual ranker on silent video and keeps language ranking for an explicit topic', async () => {
    store = createEditorStore()
    store.getState().load(
      makeProject({
        tracks: [{ id: 'main', kind: 'main', clips: [videoClip(0, sec(4), { assetId: 'a1' })] }],
      }),
      [makeAsset({ id: 'a1', duration: sec(10), hasAudio: false })],
    )
    host = fakeHost({ ...baseResults(), highlights: () => highlightResult('a1', 'a1') })
    const opts = { target: 5, vibe: 'natural', language: 'en', llm: true }
    await planAutoEdit(ctx(), opts)
    await planAutoEdit(ctx(), { ...opts, topic: 'a weekend away' })
    expect(host.inputs.filter((i) => i.kind === 'highlights').map((i) => i.payload)).toMatchObject([
      { useLlm: false },
      { useLlm: true },
    ])
  })

  it('uses the scene consensus for automatic music while preserving a manual mood', async () => {
    const ids = ['a1', 'a2', 'a3']
    store = createEditorStore()
    store.getState().load(
      makeProject({
        tracks: [
          {
            id: 'main',
            kind: 'main',
            clips: ids.map((assetId, i) => videoClip(i * sec(4), sec(4), { assetId, id: 'v' + i })),
          },
        ],
      }),
      ids.map((id) => makeAsset({ id, duration: sec(10), hasAudio: false, sceneHint: 'sport' })),
    )
    const suggest = vi.fn<MusicPort['suggest']>(async () => [])
    const deps = {
      music: {
        suggest,
        import: async () => {
          throw Error('no track')
        },
      },
    }
    const opts = { target: 10, vibe: 'natural', language: 'en', llm: true }
    await planAutoEdit(ctx(), opts, deps)
    await planAutoEdit(ctx(), { ...opts, music: { mood: 'lofi' } }, deps)
    expect(suggest.mock.calls.map(([request]) => request.mood)).toEqual(['energetic', 'lofi'])
  })

  it('adds music from the library when the project has none (vibe mood, energetic section)', async () => {
    store = createEditorStore()
    const a1 = makeAsset({ id: 'a1', duration: sec(10), hasAudio: false })
    store.getState().load(
      makeProject({
        tracks: [
          { id: 'main', kind: 'main', clips: [videoClip(0, sec(4), { assetId: 'a1' })] },
          { id: 'audio', kind: 'audio', clips: [] },
        ],
      }),
      [a1],
    )
    host = fakeHost({ ...baseResults(), highlights: () => highlightResult('a1', 'a1') })
    const song: Asset = makeAsset({
      id: 'song',
      kind: 'audio',
      duration: undefined,
      hasVideo: false,
    })
    const suggest = vi.fn<MusicPort['suggest']>(async () => [
      { id: 't1', title: 'Hype', bpm: 128, startAt: sec(8) },
    ])
    const music: MusicPort = {
      suggest,
      import: vi.fn<MusicPort['import']>(async () => ({ asset: song })),
    }
    const deps: AutoEditDeps = {
      music,
      waitForAsset: async (a) => ({ ...a, duration: sec(60) }),
    }
    const { result, stats } = await autoEdit(
      ctx(),
      { target: 15, vibe: 'energetic', language: 'auto', llm: false },
      deps,
    )
    expect(suggest).toHaveBeenCalledWith(
      {
        mood: 'energetic',
        order: 'trend',
        duration: sec(15),
        hasSpeech: false,
        limit: 5,
        fast: true,
        analyze: 0,
      },
      expect.anything(),
    )
    expect(host.kinds()).not.toContain('transcribe') // no audio on the clip
    expect(host.inputs.find((i) => i.kind === 'beats')?.assetId).toBe('song')
    expect(result.music).toEqual({ title: 'Hype', id: 't1', imported: true })
    expect(result.musicChoices?.map((t) => t.id)).toContain('t1')
    const m = allClips(project()).find((c) => c.id === stats.musicClipId)
    expect(m).toMatchObject({
      type: 'audio',
      assetId: 'song',
      in: sec(8),
      start: 0,
      duckUnderVoice: false,
    })
  })

  it.each(['drop', 'start'] as const)(
    '"Swap song" keeps the %s setting and replaces the bed across variants in one undo step',
    async (start) => {
      store = createEditorStore()
      store.getState().load(
        makeProject({
          tracks: [
            { id: 'main', kind: 'main', clips: [videoClip(0, sec(4), { assetId: 'a1' })] },
            { id: 'audio', kind: 'audio', clips: [] },
          ],
        }),
        [makeAsset({ id: 'a1', duration: sec(10), hasAudio: false })],
      )
      host = fakeHost({ ...baseResults(), highlights: () => highlightResult('a1', 'a1') })
      const songs: Record<string, Asset> = {
        t1: makeAsset({ id: 'song1', kind: 'audio', duration: sec(60), hasVideo: false }),
        t2: makeAsset({ id: 'song2', kind: 'audio', duration: sec(60), hasVideo: false }),
      }
      const beats = Array.from({ length: 100 }, (_, i) => i * 500_000)
      const deps: AutoEditDeps = {
        music: {
          suggest: async () => [
            { id: 'missing', title: 'Gone' },
            { id: 'silent', title: 'No audio' },
            { id: 't1', title: 'Hype', bpm: 120 },
            { id: 't2', title: 'Calm', bpm: 90 },
          ],
          import: async (t) => {
            if (t.id === 'missing') throw new Error('No longer available')
            if (t.id === 'silent') return { asset: makeAsset({ kind: 'video', hasAudio: false }) }
            return {
              asset: songs[t.id]!,
              beats,
              section: t.id === 't1' ? { start: 0, end: sec(15) } : { start: sec(6), end: sec(21) },
            }
          },
        },
      }
      const tasks: AiTasks = createAiTasks({ store, jobs: host.deps })
      const { startAutoEdit, swapSong } = await import('@/editor/panels/ai/autoedit/session.ts')
      startAutoEdit(
        { target: 15, vibe: 'energetic', language: 'en', llm: false, music: { start } },
        deps,
        tasks,
      )
      await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull())
      const s = autoEditSessions.getState().session!
      // Only the playable winner and the untried option remain after two failed imports.
      expect(s.result.musicChoices?.map((t) => t.id)).toEqual(['t1', 't2'])
      const before = project()
      const stall = new AbortController()
      const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(stall.signal)
      try {
        swapSong(
          s.result.musicChoices![1]!,
          store,
          {
            ...deps,
            music: {
              suggest: vi.fn<MusicPort['suggest']>(),
              import: (_track, signal) =>
                new Promise<never>((_, reject) =>
                  signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }),
                ),
            },
          },
          tasks,
        )
        await vi.waitFor(() => expect(timeout).toHaveBeenCalledWith(30_000))
        stall.abort()
        await vi.waitFor(() =>
          expect(tasks.store.getState().tasks.autoedit?.error).toMatch(/too long/),
        )
        expect(project()).toBe(before)
        expect(autoEditSessions.getState().session).toBe(s)
      } finally {
        timeout.mockRestore()
      }
      swapSong(s.result.musicChoices![1]!, store, deps, tasks)
      await vi.waitFor(() =>
        expect(autoEditSessions.getState().session?.result.music?.id).toBe('t2'),
      )
      const beds = () => allClips(project()).filter((c) => c.type === 'audio' && c.role === 'music')
      expect(beds()).toMatchObject([{ assetId: 'song2', in: start === 'drop' ? sec(6) : 0 }])
      expect(switchVariant(1, store)).toBe(true)
      expect(beds()).toMatchObject([{ assetId: 'song2', in: start === 'drop' ? sec(6) : 0 }])
      expect(store.getState().history.undoLabel).toBe('Auto edit')
      store.getState().undo()
      expect(allClips(project()).filter((c) => c.type === 'audio')).toEqual([])
    },
  )

  it('asks for trend-matched music and reports the trending sound for posting', async () => {
    store = createEditorStore()
    store.getState().load(
      makeProject({
        tracks: [{ id: 'main', kind: 'main', clips: [videoClip(0, sec(4), { assetId: 'a1' })] }],
      }),
      [makeAsset({ id: 'a1', duration: sec(10), hasAudio: false })],
    )
    host = fakeHost({ ...baseResults(), highlights: () => highlightResult('a1', 'a1') })
    const suggest = vi.fn<MusicPort['suggest']>(async () => [])
    const trends = parseTrends({
      sounds: [
        { name: 'Midnight Run', artist: 'Kora', bpm: 140, genre: 'phonk', mood: 'dark', energy: 3 },
      ],
    })!
    const r = await planAutoEdit(
      ctx(),
      { target: 15, vibe: 'fun', language: 'auto', llm: false },
      {
        music: { suggest, import: vi.fn<MusicPort['import']>() },
        trends: { get: async () => trends },
      },
    )
    expect(suggest).toHaveBeenCalledWith(
      expect.objectContaining({ order: 'trend', duration: sec(15), hasSpeech: false }),
      expect.anything(),
    )
    expect(r.trendingSound).toEqual({
      name: 'Midnight Run',
      artist: 'Kora',
      bpm: 140,
      genre: 'phonk',
      mood: 'dark',
      energy: 1,
    })
    expect(r.notes).toContain('no matching music found')
  })

  it('keeps going when the music library fails', async () => {
    store = createEditorStore()
    store.getState().load(
      makeProject({
        tracks: [{ id: 'main', kind: 'main', clips: [videoClip(0, sec(4), { assetId: 'a1' })] }],
      }),
      [makeAsset({ id: 'a1', duration: sec(10) })],
    )
    host = fakeHost({ ...baseResults(), highlights: () => highlightResult('a1', 'a1') })
    const music: MusicPort = {
      suggest: async () => Promise.reject(new Error('down')),
      import: vi.fn<MusicPort['import']>(),
    }
    const { result } = await autoEdit(
      ctx(),
      { target: 15, vibe: 'fun', language: 'auto', llm: false },
      { music },
    )
    expect(result.notes).toContain('music library unavailable')
    expect(mainOf(project())).toHaveLength(2)
  })

  it('edits on without the speech of a clip the host could not transcribe, and says so', async () => {
    const { api } = host.deps
    host.deps.api = {
      ...api,
      createJob: async (input) => {
        const job = await api.createJob(input)
        return input.kind === 'transcribe' && input.assetId === 'a2'
          ? { ...job, status: 'failed', error: 'no whisper model installed — run `pnpm bootstrap`' }
          : job
      },
    }
    const tasks: AiTasks = createAiTasks({ store, jobs: host.deps })
    const { startAutoEdit } = await import('@/editor/panels/ai/autoedit/session.ts')
    startAutoEdit({ target: 30, vibe: 'natural', language: 'en', llm: false }, {}, tasks)
    await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull())
    expect(store.getState().history.undoLabel).toBe('Auto edit')
    expect(new Set(mainOf(project()).map((c) => c.type === 'video' && c.assetId))).toEqual(
      new Set(['a1', 'a2']),
    )
    // The clip that could be read keeps its captions.
    expect(project().captions?.words.length).toBeGreaterThan(0)
    await vi.waitFor(() =>
      expect(vi.mocked(toast)).toHaveBeenLastCalledWith(
        expect.stringContaining('speech in 1 of 2 videos could not be read, so no captions there'),
        expect.anything(),
      ),
    )
    expect(tasks.store.getState().tasks.autoedit).toBeUndefined()
  })

  it('edits when no speech, shots or beats can be read at all', async () => {
    const { api } = host.deps
    host.deps.api = {
      ...api,
      createJob: async (input) => {
        const job = await api.createJob(input)
        return ['transcribe', 'scenes', 'beats'].includes(input.kind)
          ? { ...job, status: 'failed', error: 'x is not installed — run `pnpm bootstrap`' }
          : job
      },
    }
    const edit = async (words?: string) => {
      const o = { target: 30, vibe: 'natural', language: 'en', llm: false }
      return (await autoEdit(ctx(), { ...o, ...(words ? { words } : {}) })).result
    }
    // Nobody asked for captions: nothing is said of them.
    expect(speechNote(await edit())).toBeUndefined()
    expect(speechNote(await edit('calm, with captions'))).toBe(
      'speech could not be read, so no captions',
    )
    expect(store.getState().history.undoLabel).toBe('Auto edit')
  })

  it('never tells the person on the phone to run a command', () => {
    const said = (error: string) => new JobFailedError(makeJob({ status: 'failed', error })).message
    expect(said('no whisper model installed — run `pnpm bootstrap`')).toBe(
      'No whisper model installed on the computer that runs ReelForge',
    )
    expect(
      said('The local AI model is not installed — run `pnpm bootstrap` on the host computer'),
    ).toBe('The local AI model is not installed on the computer that runs ReelForge')
    expect(said('ffmpeg exited with code 1')).toBe('ffmpeg exited with code 1')
  })

  it('refuses an empty timeline', async () => {
    store = createEditorStore()
    store.getState().load(makeProject({ tracks: [{ id: 'main', kind: 'main', clips: [] }] }), [])
    await expect(
      planAutoEdit(ctx(), { target: 15, vibe: 'fun', language: 'auto', llm: false }),
    ).rejects.toThrow(/Add some clips/)
  })

  it('switches variants in place of the Auto edit step, and refuses after later edits', async () => {
    const tasks: AiTasks = createAiTasks({ store, jobs: host.deps })
    const { startAutoEdit } = await import('@/editor/panels/ai/autoedit/session.ts')
    startAutoEdit({ target: 30, vibe: 'energetic', language: 'en', llm: true }, {}, tasks)
    await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull())
    expect(switchVariant(1, store)).toBe(true)
    expect(mainOf(project()).map((c) => (c.type === 'video' ? c.assetId : ''))).toEqual([
      'a1',
      'a2',
    ])
    expect(store.getState().history.undoLabel).toBe('Auto edit')
    store.getState().undo()
    expect(mainOf(project()).map((c) => c.id)).toEqual(['v1', 'v2']) // single step back to the original
    store.getState().redo()
    store.getState().dispatch('Rename', (d) => {
      d.name = 'x'
    })
    expect(switchVariant(0, store)).toBe(false)
  })

  it('builds plans: hard cuts under speech, bar cuts and ducking with speech', () => {
    const style = pickStyle(packsFixture(), vibeById('energetic'))
    const plan = buildPlan({
      moments: [{ assetId: 'a1', start: 0, end: sec(1), role: 'hook', reason: '' }],
      style,
      vibe: vibeById('energetic'),
      transcripts: { a1: speech('w') },
      hasSpeech: true,
      language: 'en',
      hookText: 'Hi',
      music: { clipId: 'mus', beats: [sec(1)] },
    })
    expect(plan.music).toMatchObject({ every: 4, duck: true, volume: 0.6 })
    expect(plan.transition?.every).toBe(3)
    expect(plan.captions?.language).toBe('en')
    expect(plan.hookText).toMatchObject({ text: 'Hi', presetRef: expect.any(String) })
    expect(fallbackHookText(undefined, {}, ' Lisbon ')).toBe('Lisbon')
  })

  it('"Try another" re-applies the same style with a new seed, still one undo step', async () => {
    earlierHook()
    const tasks: AiTasks = createAiTasks({ store, jobs: host.deps })
    const { startAutoEdit } = await import('@/editor/panels/ai/autoedit/session.ts')
    startAutoEdit(
      { target: 30, vibe: 'energetic', language: 'en', llm: true, packs: packsFixture() },
      {},
      tasks,
    )
    await vi.waitFor(() => expect(autoEditSessions.getState().session).not.toBeNull())
    const before = autoEditSessions.getState().session!
    expect(before.result.style).toBe('energetic')
    const jobs = host.inputs.length
    expect(tryAnother(store)).toBe(true)
    // No new host work: the plan is re-seeded locally.
    expect(host.inputs.length).toBe(jobs)
    const after = autoEditSessions.getState().session!
    const was = before.result.variants[0]!.plan.creative!.seed
    const now = after.result.variants[0]!.plan.creative!.seed
    // The next seed that changes the picture (within a few).
    expect(now - was).toBeGreaterThanOrEqual(1)
    expect(now - was).toBeLessThanOrEqual(8)
    // The copywriter's next hook leads.
    const hook = allClips(project()).find((c) => c.type === 'text' && c.start === 0)
    expect(hook?.type === 'text' && hook.text).toBe('B')
    expect(store.getState().history.undoLabel).toBe('Auto edit')
    store.getState().undo()
    expect(mainOf(project()).map((c) => c.id)).toEqual(['v1', 'v2'])
  })

  it('starts ranking and beat energy without waiting for trend metadata', async () => {
    let release!: () => void
    const gate = new Promise<undefined>((resolve) => {
      release = () => resolve(undefined)
    })
    const waveform = vi.fn<NonNullable<AutoEditDeps['waveform']>>(async () => ({
      bucketUs: 100000,
      peaks: [],
    }))
    const plan = planAutoEdit(
      ctx(),
      { target: 15, vibe: 'story', language: 'en', llm: false },
      { trends: { get: () => gate }, waveform },
    )
    try {
      await vi.waitFor(() => {
        expect(host.kinds()).toContain('highlights')
        expect(waveform).toHaveBeenCalled()
      })
    } finally {
      release()
    }
    await plan
  })

  it('reads the music loudness from its waveform for the rhythm', async () => {
    const waveform = vi.fn<NonNullable<AutoEditDeps['waveform']>>(async () => ({
      bucketUs: 10_000,
      peaks: Array.from({ length: 6000 }, (_, k) => (k < 3000 ? 5 : 90) * (k % 2 ? 1 : -1)),
    }))
    const r = await planAutoEdit(
      ctx(),
      { target: 15, vibe: 'chill', language: 'en', llm: false, seed: 9 },
      { waveform },
    )
    expect(waveform).toHaveBeenCalledWith('music', expect.anything())
    const c = r.variants[0]!.plan.creative!
    expect(c).toMatchObject({ style: 'chill', seed: 9, target: sec(15) })
    expect(c.energy).toHaveLength(60)
    expect(c.energy![0]).toBeLessThan(c.energy![59]!)
  })

  it('knows when Home uploads have landed', () => {
    expect(uploadsLanded('p1', project())).toBe(true)
    expect(uploadsLanded('other', project())).toBe(false)
  })

  it('applyAutoEdit applies a variant directly', async () => {
    const r = await planAutoEdit(ctx(), {
      target: 30,
      vibe: 'cinematic',
      language: 'en',
      llm: true,
    })
    const stats = applyAutoEdit(store, r, r.variants[1]!)
    expect(stats.clips).toBe(2)
  })

  it('optionally renders Clean voice for talking footage and switches it on in the same step', async () => {
    const r = await planAutoEdit(ctx(), {
      target: 30,
      vibe: 'cinematic',
      language: 'en',
      llm: false,
      cleanVoice: true,
    })
    const denoised = host.inputs.filter((i) => i.kind === 'denoise').map((i) => i.assetId)
    expect(denoised.length).toBeGreaterThan(0)
    const byId = (a: string | undefined, b: string | undefined) => (a ?? '').localeCompare(b ?? '')
    expect(r.cleanVoice?.toSorted(byId)).toEqual(denoised.toSorted(byId))
    applyAutoEdit(store, r, r.variants[0]!)
    const main = mainOf(project()).filter((c) => c.type === 'video')
    expect(main.length).toBeGreaterThan(0)
    for (const c of main) expect(c.type === 'video' && c.audio.cleanVoice).toBe(true)
    expect(store.getState().history.undoLabel).toBe('Auto edit')
    // Off by default.
    host.inputs.length = 0
    const plain = await planAutoEdit(ctx(), {
      target: 30,
      vibe: 'cinematic',
      language: 'en',
      llm: false,
    })
    expect(plain.cleanVoice).toBeUndefined()
    expect(host.inputs.some((i) => i.kind === 'denoise')).toBe(false)
  })
})

describe('vibe styles and trends', () => {
  it('maps vibes to pack items and lets the newest trend template win', () => {
    const packs = packsFixture()
    // Old vibe ids still work (trend links): talking → Story; aesthetic is a style now.
    expect(vibeById('talking').id).toBe('story')
    expect(vibeById('aesthetic').id).toBe('aesthetic')
    const talking = pickStyle(packs, vibeById('talking'))
    expect(talking.transition).toBeUndefined()
    expect(talking.filter).toBeUndefined()
    const energetic = pickStyle(packs, vibeById('energetic'))
    expect(energetic.transition?.type).toBe('whip')
    expect(energetic.filter?.ref).toBeDefined()
    const trends = parseTrends({
      topics: ['gym', { name: 'travel', vibe: 'cinematic' }],
      templates: [
        { id: 'old', tags: ['beat'], captionStyle: 'trend/hormozi', createdAt: '2026-11-01' },
        {
          ref: 'new',
          tags: ['energy'],
          captionStyle: 'trend/clean',
          filter: 'extra/film',
          createdAt: '2026-11-20',
          musicHint: { title: 'x', bpm: 140 },
        },
        { tags: ['nothing'] },
      ],
    })!
    expect(trends.topics).toEqual([{ name: 'gym' }, { name: 'travel', vibe: 'cinematic' }])
    expect(trends.templates.map((t) => t.ref)).toEqual(['old', 'new'])
    const boosts = trendBoosts(trends, vibeById('energetic'))
    expect(boosts.get('trend/clean')).toBe(100)
    const styled = pickStyle(packs, vibeById('energetic'), trends)
    expect(styled.caption.ref).toBe('trend/clean')
    expect(styled.filter?.ref).toBe('extra/film')
    expect(vibeById('nope').id).toBe('energetic')
  })

  it('parses music suggestions leniently', () => {
    expect(
      parseTracks({
        tracks: [{ id: 't', name: 'Song', bpm: 120, energyStart: 5 }, { title: 'no id' }],
      }),
    ).toEqual([{ id: 't', title: 'Song', bpm: 120, startAt: 5 }])
    expect(parseTracks([{ id: 'x' }])).toEqual([{ id: 'x', title: 'Track' }])
    expect(parseTracks(null)).toEqual([])
    expect(parseTrends('nope')).toBeUndefined()
  })
})

describe('result readers', () => {
  it('read highlights, copy and emphasis defensively', () => {
    const h = readHighlights({
      ranker: 'x',
      variants: [
        {
          moments: [
            { assetId: 'a', start: 0, end: 5, role: 'odd' },
            { assetId: 'a', start: 5, end: 1 },
          ],
        },
        { moments: [] },
      ],
    })
    expect(h).toEqual({
      ranker: 'heuristic',
      variants: [
        {
          id: 'v0',
          label: 'Version 1',
          duration: 5,
          moments: [{ assetId: 'a', start: 0, end: 5, role: 'value', reason: '' }],
        },
      ],
    })
    expect(() => readHighlights({ variants: [] })).toThrow(/unexpected highlights/)
    const box = { x: 0.1, y: 0.1, w: 0.6, h: 0.8 }
    const looks = readHighlights({
      variants: [{ moments: [{ assetId: 'a', start: 0, end: 5 }] }],
      seen: [
        { assetId: 'a', at: 1, focus: { x: 0.4, y: 0.5, box, head: box, cut: true, extra: 1 } },
        { assetId: 'a', at: 2, focus: { x: 0.4, y: 0.5, box, head: { x: 7 } } },
        { assetId: 'a', at: 3 },
        { at: 4 },
        { assetId: 'a', at: 'late' },
      ],
    }).seen
    expect(looks).toEqual([
      { assetId: 'a', at: 1, focus: { x: 0.4, y: 0.5, box, head: box, cut: true } },
      { assetId: 'a', at: 2, focus: { x: 0.4, y: 0.5, box } },
      { assetId: 'a', at: 3 },
    ])
    expect(readCopy({ hooks: ['a', 3, ''], caption: 1, hashtags: ['#x'] })).toEqual({
      hooks: ['a'],
      caption: '',
      hashtags: ['#x'],
    })
    expect(() => readCopy({ hooks: [] })).toThrow(/unexpected copywriter/)
    expect(
      readEmphasis({
        marks: [{ index: 2, emoji: '' }, { index: -1 }],
        chapters: [{ index: 0, title: ' A ' }, { index: 1 }],
      }),
    ).toEqual({
      marks: [{ index: 2 }],
      chapters: [{ index: 0, title: 'A' }],
    })
  })
})

describe('LLM tools', () => {
  let tasks: AiTasks
  beforeEach(() => {
    tasks = createAiTasks({ store, jobs: host.deps })
    copyResults.setState({ current: null })
  })

  it('best moments: review, then one undo step', async () => {
    startBestMoments(15, tasks)
    await vi.waitFor(() => expect(tasks.store.getState().tasks.highlights?.status).toBe('review'))
    expect(tasks.store.getState().tasks.highlights?.review?.summary).toMatch(
      /2 moments · 2\.5 s · picked by AI/,
    )
    tasks.apply('highlights')
    expect(store.getState().history.undoLabel).toBe('Auto-cut best moments')
    expect(mainOf(project())).toHaveLength(2)
  })

  it('copywriter stores the copy; hook text inserts as a text clip', async () => {
    startCopywriter(tasks)
    await vi.waitFor(() =>
      expect(copyResults.getState().current?.copy.hooks[0]).toBe('Nobody tells you this'),
    )
    insertHookText('Nobody tells you this', packsFixture(), store)
    const t = allClips(project()).find(
      (c) => c.type === 'text' && c.text === 'Nobody tells you this',
    )
    expect(t).toMatchObject({ start: 0 })
    // A second hook replaces the first; the text the creator typed ("Hello") stays.
    insertHookText('watch till the end', packsFixture(), store)
    const atStart = allClips(project()).filter((c) => c.type === 'text' && c.start < 500_000)
    expect(atStart.map((c) => c.type === 'text' && c.text)).toEqual(['Hello', 'watch till the end'])
  })

  it('improve captions: needs captions, then applies emphasis and chapters', async () => {
    startImproveCaptions({ chapters: true }, tasks)
    await vi.waitFor(() => expect(tasks.store.getState().tasks.emphasis?.status).toBe('error'))
    store.getState().dispatch('caps', (d) => {
      d.captions = {
        enabled: true,
        language: 'en',
        words: speech('w'),
        style: pickStyle(undefined, vibeById('fun')).caption.style,
      }
    })
    startImproveCaptions({ chapters: true }, tasks)
    await vi.waitFor(() => expect(tasks.store.getState().tasks.emphasis?.status).toBe('review'))
    tasks.apply('emphasis')
    await flushMicrotasks()
    const words = project().captions!.words
    expect(words[1]).toMatchObject({ emphasis: true, emoji: '🔥' })
    expect(project().markers.some((m) => m.label === 'Intro')).toBe(true)
  })
})
