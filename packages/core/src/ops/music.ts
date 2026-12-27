/**
 * Automatic music: place a library track as the reel's music bed, and the music options a
 * creator expects from CapCut / Edits: music volume, original-audio balance, ducking under
 * speech, start from the drop or the beginning, and swap the song while keeping the edit (cuts
 * re-timed to the new song's beats).
 *
 * Replace, never stack: every op here works on THE bed. Inserting or swapping music removes
 * the previous music-role clips first, and refuses (rather than adding a second bed) when the
 * old bed sits on a locked track.
 */
import {
  AudioClip,
  type Asset,
  type AudioClip as AudioClipT,
  type MediaClip,
  type Project,
  type Us,
} from '../schema.ts'
import type { MusicSetting } from '../chat.ts'
import { newId } from '../ids.ts'
import { retimeToBeats, type BeatSyncOptions } from './beats.ts'
import { OpError, clamp, clone } from './errors.ts'
import { musicEndFade, musicGrids } from './musicgrid.ts'
import {
  defaultTrack,
  mainTrackLayout,
  minClipDuration,
  placeClip,
  projectDuration,
} from './project.ts'
import { sourceToTimeline } from './timemap.ts'

/** Fade-in used when the music starts mid-track off the beat grid. */
export const MUSIC_FADE_IN: Us = 300_000
/**
 * Fade-in when the music enters ON a beat or bar (the drop): just enough to avoid a click,
 * short enough that the downbeat still hits.
 */
export const MUSIC_FADE_IN_ON_BEAT: Us = 30_000
/** On a beat where a word may be cut in two: it comes up instead of starting in the middle. */
export const MUSIC_FADE_IN_SOFT: Us = 80_000
/** Longest fade-out at the end of the reel. */
export const MUSIC_FADE_OUT_MAX: Us = 1_500_000
/** Music length used when the project has no video yet. */
export const MUSIC_DEFAULT_LENGTH: Us = 30_000_000
/** A beat within this distance of the in-point counts as "starts on the beat". */
const ON_BEAT: Us = 40_000

export interface InsertMusicArgs {
  asset: Asset
  /**
   * Source time to start from (usually the most energetic section). Defaults to
   * `asset.music.section.start`, else 0. Moved earlier when the rest of the track is shorter
   * than the reel.
   */
  sourceStart?: Us
  /** Timeline length to fill. Default: the main track's length (the reel), else 30 s. */
  length?: Us
  /** Duck under speech on other tracks. */
  duck?: boolean
  /** Linear gain of the bed (default 1). */
  volume?: number
  /** Beat times in SOURCE time (default `asset.beats`) → beat markers on the timeline. */
  beats?: readonly Us[]
  /** Bar starts in source time (default `asset.music.downbeats`), labelled as bars. */
  downbeats?: readonly Us[]
  /** Remove the project's other music clips first (default true). */
  replaceExisting?: boolean
  /** Replace the project's beat markers with this track's (default true). */
  markers?: boolean
}

/** Length of the reel's picture: the main track, falling back to everything else. */
export function reelLength(p: Project): Us {
  const layout = mainTrackLayout(p)
  const main = layout.at(-1)?.end ?? 0
  return main > 0 ? main : projectDuration(p)
}

/** Every music-role audio clip, in timeline order. */
export function musicClips(p: Project): AudioClipT[] {
  const out: AudioClipT[] = []
  for (const t of p.tracks)
    for (const c of t.clips) if (c.type === 'audio' && c.role === 'music') out.push(c)
  return out.sort((a, b) => a.start - b.start || b.duration - a.duration)
}

/** The music bed: the earliest (then longest) music clip, or undefined. */
export const musicBed = (p: Project): AudioClipT | undefined => musicClips(p)[0]

/**
 * Remove every music-role clip (and the beat markers that came with it); a bed on a locked
 * track is an error (never stack on it). Returns how many clips were removed.
 */
