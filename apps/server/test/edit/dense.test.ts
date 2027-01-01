import { createProject, mainTrack, projectDuration, reelLength, type Asset } from '@reelforge/core'
import { expect, it, vi } from 'vitest'
import * as headless from '../../../web/src/headless.ts'
import { makeApp } from '../http/harness.ts'

vi.mock(import('../../src/media/paper/index.ts'), async (load) => ({
  ...(await load()),
  sheets: async () => [],
  piecesOf: async () => [],
}))

it('keeps the held pages and song through the host edit of 100 photos in five seconds', async () => {
  const beats = Array.from({ length: 60 }, (_, i) => i * 500_000)
  const song: Asset = {
    id: 'song',
    kind: 'audio',
    name: 'song.mp3',
    size: 1,
    mime: 'audio/mpeg',
    createdAt: '2026-01-01T00:00:00Z',
    hasAudio: true,
    hasVideo: false,
    proxy: 'not-needed',
    thumbnails: 'ready',
    waveform: 'ready',
    duration: 30_000_000,
    beats,
  }
  const h = await makeApp({
    reels: {
      load: async () => ({
        ...headless,
        musicOver: () => ({
          suggest: async () => [{ id: 't1', title: 'One' }],
          import: async () => ({ asset: song, beats }),
        }),
      }),
    },
  })
  try {
    const p = createProject({ name: 'Five seconds' })
    h.store.saveProject(p, 0)
    h.store.putAsset(song)
    const ids = Array.from({ length: 100 }, (_, i) => 'photo' + i)
    for (const [i, id] of ids.entries()) {
      h.store.putAsset({
        id,
        name: id + '.jpg',
        kind: 'image',
        mime: 'image/jpeg',
        size: 1,
        createdAt: song.createdAt,
        hasAudio: false,
        hasVideo: true,
        proxy: 'not-needed',
        thumbnails: 'ready',
        waveform: 'not-needed',
        width: i % 2 ? 1080 : 1440,
        height: i % 2 ? 1440 : 1080,
      })
    }
    const made = await h.app.inject({
      method: 'POST',
      url: '/api/projects/' + p.id + '/make',
      headers: h.headers,
      payload: {
        options: { target: 5, vibe: 'natural' },
        clips: ids.map((assetId) => ({ assetId })),
      },
    })
    expect(made.statusCode).toBeLessThan(300)
    await vi.waitFor(() => expect(h.reels!.status(p.id)?.state).toBe('ready'), {
      timeout: 20_000,
      interval: 20,
    })
    const final = h.store.getProject(p.id)!
    expect(reelLength(final)).toBe(5_000_000)
    expect(projectDuration(final)).toBe(5_000_000)
    expect(mainTrack(final).clips).toHaveLength(100)
    const layers = final.tracks.filter((t) => t.kind === 'overlay').flatMap((t) => t.clips)
    const held = layers.flatMap((c) =>
      c.type === 'image' && c.duration >= 300_000 ? [c.assetId] : [],
    )
    expect(new Set(held)).toEqual(new Set(ids))
    expect(
      final.tracks.flatMap((t) => t.clips).some((c) => c.type === 'audio' && c.assetId === song.id),
    ).toBe(true)
  } finally {
    await h.cleanup()
  }
})
