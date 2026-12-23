/** A template re-cuts the pictures; the creator's song, words and stickers stay. */
import {
  createProject,
  insertAudioClip,
  insertMediaClip,
  insertStickerClip,
  insertTextClip,
  mainTrackLayout,
  PackManifest,
  type Asset,
} from '@reelforge/core'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { applyTemplateInPlace } from '@/editor/panels/root/TemplatesPanel.tsx'
import { listTemplates } from '@/lib/packs.ts'
import { createEditorStore } from '@/state/editorStore.ts'
import type { Packs } from '@/api/schemas.ts'

const manifest = PackManifest.parse(
  JSON.parse(readFileSync(path.resolve('../../packs/trending-2026-11/pack.json'), 'utf8')),
)
const packs = { manifests: [manifest], index: { fonts: [] } } as unknown as Packs
const photo = { id: 'a1', kind: 'image', name: 'a.jpg', width: 1080, height: 1920 } as Asset
const song = {
  id: 's1',
  kind: 'audio',
  name: 's.mp3',
  duration: 90_000_000,
  hasAudio: true,
} as Asset

it.each(listTemplates(packs).map((t) => [t.template.name, t] as const))(
  '%s keeps the song, ending with the picture',
  (_name, entry) => {
    const p = createProject({ name: 't' })
    const main = p.tracks.find((t) => t.kind === 'main')!.id
    insertMediaClip(p, { trackId: main, asset: photo, duration: 6_000_000 })
    insertAudioClip(p, { asset: song, at: 0 })
    applyTemplateInPlace(p, entry, [photo], packs.manifests, { a1: photo, s1: song })
    const end = mainTrackLayout(p).at(-1)!.end
    const clips = p.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips)
    expect(clips).toHaveLength(1)
    expect(clips[0]).toMatchObject({ assetId: 's1', start: 0, duration: end })
  },
)

it.each(listTemplates(packs).map((t) => [t.template.name, t] as const))(
  '%s keeps own words and stickers, in one undo step',
  (_name, entry) => {
    const p = createProject({ name: 't' })
    const main = p.tracks.find((t) => t.kind === 'main')!.id
    insertMediaClip(p, { trackId: main, asset: photo, duration: 60_000_000 })
    insertTextClip(p, { at: 0, duration: 3_000_000, text: 'MY OWN WORDS' })
    insertTextClip(p, { at: 57_000_000, duration: 3_000_000, text: 'MY LAST WORDS' })
    insertStickerClip(p, { at: 1_000_000, duration: 2_000_000, ref: 'essentials/fire' })
    const store = createEditorStore()
    store.getState().load(p, [photo])
    const before = store.getState().project
    const mine = () =>
      store
        .getState()
        .project!.tracks.flatMap((t) => t.clips)
        .flatMap((c) =>
          c.type === 'sticker'
            ? 'sticker'
            : c.type === 'text' && c.text.startsWith('MY')
              ? c.text
              : [],
        )
        .toSorted()
    // Twice: the second time over the first one's result.
    for (let i = 0; i < 2; i++)
      store.getState().dispatch('Template', (d) => {
        applyTemplateInPlace(d, entry, [photo], packs.manifests, { a1: photo })
      })
    expect(mine()).toEqual(['MY LAST WORDS', 'MY OWN WORDS', 'sticker'])
    const lines = store
      .getState()
      .project!.tracks.flatMap((t) => t.clips)
      .filter((c) => c.origin?.by === 'template')
    expect(lines.length).toBeLessThanOrEqual(entry.template.slots.filter((s) => s.text).length)
    store.getState().undo()
    store.getState().undo()
    expect(store.getState().project).toEqual(before)
    expect(store.getState().history.canUndo).toBe(false)
  },
)