export function removeMusic(p: Project, opts: { markers?: boolean } = {}): number {
  let n = 0
  for (const t of p.tracks) {
    if (t.kind !== 'audio' && t.kind !== 'overlay') continue
    const has = t.clips.some((c) => c.type === 'audio' && c.role === 'music')
    if (!has) continue
    if (t.locked)
      throw new OpError('track_locked', 'The music is on a locked track: unlock it to change it')
    const before = t.clips.length
    t.clips = t.clips.filter((c) => !(c.type === 'audio' && c.role === 'music'))
    n += before - t.clips.length
  }
  if (n && opts.markers) p.markers = p.markers.filter((m) => m.kind !== 'beat')
  return n
}

/** Beat and bar times of the bed on the timeline (from source-time beats). */
export function timelineGrid(
  clip: AudioClipT,
  beats: readonly Us[],
  downbeats: readonly Us[],
  /** Also beats after the clip's end (the song continues there when the reel grows). */
  beyond = false,
): { beats: Us[]; downbeats: Us[] } {
  const end = clip.start + clip.duration
  const map = (src: readonly Us[]): Us[] =>
    src
      .map((b) =>
        beyond && b >= clip.in
          ? clip.start + (b - clip.in) / clip.speed
          : sourceToTimeline(clip, b),
      )
      .filter((t): t is Us => t !== undefined && t >= 0 && (beyond || t < end))
      .map((t) => Math.round(t))
  return { beats: map(beats), downbeats: map(downbeats) }
}

/** Replace the project's beat markers with the bed's grid (bars labelled). */
export function setBeatMarkers(
  p: Project,
  clip: AudioClipT,
  beats: readonly Us[],
  downs: readonly Us[],
) {
  if (beats.length === 0) return
  const grid = timelineGrid(clip, beats, downs)
  const bars = new Set(grid.downbeats)
  p.markers = p.markers.filter((m) => m.kind !== 'beat')
  for (const t of grid.beats)
    p.markers.push({ id: newId('m_'), t, kind: 'beat', ...(bars.has(t) ? { label: 'bar' } : {}) })
  p.markers.sort((a, b) => a.t - b.t)
}

/**
 * Fades for a bed entering at source `start`: a de-click fade when it enters on a beat (the
 * drop hits), a soft one off the grid, none at the song's start; the fade-out starts on the
 * last bar line before the end when bars are known.
 */
function bedFades(
  clip: AudioClipT,
  beats: readonly Us[],
  downbeats: readonly Us[],
  section?: NonNullable<Asset['music']>['section'],
): { fadeIn: Us; fadeOut: Us } {
  const start = clip.in
  const duration = clip.duration
  const onBeat = beats.some((b) => Math.abs(b - start) <= ON_BEAT)
  const soft = section?.soft && Math.abs(section.start - start) <= ON_BEAT
  const short = soft ? MUSIC_FADE_IN_SOFT : MUSIC_FADE_IN_ON_BEAT
  const fadeIn = start > 0 ? Math.min(onBeat ? short : MUSIC_FADE_IN, Math.floor(duration / 4)) : 0
  let fadeOut = Math.min(MUSIC_FADE_OUT_MAX, Math.floor(duration / 4))
  if (downbeats.length >= 2 && beats.length >= 8) {
    const g = timelineGrid(clip, beats, downbeats)
    const grids = musicGrids(g.beats, g.downbeats)
    fadeOut = Math.min(
      Math.floor(duration / 4),
      musicEndFade(grids.bars, clip.start + duration, grids.beat),
    )
  }
  return { fadeIn, fadeOut }
}

/**
 * Insert `asset` as the music bed: starts at timeline 0, trimmed to the reel, entering at
 * `sourceStart` (the chorus) with a short fade-in, fading out at the end (from a bar line when
 * the bars are known), ducked under speech when asked, and with the track's beats as timeline
 * markers (so beat-sync and snapping line up with it). Replaces the previous bed. Returns the
 * new clip.
 */
