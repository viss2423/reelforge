/**
 * The song behind a new reel: a free one from the library (like a trending one, when the
 * creator chose that), or a trending song itself. A chart song is licensed inside Instagram
 * and cannot be put in a file, so the reel is cut to its beat and the creator adds it there.
 */
import {
  insertMusicClip,
  keepToPicture,
  loopBeats,
  OpError,
  spreadOnBeat,
  type Asset,
  type Us,
} from '@reelforge/core'
import { untilStays } from '@/lib/leaving.ts'
import { setEditorMode } from '../../../mode.ts'
import { soundPreviewStore } from '../../../soundPreview.ts'
import {
  analyze,
  beatsJob,
  cachedBeats,
  ensureSameProject,
  musicClips,
  projectOf,
  readBeatTimes,
  type FlowContext,
} from '../flows.ts'
import { mainMediaClips } from '../../model/draft.ts'
import type { AutoEditDeps, AutoEditMusicOptions } from './flow.ts'
import {
  recentSongs,
  type ImportedMusic,
  type MusicSuggestRequest,
  type MusicTrack,
} from './ports.ts'

/** A song from the Trending page and how the reel uses it. */
export interface ReelSong {
  title: string
  artist?: string
  bpm?: number
  genre?: string
  mood?: string
  energy?: number
  /** `song`: cut to it, added when posting. `similar`: a free song like it plays in the reel. */
  use: 'song' | 'similar'
}

/** "Dracula – Tame Impala": what to search for in Instagram. */
export const songName = (s: Pick<ReelSong, 'title' | 'artist'>): string =>
  s.artist ? `${s.title} – ${s.artist}` : s.title

/** The song as a profile for the library's ranking. */
export const songProfile = (s: ReelSong): NonNullable<MusicSuggestRequest['sound']> => {
  const { use: _use, ...profile } = s
  return profile
}

/** A song of an earlier reel that can play right away: the one heard longest ago. */
export const songHere = (
  assets: readonly Asset[],
  not: ReadonlySet<string> = new Set(),
): Asset | undefined => {
  const heard = recentSongs()
  const age = (a: Asset): number => {
    const i = heard.indexOf(a.music!.trackId)
    return i < 0 ? heard.length : i
  }
  return assets
    .filter(
      (a) =>
        a.kind === 'audio' &&
        a.music &&
        a.duration &&
        (a.beats?.length ?? 0) >= 8 &&
        !not.has(a.music.trackId),
    )
    .toSorted((a, b) => age(b) - age(a) || a.createdAt.localeCompare(b.createdAt))[0]
}

/** A song that will not download gives way to the next match. */
export const importFirst = async (
  deps: Pick<AutoEditDeps, 'music' | 'waitForAsset'>,
  tracks: readonly MusicTrack[],
  signal: AbortSignal,
  length: Us,
): Promise<
  { track: MusicTrack; imported: ImportedMusic; asset: Asset; index: number } | undefined
> => {
  if (!deps.music) return undefined
  for (const [i, track] of tracks.entries())
    try {
      signal.throwIfAborted()
      // Leave time in Auto Edit's overall budget for another provider.
      // A single explicit recording always gets the full caller budget.
      const attempt =
        i + 1 < tracks.length ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : signal
      const imported = await deps.music.import(track, attempt, length)
      let { asset } = imported
      if (!asset.duration && deps.waitForAsset) asset = await deps.waitForAsset(asset, attempt)
      attempt.throwIfAborted()
      // Match insertMusicClip's input requirements before committing to this pick.
      if (
        !asset.duration ||
        (asset.kind !== 'audio' && !(asset.kind === 'video' && asset.hasAudio))
      )
        throw new Error('The recording could not be played')
      return { track, imported, asset, index: i }
    } catch (err) {
      if (signal.aborted || i === tracks.length - 1) throw err
    }
  return undefined
}

