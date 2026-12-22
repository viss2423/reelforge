import { reelLength, sec, TemplatePreset } from '@reelforge/core'
import { expect, it, vi } from 'vitest'
import { autoEdit } from '@/editor/panels/ai/autoedit/flow.ts'
import { distinctViews, type Footage } from '@/editor/panels/ai/autoedit/visual.ts'
import { type JobApi } from '@/editor/panels/ai/jobs.ts'
import { createEditorStore } from '@/state/editorStore.ts'
import { makeAsset, makeProject, videoClip } from '../../fixtures.ts'
import { makeJob, packsFixture } from './helpers.ts'

const frame = (at: number, light: number, detail = 0.2) => ({
  at,
  light,
  detail,
  palette: Array<number>(12).fill(light),
  x: 0.5,
  y: 0.5,
})

it('requires different views in the actual selected windows, with adequate coverage', () => {
  const shots = Array.from({ length: 5 }, (_, i) => ({
    assetId: 'a',
    start: sec(i),
    end: sec(i + 1),
  }))
  const samples = [frame(0, 0.2), frame(sec(1), 0.4), frame(sec(2), 0.7)]
  expect(distinctViews(shots, { a: [...samples, frame(sec(5), 0.8)] })).toBe(false)
  expect(distinctViews(shots, { a: [...samples, frame(sec(4), 0.8)] })).toBe(true)
  expect(distinctViews(shots, { a: shots.map((s, i) => frame(s.start, 0.3 + i * 0.01)) })).toBe(
    false,
  )
})

async function cut(
  target: number,
  options: {
    two?: boolean
    flat?: boolean
    topic?: string
    manual?: boolean
    rise?: boolean
    startAt?: number
    hints?: boolean
  } = {},
) {
  const packs = packsFixture()
  const live = packs.manifests[0]!
  live.id = 'trending-live'
  live.templates = [2, 4].map((n) =>
    TemplatePreset.parse({
      id: 'social-' + n,
      name: n + ' views',
      tags: ['instagram', ...(n === 4 ? ['cut-recap'] : [])],
      slots: Array.from({ length: n }, () => ({ duration: sec(1), kind: 'video' })),
    }),
  )
  const ids = options.two ? ['a', 'b'] : ['a']
  const span = sec(target / 2)
  const shots = [0, 1, 2, 3].map((i) => ({
    assetId: ids[options.two ? Math.floor(i / 2) : 0]!,
    start: i * span,
    end: (i + 1) * span,
    role: i === 0 ? 'hook' : 'value',
    reason: 'take',
    ...(options.hints ? { sceneHint: 'other' } : {}),
  }))
  const frames: Footage = {}
  for (const [i, m] of shots.entries())
    (frames[m.assetId] ??= []).push(
      frame(
        m.start,
        options.flat ? 0.3 : [0.15, 0.55, 0.35, 0.8][i]!,
        !options.flat && i === 3 ? 1 : 0.2,
      ),
    )
  const store = createEditorStore()
  store.getState().load(
    makeProject({
      tracks: [
        {
          id: 'main',
          kind: 'main',
          clips: ids.map((assetId, i) =>
            videoClip(i * 4 * span, 4 * span, { assetId, id: 'v' + i }),
          ),
        },
      ],
    }),
    ids.map((id) =>
      makeAsset({ id, duration: 4 * span, hasAudio: false, scenes: [span, span * 2, span * 3] }),
    ),
  )
  const api: JobApi = {
    createJob: async (input) =>
      makeJob({
        id: 'j-' + input.kind,
        kind: input.kind,
        status: 'done',
        progress: 1,
        result:
          input.kind === 'highlights'
            ? {
                ranker: 'heuristic',
                variants: ['story', 'chrono'].map((id) => ({ id, label: id, moments: shots })),
              }
            : { scenes: [span, span * 2, span * 3] },
      }),
    job: async () => makeJob(),
    cancelJob: async () => undefined,
  }
  const sampleFilmstrips = vi.fn<() => Promise<Footage>>(async () => frames)
  const { result } = await autoEdit(
    {
      store,
      jobs: { api, events: { on: () => () => undefined } },
      signal: new AbortController().signal,
      report: () => undefined,
    },
    {
      target,
      packs,
      llm: false,
      vibe: 'natural',
      language: 'auto',
      ...(options.topic ? { topic: options.topic } : {}),
      ...(options.manual ? { templateRef: 'trending-live/social-2' } : {}),
    },
    {
      sampleFilmstrips,
      ...(options.rise
        ? {
            music: {
              suggest: async () => [
                {
                  id: 'song',
                  title: 'Music',
                  artist: 'Creator',
                  license: 'CC0',
                  startAt: options.startAt ?? 0,
                },
              ],
              import: async () => ({
                asset: makeAsset({ id: 'bed', kind: 'audio', duration: sec(20), hasVideo: false }),
                beats: Array.from({ length: 40 }, (_, i) => i * 500000),
                loudness: Array.from({ length: 200 }, (_, i) => (i < 60 ? -25 : -5)),
              }),
            },
          }
        : {}),
    },
  )
  expect(sampleFilmstrips).toHaveBeenCalledTimes(1)
  const original = shots.map((s) => s.start)
  expect(result.variants[1]?.plan.moments.map((m) => m.start)).toEqual(original)
  const order = result.variants[0]!.plan.moments.map((m) => m.start)
  expect(order.toSorted((a, b) => a - b)).toEqual(original)
  expect(reelLength(store.getState().project!)).toBe(sec(target))
  return { choice: result.creativeChoices!, order, original }
}

it.each([5, 15, 30, 90, 180])(
  'matches distinct windows of one silent recording to a %is live template',
  async (target) => {
    const { choice, order, original } = await cut(target)
    expect(choice.templateRef).toBe('trending-live/social-4')
    expect(choice.ideaId).toBe('loop')
    expect(order[0]).toBe(original[3])
    expect(choice.ideas.some((i) => i.id === 'drop')).toBe(true)
  },
)

it('uses a measured rise for the strongest window across two recordings with hints', async () => {
  const { choice, order, original } = await cut(10, { two: true, rise: true, hints: true })
  expect(choice.ideaId).toBe('drop')
  expect(order[2]).toBe(original[3])
})

it('ignores a rise before the selected music section', async () => {
  const { choice } = await cut(10, { rise: true, startAt: sec(8) })
  expect(choice.ideaId).toBe('loop')
})

it('preserves a manual template when there are enough samples to change it', async () => {
  const { choice, order, original } = await cut(15, { manual: true })
  expect(choice.templateRef).toBe('trending-live/social-2')
  expect(choice.ideaId).toBe('story')
  expect(order).toEqual(original)
})

it.each([{ flat: true }, { topic: 'tutorial in order' }])(
  'does not direct insufficient or ordered footage %o',
  async (options) => {
    const { choice, order, original } = await cut(15, options)
    expect(choice.ideaId).toBe('story')
    expect(order).toEqual(original)
  },
)
