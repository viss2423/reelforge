import { expect, it } from 'vitest'
import { TemplatePreset } from '@reelforge/core'
import { describeFrame, sequence } from '@/editor/panels/ai/autoedit/visual.ts'
import {
  chooseCut,
  footageRoute,
  nextIdea,
  shapeVariant,
} from '@/editor/panels/ai/autoedit/creative.ts'
import { packsFixture } from './helpers.ts'
import { makeAsset } from '../../fixtures.ts'

const frame = (red: number, green: number, pattern = false) =>
  describeFrame(
    Uint8ClampedArray.from({ length: 576 }, (_, i) =>
      i % 4 === 3 ? 255 : pattern && Math.floor(i / 4) % 2 ? 255 : i % 4 === 0 ? red : green,
    ),
    0,
  )
it('keeps a related closing colour and reserves the high detail shot for the drop', () => {
  const moments = ['black', 'blue', 'peach', 'hero', 'grey'].map((assetId) => ({
    assetId,
    start: 0,
    end: 1e6,
  }))
  const frames = {
    black: [frame(0, 0)],
    blue: [frame(0, 170)],
    peach: [frame(230, 140)],
    hero: [frame(200, 42, true)],
    grey: [frame(80, 80)],
  }
  const loop = sequence(moments, frames, {}, false)
  expect(loop[0]?.assetId).toBe('hero')
  expect(loop.at(-1)?.assetId).toBe('peach')
  const drop = sequence(moments, frames, {}, true)
  expect(drop[2]?.assetId).toBe('hero')
  expect(drop.map((m) => m.assetId).toSorted()).toEqual(
    moments.map((moment) => moment.assetId).toSorted(),
  )
})
it('keeps seasonal recipe noise out of unrelated footage but honors explicit selections', () => {
  const packs = packsFixture()
  const m = packs.manifests[0]!
  m.id = 'trending-live'
  m.templates = ['HolidayRecipe', 'Weekend recap'].map((name, i) =>
    TemplatePreset.parse({
      name,
      id: 't' + i,
      trendScore: i ? 10 : 99,
      slots: [{ duration: 1e6 }, { duration: 2e6 }],
    }),
  )
  const media = [makeAsset({ kind: 'image' }), makeAsset({ kind: 'image' })]
  const opts = {
    packs,
    topic: 'the coast',
    language: 'auto',
    llm: false,
    vibe: 'natural',
    target: 10,
  }
  expect(chooseCut(opts, media, 1, 100).templateRef).toBe('trending-live/t1')
  expect(chooseCut({ ...opts, templateRef: 'trending-live/t0' }, media, 1, 100).templateRef).toBe(
    'trending-live/t0',
  )
})

it('only routes by visual context when a majority of distinct assets agree', () => {
  const a = makeAsset({ id: 'one', sceneHint: 'city' })
  const b = makeAsset({ id: 'two', sceneHint: 'landscape' })
  const c = makeAsset({ id: 'three', sceneHint: 'sport' })
  expect(footageRoute([a, a, c])).toBeUndefined()
  expect(footageRoute([a, b, c])).toMatchObject({ mood: 'cinematic' })
  expect(footageRoute([a, b, c, makeAsset({ id: 'four' })])).toBeUndefined()
})
it('bookends a travel cut with views while keeping a manual template and topic in charge', () => {
  const packs = packsFixture()
  const m = packs.manifests[0]!
  m.id = 'trending-live'
  m.templates = ['recap', 'travel'].map((tag) =>
    TemplatePreset.parse({
      id: 'social-' + tag,
      name: tag,
      tags: ['cut-' + tag, 'tiktok'],
      trendScore: 90,
      slots: [{ duration: 1e6 }, { duration: 2e6 }],
    }),
  )
  const media = [
    makeAsset({ id: 'one', sceneHint: 'food' }),
    makeAsset({ id: 'two', sceneHint: 'landscape' }),
    makeAsset({ id: 'three', sceneHint: 'city' }),
  ]
  const opts = { packs, target: 10, vibe: 'natural', llm: true, language: 'auto' }
  const choices = chooseCut(opts, media, 1, 100)
  expect(choices.templateRef).toBe('trending-live/social-travel')
  const plan = {
    moments: media.map((a) => ({ assetId: a.id, start: 0, end: 1e6 })),
    creative: { style: 'natural' as const, seed: 1 },
  }
  const assets = Object.fromEntries(media.map((a) => [a.id, a]))
  const result = shapeVariant({ id: 'a', label: 'cut', duration: 1e7, plan }, choices, assets)
  expect(result.plan.moments.map((moment) => moment.assetId)).toEqual(['three', 'one', 'two'])
  expect(chooseCut({ ...opts, topic: 'birthday' }, media, 1, 100).context).toBeUndefined()
  expect(
    chooseCut({ ...opts, templateRef: 'trending-live/social-recap' }, media, 1, 100).templateRef,
  ).toBe('trending-live/social-recap')
})

