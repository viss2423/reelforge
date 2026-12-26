/**
 * Style intents → concrete edits. "Make it more cinematic" is not one tool but a bundle:
 * colour (adjustments + a film-look filter), cinematic bars, pacing (shot length), softer
 * transitions, gentle motion and a music mood. Each look is a deterministic preset applied
 * in steps (`amount` +1 = "more", -1 = "less"), so the same request always produces the
 * same edit, a repeated "more" strengthens it and "less" walks it back.
 *
 * Everything here is pure and runs inside one editor dispatch (one undo step). Things that
 * need the host (a new music track, the best-shot ranking) are returned as requests for
 * the caller (`StyleResult.musicMood`).
 */
import type { MusicMood } from '../music.ts'
import { holdToCuts, isLaid } from '../reel/layers.ts'
import {
  LookName,
  type Adjustments,
  type Asset,
  type AudioClip,
  type FilterRef,
  type Keyframe,
  type LookType,
  type MediaClip,
  type Project,
  type TextClip,
  type TransitionType,
  type Us,
} from '../schema.ts'
import { newId } from '../ids.ts'
import { OpError, clamp } from './errors.ts'
import { deleteClips, extendClip, moveClip, setClipSpeed, trimClip } from './edit.ts'
import { sourceEnds } from './sourceEnds.ts'
import { editMain } from './main.ts'
import { musicBed, reelLength, setBeatMarkers, timelineGrid } from './music.ts'
import { freezeMotion, isMoving, isRestyled, origin, signLook } from './origin.ts'
import {
  effectiveOverlap,
  isMediaClip,
  mainTrack,
  mainTrackLayout,
  minClipDuration,
} from './project.ts'
import { keepLinesClear } from './inside.ts'
import { keepEffectsInside, sliceInPlace } from './slice.ts'
import { applyAutoZoom, zoomMoments } from './zoom.ts'

export const LOOK_IDS = LookName.options
export type LookId = LookName

type AdjustKey = keyof Adjustments

export interface LookPreset {
  id: LookId
  label: string
  /** Adjustment change per step (added, then clamped to each field's range). */
  adjust: Partial<Record<AdjustKey, number>>
  /** Adds cinematic bars (one rung per step). */
  letterbox: boolean
  /** Shot length factor per step (>1 = longer shots, slower pacing). */
  pace: number
  /** Transition put between main clips, on every `every`-th cut. */
  transition: { type: TransitionType; duration: Us; every: number }
  /** Motion: slow push-in, punch-ins on key moments, a different move per shot, or none. */
  zoom: 'gentle' | 'punch' | 'mix' | 'none'
  /** How the words on the reel are set (their size, colour and place stay). */
  type: LookType
  /** Pack effect tags that belong to the look, with its strength (the caller resolves it). */
  effect?: { tags: readonly string[]; intensity: number }
  /** Music mood asked of the royalty-free library (never generated). */
  music: MusicMood
  /** Pack filter tags that fit the look (the caller resolves a ref from its packs). */
  filterTags: readonly string[]
  /** Filter strength on the first step. */
  filterIntensity: number
}

export const LOOKS: Readonly<Record<LookId, LookPreset>> = {
  cinematic: {
    id: 'cinematic',
    label: 'cinematic',
    adjust: {
      contrast: 10,
      saturation: -10,
      highlights: -10,
      temperature: 4,
      grain: 12,
      vignette: 18,
    },
    letterbox: true,
    pace: 1.2,
    transition: { type: 'dissolve', duration: 600_000, every: 1 },
    zoom: 'gentle',
    type: { fontFamily: 'Bebas Neue', fontWeight: 400, uppercase: true, letterSpacing: 6 },
    music: 'cinematic',
    filterTags: ['cinematic', 'film', 'moody', 'teal', 'orange'],
    filterIntensity: 0.6,
  },
  energetic: {
    id: 'energetic',
    label: 'energetic',
    adjust: { contrast: 12, saturation: 15, vibrance: 10, sharpen: 10 },
    letterbox: false,
    pace: 0.8,
    transition: { type: 'whip', duration: 250_000, every: 2 },
    zoom: 'punch',
    type: { fontFamily: 'Anton', fontWeight: 400, uppercase: true, letterSpacing: 0 },
    music: 'energetic',
    filterTags: ['vivid', 'pop', 'bold', 'energy', 'punchy'],
    filterIntensity: 0.5,
  },
  calm: {
    id: 'calm',
    label: 'calm',
    adjust: { contrast: -8, saturation: -12, temperature: 6, highlights: -8 },
    letterbox: false,
    pace: 1.25,
    transition: { type: 'fade', duration: 800_000, every: 1 },
    zoom: 'gentle',
    type: { fontFamily: 'Poppins', fontWeight: 600, letterSpacing: 1 },
    music: 'chill',
    filterTags: ['soft', 'pastel', 'aesthetic', 'minimal', 'calm'],
    filterIntensity: 0.5,
  },
  vintage: {
    id: 'vintage',
    label: 'vintage',
    adjust: { saturation: -20, temperature: 14, contrast: -6, grain: 25, vignette: 20 },
    letterbox: false,
    pace: 1,
    transition: { type: 'fadeblack', duration: 500_000, every: 2 },
    zoom: 'none',
    type: { fontFamily: 'Permanent Marker', fontWeight: 400, letterSpacing: 1 },
    effect: { tags: ['nostalgia', 'retro'], intensity: 0.5 },
    music: 'lofi',
    filterTags: ['vintage', 'retro', 'analog', 'film', 'grain'],
    filterIntensity: 0.7,
  },
  summer: {
    id: 'summer',
    label: 'summer',
    adjust: { temperature: 18, saturation: 14, vibrance: 12, brightness: 6, shadows: 8 },
    letterbox: false,
    pace: 0.88,
    transition: { type: 'slideleft', duration: 300_000, every: 2 },
    zoom: 'mix',
    type: { fontFamily: 'Pacifico', fontWeight: 400, letterSpacing: 0 },
    music: 'upbeat',
    filterTags: ['sunset', 'summer', 'golden'],
    filterIntensity: 0.5,
  },
  dreamy: {
    id: 'dreamy',
    label: 'dreamy',
    adjust: { contrast: -12, highlights: -6, saturation: -6, temperature: 6, shadows: 10 },
    letterbox: false,
    pace: 1.4,
    transition: { type: 'dissolve', duration: 800_000, every: 1 },
    zoom: 'gentle',
    type: { fontFamily: 'Playfair Display', fontWeight: 400, italic: true, letterSpacing: 2 },
    effect: { tags: ['glow', 'aesthetic', 'dreamy'], intensity: 0.4 },
    music: 'chill',
    filterTags: ['pastel', 'soft', 'dreamy'],
    filterIntensity: 0.55,
  },
  party: {
    id: 'party',
    label: 'party',
    adjust: { contrast: 14, saturation: 20, vibrance: 14, sharpen: 8 },
    letterbox: false,
    pace: 0.7,
    transition: { type: 'flash', duration: 200_000, every: 2 },
    zoom: 'punch',
    type: { fontFamily: 'Bangers', fontWeight: 400, uppercase: true, letterSpacing: 2 },
    effect: { tags: ['beat', 'subtle'], intensity: 0.6 },
    music: 'energetic',
    filterTags: ['vibrant', 'party', 'pop'],
    filterIntensity: 0.6,
  },
  sad: {
    id: 'sad',
    label: 'sad',
    adjust: { saturation: -28, temperature: -12, contrast: -4, brightness: -4, vignette: 16 },
    letterbox: false,
    pace: 1.35,
    transition: { type: 'fadeblack', duration: 700_000, every: 2 },
    zoom: 'gentle',
    type: { fontFamily: 'Playfair Display', fontWeight: 400, letterSpacing: 2 },
    music: 'emotional',
    filterTags: ['moody', 'cool'],
    filterIntensity: 0.4,
  },
  moody: {
    id: 'moody',
    label: 'moody',
    adjust: { brightness: -8, contrast: 16, saturation: -18, shadows: -12, vignette: 24 },
    letterbox: false,
    pace: 1.12,
    transition: { type: 'fadeblack', duration: 450_000, every: 2 },
    zoom: 'gentle',
    type: { fontFamily: 'Oswald', fontWeight: 600, uppercase: true, letterSpacing: 6 },
    music: 'dark',
    filterTags: ['gritty', 'desaturated', 'moody'],
    filterIntensity: 0.4,
  },
  luxury: {
    id: 'luxury',
    label: 'luxury',
    adjust: { contrast: 12, saturation: -14, temperature: 6, highlights: -6, vignette: 14 },
    letterbox: false,
    pace: 1.3,
    transition: { type: 'dissolve', duration: 500_000, every: 1 },
    zoom: 'mix',
    type: { fontFamily: 'Playfair Display', fontWeight: 400, uppercase: true, letterSpacing: 8 },
    music: 'inspiring',
    filterTags: ['matte', 'luxury'],
    filterIntensity: 0.5,
  },
  cozy: {
    id: 'cozy',
    label: 'cozy',
    adjust: { temperature: 20, contrast: -6, saturation: 4, highlights: -10, vignette: 12 },
    letterbox: false,
    pace: 1.3,
    transition: { type: 'fade', duration: 600_000, every: 1 },
    zoom: 'mix',
    type: { fontFamily: 'Caveat', fontWeight: 700, letterSpacing: 0 },
    music: 'lofi',
    filterTags: ['warm', 'holiday', 'autumn', 'cozy'],
    filterIntensity: 0.5,
  },
  romantic: {
    id: 'romantic',
    label: 'romantic',
    adjust: { temperature: 10, tint: 8, contrast: -8, highlights: 6, saturation: 4 },
    letterbox: false,
    pace: 1.35,
    transition: { type: 'dissolve', duration: 700_000, every: 1 },
    zoom: 'gentle',
    type: { fontFamily: 'Pacifico', fontWeight: 400, letterSpacing: 1 },
    music: 'romantic',
    filterTags: ['pink', 'faded', 'romantic'],
    filterIntensity: 0.4,
  },
}

