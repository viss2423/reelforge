/** Own music added from Audio → Mine ends with the picture (no black tail in the export). */
import { sec } from '@reelforge/core'
import { afterEach, describe, expect, it } from 'vitest'
import { addAudio } from '@/editor/panels/root/AudioPanel.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { makeAsset, makeProject } from '../fixtures.ts'

const song = makeAsset({
  id: 'song',
  kind: 'audio',
  mime: 'audio/mpeg',
  duration: sec(16),
  hasVideo: false,
})

afterEach(() => editorStore.getState().unload())

describe('addAudio', () => {
  it('music longer than the picture ends with the last shot', () => {
    editorStore.getState().load(makeProject(), [song])
    addAudio(song, 0, 'music')
    const audio = editorStore.getState().project!.tracks.find((t) => t.kind === 'audio')!.clips
    expect(audio.map((c) => [c.start, c.duration])).toEqual([[0, sec(5)]])
  })

  it('another song takes the place of the first, a short sound plays over it', () => {
    const music = () =>
      editorStore
        .getState()
        .project!.tracks.flatMap((t) => t.clips)
        .filter((c) => c.type === 'audio')
        .map((c) => [c.assetId, c.start, c.duration])
    const next = { ...song, id: 'next' }
    const ding = { ...song, id: 'ding', duration: sec(1) }
    editorStore.getState().load(makeProject(), [song, next, ding])
    addAudio(song, 0, 'music')
    addAudio(next, sec(2), 'music')
    expect(music()).toEqual([['next', 0, sec(5)]])
    addAudio(ding, sec(2), 'music')
    expect(music().map((c) => c[0])).toEqual(expect.arrayContaining(['next', 'ding']))
    editorStore.getState().undo()
    editorStore.getState().undo()
    expect(music()).toEqual([['song', 0, sec(5)]])
  })

  it('a voiceover keeps its length', () => {
    editorStore.getState().load(makeProject(), [song])
    addAudio(song, 0, 'voiceover')
    const audio = editorStore
      .getState()
      .project!.tracks.flatMap((t) => t.clips)
      .filter((c) => c.type === 'audio')
    expect(audio.map((c) => c.duration)).toEqual([sec(16)])
  })
})
