import {
  loopBeats,
  PackManifest,
  sec,
  type Asset,
  type AudioClip,
  type MusicImportResult,
  type MusicSuggestResult,
  type RankedTrack,
} from '@reelforge/core'
import { describe, expect, it, vi } from 'vitest'
import {
  detectSpeech,
  musicLength,
  musicName,
  ownMusic,
  placeTrack,
  songInReel,
  trendingHint,
  type MusicApi,
} from '@/editor/panels/model/music.ts'
import {
  findSimilarFreeTrack,
  freshness,
  matchCutsToSound,
  postingName,
  soundProfile,
  type TrendSound,
} from '@/editor/panels/model/trendSounds.ts'
import { ApiError } from '@/api/client.ts'
import { createEditorStore } from '@/state/editorStore.ts'
import { makeAsset, makeProject } from '../../fixtures.ts'
import { richAssets, richProject, richStore } from './helpers.ts'

const ranked = (id: string, over: Partial<RankedTrack> = {}): RankedTrack => ({
  id,
  source: 'openverse',
  title: `T ${id}`,
  artist: 'A',
  licence: { code: 'by', name: 'CC BY 4.0', attributionRequired: true },
  duration: sec(120),
  tags: [],
  genres: [],
  cached: true,
  analyzed: true,
  score: 0.8,
  reasons: [],
  ...over,
})

const imported = (id: string): MusicImportResult => ({
  asset: makeAsset({
    id,
    kind: 'audio',
    mime: 'audio/mpeg',
    duration: sec(120),
    hasVideo: false,
    beats: [sec(40), sec(40.5), sec(41)],
    music: {
      source: 'openverse',
      trackId: 'openverse:1',
      title: 'Chorus Song',
      artist: 'A',
      licence: { code: 'by', name: 'CC BY 4.0', attributionRequired: true },
      attribution: '"Chorus Song" by A · CC BY 4.0',
    },
  }) as Asset,
  bpm: 120,
  beats: [sec(40), sec(40.5), sec(41)],
  downbeats: [sec(40)],
  section: { start: sec(40), end: sec(45) },
})

const fakeApi = (tracks: RankedTrack[], warnings: string[] = []) => {
  const api = {
    musicSuggest: vi.fn<MusicApi['musicSuggest']>(async (): Promise<MusicSuggestResult> => ({
      tracks,
      terms: 'x',
      warnings,
      tookMs: 5,
    })),
    musicImport: vi.fn<MusicApi['musicImport']>(async (trackId: string) =>
      imported(`imp-${trackId.split(':')[1]}`),
    ),
  } satisfies MusicApi
  return api
}

const musicClips = (store: ReturnType<typeof richStore>): AudioClip[] =>
  (store.getState().project?.tracks ?? []).flatMap((t) =>
    t.clips.filter((c): c is AudioClip => c.type === 'audio' && c.role === 'music'),
  )