/** What a request says to leave alone while the look changes the rest. */
export type LookPart = 'text' | 'length' | 'transitions' | 'movement' | 'colour'

/** Which looks set the words in type of their own: hand-picked fonts stay. */
const DEFAULT_FONT = 'Montserrat'

/** Sets the words in the look's type and remembers how they were. Returns texts changed. */
const setType = (p: Project, type: LookType): number => {
  const was: Record<string, LookType> = { ...p.look?.type }
  let n = 0
  for (const c of texts(p)) {
    if (!was[c.id] && c.style.fontFamily !== DEFAULT_FONT && !c.origin) continue
    const s = c.style
    was[c.id] ??= {
      fontFamily: s.fontFamily,
      fontWeight: s.fontWeight,
      italic: s.italic,
      uppercase: s.uppercase,
      letterSpacing: s.letterSpacing,
    }
    if (s.fontFamily !== type.fontFamily) n++
    const theirs = isRestyled(c)
    Object.assign(s, { italic: false, uppercase: false }, type)
    if (c.origin?.look !== undefined && !theirs) signLook(c)
  }
  if (p.look && Object.keys(was).length) p.look.type = was
  return n
}

/** Puts the type back that `setType` changed (a font picked since stays). */
const resetType = (p: Project): void => {
  const look = p.look
  if (!look?.type) return
  for (const c of texts(p)) {
    const was = look.type[c.id]
    if (!was || c.style.fontFamily !== LOOKS[look.id].type.fontFamily) continue
    const theirs = isRestyled(c)
    Object.assign(c.style, was)
    if (c.origin?.look !== undefined && !theirs) signLook(c)
  }
  delete look.type
}

const texts = (p: Project): TextClip[] =>
  p.tracks.flatMap((t) => (t.locked ? [] : t.clips.filter((c) => c.type === 'text')))

const MOVES = ['zoomIn', 'panLeft', 'zoomOut', 'panRight'] as const

/** A different slow move on every photo that stands still; videos push in gently. */
export function mixMotion(p: Project, run?: string): number {
  let n = 0
  mainClips(p).forEach((c, i) => {
    if (c.type !== 'image' || isMoving(c)) return
    c.autoMotion = MOVES[i % MOVES.length]!
    c.motionOrigin = origin('chat', run)
    n++
  })
  return n + gentleZoom(p)
}
/** Run id of the moves a look made, so that taking it off leaves the ones asked for. */
const LOOK_RUN = 'look'

/** Brighter (+) / darker (-) per step. */
export const BRIGHTNESS_STEP: Partial<Record<AdjustKey, number>> = {
  brightness: 12,
  exposure: 6,
  shadows: 8,
}

/**
 * Bar rungs: landscape footage gets real widescreen bands (1.9:1, then 2.35:1); on vertical
 * footage those would hide most of the picture, so the bars stay slight (≈10 % and 15 % of
 * the height each).
 */
export const LETTERBOX_WIDE: readonly number[] = [1.9, 2.35]
export const LETTERBOX_TALL: readonly number[] = [0.7, 0.8]

/** Height in canvas px of each bar for a band ratio (0 when the band fills the canvas). */
export function letterboxBar(ratio: number | undefined, width = 1080, height = 1920): number {
  if (!ratio || ratio <= 0) return 0
  const band = Math.min(height, width / ratio)
  return Math.max(0, Math.floor((height - band) / 2))
}

/** What a style edit changed (one short line each) and what it needs from the host. */
export interface StyleResult {
  changes: string[]
  /** A new royalty-free track in this mood should replace the music (caller's job). */
  musicMood?: MusicMood
}

/** Asset facts the style ops read (durations bound extensions; size gives orientation). */
export type StyleAssets = Readonly<
  Record<
    string,
    Pick<
      Asset,
      'duration' | 'width' | 'height' | 'rotation' | 'name' | 'kind' | 'beats' | 'music' | 'scenes'
    >
  >
>

const SEC = 1_000_000
const MIN_SHOT: Us = 600_000
const MAX_STILL: Us = 10 * SEC
const LOOK_FILTER_MIN = 0.1

/** Every visual media clip (main and overlay tracks). */
export const mediaClips = (p: Project): MediaClip[] =>
  p.tracks.flatMap((t) =>
    t.kind === 'main' || t.kind === 'overlay' ? t.clips.filter(isMediaClip) : [],
  )

const mainClips = (p: Project): MediaClip[] => mainTrack(p).clips.filter(isMediaClip)

