/**
 * "Preview with my reel": the official 30 s preview of a trending sound, played by the
 * preview engine in sync with the edit (looping on longer reels) instead of the project's
 * music bed. The audio is fetched through the host for playback only — it lives in memory
 * here, is never uploaded as an asset and never reaches an export.
 */
import { musicBed } from '@reelforge/core'
import { createStore } from 'zustand/vanilla'
import { useStore } from 'zustand'
import { api } from '@/api/index.ts'
import { editorStore } from '@/state/editorStore.ts'

export interface PreviewedSound {
  title: string
  artist?: string
  bpm?: number
  /** Provider of the preview clip (`deezer`). */
  source: string
}

export interface SoundPreviewState {
  sound: PreviewedSound | undefined
  /** Encoded preview audio (MP3/AAC) for the engine to decode. */
  audio: ArrayBuffer | undefined
  /** Explicit request to add a song later on Instagram. */
  soundPicked: boolean
  start(sound: PreviewedSound, audio: ArrayBuffer): void
  postingSong: Pick<PreviewedSound, 'title' | 'artist'> | undefined
  pick(song?: Pick<PreviewedSound, 'title' | 'artist'>): void
  reset(): void
  stop(): void
}

type Song = Pick<PreviewedSound, 'title' | 'artist'>
const KEY = 'rf.postingSongs'
const MAX_KEPT = 30
const kept = (): [reel: string, song: Song][] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? (v as [string, Song][]) : []
  } catch {
    return []
  }
}
/** A reel opened again still has the song it was cut to. */
const keepSong = (reel: string | undefined, song: Song | undefined): void => {
  if (!reel) return
  try {
    const rest = kept().filter(([id]) => id !== reel)
    localStorage.setItem(
      KEY,
      JSON.stringify((song ? [[reel, song], ...rest] : rest).slice(0, MAX_KEPT)),
    )
  } catch {
    // Private windows: until the reel is closed.
  }
}

/** Fetches a song's official preview and plays it under the open reel (Play stays with them). */
export const previewSong = async (song: Song & { bpm?: number }, signal: AbortSignal) => {
  const reel = editorStore.getState().project?.id
  const ref = { title: song.title, ...(song.artist ? { artist: song.artist } : {}) }
  const info = await api.soundPreviewInfo(ref, signal)
  if (!info.available) return
  const audio = await api.soundPreviewAudio(ref, signal)
  if (signal.aborted || !reel || editorStore.getState().project?.id !== reel) return
  soundPreviewStore
    .getState()
    .start(
      { ...ref, ...(song.bpm ? { bpm: song.bpm } : {}), source: info.source ?? 'deezer' },
      audio,
    )
}

/** For a reel that was just opened: the song it is posted with, if it has none of its own. */
export const restoreSong = async (reel: string, signal: AbortSignal): Promise<void> => {
  const song = kept().find(([id]) => id === reel)?.[1]
  const { project } = editorStore.getState()
  if (!song || project?.id !== reel || musicBed(project)) return
  soundPreviewStore.getState().pick(song)
  await previewSong(song, signal).catch(() => undefined)
}

let primeEngine: (() => void) | undefined

/** The open editor's preview engine (bindEngine.ts). */
export const onPrimeSound = (prime: (() => void) | undefined): void => {
  primeEngine = prime
}

/** Call inside a tap whose sound comes later: iPhones open the audio output only there. */
export const primeSound = (): void => primeEngine?.()

export const soundPreviewStore = createStore<SoundPreviewState>()((set) => ({
  sound: undefined,
  audio: undefined,
  soundPicked: false,
  start: (sound, audio) => set({ sound, audio }),
  postingSong: undefined,
  pick: (postingSong) => {
    set({ soundPicked: true, postingSong })
    keepSong(editorStore.getState().project?.id, postingSong)
  },
  reset: () =>
    set({ sound: undefined, audio: undefined, soundPicked: false, postingSong: undefined }),
  stop: () => set({ sound: undefined, audio: undefined }),
}))

// Keep posting choices local to this reel. A new music clip from any tool
// (including chat and Mine) must take over from a preview or Instagram pick.
editorStore.subscribe(({ project }, { project: prev }) => {
  if (project === prev) return
  const state = soundPreviewStore.getState()
  if (!state.soundPicked && !state.sound) return
  if (project?.id !== prev?.id) {
    state.reset()
    return
  }
  if (!project || !prev || project.tracks === prev.tracks) return
  const previous = new Map(
    prev.tracks.flatMap((t) =>
      t.clips.flatMap((c) =>
        c.type === 'audio' && c.role === 'music' ? [[c.id, c.assetId] as const] : [],
      ),
    ),
  )
  if (
    project.tracks.some((t) =>
      t.clips.some(
        (c) => c.type === 'audio' && c.role === 'music' && previous.get(c.id) !== c.assetId,
      ),
    )
  ) {
    state.reset()
    keepSong(project.id, undefined)
  }
})

export const useSoundPreview = <T>(sel: (s: SoundPreviewState) => T): T =>
  useStore(soundPreviewStore, sel)

/** Length of Deezer's official preview clips. */
export const PREVIEW_CLIP_US = 30_000_000
