/**
 * Puts a song of the host's library in the reel: import (download + BPM/chorus analysis on the
 * host), then core `insertMusicClip` (trimmed to the reel, entering at the chorus, fades, beat
 * markers, ducking under speech).
 */
import {
  insertMusicClip,
  musicClips,
  reelLength,
  resolvePackItem,
  type Asset,
  type LibraryTrack,
  type MusicImportResult,
  type MusicMood,
  type MusicSuggestResult,
  type PackManifest,
  type Project,
} from '@reelforge/core'
import { pauseForNetwork } from '@/api/uploader.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { edit } from './commands.ts'

export const MOOD_OPTIONS: readonly { value: MusicMood; label: string }[] = [
  { value: 'upbeat', label: 'Upbeat' },
  { value: 'energetic', label: 'Energetic' },
  { value: 'chill', label: 'Chill' },
  { value: 'lofi', label: 'Lo-fi' },
  { value: 'emotional', label: 'Emotional' },
  { value: 'cinematic', label: 'Cinematic' },
  { value: 'inspiring', label: 'Inspiring' },
  { value: 'romantic', label: 'Romantic' },
  { value: 'funny', label: 'Funny' },
  { value: 'dark', label: 'Dark' },
]

/** The slice of the API client songs need (injectable for tests). */
export interface MusicApi {
  musicSuggest(
    req: {
      mood?: MusicMood
      vibe?: string
      duration: number
      hasSpeech: boolean
      analyze?: number
      limit?: number
      projectId?: string
    },
    signal?: AbortSignal,
  ): Promise<MusicSuggestResult>
  musicImport(trackId: string, length?: number, signal?: AbortSignal): Promise<MusicImportResult>
}

const FALLBACK_LENGTH = 30_000_000

/** Length the music must fill: the reel's picture, or 30 s for an empty project. */
export const musicLength = (p: Project | null): number => (p && reelLength(p)) || FALLBACK_LENGTH

/**
 * Whether the reel has speech (→ instrumentals + ducking): captions or transcripts with
 * words, or a voiceover clip.
 */
export const detectSpeech = (
  p: Project | null,
  assets: Readonly<Record<string, Asset>>,
): boolean => {
  if (!p) return false
  if ((p.captions?.words.length ?? 0) > 0) return true
  for (const t of p.tracks)
    for (const c of t.clips) {
      if (c.type === 'audio' && c.role === 'voiceover') return true
      if (
        (c.type === 'video' || c.type === 'audio') &&
        (assets[c.assetId]?.transcript?.length ?? 0) > 0
      )
        return true
    }
  return false
}

/**
 * The music on the host, newest first. Every reel keeps a copy of its song of its own, so a song
 * used in five reels is there five times: listed is the newest.
 */
export const ownMusic = (assets: readonly Asset[]): Asset[] => {
  const seen = new Set<string>()
  return assets
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((a) => {
      const id = a.music?.trackId
      if (!id) return true
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
}

/** What a piece of music is called: its title, or the name of the file without its ending. */
export const musicName = (a: Asset): string =>
  a.music?.title || a.name.replace(/\.[a-z0-9]{2,4}$/i, '') || a.name

/** The template's "trending sound" suggestion (a name to pick in the app when posting). */
export const trendingHint = (
  p: Project | null,
  manifests: readonly PackManifest[] | undefined,
): { title: string; bpm?: number; url?: string } | undefined =>
  p?.templateRef && manifests
    ? resolvePackItem(manifests, 'templates', p.templateRef)?.musicHint
    : undefined

/** The library song that plays in the reel now. */
export const songInReel = (
  p: Project | null,
  assets: Readonly<Record<string, Asset>>,
): string | undefined => {
  for (const c of p ? musicClips(p) : []) {
    const id = assets[c.assetId]?.music?.trackId
    if (id) return id
  }
  return undefined
}

const TRIES = 4

/**
 * Asks the host for the song, again when the phone lost its line meanwhile (locked, or from
 * Wi-Fi to mobile data): the host goes on fetching, so the next answer is quick.
 */
const importSong = async (
  api: MusicApi,
  id: string,
  length: number,
  signal?: AbortSignal,
): Promise<MusicImportResult> => {
  for (let attempt = 1; ; attempt++) {
    try {
      // eslint-disable-next-line no-await-in-loop -- one try after the other
      return await api.musicImport(id, length, signal)
    } catch (err) {
      const lost = (err as { status?: unknown }).status === 0
      if (!lost || signal?.aborted || attempt >= TRIES) throw err
      // eslint-disable-next-line no-await-in-loop -- see above
      await pauseForNetwork(1000 * attempt, signal)
    }
  }
}

/** Imports `track` and places it as the music bed. Returns the new clip id. */
export const placeTrack = async (
  api: MusicApi,
  track: Pick<LibraryTrack, 'id'>,
  opts: { duck: boolean; store?: EditorStoreApi; signal?: AbortSignal },
): Promise<{ clipId: string | undefined; imported: MusicImportResult }> => {
  const store = opts.store ?? editorStore
  const projectId = store.getState().project?.id
  const length = musicLength(store.getState().project)
  const imported = await importSong(api, track.id, length, opts.signal)
  if (!projectId || store.getState().project?.id !== projectId) throw new Error('Project changed')
  store.getState().upsertAsset(imported.asset)
  const clip = edit(
    'Add music',
    (d) =>
      insertMusicClip(d, {
        asset: imported.asset,
        sourceStart: imported.section.start,
        length,
        duck: opts.duck,
        beats: imported.beats,
        downbeats: imported.downbeats,
      }),
    { store },
  )
  if (clip) store.getState().select([clip.id])
  return { clipId: clip?.id, imported }
}