it('detects a journey within one file and retains its real asset ID and every chosen interval', () => {
  const packs = packsFixture()
  const m = packs.manifests[0]!
  m.id = 'trending-live'
  m.templates = ['recap', 'travel'].map((tag) =>
    TemplatePreset.parse({
      id: 'social-' + tag,
      name: tag,
      tags: ['cut-' + tag, 'tiktok'],
      trendScore: 90,
      slots: [{ duration: 1e6 }, { duration: 2e6 }],
    }),
  )
  const movie = makeAsset({ id: 'movie', kind: 'video', sceneHint: 'food' })
  const opts = { packs, target: 10, vibe: 'natural', llm: false, language: 'auto' }
  const hints = ['food', 'landscape', 'city', 'landscape'] as const
  const shots = hints.map((sceneHint, i) => ({
    assetId: 'movie',
    start: 3e6 * i,
    end: 3e6 * (i + 1),
    sceneHint,
  }))
  const choices = chooseCut(opts, [movie], 12, 104, shots)
  expect(choices.templateRef).toBe('trending-live/social-travel')
  expect(choices.sourceOrder).toEqual(['movie'])
  const plan = { moments: shots, creative: { style: 'natural' as const, seed: 1 } }
  const edit = shapeVariant({ id: 'a', label: 'story', duration: 1e7, plan }, choices, { movie })
  expect(edit.plan.moments.map((moment) => moment.start)).toEqual([6e6, 0, 9e6, 3e6])
  expect(edit.plan.moments.every((moment) => moment.assetId === 'movie')).toBe(true)
  expect(
    chooseCut({ ...opts, topic: 'recipe in order' }, [movie], 12, 104, shots).context,
  ).toBeUndefined()
})

it('prefers a general recap to a branded trend unless the creator requests it', () => {
  const packs = packsFixture()
  const pack = packs.manifests[0]!
  pack.id = 'trending-live'
  pack.templates = ['ChatGPT Wrapped', 'Recap'].map((name, i) =>
    TemplatePreset.parse({
      name,
      id: 'social-' + i,
      tags: ['instagram', 'cut-recap'],
      trendScore: 100 - i,
      slots: [{ duration: 1e6 }, { duration: 2e6 }],
    }),
  )
  const opts = { packs, target: 30, vibe: 'natural', llm: false, language: 'auto' }
  const clips = ['a', 'b', 'c'].map((id) => makeAsset({ id, kind: 'video' }))
  expect(chooseCut(opts, clips, 1, 100).templateRef).toBe('trending-live/social-1')
  expect(chooseCut({ ...opts, topic: 'ChatGPT' }, clips, 1, 100).templateRef).toBe(
    'trending-live/social-0',
  )
  expect(
    chooseCut({ ...opts, templateRef: 'trending-live/social-0' }, clips, 1, 100).templateRef,
  ).toBe('trending-live/social-0')
})

const holds = (ideaId: string, n: number, seconds: number, slots: number[]) => {
  const ids = Array.from({ length: n }, (_, i) => 's' + i)
  const assets = Object.fromEntries(ids.map((id) => [id, makeAsset({ id, kind: 'image' })]))
  const preset = TemplatePreset.parse({
    id: 't',
    name: 't',
    slots: slots.map((d) => ({ duration: d * 1e6 })),
  })
  const plan = {
    moments: ids.map((assetId, i) => ({ assetId, start: 0, end: 1e6, score: i === 2 ? 1 : 0.5 })),
    creative: { style: 'natural' as const, seed: 1, target: seconds * 1e6 },
  }
  const choices = {
    ideas: [],
    templates: [{ ref: 't', name: 't', preset }],
    templateRef: 't',
    ideaId,
    sourceOrder: ids,
  }
  const { creative } = shapeVariant(
    { id: 'story', label: '', duration: 0, plan },
    choices,
    assets,
  ).plan
  const ds = creative!.template!.slots.map((s) => s.duration)
  const total = ds.reduce((a, b) => a + b, 0)
  return { at: creative!.revealAt, seconds: ds.map((d) => (d / total) * seconds) }
}

it('holds only the standout shot of a beat reveal', () => {
  const { at, seconds } = holds('drop', 10, 15, [1, 1, 1, 1])
  expect(at).toBeDefined()
  const rest = seconds.filter((_, i) => i !== at)
  expect(seconds[at!]).toBeGreaterThan(1.5 * Math.max(...rest))
})

it('does not freeze the last shot of a reveal, and lets a dense opening be seen', () => {
  expect(holds('reveal', 8, 15, [1, 1, 1, 4]).seconds.at(-1)).toBeLessThan(4)
  expect(holds('story', 18, 5, [0.1, 1, 1, 1]).seconds[0]).toBeGreaterThan(0.35)
})

it('gives an even format a phrase of short and long shots', () => {
  const { seconds } = holds('story', 8, 16, [1, 1, 1, 1])
  expect(Math.max(...seconds) / Math.min(...seconds)).toBeGreaterThan(1.8)
})

it('goes through differently built cuts, unless the order is the creator’s', () => {
  const ideas = ['story', 'drop', 'loop', 'strip'].map((id) => ({ id, name: id, description: '' }))
  const choices = { ideas, templates: [], templateRef: 'none', ideaId: 'drop' }
  const seen = [choices.ideaId]
  for (let i = 0; i < 3; i++) {
    choices.ideaId = nextIdea(choices)!
    seen.push(choices.ideaId)
  }
  expect(seen).toEqual(['drop', 'loop', 'strip', 'drop'])
  expect(nextIdea({ ...choices, preserveOrder: true })).toBeUndefined()
})
