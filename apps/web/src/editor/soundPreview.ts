/**
 * "Preview with my reel": the official 30 s preview of a trending sound, played by the
 * preview engine in sync with the edit (looping on longer reels) instead of the project's
 * music bed. The audio is fetched through the host for playback only — it lives in memory
 * here, is never uploaded as an asset and never reaches an export.
 */
import { createStore } from 'zustand/vanilla'
import { useStore } from 'zustand'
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
  pick: (postingSong) => set({ soundPicked: true, postingSong }),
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
  )
    state.reset()
})

export const useSoundPreview = <T>(sel: (s: SoundPreviewState) => T): T =>
  useStore(soundPreviewStore, sel)

/** Length of Deezer's official preview clips. */
export const PREVIEW_CLIP_US = 30_000_000
