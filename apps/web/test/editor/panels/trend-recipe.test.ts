/** Cutting a reel to a trend: nothing of the person's goes missing, whatever the trend. */
import {
  insertTextClip,
  READ_VERSION,
  mainTrackLayout,
  RECIPE_REF,
  sec,
  TrendRecipe,
  type Project,
} from '@reelforge/core'
import { afterEach, describe, expect, it } from 'vitest'
import { parseTrends } from '@/editor/panels/ai/autoedit/ports.ts'
import { autoEdit } from '@/editor/panels/ai/autoedit/flow.ts'
import { autoEditSessions, remixAutoEdit } from '@/editor/panels/ai/autoedit/session.ts'
import type { FlowContext } from '@/editor/panels/ai/flows.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { makeAsset, makeProject } from '../../fixtures.ts'
import { makeJob } from './helpers.ts'

const NINE = Array.from({ length: 9 }, (_, i) => `p${i}`)
const DAY = '2026-12-18T00:00:00.000Z'

const recipe = (id: string, pacing: unknown, suits: object = {}): TrendRecipe =>
  TrendRecipe.parse({
    v: 1,
    id,
    name: id,
    platforms: ['tiktok'],
    firstSeen: DAY,
    lastSeen: DAY,
    rising: 0,
    bpm: [112, 128],
    pacing,
    text: 'none',
    suits: { kind: 'any', count: [2, 20], ...suits },
    evidence: [{ source: 'New Engen', url: 'https://newengen.com/x/', date: DAY }],
  })
const TUNNEL = recipe('tunnel', [
  { part: 'open', share: 0.1, beats: [2] },
  { part: 'build', share: 0.8, beats: [2], techniques: ['zoom-through'] },
  { part: 'close', share: 0.1, beats: [2], techniques: ['zoom-through', 'loop'] },
])
const REVEAL = recipe(
  'reveal',
  [
    { part: 'open', share: 0.3, beats: [5] },
    { part: 'peak', share: 0.4, beats: [1, 1, 2] },
    { part: 'close', share: 0.3, beats: [6] },
  ],
  { ordered: true },
)
const SOFT = recipe('soft', [
  { part: 'build', share: 0.8, beats: [4, 3], techniques: ['dissolve'] },
  { part: 'close', share: 0.2, beats: [6], techniques: ['slow-fade'] },
])

const setup = async (opts: { recipe?: TrendRecipe } = {}, feed?: TrendRecipe[], recent = false) => {
  const store = createEditorStore()
  store.getState().load(
    makeProject({
      tracks: [
        {
          id: 'main',
          kind: 'main',
          clips: NINE.map((assetId, i) => ({
            id: `c${i}`,
            type: 'image',
            assetId,
            start: sec(3 * i),
            duration: sec(3),
          })) as never,
        },
        { id: 'text', kind: 'text', clips: [] },
        { id: 'audio', kind: 'audio', clips: [] },
      ],
    }),
    NINE.map((id) =>
      makeAsset({
        id,
        kind: 'image',
        hasAudio: false,
        hasVideo: false,
        ...(feed
          ? {
              read: {
                v: READ_VERSION,
                seen: true,
                palette: [{ hex: '#d06030', share: 0.8 }],
                warmth: 0.2,
                contrast: 0.5,
                brightness: 0.6,
                colour: 0.7,
                light: 'indoor' as const,
                shot: 'close' as const,
                motion: 0.2,
                moods: { cosy: 0.7 },
                subjects: ['cat'],
                occasions: { pets: 0.9 },
                stages: {},
                quality: 0.6,
              },
            }
          : {}),
      }),
    ),
  )
  store.getState().dispatch('Add text', (d) => {
    insertTextClip(d, { text: 'Granny’s 80th', at: 0, duration: sec(3) })
  })
  let n = 0
  const ctx: FlowContext = {
    store,
    signal: new AbortController().signal,
    report: () => undefined,
    jobs: {
      api: {
        createJob: async (input) =>
          makeJob({
            id: `j${++n}`,
            kind: input.kind,
            status: 'done',
            progress: 1,
            result:
              input.kind === 'highlights'
                ? {
                    ranker: 'heuristic',
                    variants: [
                      {
                        id: 'story',
                        label: 'Story',
                        moments: NINE.map((assetId) => ({
                          assetId,
                          start: 0,
                          end: sec(1.6),
                          role: 'value',
                          reason: '',
                        })),
                      },
                    ],
                  }
                : {},
          }),
        job: async (id) => makeJob({ id, status: 'done' }),
        cancelJob: async () => undefined,
      },
      events: { on: () => () => undefined },
      pollMs: 60_000,
    },
  }
  const { result } = await autoEdit(
    ctx,
    {
      target: 15,
      vibe: 'natural',
      language: 'en',
      llm: false,
      ...opts,
    },
    {
      trends: { get: async () => parseTrends({ recipes: feed }) },
      ideas: async () => (recent ? [{ id: 'previous', idea: 'trend' }] : []),
    },
  )
  const id = store.getState().project!.id
  autoEditSessions.setState({ session: { projectId: id, result, active: 0 } })
  return store
}