/** The chosen song's beat over `length` of reel (undefined: the host cannot tell it). */
export const songBeats = async (
  deps: Pick<AutoEditDeps, 'soundBeats'>,
  song: ReelSong,
  length: Us,
  signal: AbortSignal,
): Promise<{ beats: Us[]; downbeats: Us[] } | undefined> => {
  if (!deps.soundBeats) return undefined
  try {
    return loopBeats(await deps.soundBeats(song, signal), length)
  } catch (err) {
    if (signal.aborted) throw err
    return undefined
  }
}

export interface ProReelOptions {
  /** Seconds. */
  target: number
  song?: ReelSong
  music?: AutoEditMusicOptions
}

/**
 * Pro: the clips in their order, all of them, cut to the song and as long as asked. No
 * look, text or effects: the timeline is ready for the creator to work on.
 */
export const layOutReel = async (
  ctx: FlowContext,
  o: ProReelOptions,
  deps: AutoEditDeps,
): Promise<{ clips: number; title?: string; note?: string }> => {
  const project = projectOf(ctx.store)
  if (!mainMediaClips(project).length)
    throw new OpError('no_clips', 'Add some clips to the timeline first')
  const target = o.target * 1_000_000
  ctx.report(0.2, 'Getting the song')
  let found: Awaited<ReturnType<typeof importFirst>>
  let beats: readonly Us[] = []
  let title: string | undefined
  let note: string | undefined
  if (o.song?.use === 'song') {
    beats = (await songBeats(deps, o.song, target + 5_000_000, ctx.signal))?.beats ?? []
    title = songName(o.song)
    soundPreviewStore.getState().pick(o.song)
  } else {
    // The creator's own song is on the timeline already.
    const own = musicClips(project)[0]
    if (own) {
      title = own.name ?? 'your song'
      const found = await analyze(
        ctx,
        [own.assetId],
        beatsJob(project.id),
        readBeatTimes,
        cachedBeats,
        'Finding the beat',
        [0.3, 0.9],
      )
      beats = (found.results[own.assetId]?.beats ?? []).map((b) => b - own.in + own.start)
    } else if (deps.music)
      try {
        const tracks = await deps.music.suggest(
          {
            ...(o.music?.mood ? { mood: o.music.mood } : {}),
            ...(o.song ? { sound: songProfile(o.song) } : {}),
            order: 'trend',
            duration: target,
            hasSpeech: false,
            limit: 3,
            fast: true,
            analyze: 0,
          },
          ctx.signal,
        )
        found = await importFirst(deps, tracks, ctx.signal, target)
      } catch (err) {
        if (ctx.signal.aborted) throw err
        note = 'no song found'
      }
    if (found) title = found.track.title
  }
  // The song was not found because the page was about to close: from the start, if it stays.
  if (await untilStays(ctx.signal)) return layOutReel(ctx, o, deps)
  ctx.report(0.9, 'Cutting to the beat')
  return ensureSameProject(ctx, project.id, () => {
    ctx.store.getState().dispatch('New reel', (d) => {
      const assets = { ...ctx.store.getState().assets }
      let grid = beats
      if (found) {
        assets[found.asset.id] = found.asset
        const from =
          o.music?.start === 'start'
            ? 0
            : (found.imported.section?.start ?? found.track.startAt ?? 0)
        const clip = insertMusicClip(d, {
          asset: found.asset,
          sourceStart: from,
          length: target,
          duck: false,
          ...(found.imported.beats ? { beats: found.imported.beats } : {}),
          ...(found.imported.downbeats ? { downbeats: found.imported.downbeats } : {}),
        })
        grid = (found.imported.beats ?? []).map((b) => b - clip.in)
      }
      keepToPicture(d, assets, () =>
        spreadOnBeat(d, o.music?.beatSync === false ? [] : grid, target, assets),
      )
    })
    if (found) ctx.store.getState().upsertAsset(found.asset)
    setEditorMode('pro')
    return {
      clips: mainMediaClips(projectOf(ctx.store)).length,
      ...(title ? { title } : {}),
      ...(note ? { note } : {}),
    }
  })
}