/** Adds `delta × amount` to the adjustments of every visual clip. Returns clips touched. */
export function shiftAdjustments(
  p: Project,
  delta: Partial<Record<AdjustKey, number>>,
  amount: number,
): number {
  const clips = mediaClips(p)
  for (const c of clips)
    for (const [k, v] of Object.entries(delta) as Array<[AdjustKey, number]>) {
      // The corners of the picture get darker, not those of every piece of paper on it.
      if (k === 'vignette' && v * amount > 0 && isLaid(c)) continue
      const lo = k === 'sharpen' || k === 'vignette' || k === 'grain' || k === 'blur' ? 0 : -100
      c.adjustments[k] = clamp(Math.round(c.adjustments[k] + v * amount), lo, 100)
    }
  return clips.length
}

/** True when most of the main track's picture is landscape. */
export function mostlyLandscape(p: Project, assets: StyleAssets): boolean {
  let wide = 0
  let tall = 0
  for (const c of mainClips(p)) {
    const a = assets[c.assetId]
    if (!a?.width || !a.height) continue
    const rotated = Math.abs(a.rotation ?? 0) % 180 === 90
    const w = rotated ? a.height : a.width
    const h = rotated ? a.width : a.height
    if (w > h) wide += c.duration
    else tall += c.duration
  }
  return wide > tall
}

/** Steps the cinematic bars up (amount > 0) or down (< 0) the rungs for this footage. */
export function stepLetterbox(p: Project, assets: StyleAssets, amount: number): string | null {
  const rungs = mostlyLandscape(p, assets) ? LETTERBOX_WIDE : LETTERBOX_TALL
  const cur = p.settings.letterbox
  // Index of the current rung (-1 = no bars); a ratio from elsewhere snaps to the nearest.
  let i = -1
  if (cur !== undefined) {
    let best = Infinity
    rungs.forEach((r, k) => {
      if (Math.abs(r - cur) < best) {
        best = Math.abs(r - cur)
        i = k
      }
    })
  }
  const next = clamp(i + Math.sign(amount) * Math.max(1, Math.abs(Math.round(amount))), -1, 1)
  if (next === i && cur !== undefined) return null
  if (next < 0) {
    if (cur === undefined) return null
    delete p.settings.letterbox
    return 'Removed the cinematic bars'
  }
  const ratio = rungs[Math.min(next, rungs.length - 1)]!
  if (ratio === cur) return null
  p.settings.letterbox = ratio
  return ratio >= 1
    ? `Cinematic bars (${ratio}:1)`
    : `${cur === undefined ? 'Slight' : 'Wider'} cinematic bars`
}

/** Keeps the music bed covering the whole reel after the picture changed length. */
export function fitMusicToReel(p: Project, assets: StyleAssets): void {
  const length = reelLength(p)
  if (length <= 0) return
  for (const t of p.tracks) {
    if (t.kind !== 'audio' || t.locked) continue
    for (const c of t.clips) {
      if (c.type !== 'audio' || c.role !== 'music' || c.start !== 0) continue
      if (c.duration > length) c.duration = length
      else if (c.duration < length) {
        extendClip(c, 0, length - c.duration, assets[c.assetId]?.duration)
        // Cut from late in the song: the rest comes from before its in-point (it stays at 0).
        if (c.duration < length) {
          extendClip(c, length - c.duration, 0, assets[c.assetId]?.duration)
          c.start = 0
        }
      }
      c.audio.fadeOut = Math.min(c.audio.fadeOut, Math.floor(c.duration / 4))
      c.audio.fadeIn = Math.min(c.audio.fadeIn, Math.floor(c.duration / 4))
    }
  }
}

/**
 * Changes shot length by `factor` (> 1 longer). Stills always follow; videos are trimmed
 * or extended at their tail within the available source, except when the reel has
 * captions (speech): then videos keep their cuts so no sentence is chopped. The music bed
 * is refitted. Returns how many clips changed.
 */
export function retimeShots(
  p: Project,
  factor: number,
  assets: StyleAssets,
  opts: { videos?: boolean } = {},
): number {
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 0.01) return 0
  const speech = (p.captions?.words.length ?? 0) > 0
  const videos = opts.videos ?? !speech
  const min = Math.max(MIN_SHOT, minClipDuration(p.settings.fps))
  let changed = 0
  editMain(p, () => {
    for (const c of mainClips(p)) {
      const before = c.duration
      const wanted = Math.round(before * factor)
      if (c.type === 'image') {
        c.duration = clamp(wanted, Math.min(before, min), Math.max(before, MAX_STILL))
        keepEffectsInside(c)
      } else if (videos) {
        if (wanted > before) extendClip(c, 0, wanted - before, assets[c.assetId]?.duration)
        else if (before > min) {
          // A tail trim: ramps, keyframes and the source mapping stay exact.
          sliceInPlace(c, 0, Math.max(min, wanted), true, true)
        }
      }
      if (c.duration !== before) changed++
    }
  })
  if (changed) fitMusicToReel(p, assets)
  return changed
}

/** Shortest shot when every shot must fit a short reel and there is room to choose. */
const MIN_FIT_SHOT: Us = 250_000

/**
 * The shortest a shot may get for `n` of them to fit in `target`. Many photos in a few
 * seconds flash by, but they are all there; two frames is where that stops.
 */
const shortestFor = (p: Project, target: Us, n: number): Us =>
  Math.max(
    2 * minClipDuration(p.settings.fps),
    Math.min(MIN_FIT_SHOT, Math.floor((target / Math.max(1, n)) * 0.6)),
  )

/** The beats of a song in its own time, for a song whose asset does not carry them yet. */
export interface SongBeats {
  beats: readonly Us[]
  downbeats?: readonly Us[]
}

/**
 * Beat times on the timeline: the song's own (also past its current end, for a reel that
 * grows), else the beat markers.
 */
const reelBeats = (p: Project, assets: StyleAssets, song?: SongBeats): Us[] => {
  const bed = musicBed(p)
  const own = song?.beats.length ? song.beats : bed && assets[bed.assetId]?.beats
  const times =
    bed && own?.length
      ? timelineGrid(bed, own, [], true).beats
      : p.markers.filter((m) => m.kind === 'beat').map((m) => m.t)
  return times.filter((t) => t > 0).toSorted((x, y) => x - y)
}

/** Beat markers for the whole reel, after its length changed. */
const refreshBeats = (p: Project, assets: StyleAssets, song?: SongBeats): void => {
  const bed = musicBed(p)
  if (!bed) return
  const asset = assets[bed.assetId]
  const beats = song?.beats.length ? song.beats : (asset?.beats ?? [])
  setBeatMarkers(p, bed, beats, song?.downbeats ?? asset?.music?.downbeats ?? [])
}

/**
 * Moves every cut to the beat nearest its own place in `ideal`, not to the one nearest
 * wherever the cut before it ended up: rounding never adds up to one long shot and one
 * flash, and the reel keeps its length. Returns how many cuts are on a beat.
 */