describe('placeTrack', () => {
  it('takes the place of the song in the reel, from its chorus, as one step to undo', async () => {
    const store = richStore() // main track is 5 s long; has an older music clip
    const api = fakeApi([])
    await placeTrack(api, { id: 'openverse:1' }, { duck: true, store })
    expect(api.musicImport).toHaveBeenCalledWith('openverse:1', sec(5), undefined)
    const clips = musicClips(store)
    expect(clips).toHaveLength(1)
    expect(clips[0]).toMatchObject({
      assetId: 'imp-1',
      start: 0,
      duration: sec(5),
      in: sec(40),
      duckUnderVoice: true,
    })
    const s = store.getState()
    expect(s.selection.clipIds).toEqual([clips[0]!.id])
    expect(songInReel(s.project, s.assets)).toBe('openverse:1')
    expect(s.project!.markers.filter((m) => m.kind === 'beat').map((m) => m.t)).toEqual([
      0,
      sec(0.5),
      sec(1),
    ])
    s.undo()
    expect(musicClips(store).map((c) => c.id)).toEqual(['mus'])
  })

  it('asks again when the phone lost its line, but not when the host says no', async () => {
    vi.useFakeTimers()
    try {
      const store = richStore()
      const api = fakeApi([])
      api.musicImport.mockRejectedValueOnce(new ApiError(0, 'Load failed'))
      const placed = placeTrack(api, { id: 'openverse:1' }, { duck: false, store })
      await vi.runAllTimersAsync()
      expect((await placed).clipId).toBeDefined()
      expect(api.musicImport).toHaveBeenCalledTimes(2)

      api.musicImport.mockClear().mockRejectedValue(new ApiError(502, 'gone there'))
      await expect(placeTrack(api, { id: 'openverse:1' }, { duck: false, store })).rejects.toThrow(
        'gone there',
      )
      expect(api.musicImport).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('places a browsed track on a project with no video using 30 s', async () => {
    const store = createEditorStore()
    store.getState().load(
      makeProject({
        tracks: [
          { id: 'main', kind: 'main', clips: [] },
          { id: 'audio', kind: 'audio', clips: [] },
        ],
      }),
      [],
    )
    const api = fakeApi([])
    const { clipId } = await placeTrack(api, { id: 'openverse:7' }, { duck: false, store })
    expect(api.musicImport).toHaveBeenCalledWith('openverse:7', sec(30), undefined)
    expect(musicClips(store)[0]).toMatchObject({ id: clipId, duration: sec(30) })
  })
})

describe('helpers', () => {
  it('detects speech from captions, transcripts and voiceovers', () => {
    const p = richProject()
    const assets = richAssets()
    expect(detectSpeech(p, assets)).toBe(false)
    expect(detectSpeech(null, assets)).toBe(false)
    expect(
      detectSpeech(p, {
        ...assets,
        a1: {
          ...assets.a1,
          transcript: [
            { text: 'x', start: 0, end: 1, confidence: 1, filler: false, emphasis: false },
          ],
        },
      }),
    ).toBe(true)
    const vo = structuredClone(p)
    const audio = vo.tracks.find((t) => t.kind === 'audio')!
    ;(audio.clips[0] as AudioClip).role = 'voiceover'
    expect(detectSpeech(vo, assets)).toBe(true)
  })

  it('reel length falls back to 30 s', () => {
    expect(musicLength(null)).toBe(sec(30))
    expect(musicLength(richProject())).toBe(sec(5))
  })

  it('reads the template music hint', () => {
    const manifests = [
      PackManifest.parse({
        id: 'trend',
        version: '1',
        name: 'T',
        curatedAt: '2026-11-01',
        templates: [
          {
            id: 'fast',
            name: 'Fast',
            trendScore: 50,
            slots: [],
            musicHint: { title: 'Espresso (sped up)', bpm: 104 },
          },
        ],
      }),
    ]
    const p = { ...richProject(), templateRef: 'trend/fast' }
    expect(trendingHint(p, manifests)).toEqual({ title: 'Espresso (sped up)', bpm: 104 })
    expect(trendingHint(richProject(), manifests)).toBeUndefined()
    expect(trendingHint(p, undefined)).toBeUndefined()
  })
})

describe('trending sounds', () => {
  const sound: TrendSound = {
    title: 'Club Hit',
    artist: 'DJ',
    bpm: 126,
    measured: false,
    sources: ['deezer'],
    link: 'https://www.deezer.com/search/x',
    genre: 'Dance',
    mood: 'energetic',
    energy: 0.85,
    firstSeen: '2026-11-20T08:00:00Z',
    fresh: false,
  }

  it('labels freshness and the name to paste when posting', () => {
    expect(freshness({ ...sound, fresh: true })).toBe('New today')
    expect(freshness(sound, Date.parse('2026-11-23T08:00:00Z'))).toBe('3 days on the charts')
    expect(freshness({ fresh: false })).toBe('Trending')
    expect(postingName(sound)).toBe('Club Hit – DJ')
  })

  it('profiles a sound for the music ranker (unknown moods dropped)', () => {
    expect(soundProfile(sound)).toEqual({
      title: 'Club Hit',
      artist: 'DJ',
      bpm: 126,
      genre: 'Dance',
      mood: 'energetic',
      energy: 0.85,
    })
    expect(soundProfile({ ...sound, mood: 'weird' }).mood).toBeUndefined()
  })

  it('does not match songs to a placeholder tempo', () => {
    const { genre: _genre, mood: _mood, ...bare } = sound
    const unknown = { ...bare, bpm: 120, measured: false }
    expect(soundProfile(unknown)).not.toHaveProperty('bpm')
    expect(soundProfile({ ...unknown, measured: true }).bpm).toBe(120)
    expect(soundProfile({ ...unknown, genre: 'Pop' }).bpm).toBe(120)
  })

  it('Find similar free track asks for that sound in trend order and places the pick', async () => {
    const store = richStore()
    const api = fakeApi([ranked('openverse:9')])
    const r = await findSimilarFreeTrack(api, sound, { store })
    expect(api.musicSuggest).toHaveBeenCalledWith(
      expect.objectContaining({ order: 'trend', sound: soundProfile(sound), analyze: 1 }),
      undefined,
    )
    expect(r.pick.id).toBe('openverse:9')
    expect(musicClips(store)).toHaveLength(1)
  })

  it('loops the 30 s beat grid over a longer reel', () => {
    const g = { beats: [0, 10_000_000, 20_000_000], downbeats: [0], duration: 30_000_000 }
    expect(loopBeats(g, 65_000_000)).toEqual({
      beats: [0, 10_000_000, 20_000_000, 30_000_000, 40_000_000, 50_000_000, 60_000_000],
      downbeats: [0, 30_000_000, 60_000_000],
    })
    expect(loopBeats({ ...g, duration: 0 }, 10)).toEqual({ beats: [], downbeats: [] })
  })

  it('Match cuts re-times main-track cuts to the sound in one undo step', () => {
    const store = richStore()
    const before = store.getState().project!
    const beats = Array.from({ length: 80 }, (_, i) => 130_000 + i * 370_000)
    const ok = matchCutsToSound(
      { beats, downbeats: beats.filter((_, i) => i % 4 === 0), duration: 30_000_000 },
      store,
    )
    expect(ok).toBe(true)
    expect(store.getState().project).not.toBe(before)
  })
})

describe('music on the host', () => {
  const song = (id: string, createdAt: string, trackId?: string): Asset => ({
    ...makeAsset({ id, kind: 'audio', name: `Artist - ${id}.mp3` }),
    createdAt,
    ...(trackId
      ? {
          music: {
            source: 'x',
            trackId,
            title: 'Night Drive',
            artist: 'Artist',
            licence: { code: 'by', name: 'CC BY 4.0', attributionRequired: true },
          } as NonNullable<Asset['music']>,
        }
      : {}),
  })

  it('lists a song once however many reels use it, newest first, and every own file', () => {
    const all = [
      song('old', '2026-01-01T00:00:00Z', 'x:1'),
      song('mine', '2026-01-02T00:00:00Z'),
      song('new', '2026-01-03T00:00:00Z', 'x:1'),
      song('mine-too', '2026-01-04T00:00:00Z'),
    ]
    expect(ownMusic(all).map((a) => a.id)).toEqual(['mine-too', 'new', 'mine'])
  })

  it('calls it by its title, a file by its name without the ending', () => {
    expect(musicName(song('a', '2026-01-01T00:00:00Z', 'x:1'))).toBe('Night Drive')
    expect(musicName(song('Take 2.5', '2026-01-01T00:00:00Z'))).toBe('Artist - Take 2.5')
  })
})