export function insertMusicClip(p: Project, args: InsertMusicArgs): AudioClipT {
  const { asset } = args
  if (asset.kind !== 'audio' && !(asset.kind === 'video' && asset.hasAudio)) {
    throw new OpError('asset_kind', `asset ${asset.id} has no audio`)
  }
  const total = asset.duration
  if (!total) throw new OpError('asset_not_ready', `asset ${asset.id} has no duration`)
  const min = minClipDuration(p.settings.fps)
  if (total < min) throw new OpError('too_short', `asset ${asset.id} is shorter than one frame`)

  const wanted = Math.max(min, args.length ?? (reelLength(p) || MUSIC_DEFAULT_LENGTH))
  let start = Math.max(
    0,
    Math.min(args.sourceStart ?? asset.music?.section?.start ?? 0, total - min),
  )
  // Not enough music left after the chorus: start earlier so the whole reel has music.
  if (total - start < wanted) start = Math.max(0, total - wanted)
  start = Math.round(start)
  const duration = Math.round(Math.min(wanted, total - start))

  if (args.replaceExisting ?? true) removeMusic(p, { markers: args.markers ?? true })

  const beats = args.beats ?? asset.beats ?? []
  const downbeats = args.downbeats ?? asset.music?.downbeats ?? []
  const clip = clone(
    AudioClip.parse({
      id: newId('c_'),
      type: 'audio',
      assetId: asset.id,
      start: 0,
      duration,
      in: start,
      role: 'music',
      duckUnderVoice: args.duck ?? false,
      name: (asset.music?.title ?? asset.name).slice(0, 200),
    }),
  )
  if (args.volume !== undefined) clip.audio.volume = clamp(args.volume, 0, 4)
  const fades = bedFades(clip, beats, downbeats, asset.music?.section)
  clip.audio.fadeIn = fades.fadeIn
  clip.audio.fadeOut = fades.fadeOut
  placeClip(p, defaultTrack(p, 'audio'), clip)

  if (args.markers ?? true) setBeatMarkers(p, clip, beats, downbeats)
  return clip
}

/* ------------------------------------------------------------------ music options */

export interface MusicMix {
  /** Music bed gain 0..2 (1 = as imported). */
  volume?: number
  /** Gain of the footage's own sound (main-track clips) 0..2; 0 mutes it. */
  original?: number
  /** Lower the music under speech (side-chain on the voice bus). */
  duck?: boolean
}

/**
 * Music volume, original-audio balance and ducking. Returns human change lines ("Music
 * 60 %", …); an empty list when nothing changed.
 */
export function setMusicMix(p: Project, mix: MusicMix): string[] {
  const changes: string[] = []
  const bed = musicBed(p)
  if (mix.volume !== undefined) {
    if (!bed) throw new OpError('no_music', 'The reel has no music yet')
    const v = Math.round(clamp(mix.volume, 0, 2) * 100) / 100
    for (const c of musicClips(p)) {
      if (c.audio.volume !== v) changes.push(`Music ${Math.round(v * 100)} %`)
      c.audio.volume = v
      c.audio.muted = v === 0
    }
  }
  if (mix.duck !== undefined) {
    if (!bed) throw new OpError('no_music', 'The reel has no music yet')
    for (const c of musicClips(p)) {
      if (c.duckUnderVoice !== mix.duck)
        changes.push(mix.duck ? 'Music lowers when someone talks' : 'Music stays level')
      c.duckUnderVoice = mix.duck
    }
  }
  if (mix.original !== undefined) {
    const v = Math.round(clamp(mix.original, 0, 2) * 100) / 100
    let changed = false
    for (const e of mainTrackLayout(p)) {
      const c = e.clip as MediaClip
      if (c.type !== 'video') continue
      if (c.audio.volume !== v || c.audio.muted !== (v === 0)) changed = true
      c.audio.volume = v
      c.audio.muted = v === 0
    }
    if (changed)
      changes.push(v === 0 ? 'Original sound off' : `Original sound ${Math.round(v * 100)} %`)
  }
  return [...new Set(changes)]
}