function cutsToBeats(
  p: Project,
  grid: readonly Us[],
  ideal: readonly number[],
  assets: StyleAssets,
  min: Us,
): number {
  const n = ideal.length
  let used = -1
  let landed = 0
  editMain(p, () => {
    for (let k = 0; k < n; k++) {
      const layout = mainTrackLayout(p)
      const e = layout[k]!
      const next = layout[k + 1]
      const c = e.clip
      const before = c.duration
      const options: { want: Us; at: number; off: number }[] = []
      for (let g = used + 1; g <= grid.length - (n - k); g++) {
        let want = Math.round(grid[g]! - e.start)
        // With a transition, its middle is on the beat; its length depends on the shot's.
        if (next?.clip.transitionIn)
          for (let r = 0; r < 3; r++)
            want = Math.round(
              grid[g]! -
                e.start +
                effectiveOverlap(next.clip.transitionIn, want, next.clip.duration) / 2,
            )
        if (want < Math.max(min, e.overlap)) continue
        options.push({ want, at: g, off: Math.abs(grid[g]! - ideal[k]!) })
        if (grid[g]! > ideal[k]!) break
      }
      options.sort((x, y) => x.off - y.off)
      for (const o of options) {
        if (o.want > before) {
          extendClip(c, 0, o.want - before, assets[c.assetId]?.duration)
          if (Math.abs(c.duration - o.want) > 1) {
            // The footage ends before that beat: an earlier one.
            if (c.duration > before) sliceInPlace(c, 0, before, true, true)
            continue
          }
        } else if (o.want < before) sliceInPlace(c, 0, o.want, true, true)
        used = o.at
        landed++
        break
      }
    }
  })
  return landed
}

/** Where the cuts are now (a transition counts at its middle). */
const cutTimes = (p: Project): number[] =>
  mainTrackLayout(p).map((e, k, all) => e.end - (all[k + 1]?.overlap ?? 0) / 2)

/**
 * The cuts of the reel moved to the beat of its music, the reel as long as it was (to the
 * beat). Returns how many cuts are on a beat; 0 when the song has no usable beat.
 */
export function cutOnBeat(p: Project, assets: StyleAssets, song?: SongBeats): number {
  const n = mainClips(p).length
  const length = reelLength(p)
  const grid = reelBeats(p, assets, song).filter((t) => t <= length + SEC / 4)
  if (!n || grid.length < n || grid.at(-1)! < length * 0.85) return 0
  const landed = cutsToBeats(p, grid, cutTimes(p), assets, minClipDuration(p.settings.fps))
  fitMusicToReel(p, assets)
  refreshBeats(p, assets, song)
  return landed
}

/**
 * Every shot kept, each shortened by the same share until the reel is at most `target`
 * long (transitions shrink with their shots); with `fill`, a shorter reel grows to it. On a
 * reel with beats the cuts go to the beat, never past `target`, and short photos share the
 * time evenly. False when the shots cannot get that short.
 */
export function fitShotsTo(
  p: Project,
  target: Us,
  assets: StyleAssets,
  opts: { fill?: boolean; song?: SongBeats } = {},
): boolean {
  const n = mainClips(p).length
  const min = shortestFor(p, target, n)
  if (!n || target < min) return false
  const before = reelLength(p)
  const shrink = (goal: Us) => {
    // Overlaps shrink with the shots, so the length is not linear in the factor.
    for (let k = 0; k < 12 && reelLength(p) > goal; k++) {
      const factor = goal / reelLength(p)
      editMain(p, () => {
        for (const c of mainClips(p)) {
          const want = Math.max(min, Math.floor(c.duration * factor))
          if (want < c.duration) sliceInPlace(c, 0, want, true, true)
        }
      })
    }
  }
  if (opts.fill)
    for (let k = 0; k < 12 && reelLength(p) < target; k++)
      if (!retimeShots(p, Math.max(1.011, target / reelLength(p)), assets)) break
  shrink(target)
  if (reelLength(p) > target) return false
  // Speech keeps its own cuts.
  let grid = p.captions?.words.length
    ? []
    : reelBeats(p, assets, opts.song).filter((t) => t <= target)
  // Known beats that stop early (an old, shorter bed) would pull the last cuts back to them.
  if (grid.length >= n && grid.at(-1)! >= target * 0.85) {
    const even = mainClips(p).every((c) => c.type === 'image') && target / n < 1_500_000
    if (even) {
      // Between the beats too when a shot is only a beat or two long, or it could not be even.
      const step = target / grid.length
      if (step > target / n / 3)
        grid = grid.flatMap((t, k) => [Math.round((t + (grid[k - 1] ?? 0)) / 2), t])
    }
    const ideal = even ? mainClips(p).map((_, k) => (target * (k + 1)) / n) : cutTimes(p)
    cutsToBeats(p, grid, ideal, assets, min)
    if (reelLength(p) > target) shrink(target)
  }
  // "5 seconds" is 5.0, not the last beat before it: the end needs no beat.
  settleLength(p, Math.min(target, opts.fill ? target : before), assets)
  fitMusicToReel(p, assets)
  if (grid.length) refreshBeats(p, assets, opts.song)
  return true
}

/**
 * Makes the reel exactly `target` long, to the microsecond where the footage allows. The
 * difference is shared: first the last shot (cuts before it stay on their beat), then, when
 * that would leave it a flash or far longer than the others, every shot that is not
 * `pinned`, and only then the pinned ones. Photos stretch freely, videos within their footage.
 */
export function settleLength(
  p: Project,
  target: Us,
  assets: StyleAssets,
  pinned: ReadonlySet<string> = new Set(),
): boolean {
  const min = shortestFor(p, target, mainClips(p).length)
  const missing = () => target - reelLength(p)
  // Length correction runs after Auto edit. It must respect the same
  // source boundaries as the beat planner when stretching a generated shot.
  const limits =
    missing() > 0 && mainClips(p).some((c) => c.type === 'video' && c.origin?.by === 'autoedit')
      ? sourceEnds(mainClips(p), assets, minClipDuration(p.settings.fps))
      : undefined
  const resize = (c: MediaClip, want: Us): void => {
    const to = Math.max(Math.min(min, c.duration), Math.round(want))
    if (to > c.duration) {
      if (c.type === 'image') c.duration = to
      else {
        const limit = c.origin?.by === 'autoedit' ? limits?.get(c.id) : undefined
        extendClip(c, 0, to - c.duration, limit ?? assets[c.assetId]?.duration)
      }
    } else if (to < c.duration) sliceInPlace(c, 0, to, true, true)
  }
  const last = mainClips(p).at(-1)
  if (!last || target < min) return false
  const hold = holdToCuts(p)
  // The last shot alone, when it stays a normal shot.
  if (!pinned.has(last.id)) {
    const want = last.duration + missing()
    const others = mainClips(p).filter((c) => c !== last)
    const mean = others.length ? others.reduce((n, c) => n + c.duration, 0) / others.length : want
    if (!others.length || (want >= mean * 0.6 && want <= mean * 1.6))
      editMain(p, () => resize(last, want))
  }
  for (const free of [(c: MediaClip) => !pinned.has(c.id), () => true]) {
    // Overlaps and shots that run out of footage make it a few rounds.
    for (let k = 0; k < 24 && Math.abs(missing()) > 1; k++) {
      const off = missing()
      const shots = mainClips(p).filter(free)
      const sum = shots.reduce((n, c) => n + c.duration, 0)
      if (!sum) break
      const factor = Math.max(0.05, (sum + off) / sum)
      editMain(p, () => {
        for (const c of shots) resize(c, c.duration * factor)
      })
      if (missing() === off) break
    }
    // Rounding leaves a few microseconds: the last shot that can take them does.
    for (const c of mainClips(p).filter(free).toReversed()) {
      const off = missing()
      if (!off) break
      if (Math.abs(off) < 100_000) editMain(p, () => resize(c, c.duration + off))
    }
    if (Math.abs(missing()) <= 1) break
  }
  hold()
  fitMusicToReel(p, assets)
  return Math.abs(missing()) <= minClipDuration(p.settings.fps)
}