const project = (s: EditorStoreApi): Project => s.getState().project!
const shots = (s: EditorStoreApi) =>
  project(s).tracks.find((t) => t.kind === 'main')!.clips as Array<{
    assetId: string
    start: number
    duration: number
    transitionIn?: { type: string }
  }>
/** Every photo once, the text and the length; a loop also ends on its opening photo. */
const whole = (s: EditorStoreApi, loops = false) => {
  const ids = shots(s).map((c) => c.assetId)
  if (loops) expect(ids.pop()).toBe(ids[0])
  expect(ids.toSorted()).toEqual(NINE)
  expect(Math.max(...mainTrackLayout(project(s)).map((e) => e.end))).toBe(sec(15))
  const texts = project(s).tracks.flatMap((t) =>
    t.clips.flatMap((c) => (c.type === 'text' ? [c.text] : [])),
  )
  expect(texts).toContain('Granny’s 80th')
}

afterEach(() => autoEditSessions.setState({ session: null }))

describe('cutting to a trend', () => {
  it('keeps every photo, the text and the length for each trend, and goes back exactly', async () => {
    const store = await setup()
    whole(store)
    const before = shots(store).map((c) => [c.assetId, c.duration])
    for (const r of [TUNNEL, REVEAL, SOFT]) {
      expect(remixAutoEdit({ recipe: r }, store)).toBe(true)
      whole(store, r === TUNNEL)
      expect(autoEditSessions.getState().session!.result.creativeChoices!.templateRef).toBe(
        RECIPE_REF + r.id,
      )
      expect(remixAutoEdit(autoEditSessions.getState().session!.previousCombination!, store)).toBe(
        true,
      )
      expect(shots(store).map((c) => [c.assetId, c.duration])).toEqual(before)
    }
  })

  it('follows the rhythm and joins of the trend, in the given order when it asks for it', async () => {
    const store = await setup()
    remixAutoEdit({ recipe: REVEAL }, store)
    const reveal = shots(store)
    expect(reveal.map((c) => c.assetId)).toEqual(NINE)
    const middle = Math.max(...reveal.slice(1, -1).map((c) => c.duration))
    expect(reveal[0]!.duration).toBeGreaterThan(middle)
    expect(reveal.at(-1)!.duration).toBeGreaterThan(middle)
    remixAutoEdit({ recipe: TUNNEL }, store)
    const joins = shots(store).map((c) => c.transitionIn?.type)
    expect(joins).toEqual([undefined, ...NINE.slice(1).map(() => 'zoomin'), undefined])
    remixAutoEdit({ recipe: SOFT }, store)
    expect(shots(store).map((c) => c.transitionIn?.type)).toEqual([
      undefined,
      ...NINE.slice(2).map(() => 'dissolve'),
      'fade',
    ])
  })

  it('automatically cuts to a current format supported by the image reads, without repeating it', async () => {
    const at = new Date().toISOString()
    const matched = {
      ...SOFT,
      firstSeen: at,
      lastSeen: at,
      suits: { ...SOFT.suits, subjects: ['cat'] },
    }
    const other = { ...matched, id: 'other', suits: { ...matched.suits, subjects: ['car'] } }
    const expired = { ...matched, id: 'old', firstSeen: '2020-01-01T00:00:00.000Z' }
    const store = await setup({}, [expired, other, matched])
    whole(store)
    expect(project(store).ideas?.had[0]).toBe('trend')
    expect(autoEditSessions.getState().session!.result.creativeChoices!.templateRef).toBe(
      'trend/soft',
    )
    expect(shots(store).at(-1)?.transitionIn?.type).toBe('fade')
    const next = await setup({}, [matched], true)
    expect(project(next).ideas?.had[0]).not.toBe('trend')
    const unrelated = await setup({}, [other, expired])
    expect(project(unrelated).ideas?.had[0]).not.toBe('trend')
    const explicit = await setup({ recipe: TUNNEL }, [matched])
    whole(explicit, true)
    expect(autoEditSessions.getState().session!.result.creativeChoices!.templateRef).toBe(
      'trend/tunnel',
    )
  })

  it('makes the first edit that way when picked right after importing', async () => {
    const store = await setup({ recipe: TUNNEL })
    whole(store, true)
    const choices = autoEditSessions.getState().session!.result.creativeChoices!
    expect(choices.templateRef).toBe('trend/tunnel')
    expect(choices.templates[0]!.from).toMatch(/^TikTok · New Engen, /)
    // One step back is the untouched import.
    store.getState().undo()
    expect(shots(store).map((c) => c.duration)).toEqual(NINE.map(() => sec(3)))
  })
})
