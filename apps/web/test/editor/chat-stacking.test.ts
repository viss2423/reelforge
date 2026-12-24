/**
 * End to end through the reel chat (sendChat → the keyword reading → one dispatch): once a
 * reel is Auto edited, every later request changes that edit, it never adds a second layer
 * on top (two hooks, a second music bed, motion on motion, mixed transitions, a look on a
 * look). The same absolute request twice changes the reel once.
 */
import {
  insertMediaClip,
  insertMusicClip,
  originOf,
  reelLength,
  sec,
  textOverlaps,
  textSpans,
  validateProject,
  type AudioClip,
  type AutoEditPlan,
  type MediaClip,
  type Project,
} from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatStore, resetChatForTests, sendChat, type ChatDeps } from '@/editor/chat/chat.ts'
import { applyAutoEdit } from '@/editor/panels/ai/autoedit/flow.ts'
import type { MusicPort } from '@/editor/panels/ai/autoedit/ports.ts'
import { createEditorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { makeAsset, makeProject } from '../fixtures.ts'

const photo = (id: string) =>
  makeAsset({
    id,
    kind: 'image',
    mime: 'image/jpeg',
    duration: undefined,
    hasAudio: false,
    width: 3024,
    height: 4032,
  })
const song = (id: string) =>
  makeAsset({ id, kind: 'audio', mime: 'audio/mpeg', duration: sec(60), hasVideo: false })

const PHOTOS = ['p1', 'p2', 'p3', 'p4', 'p5']
const BEATS = Array.from({ length: 140 }, (_, i) => i * 400_000)

const plan = (seed: number): AutoEditPlan => ({
  moments: PHOTOS.map((id, i) => ({
    assetId: id,
    start: 0,
    end: sec(2),
    role: i === 0 ? 'hook' : 'value',
    score: 0.5 + i / 10,
  })),
  music: { clipId: 'bed', in: 0, beats: BEATS, downbeats: BEATS.filter((_, i) => i % 4 === 0) },
  hookText: { text: 'summer in goa' },
  creative: {
    style: 'story',
    seed,
    target: sec(10),
    lines: ['golden hour', 'no plans'],
    effects: { flash: 'fx/flash', glow: 'fx/glow' },
  },
})

/** A music library with one other royalty-free track. */
const library = (): MusicPort => ({
  suggest: vi.fn<MusicPort['suggest']>(async () => [
    { id: 'lib-1', title: 'Other song', duration: sec(40) } as never,
  ]),
  import: async () => ({
    asset: { ...song('song2'), music: { source: 'test', trackId: 'lib-1' } } as never,
  }),
})

let store: EditorStoreApi
let deps: ChatDeps
beforeEach(() => {
  resetChatForTests()
  store = createEditorStore()
  const assets = [...PHOTOS.map(photo), song('song1')]
  store.getState().load(
    makeProject({
      tracks: [
        { id: 'main', kind: 'main', clips: [] },
        { id: 'audio', kind: 'audio', clips: [] },
      ],
    }),
    assets,
  )
  store.getState().dispatch('Setup', (d) => {
    for (const a of assets.slice(0, PHOTOS.length))
      insertMediaClip(d, { trackId: 'main', asset: a, duration: sec(2) })
    insertMusicClip(d, { asset: assets.at(-1)! }).id = 'bed'
  })
  deps = {
    store,
    jobs: { api: {} as never, events: {} as never },
    host: { load: async () => [], append: async () => {}, patch: async () => {} },
    music: library(),
  }
  applyAutoEdit(store, { assets: {} }, { id: 'v1', label: 'A', duration: sec(10), plan: plan(7) })
})
afterEach(() => resetChatForTests())

const project = (): Project => store.getState().project!
const mains = (p: Project = project()) =>
  p.tracks.find((t) => t.kind === 'main')!.clips as MediaClip[]
const music = (p: Project = project()) =>
  p.tracks.flatMap((t) => t.clips).filter((c): c is AudioClip => c.type === 'audio')
const reply = () => chatStore.getState().messages.at(-1)!
const ask = async (q: string) => {
  await sendChat(q, { llm: false }, deps)
  return reply()
}

/** Every way the reel can show two layers of one thing; empty when there is one of each. */
const stacked = (p: Project = project()): string[] => {
  const out = validateProject(p, store.getState().assets).map((i) => i.message)
  for (const [a, b] of textOverlaps(p)) out.push(`“${a.text}” over “${b.text}”`)
  if (music(p).length > 1) out.push(`${music(p).length} music beds`)
  for (const c of music(p))
    if (c.start + c.duration > reelLength(p)) out.push('music past the picture')
  for (const c of mains(p)) {
    const t = c.transform
    if (c.autoMotion !== 'none' && [t.x, t.y, t.scale].some((a) => a.keyframes.length))
      out.push(`${c.id}: motion on motion`)
  }
  const runs = new Set(
    textSpans(p)
      .filter((s) => originOf(s.clip) === 'autoedit')
      .map((s) => s.clip.origin?.run),
  )
  if (runs.size > 1) out.push('texts of two Auto edits')
  return out
}

describe('chat after Auto edit', () => {
  it('starts from one clean Auto edit', () => {
    expect(stacked()).toEqual([])
    expect(textSpans(project()).some((s) => s.clip.text === 'summer in goa')).toBe(true)
  })

  it('"make it more energetic" replaces Auto edit’s transitions and keeps one motion per shot', async () => {
    const r = await ask('make it more energetic')
    expect(r.error).toBeFalsy()
    expect(stacked()).toEqual([])
    const types = new Set(mains().flatMap((c) => (c.transitionIn ? [c.transitionIn.type] : [])))
    expect([...types]).toEqual(['whip'])
    // A second look replaces this one rather than adding to it.
    await ask('actually make it calm')
    expect(stacked()).toEqual([])
    expect(project().look?.id).toBe('calm')
    const types2 = new Set(mains().flatMap((c) => (c.transitionIn ? [c.transitionIn.type] : [])))
    expect([...types2]).toEqual(['fade'])
  })

  it('"make it cinematic" twice changes the reel once', async () => {
    await ask('make it cinematic')
    const once = project()
    const r = await ask('make it cinematic')
    expect(project()).toBe(once)
    expect(r.text).toMatch(/already cinematic/i)
  })

  it('"add a title saying X" goes beside the hook; "change the text to Y" edits it in place', async () => {
    const opening = () => textSpans(project()).filter((s) => s.start < sec(1))
    const hook = opening().map((s) => s.clip.text)
    await ask('add a title saying Goa diaries')
    expect(
      opening()
        .map((s) => s.clip.text)
        .toSorted(),
    ).toEqual([...hook, 'Goa diaries'].toSorted())
    // On screen together, never on top of each other.
    const heights = opening().map((s) => s.clip.transform.y.value)
    expect(Math.abs(heights[0]! - heights[1]!)).toBeGreaterThanOrEqual(300)
    const n = textSpans(project()).length
    await ask('change the text to Day 1 in Goa')
    expect(textSpans(project())).toHaveLength(n)
    // The one just added, not Auto edit's own.
    expect(
      opening()
        .map((s) => s.clip.text)
        .toSorted(),
    ).toEqual([...hook, 'Day 1 in Goa'].toSorted())
  })

  it('"change the text it added" asks for the words instead of adding a text', async () => {
    const n = textSpans(project()).length
    const r = await ask('change the text it added')
    expect(textSpans(project())).toHaveLength(n)
    expect(r.text).toMatch(/what should it say/i)
  })

  it('"use a different song" replaces the bed; "make it louder" turns the same bed up', async () => {
    await ask('use a different song')
    expect(stacked()).toEqual([])
    expect(music().map((c) => c.assetId)).toEqual(['song2'])
    const id = music()[0]!.id
    await ask('make the music louder')
    expect(music().map((c) => c.id)).toEqual([id])
    expect(music()[0]!.audio.volume).toBeGreaterThan(1)
  })

  it('"less transitions", "no transitions", "remove the zoom" change what Auto edit made', async () => {
    await ask('make it calm')
    const n = mains().filter((c) => c.transitionIn).length
    expect(n).toBeGreaterThan(1)
    await ask('less transitions')
    expect(mains().filter((c) => c.transitionIn).length).toBeLessThan(n)
    await ask('no transitions')
    expect(mains().some((c) => c.transitionIn)).toBe(false)
    await ask('undo the zoom on pic 3')
    const still = (c: MediaClip) =>
      c.autoMotion === 'none' &&
      [c.transform.x, c.transform.y, c.transform.scale].every((a) => !a.keyframes.length)
    expect(still(mains()[2]!)).toBe(true)
    await ask('remove the zoom')
    expect(mains().every(still)).toBe(true)
    expect(stacked()).toEqual([])
  })

  it('Try another after chat edits keeps the creator’s title and leaves one of everything', async () => {
    await ask('add a title saying Goa diaries')
    await ask('make it energetic')
    applyAutoEdit(store, { assets: {} }, { id: 'v2', label: 'B', duration: sec(10), plan: plan(8) })
    expect(stacked()).toEqual([])
    expect(
      textSpans(project())
        .filter((s) => s.start < sec(1))
        .map((s) => s.clip.text),
    ).toEqual(['Goa diaries'])
  })
})