/**
 * Runs an edit of the transitions with every picture still coming when it came before (on the
 * beat, under its layers): the photo before it stays a little longer, or less long, for the
 * overlap. A video keeps its cut.
 */
export function keepStarts<T>(p: Project, edit: () => T): T {
  const was = new Map(mainTrackLayout(p).map((e) => [e.clip.id, e.start]))
  const result = edit()
  const min = minClipDuration(p.settings.fps)
  editMain(p, () => {
    const clips = mainClips(p)
    clips.slice(1).forEach((c, i) => {
      const before = clips[i]!
      const e = mainTrackLayout(p)
      const at = e.find((x) => x.clip.id === c.id)
      const want = was.get(c.id)
      if (before.type !== 'image' || !at || want === undefined || at.start === want) return
      before.duration = Math.max(min, before.duration + want - at.start)
      keepEffectsInside(before)
    })
  })
  return result
}

/**
 * Puts `t` on every `every`-th cut of the main track (talking reels: at most every 3rd)
 * and takes every other transition off: a look's transitions replace the ones already
 * there (Auto edit's, an earlier look's), they never mix with them.
 */
export function setTransitions(
  p: Project,
  t: { type: TransitionType; duration: Us; every: number },
): number {
  const speech = (p.captions?.words.length ?? 0) > 0
  const every = Math.max(1, speech ? Math.max(3, t.every) : t.every)
  let n = 0
  keepStarts(p, () =>
    editMain(p, () => {
      mainClips(p).forEach((c, i) => {
        if (i > 0 && i % every === 0) {
          c.transitionIn = { type: t.type, duration: t.duration }
          n++
        } else delete c.transitionIn
      })
    }),
  )
  return n
}

/**
 * Fewer (`amount` -1: every other one goes), none (-2) or more (+1: every cut without one
 * gets the reel's transition type, else a dissolve) transitions. Returns what changed.
 */
export function stepTransitions(p: Project, amount: number): StyleResult {
  const clips = mainClips(p)
  if (clips.length < 2) throw new OpError('no_cuts', 'The reel needs two clips for a transition')
  const now = clips.filter((c) => c.transitionIn)
  if (amount < 0) {
    if (!now.length) return { changes: ['There are no transitions: every cut is already hard'] }
    const drop = amount <= -2 || now.length === 1 ? now : now.filter((_, i) => i % 2 === 1)
    keepStarts(p, () => {
      for (const c of drop) delete c.transitionIn
    })
    return {
      changes: [
        drop.length === now.length
          ? 'No transitions: hard cuts everywhere'
          : `Fewer transitions (${now.length} → ${now.length - drop.length})`,
      ],
    }
  }
  const counts = new Map<TransitionType, number>()
  for (const c of now) counts.set(c.transitionIn!.type, (counts.get(c.transitionIn!.type) ?? 0) + 1)
  const type =
    [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0] ??
    (p.look ? LOOKS[p.look.id].transition.type : 'dissolve')
  const duration = p.look ? LOOKS[p.look.id].transition.duration : 500_000
  let n = 0
  keepStarts(p, () =>
    editMain(p, () => {
      clips.forEach((c, i) => {
        if (i === 0 || c.transitionIn) return
        c.transitionIn = { type, duration }
        n++
      })
    }),
  )
  const after = mainClips(p).filter((c) => c.transitionIn).length
  if (!n || after === now.length) return { changes: ['Every cut already has a transition'] }
  return { changes: [`More transitions (${now.length} → ${after})`] }
}

/** Removes transitions of `type` (all when undefined). */
export function removeTransitions(p: Project, type?: TransitionType): number {
  let n = 0
  keepStarts(p, () => {
    for (const c of mainClips(p))
      if (c.transitionIn && (!type || c.transitionIn.type === type)) {
        delete c.transitionIn
        n++
      }
  })
  return n
}

/**
 * Slow push-in: stills zoom in; videos without their own scale animation get +6 %. A clip
 * that already moves (Auto edit's Ken Burns, a punch-in) keeps its motion: a second one on
 * top would compound.
 */
export function gentleZoom(p: Project): number {
  let n = 0
  for (const c of mainClips(p)) {
    if (c.type === 'image') {
      if (!isMoving(c)) {
        c.autoMotion = 'zoomIn'
        c.motionOrigin = origin('chat')
        n++
      }
      continue
    }
    if (c.transform.scale.keyframes.length) continue
    const base = c.transform.scale.value
    const keys: Keyframe[] = [
      { t: 0, value: base, easing: 'linear' },
      {
        t: Math.max(1, c.duration - 1),
        value: Math.round(base * 1.06 * 1000) / 1000,
        easing: 'linear',
      },
    ]
    c.transform.scale.keyframes = keys
    c.autoZoom = { intensity: 0.1 }
    n++
  }
  return n
}

/** Undoes `gentleZoom` (and other automatic zooms). */
export function removeGentleZoom(p: Project): number {
  let n = 0
  for (const c of mainClips(p)) {
    const move = c.autoMotion === 'zoomIn' || c.motionOrigin?.run === LOOK_RUN
    if (c.type === 'image' && move && c.motionOrigin?.by !== 'autoedit') {
      c.autoMotion = 'none'
      delete c.motionOrigin
      n++
    } else if (c.autoZoom) {
      c.transform.scale.keyframes = []
      delete c.autoZoom
      delete c.motionOrigin
      n++
    }
  }
  return n
}

/**
 * "Remove the zoom" / "undo the zoom on pic 3": the clips (all main clips, or `clipId`)
 * stop moving: punch-ins, push-ins, Ken Burns moves and photo auto motion come off, each
 * clip held at the frame its motion started from. Returns what changed.
 */
export function removeMotion(p: Project, clipId?: string): StyleResult {
  const all = mainClips(p)
  const clips = clipId ? all.filter((c) => c.id === clipId) : all
  if (!clips.length) throw new OpError('no_clip', 'That clip is not in the reel any more')
  let n = 0
  for (const c of clips) if (freezeMotion(c)) n++
  const which = clipId ? `clip ${all.findIndex((c) => c.id === clipId) + 1}` : 'the reel'
  return {
    changes: [n ? `No more zoom on ${which}` : `There is no zoom on ${which}`],
  }
}

/** Punch-ins on key words / bars, else at each shot's start. */
export function punchZoom(p: Project, intensity = 0.5): number {
  let moments = zoomMoments(p)
  if (!moments.length)
    moments = mainTrackLayout(p).map((e) => ({ start: e.start + 100_000, end: e.start + 500_000 }))
  return applyAutoZoom(p, moments, { intensity })
}