export interface MusicStartArgs {
  /** `drop`: the song's best section (hook / chorus / drop); `start`: its beginning; or µs. */
  from: 'drop' | 'start' | Us
  /** Source-time beats / bars (default: the asset's). */
  beats?: readonly Us[]
  downbeats?: readonly Us[]
  /** Best section start in source time (default `asset.music.section.start`). */
  drop?: Us
}

/**
 * Move where the bed enters the song (the timeline position, length and other settings stay).
 * The bed keeps filling the reel: the start moves earlier when the song would run out. Beat
 * markers and fades follow. Returns the new in-point, or undefined when the reel has no music.
 */
export function startMusicFrom(
  p: Project,
  assets: Readonly<Record<string, Asset | undefined>>,
  args: MusicStartArgs,
): Us | undefined {
  const bed = musicBed(p)
  if (!bed) return undefined
  const track = p.tracks.find((t) => t.clips.includes(bed))
  if (track?.locked)
    throw new OpError('track_locked', 'The music is on a locked track: unlock it to change it')
  const asset = assets[bed.assetId]
  const total = asset?.duration ?? bed.in + bed.duration * bed.speed
  const beats = args.beats ?? asset?.beats ?? []
  const downbeats = args.downbeats ?? asset?.music?.downbeats ?? []
  let at =
    args.from === 'start'
      ? 0
      : args.from === 'drop'
        ? (args.drop ?? asset?.music?.section?.start ?? 0)
        : args.from
  const span = Math.round(bed.duration * bed.speed)
  at = Math.round(clamp(at, 0, Math.max(0, total - span)))
  bed.in = at
  // The song may be too short for the reel from here: the bed shrinks to what is left.
  bed.duration = Math.max(
    minClipDuration(p.settings.fps),
    Math.min(bed.duration, Math.floor((total - at) / bed.speed)),
  )
  const fades = bedFades(bed, beats, downbeats, asset?.music?.section)
  bed.audio.fadeIn = fades.fadeIn
  bed.audio.fadeOut = fades.fadeOut
  setBeatMarkers(p, bed, beats, downbeats)
  return at
}

export interface SwapMusicArgs extends Omit<InsertMusicArgs, 'replaceExisting'> {
  /** Re-time the main track's cuts to the new song's beats (default true when it has beats). */
  retime?: boolean
  /** Asset durations (for extending video clips while re-timing). */
  assets: Readonly<Record<string, Asset | undefined>>
  /** Grid the cuts land on (default: every beat; bars for slow, talking edits). */
  sync?: Omit<BeatSyncOptions, 'trackId' | 'downbeats'>
}

/**
 * Swap the song and keep the edit: the old bed is REPLACED (never stacked), the new one keeps
 * the old bed's volume and ducking unless given, and the cuts move to the new song's beats
 * (nearest beat, extending shots when the footage allows, so the reel keeps its length).
 * Returns the new bed and how many cuts landed on the new grid.
 */
export function swapMusic(p: Project, args: SwapMusicArgs): { clip: AudioClipT; cuts: number } {
  const old = musicBed(p)
  const beats = args.beats ?? args.asset.beats ?? []
  const downbeats = args.downbeats ?? args.asset.music?.downbeats ?? []
  const insert = (): AudioClipT =>
    insertMusicClip(p, {
      ...args,
      duck: args.duck ?? old?.duckUnderVoice ?? false,
      volume: args.volume ?? old?.audio.volume ?? 1,
      replaceExisting: true,
    })
  let clip = insert()
  let cuts = 0
  if ((args.retime ?? true) && beats.length >= 2) {
    const grid = timelineGrid(clip, beats, downbeats, true)
    cuts = retimeToBeats(p, grid.beats, {
      ...args.sync,
      downbeats: grid.downbeats,
      assets: args.assets,
    })
    // The reel may have changed length by a few beats: refit the bed (same in-point).
    clip = insertMusicClip(p, {
      ...args,
      sourceStart: clip.in,
      duck: clip.duckUnderVoice,
      volume: clip.audio.volume,
      replaceExisting: true,
    })
  }
  return { clip, cuts }
}