/**
 * Sets (amount > 0) or weakens (amount < 0) the look filter on every visual clip. A clip
 * that already has this filter gets stronger; "less" lowers any filter and drops it near 0.
 */
export function stepFilter(
  p: Project,
  filter: FilterRef | null | undefined,
  amount: number,
): number {
  let n = 0
  for (const c of mediaClips(p)) {
    if (amount > 0) {
      if (!filter) continue
      const same = c.filter?.ref === filter.ref
      const intensity = same
        ? clamp(c.filter!.intensity + 0.2 * amount, 0, 1)
        : clamp(filter.intensity + 0.2 * (amount - 1), 0, 1)
      c.filter = { ref: filter.ref, intensity: Math.round(intensity * 100) / 100 }
      n++
    } else if (c.filter) {
      const intensity = c.filter.intensity + 0.3 * amount
      if (intensity < LOOK_FILTER_MIN) delete c.filter
      else c.filter.intensity = Math.round(intensity * 100) / 100
      n++
    }
  }
  return n
}

export interface LookOptions {
  assets: StyleAssets
  /** The pack filter to use for this look (resolved by the caller from `filterTags`). */
  filter?: FilterRef | null
  /**
   * The request names the look without "more" ("make it cinematic"): the reel ends up with
   * at least `amount` steps of it, so asking twice is the same as asking once. Without it
   * each request is a step ("more cinematic" strengthens it).
   */
  set?: boolean
  /** The pack effect that belongs to this look, when the packs have one. */
  effect?: FilterRef | null
  /** What stays as it is ("more cinematic but keep the length"). */
  keep?: ReadonlySet<LookPart>
}

/**
 * Applies a look `amount` steps (+1 "more cinematic", -1 "less cinematic"). The reel holds
 * one look (`p.look`): another look comes off first (its colour, filter, bars, pacing,
 * transitions and motion), so looks replace each other instead of compounding. Returns
 * what changed, plus the music mood to fetch for positive steps.
 */
export function applyLook(p: Project, look: LookId, amount: number, o: LookOptions): StyleResult {
  // Its type may make a line taller or wider than the room it had.
  return keepLinesClear(p, o.assets, () => stepLook(p, look, amount, o))
}

function stepLook(p: Project, look: LookId, amount: number, o: LookOptions): StyleResult {
  const preset = LOOKS[look]
  const a = clamp(Math.round(amount) || 1, -3, 3)
  const changes: string[] = []
  if (!mainClips(p).length) throw new OpError('no_clips', 'Add some clips first')

  if (a > 0 && p.look && p.look.id !== look) changes.push(...dropLook(p, o.assets))
  const now = p.look?.id === look ? p.look.level : 0
  // "Less cinematic" on a reel without the look still steps away from it (untracked).
  const target = now === 0 && a < 0 ? a : clamp(o.set && a > 0 ? Math.max(now, a) : now + a, 0, 3)
  const step = target - now
  if (step === 0) {
    changes.push(
      a > 0
        ? `The reel is already ${now >= 3 ? `as ${preset.label} as it goes` : preset.label}`
        : `The reel is not ${preset.label}`,
    )
    return { changes }
  }
  const up = step > 0

  const keep = o.keep ?? new Set<LookPart>()
  if (!keep.has('colour') && shiftAdjustments(p, preset.adjust, step) > 0) {
    const words = describeAdjust(preset.adjust, step)
    if (words) changes.push(words)
  }
  const f = keep.has('colour') ? 0 : stepFilter(p, up ? o.filter : null, step)
  if (f > 0)
    changes.push(up ? `${capital(preset.label)} colour filter` : 'Toned the colour filter down')
  if (preset.letterbox) {
    const bars = stepLetterbox(p, o.assets, step)
    if (bars) changes.push(bars)
  }
  // (Before the pace: the photos give back what they stayed for the transitions.)
  const hard =
    target <= 0 && !keep.has('transitions') && removeTransitions(p, preset.transition.type) > 0
  let paced = 1
  if (preset.pace !== 1 && !keep.has('length')) {
    const factor = preset.pace ** step
    if (retimeShots(p, factor, o.assets) > 0) {
      paced = factor
      changes.push(factor > 1 ? 'Longer shots, slower pacing' : 'Shorter shots, quicker pacing')
    }
  }
  if (keep.has('transitions')) {
    // They stay as they are.
  } else if (target > 0) {
    const n = setTransitions(p, preset.transition)
    if (n > 0 && now === 0) changes.push(`${transitionName(preset.transition.type)} between shots`)
  } else if (hard) changes.push('Back to hard cuts')
  if (keep.has('movement')) {
    // It stays as it is.
  } else if (preset.zoom === 'gentle' || preset.zoom === 'mix') {
    const mix = preset.zoom === 'mix'
    const n = target > 0 ? (mix ? mixMotion(p, LOOK_RUN) : gentleZoom(p)) : removeGentleZoom(p)
    const on = mix ? 'A slow move on each shot' : 'Gentle push-in on each shot'
    if (n > 0) changes.push(target > 0 ? on : 'Removed the slow zooms')
  } else if (preset.zoom === 'punch') {
    const n = target > 0 ? punchZoom(p, clamp(0.35 + 0.15 * target, 0.2, 0.9)) : removeGentleZoom(p)
    if (n > 0) changes.push(target > 0 ? 'Punch-in zooms on key moments' : 'Removed the zooms')
  }

  if (target > 0) {
    const pace = (p.look?.id === look ? (p.look.pace ?? 1) : 1) * paced
    const filter = up && !keep.has('colour') ? o.filter?.ref : p.look?.filter
    const effect =
      p.look?.effect ?? (up && !keep.has('colour') ? addEffect(p, o.effect) : undefined)
    if (effect && !p.look?.effect) changes.push(`${capital(preset.label)} effect`)
    const type = p.look?.type
    p.look = {
      id: look,
      level: target,
      ...(filter ? { filter } : {}),
      ...(effect ? { effect } : {}),
      ...(type ? { type } : {}),
      ...(Math.abs(pace - 1) > 0.001 ? { pace: Math.round(pace * 1000) / 1000 } : {}),
    }
    if (!keep.has('text') && setType(p, preset.type) > 0)
      changes.push(`Text in ${preset.type.fontFamily}`)
  } else if (p.look?.id === look) {
    resetType(p)
    removeEffect(p, p.look.effect)
    delete p.look
  }
  return { changes, ...(up ? { musicMood: preset.music } : {}) }
}

/** Puts the look's effect on every clip without it; returns its ref when any got it. */
const addEffect = (p: Project, effect: FilterRef | null | undefined): string | undefined => {
  let n = 0
  if (effect)
    for (const c of mainClips(p)) {
      if (c.effects.some((e) => e.ref === effect.ref)) continue
      c.effects.push({ id: newId('e_'), ref: effect.ref, start: 0, intensity: effect.intensity })
      n++
    }
  return n ? effect!.ref : undefined
}
const removeEffect = (p: Project, ref: string | undefined): void => {
  if (ref)
    for (const c of mainClips(p))
      if (c.effects.some((e) => e.ref === ref)) c.effects = c.effects.filter((e) => e.ref !== ref)
}

/**
 * Takes the reel's look off (`p.look`): its colour steps back, its filter, bars, pacing,
 * transitions and push-ins go. Returns what changed.
 */
export function dropLook(p: Project, assets: StyleAssets): string[] {
  const cur = p.look
  if (!cur) return []
  const preset = LOOKS[cur.id]
  shiftAdjustments(p, preset.adjust, -cur.level)
  for (const c of mediaClips(p)) if (cur.filter && c.filter?.ref === cur.filter) delete c.filter
  if (preset.letterbox) stepLetterbox(p, assets, -cur.level)
  // (Before the pace: the photos give back what they stayed for the transitions.)
  removeTransitions(p)
  if (cur.pace) retimeShots(p, 1 / cur.pace, assets)
  removeGentleZoom(p)
  resetType(p)
  removeEffect(p, cur.effect)
  delete p.look
  return [`The ${preset.label} look comes off first`]
}

const transitionName = (t: TransitionType): string =>
  ({
    dissolve: 'Soft dissolves',
    fade: 'Slow fades',
    whip: 'Quick whip transitions',
    fadeblack: 'Dips to black',
    slideleft: 'Quick slides',
    flash: 'Flashes',
  })[t as 'dissolve'] ?? `${capital(t)} transitions`

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

const ADJUST_WORDS: Partial<Record<AdjustKey, [string, string]>> = {
  contrast: ['more contrast', 'less contrast'],
  saturation: ['richer colour', 'muted colour'],
  temperature: ['warmer', 'cooler'],
  grain: ['film grain', 'less grain'],
  vignette: ['vignette', 'less vignette'],
  brightness: ['brighter', 'darker'],
  vibrance: ['more vibrance', 'less vibrance'],
  sharpen: ['sharper', 'softer'],
}

/** "Colour: more contrast, muted colour, film grain" for a change. */
const describeAdjust = (delta: Partial<Record<AdjustKey, number>>, amount: number): string => {
  const parts: string[] = []
  for (const [k, v] of Object.entries(delta) as Array<[AdjustKey, number]>) {
    const w = ADJUST_WORDS[k]
    if (w) parts.push(v * amount > 0 ? w[0] : w[1])
  }
  return parts.length ? `Colour: ${parts.join(', ')}` : ''
}

/** Brighter (amount > 0) or darker. */
export function adjustBrightness(p: Project, amount: number): StyleResult {
  if (!mediaClips(p).length) throw new OpError('no_clips', 'Add some clips first')
  shiftAdjustments(p, BRIGHTNESS_STEP, amount)
  return { changes: [amount > 0 ? 'Brighter picture' : 'Darker, moodier picture'] }
}

/** Caption size ×1.2 per step (bigger) or ÷1.2 (smaller). */
export function scaleCaptions(p: Project, amount: number): StyleResult {
  const c = p.captions
  if (!c?.words.length)
    throw new OpError('no_captions', 'There are no captions yet. Say "add captions" first')
  const before = c.style.base.fontSize
  const size = clamp(Math.round(before * 1.2 ** amount), 24, 200)
  if (size === before) return { changes: [] }
  c.style.base.fontSize = size
  return { changes: [`Captions ${size > before ? 'bigger' : 'smaller'} (${before} → ${size} px)`] }
}

/**
 * The `index`-th main clip (1-based; negative counts from the end, -1 = the last one).
 * Throws a message for the creator when the reel has no such clip.
 */
export function mainClipAt(p: Project, index: number): MediaClip {
  const clips = mainClips(p)
  const clip = clips[index < 0 ? clips.length + index : index - 1]
  if (!clip)
    throw new OpError(
      'no_clip',
      clips.length
        ? `There is no clip ${index < 0 ? 'there' : index} (the reel has ${clips.length} clip${clips.length === 1 ? '' : 's'})`
        : 'The reel has no clips yet',
    )
  return clip
}

/** Removes the `index`-th main clip (1-based; -1 = the last one). The music bed is refitted. */
export function removeMainClip(p: Project, index: number, assets: StyleAssets): StyleResult {
  const clip = mainClipAt(p, index)
  const clips = mainClips(p)
  if (clips.length === 1) throw new OpError('last_clip', 'That is the only clip in the reel')
  const i = clips.indexOf(clip)
  deleteClips(p, [clip.id])
  // Else the bed runs on past the last clip: the export would end on black frames.
  fitMusicToReel(p, assets)
  return { changes: [`Removed clip ${i + 1}${clip.name ? ` (${clip.name})` : ''}`] }
}

/** A main clip by id and its 1-based position; throws when it left the reel. */
const shot = (p: Project, clipId: string): { clip: MediaClip; n: number } => {
  const i = mainClips(p).findIndex((c) => c.id === clipId)
  if (i < 0) throw new OpError('no_clip', 'That clip is not in the reel any more')
  return { clip: mainClips(p)[i]!, n: i + 1 }
}

const secs = (us: Us): string => `${Math.round(us / 100_000) / 10} s`

/**
 * Sets one main clip to `seconds` long (its tail is trimmed, or extended within the
 * available footage), or without `seconds` cuts it to about 70 %. The music bed is refitted.
 */
export function trimShot(
  p: Project,
  clipId: string,
  seconds: number | undefined,
  assets: StyleAssets,
): StyleResult {
  const { clip, n } = shot(p, clipId)
  const before = clip.duration
  const min = Math.max(MIN_SHOT, minClipDuration(p.settings.fps))
  const target =
    seconds !== undefined && seconds > 0
      ? Math.max(minClipDuration(p.settings.fps), Math.round(seconds * SEC))
      : Math.max(min, Math.round(before * 0.7))
  if (target === before) return { changes: [`Clip ${n} is already ${secs(before)}`] }
  if (seconds === undefined && target >= before)
    throw new OpError('too_short', `Clip ${n} is already very short (${secs(before)})`)
  const start = mainTrackLayout(p).find((e) => e.clip.id === clipId)!.start
  trimClip(p, clipId, { end: start + target }, { asset: assets[clip.assetId] })
  const after = shot(p, clipId).clip.duration
  if (after === before)
    return { changes: [`Clip ${n} stays ${secs(before)}: there is no more footage to add`] }
  fitMusicToReel(p, assets)
  const note = after < target ? ' (all of its footage)' : ''
  return { changes: [`Clip ${n}: ${secs(before)} → ${secs(after)}${note}`] }
}

/** Slowest and fastest speed a chat or Ask request sets on a clip. */
export const CLIP_SPEED_MIN = 0.25
export const CLIP_SPEED_MAX = 4

/**
 * Plays one main video clip at `speed` (0.5 = slow motion); its length follows. With
 * `relative`, `speed` multiplies the clip's current speed ("slower" on a 0.5× clip goes
 * slower still) and the result stays within CLIP_SPEED_MIN..CLIP_SPEED_MAX, never moving
 * the other way.
 */