const seconds = (us: Us): string => `${Math.round(us / 100_000) / 10} s`

/**
 * One music option asked in the chat ("lower the music when I talk", "start from the
 * chorus"…) applied to the bed. Returns the change lines; throws `no_music` for an option on
 * music the reel does not have.
 */
export function applyMusicSetting(
  p: Project,
  assets: Readonly<Record<string, Asset | undefined>>,
  setting: MusicSetting,
): string[] {
  const bed = musicBed(p)
  const need = (): AudioClipT => {
    if (!bed) throw new OpError('no_music', 'The reel has no music yet')
    return bed
  }
  const own = (): number => {
    const vols = mainTrackLayout(p)
      .map((e) => e.clip as MediaClip)
      .filter((c) => c.type === 'video')
      .map((c) => (c.audio.muted ? 0 : c.audio.volume))
    return vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : 1
  }
  switch (setting) {
    case 'louder':
      return setMusicMix(p, { volume: Math.max(0.2, need().audio.volume * 1.4) })
    case 'quieter':
      return setMusicMix(p, { volume: need().audio.volume * 0.7 })
    case 'duck':
    case 'noDuck':
      need()
      return setMusicMix(p, { duck: setting === 'duck' })
    case 'drop':
    case 'start': {
      need()
      const at = startMusicFrom(p, assets, { from: setting })
      if (at === undefined) return []
      return [at > 0 ? `Music enters at ${seconds(at)} of the song` : 'Music plays from its start']
    }
    case 'remove':
      return removeMusic(p, { markers: true }) ? ['Music removed'] : []
    case 'originalLouder':
      return setMusicMix(p, { original: Math.max(0.3, own() * 1.4) })
    case 'originalQuieter':
      return setMusicMix(p, { original: own() * 0.6 })
    case 'originalOff':
      return setMusicMix(p, { original: 0 })
  }
}

/**
 * Credit lines for the music used in a project, for the post caption (licences such as
 * CC BY require them). Deduplicated, in timeline order.
 */
export function musicCredits(
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  options: {
    range?: { start: number; end: number } | undefined
    omitMusic?: boolean
    forPost?: boolean
  } = {},
): string[] {
  const clips: AudioClipT[] = []
  for (const t of p.tracks) {
    if (t.muted) continue
    for (const c of t.clips) {
      if (c.type !== 'audio' || c.audio.muted || c.audio.volume <= 0) continue
      if (options.omitMusic && c.role === 'music') continue
      if (
        options.range &&
        (c.start >= options.range.end || c.start + c.duration <= options.range.start)
      )
        continue
      clips.push(c)
    }
  }
  clips.sort((a, b) => a.start - b.start)
  const out: string[] = []
  for (const c of clips) {
    const m = assets[c.assetId]?.music
    if (!m) continue
    const line =
      m.attribution ??
      (m.licence.attributionRequired
        ? `"${m.title}" by ${m.artist || 'unknown artist'} (${m.licence.name})`
        : undefined)
    if (!line) continue
    const links = options.forPost
      ? [...new Set([m.pageUrl, m.licence.url])].filter(
          (url) => url && /^https?:\/\//i.test(url) && !line.includes(url),
        )
      : []
    const credit = [line, ...links].join(' ')
    if (!out.includes(credit)) out.push(credit)
  }
  return out
}

/** Copy of the project without its music bed (export option "No music"). */
export function withoutMusic(p: Project): Project {
  const out = clone(p)
  for (const t of out.tracks)
    t.clips = t.clips.filter((c) => !(c.type === 'audio' && c.role === 'music'))
  return out
}