export function shotSpeed(
  p: Project,
  clipId: string,
  speed: number,
  assets: StyleAssets,
  o: { relative?: boolean } = {},
): StyleResult {
  const { clip, n } = shot(p, clipId)
  if (clip.type !== 'video')
    throw new OpError('not_timed', `Clip ${n} is a photo, so it has no speed to change`)
  const before = clip.duration
  let factor = speed
  if (o.relative) {
    const slower = speed <= 1
    const raw = Math.round(clip.speed * speed * 100) / 100
    factor = slower ? Math.max(raw, CLIP_SPEED_MIN) : Math.min(raw, CLIP_SPEED_MAX)
    if (slower ? factor >= clip.speed : factor <= clip.speed)
      return {
        changes: [
          `Clip ${n} is already as ${slower ? 'slow' : 'fast'} as it goes (${clip.speed}×)`,
        ],
      }
  }
  if (clip.speed === factor) return { changes: [`Clip ${n} already plays at ${factor}×`] }
  setClipSpeed(p, clipId, factor)
  fitMusicToReel(p, assets)
  const after = shot(p, clipId).clip.duration
  const what = factor < 1 ? 'in slow motion' : factor > 1 ? 'sped up' : 'at normal speed'
  return { changes: [`Clip ${n} ${what} (${factor}×, ${secs(before)} → ${secs(after)})`] }
}

/** Mutes the sound of one main video clip. */
export function muteShot(p: Project, clipId: string): StyleResult {
  const { clip, n } = shot(p, clipId)
  if (clip.type !== 'video') throw new OpError('no_audio', `Clip ${n} is a photo; it has no sound`)
  if (clip.audio.muted) return { changes: [`Clip ${n} is already muted`] }
  clip.audio.muted = true
  return { changes: [`Muted clip ${n}`] }
}

/** Moves one main clip to the start or the end of the reel. */
export function moveShot(p: Project, clipId: string, to: 'start' | 'end'): StyleResult {
  const { n } = shot(p, clipId)
  const count = mainClips(p).length
  if ((to === 'start' && n === 1) || (to === 'end' && n === count))
    return { changes: [`Clip ${n} is already at the ${to}`] }
  moveClip(p, clipId, { index: to === 'start' ? 0 : count - 1 })
  return { changes: [`Moved clip ${n} to the ${to}`] }
}

/** Moves `clipId` to the start of the main track. */
export function moveToFront(p: Project, clipId: string): StyleResult {
  const clips = mainClips(p)
  const i = clips.findIndex((c) => c.id === clipId)
  if (i < 0) throw new OpError('no_clip', 'That shot is not in the reel any more')
  if (i === 0) return { changes: ['The best shot already opens the reel'] }
  moveClip(p, clipId, { index: 0 })
  return { changes: [`Moved shot ${i + 1} to the start`] }
}

/** Lowercase words of a file name ("IMG_2041 Beach-day.jpg" → img 2041 beach day). */
const nameWords = (name: string): string[] =>
  name
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

/** Whether a file name matches a query word (prefix match, so "beach" finds "beaches"). */
export const nameMatches = (name: string, query: string): boolean => {
  const words = nameWords(name)
  const q = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
  return (
    q.length > 0 &&
    q.every((w) => words.some((n) => n.startsWith(w) || (w.startsWith(n) && n.length >= 4)))
  )
}

/**
 * Keeps only the main clips whose media matches: by kind (photos / videos) and/or by a word
 * in the file name ("beach"). Throws when nothing would be left. The music bed is refitted.
 */
export function keepOnly(
  p: Project,
  assets: StyleAssets,
  q: { query?: string; media?: 'image' | 'video' },
): StyleResult {
  const clips = mainClips(p)
  const keep = clips.filter((c) => {
    if (q.media && c.type !== q.media) return false
    if (!q.query) return true
    const a = assets[c.assetId]
    return nameMatches(a?.name ?? c.name ?? '', q.query) || nameMatches(c.name ?? '', q.query)
  })
  const what = [q.query, q.media === 'image' ? 'photos' : q.media === 'video' ? 'videos' : 'clips']
    .filter(Boolean)
    .join(' ')
  if (!keep.length)
    throw new OpError('no_match', `No ${what} found in the reel (matching is by file name)`)
  if (keep.length === clips.length) return { changes: [`Every clip is already one of the ${what}`] }
  const ids = new Set(keep.map((c) => c.id))
  deleteClips(
    p,
    clips.filter((c) => !ids.has(c.id)).map((c) => c.id),
  )
  fitMusicToReel(p, assets)
  return { changes: [`Kept only the ${what} (${keep.length} of ${clips.length} clips)`] }
}

/** One step of "louder" / "quieter" on the music bed: ×1.4, about 3 dB. */
export const MUSIC_LEVEL_STEP = 1.4

/**
 * The music bed louder (`amount` > 0) or quieter, `amount` steps, kept within 0.05..4 (the
 * music is never silenced this way). Throws when the reel has no music.
 */
export function musicLevel(p: Project, amount: number): StyleResult {
  const music = p.tracks
    .filter((t) => t.kind === 'audio' && !t.locked)
    .flatMap((t) => t.clips)
    .filter((c): c is AudioClip => c.type === 'audio' && c.role === 'music')
  if (!music.length)
    throw new OpError('no_music', 'There is no music yet. Try “add some upbeat music”')
  let changed = false
  for (const c of music) {
    const before = c.audio.volume
    const next = clamp(Math.round(before * MUSIC_LEVEL_STEP ** amount * 100) / 100, 0.05, 4)
    if (next !== before) changed = true
    c.audio.volume = next
  }
  const pct = Math.round(music[0]!.audio.volume * 100)
  if (!changed)
    return {
      changes: [`The music is already as ${amount > 0 ? 'loud' : 'quiet'} as it goes (${pct} %)`],
    }
  return { changes: [`Music ${amount > 0 ? 'louder' : 'quieter'} (${pct} %)`] }
}

/**
 * Cuts `seconds` off the start or the end of the reel: whole shots that fall inside go,
 * the shot at the cut is trimmed (its head at the start, its tail at the end). At least
 * one shot of at least MIN_SHOT is always left. The music bed is refitted.
 */
export function cutReelEdge(
  p: Project,
  edge: 'start' | 'end',
  seconds: number,
  assets: StyleAssets,
): StyleResult {
  const total = reelLength(p)
  const cut = Math.round(seconds * SEC)
  const min = Math.max(MIN_SHOT, minClipDuration(p.settings.fps))
  if (!mainClips(p).length) throw new OpError('no_clips', 'The reel has no clips yet')
  if (!(cut > 0)) return { changes: [] }
  if (total - cut < min)
    throw new OpError('too_long', `The reel is only ${secs(total)} long, so ${secs(cut)} can’t go`)
  const target = total - cut
  // Each pass removes or trims the shot at the edge; a transition can make a pass fall
  // short by its overlap, hence the loop (bounded by the shot count).
  for (let guard = mainClips(p).length + 2; guard > 0 && reelLength(p) > target; guard--) {
    const layout = mainTrackLayout(p)
    const e = edge === 'start' ? layout[0]! : layout.at(-1)!
    const need = reelLength(p) - target
    const len = e.end - e.start
    if (len - need < min && layout.length > 1) {
      deleteClips(p, [e.clip.id])
      continue
    }
    const keep = Math.max(min, len - need)
    if (keep >= len) break
    trimClip(p, e.clip.id, edge === 'start' ? { start: e.end - keep } : { end: e.start + keep }, {
      asset: assets[e.clip.assetId],
    })
  }
  fitMusicToReel(p, assets)
  const after = reelLength(p)
  return {
    changes: [`Cut ${secs(total - after)} off the ${edge} (${secs(total)} → ${secs(after)})`],
  }
}
