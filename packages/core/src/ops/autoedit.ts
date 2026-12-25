/**
 * Auto Edit assembler: turns chosen moments (source ranges in story order) plus a style
 * into a finished timeline, in place, so the caller can wrap it in ONE undoable dispatch:
 *
 *   main track = the moments in order (each clip keeps the look of the user's existing clip
 *   of that asset), one look filter → music at 0 (inserted when given as an asset) → timing
 *   → music trimmed to end exactly with the picture → captions mapped through the new cuts →
 *   photo motion, effects → hook text over the opening (unless the creator has a text there), plus
 *   kicker lines and an ending line, never two texts on screen at once.
 *
 * Timing: without `creative` the cut points are synced to the beat (legacy behaviour).
 * With `creative` (an edit style + seed) the shots are planned on the music: cuts on beats,
 * shot lengths following the music's energy, a hero hold, punch-in double cuts, a few
 * purposeful transitions at phrase boundaries / energy changes, and an ending on a phrase.
 * The same seed gives the same edit; another seed reshuffles within the style.
 *
 * Analysis (transcripts, beats, ranking) is the caller's job; this is pure data in → data out.
 */
import {
  Adjustments,
  type Asset,
  type AudioClip,
  type CaptionStyle,
  type FilterRef,
  type Keyframe,
  type MediaClip,
  type Origin,
  type Project,
  type TextAnimation,
  type TextClip,
  TextStyle,
  type TransitionType,
  type Us,
  type Word,
} from '../schema.ts'
import { chapterWeights, clearBands, filmStrips, type Montage } from './montage.ts'
import { sourceEnds } from './sourceEnds.ts'
import {
  focusAt,
  frameShot,
  headEnd,
  isHeadless,
  isOwnFraming,
  isUntouchedPhoto,
  type Sighting,
} from './framing.ts'
import { shareWindows } from './windows.ts'
import { evaluate } from '../animation.ts'
import { newId } from '../ids.ts'
import { buildCaptions } from './captions.ts'
import { syncToBeats, type BeatSyncOptions } from './beats.ts'
import { EDIT_STYLES, editStyle, type EditStyle, type EditStyleId } from './editstyle.ts'
import { clone, OpError } from './errors.ts'
import { insertMediaClip } from './insert.ts'
import { coverSize, movesFor, photoMotion, type Focus, type PhotoMove } from './kenburns.ts'
import {
  TEXT_ROLES,
  capHeight,
  chooseTextY,
  overlapArea,
  textRect,
  GAP,
  fitText,
  focusOfAsset,
  subjectRects,
  subjectsShown,
  textBlock,
  type Rect,
} from './textfit.ts'
import { insertMusicClip, reelLength } from './music.ts'
import { musicEndFade } from './musicgrid.ts'
import { scaleClipContent, subClip } from './slice.ts'
import { areasIn, clearSpot, moveTo, ownLayers } from './clear.ts'
import { normalizeMainTrack } from './main.ts'
import {
  AUTO_TEXT_PREFIX,
  isGenerated,
  isRestyled,
  isUntouchedTemplateText,
  signTemplateText,
  newRun,
  origin,
  reoriginate,
  signLook,
} from './origin.ts'
import {
  assertUnlocked,
  findClip,
  isFree,
  mainTrack,
  mainTrackLayout,
  minClipDuration,
  placeClip,
  projectDuration,
  sortTrack,
} from './project.ts'
import { musicGrid, planEveryShot, planShots, type MusicGrid, type ShotRequest } from './rhythm.ts'
import { hashSeed, seededRng, type Rng } from './seed.ts'
import { fitMusicToReel } from './style.ts'
import { bringInside } from './inside.ts'
import { sayWhole } from './speech.ts'
import { trimToPicture } from './texts.ts'
import {
  HOOK_MIN,
  HOOK_WINDOW,
  placeHookText,
  placeText,
  readableTextStyle,
  removeTexts,
  textSpans,
  textsIn,
} from './textlayout.ts'
import { sourceToTimeline } from './timemap.ts'
import { clearTechniques, FORM_TEXT, key } from '../reel/layers.ts'
import {
  applyQuick,
  applySignature,
  groundOf,
  type Signature,
  type SignatureRun,
} from '../reel/signatures.ts'
import { dressFootage } from '../reel/footage.ts'
import { papersOf } from '../reel/paper.ts'
import { planQuick, type QuickPlan } from '../reel/quick.ts'
import { Stage } from '../reel/stage.ts'
import { showWhole } from '../reel/whole.ts'
import { applyTechniques } from '../reel/techniques.ts'

export interface AutoEditMoment {
  assetId: string
  /** Source range (µs). Images use `end - start` as their on-screen time. */
  start: Us
  end: Us
  role?: 'hook' | 'value' | 'payoff'
  /** Ranker score (higher = stronger); the strongest later moment gets the hero hold. */
  score?: number
  /** What this part of a video is about, for framing (a photo has its own analysis). */
  focus?: Focus
  /** How the edit's idea wants this shot (reel/concept.ts). */
  direction?: ShotDirection
}

/** What the idea behind the edit decides for one shot. */
export interface ShotDirection {
  /** The camera move of a photo. */
  move?: PhotoMove
  /** Holds the photo in this framing instead (canvas position and scale). */
  frame?: { scale: number; x: number; y: number }
  /** How far the move goes: the scale it starts (or, moving out, ends) at and what it adds. */
  push?: { base: number; by: number }
  /** Its own grade, on top of the style's; a clip the creator graded keeps theirs. */
  grade?: Partial<Adjustments>
  /** Dissolves into the shot over this long; without it the cut is hard. */
  dissolve?: Us
}

/** Style-driven, seeded editing decisions (see the module docs). */
export interface AutoEditCreative {
  style: EditStyleId
  seed: number
  /** Follow a pack's shot lengths and cut accents, without copying its text or effects. */
  template?: {
    slots: readonly {
      duration: Us
      transitionIn?: { type: TransitionType; duration: Us } | undefined
    }[]
    musicHint?: { bpm?: number | undefined } | undefined
    /** The joins are what the format is known for: made as given, not as the style would. */
    joins?: boolean | undefined
  }
  /** Techniques (reel/techniques.ts) that serve the idea behind the edit; default: any. */
  techniques?: readonly string[]
  /** The form the idea behind the edit is shown in (reel/signatures.ts). */
  signature?: Signature
  /** Index of the reveal that should land on the music's strongest rise. */
  revealAt?: number
  wrapOpening?: boolean
  montage?: Montage
  /** Wanted reel length (default 30 s); the ending snaps to a phrase near it. */
  target?: Us
  /** Energy 0..1 per entry of `music.beats` (e.g. from the waveform), else a typical arc. */
  energy?: readonly number[]
  /** Subject point per asset (0..1 of the frame), from face / saliency analysis. */
  focus?: Readonly<Record<string, Focus>>
  /** What was in shot at several times of the recordings: their shots follow it. */
  sightings?: readonly Sighting[]
  /** Hook lines, best first: the first is shown (overrides `hookText.text`); callers rotate it for another take. */
  hooks?: readonly string[]
  /** Short lines shown on the beat across the reel (only without captions). */
  lines?: readonly string[]
  /** Closing line; `false` for none; default: one of the style's. */
  ending?: string | false
  /** Pack effect refs for the hits (flash + shake on the drop, glow on the hero). */
  effects?: { flash?: string; shake?: string; glow?: string }
}

export interface AutoEditPlan {
  moments: readonly AutoEditMoment[]
  /** Look applied to every clip. */
  filter?: FilterRef
  /**
   * Whether the style may change the colours of the clips: only when the creator asked for a look.
   * Without it photos and videos stay as they were taken.
   */
  look?: boolean
  /**
   * Legacy: transition into every `every`-th clip after the hook (default every clip).
   * With `creative`, only its type is used, as the style's preferred transition.
   */
  transition?: { type: TransitionType; duration: Us; every?: number }
  music?: {
    /** Existing audio clip to use … */
    clipId?: string
    /** … or an asset to insert at 0. */
    asset?: Asset
    /** Source in-point (start at the energetic section). */
    in?: Us
    /**
     * Beat times in the music's SOURCE time. Without a clip or an asset: the beat of a song
     * that is not in the reel (added when posting), in timeline time.
     */
    beats?: readonly Us[]
    /** Bar starts in the music's SOURCE time (from the beat tracker). */
    downbeats?: readonly Us[]
    /**
     * Cut on every beat (1), half bar (2) or bar (4). With a clear downbeat grid, 4 cuts on
     * the real bar starts and 2 is phase-aligned to them.
     */
    every?: 1 | 2 | 4
    volume?: number
    /** Lower the music under speech. */
    duck?: boolean
    /**
     * Cut on the music (default true). `false`: the music is only a bed; cuts follow the
     * footage (or the style's own pace), never the song's beats.
     */
    beatSync?: boolean
  }
  captions?: {
    transcripts: Readonly<Record<string, readonly Word[]>>
    style: CaptionStyle
    styleRef?: string
    language?: string
  }
  hookText?: {
    /** It is about the first shot and leaves with it, however the cuts land. */
    onOpening?: boolean
    text: string
    style?: Partial<TextStyle>
    presetRef?: string
    animationIn?: TextAnimation
    animationOut?: TextAnimation
    /** Default: the opening moment's length, 1.5–4 s. */
    duration?: Us
  }
  creative?: AutoEditCreative
}

export interface AutoEditStats {
  clips: number
  duration: Us
  beatSynced: boolean
  captionWords: number
  hookText: boolean
  musicClipId?: string
  /** Grid the cuts were synced to. */
  beatUnit?: 'beat' | 'bar'
  /** Creative edits: the style and seed used, and where the ending landed. */
  style?: EditStyleId
  seed?: number
  ending?: 'phrase' | 'bar' | 'beat'
  transitions?: number
  /** Kicker lines + ending line added. */
  lines?: number
  /** This run's id: the `origin.run` of everything it generated. */
  run: string
}

/**
 * What goes with an idea's own form: what a cut-out adds to a shot that stands alone, and the
 * dive from one plain shot into the next.
 */
const WITH_A_FORM: ReadonlySet<string> = new Set(['depth', 'stand-out', 'inside'])

const MUSIC_FADE_OUT: Us = 1_200_000
const HOOK_TEXT_MIN: Us = 1_500_000
const HOOK_TEXT_MAX: Us = 4_000_000
const SEC = 1_000_000
/** Text clips Auto edit adds are named with this prefix (a re-run replaces them). */
export { AUTO_TEXT_PREFIX }
const HOOK_Y = 480
/** Talking footage: text above the captions. */
const SPEECH_END_Y = 640
/** Smallest cap height (canvas px) of kicker / ending lines: reads on a 6.5" phone. */
const SECONDARY_MIN_CAP = 44
const SECONDARY_FADE = 160_000
/** A line across the reel may cover this much of the subject with its own area, no more. */
const MAX_COVER = 0.18

/**
 * True when `downbeats` form a usable bar grid over `beats`: at least four bars whose
 * spacing is steady (most bars within 15 % of the median bar length) and spans 2–8 beats.
 */
export function hasClearDownbeats(beats: readonly Us[], downbeats: readonly Us[]): boolean {
  if (downbeats.length < 4 || beats.length < 8) return false
  const bars = downbeats.slice(1).map((t, i) => t - downbeats[i]!)
  const sorted = bars.toSorted((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]!
  if (median <= 0) return false
  const steady = bars.filter((b) => Math.abs(b - median) <= median * 0.15).length
  if (steady / bars.length < 0.75) return false
  const beatGaps = beats
    .slice(1)
    .map((t, i) => t - beats[i]!)
    .toSorted((a, b) => a - b)
  const beat = beatGaps[Math.floor(beatGaps.length / 2)]!
  const perBar = beat > 0 ? median / beat : 0
  return perBar >= 1.75 && perBar <= 8.5
}

/** Sync options for a plan's music: bars when the downbeats are trustworthy. */
export function musicSyncOptions(
  every: 1 | 2 | 4,
  beats: readonly Us[],
  downbeats: readonly Us[],
): Omit<BeatSyncOptions, 'trackId'> {
  if (!hasClearDownbeats(beats, downbeats)) return { every }
  return every === 4 ? { unit: 'bar', every: 1, downbeats } : { unit: 'beat', every, downbeats }
}

const NEUTRAL: Adjustments = Adjustments.parse({})

/** Neutral, or exactly the grade an earlier Auto edit gave it, which a re-run replaces. */
const isAutoGrade = (
  a: Adjustments,
  given?: Partial<Adjustments>,
  neutralOnly = false,
): boolean => {
  const same = (g: Partial<Adjustments>): boolean =>
    (Object.keys(NEUTRAL) as Array<keyof Adjustments>).every(
      (k) => (a[k] ?? 0) === (g[k] ?? NEUTRAL[k]),
    )
  if (neutralOnly) return same({})
  return (
    same({}) || (!!given && same(given)) || Object.values(EDIT_STYLES).some((s) => same(s.grade))
  )
}

/** Colours an Auto edit of before gave the clip unasked: it graded and filtered in one go. */
const isAutoLook = (c: MediaClip): boolean =>
  c.origin?.by === 'autoedit' &&
  isAutoGrade(c.adjustments, c.autoGrade) &&
  !isAutoGrade(c.adjustments, undefined, true)

/** The style's grade with the shot's own on top, inside the sliders' range. */
const gradeOf = (style: EditStyle, own: Partial<Adjustments> = {}): Adjustments => {
  const out = { ...NEUTRAL, ...style.grade }
  for (const k of Object.keys(own) as Array<keyof Adjustments>)
    out[k] = Math.max(-100, Math.min(100, out[k] + (own[k] ?? 0)))
  return Adjustments.parse(out)
}

/** All of it in the middle of the canvas and still: that is a choice, not an edit's framing. */
const isFitted = (c: MediaClip): boolean =>
  c.fit === 'contain' &&
  !Object.values(c.crop).some(Boolean) &&
  ![c.transform.x, c.transform.y, c.transform.scale].some((a) => a.keyframes.length) &&
  c.transform.x.value === 540 &&
  c.transform.y.value === 960

/** Clip properties that carry over from the user's clip of the same asset. */
const carryOver = (from: MediaClip, to: MediaClip, asset: Asset): void => {
  // How an earlier run framed it is not how the creator wants it; a photo that was never touched
  // stands whole in the canvas, and the edit decides how all of it is seen.
  const framed = from.motionOrigin?.by === 'autoedit' && !isFitted(from)
  if (!framed && !isUntouchedPhoto(from)) to.fit = from.fit
  if (framed) to.fit = 'cover'
  else to.crop = clone(from.crop)
  to.adjustments = clone(from.adjustments)
  if (from.autoGrade) to.autoGrade = clone(from.autoGrade)
  to.audio = { ...clone(from.audio), fadeIn: 0, fadeOut: 0 }
  to.effects = []
  to.blendMode = from.blendMode
  if (from.chromaKey) to.chromaKey = clone(from.chromaKey)
  if (from.filter && !isAutoLook(from)) to.filter = clone(from.filter)
  // Keyframed transforms (e.g. a reframe path) are tied to the old source window.
  const t = from.transform
  const animated = [t.x, t.y, t.scale, t.rotation, t.opacity].some((a) => a.keyframes.length > 0)
  if (animated) return
  to.transform = clone(t)
  // So is the framing an earlier run chose for the moment it showed.
  if (from.motionOrigin?.by === 'autoedit' && t.scale.value === 1) {
    to.transform.x.value = 540
    to.transform.y.value = 960
  } else if (isOwnFraming(from, asset)) {
    to.transform.x.value = 540
    to.transform.y.value = 960
    to.transform.scale.value = 1
    to.fit = 'cover'
  }
}

/**
 * Music clips never outlast the picture: the bed starting at 0 is fitted to the reel, other
 * music clips past the end are trimmed or dropped (a fade-out keeps the trimmed end soft).
 */
export function fitMusicToPicture(p: Project, assets: Readonly<Record<string, Asset>>): void {
  const end = mainTrackLayout(p).at(-1)?.end ?? 0
  if (end <= 0) return
  fitMusicToReel(p, assets)
  for (const t of p.tracks) {
    if (t.kind !== 'audio' || t.locked) continue
    t.clips = t.clips.filter((c) => !(c.type === 'audio' && c.role === 'music' && c.start >= end))
    for (const c of t.clips) {
      if (c.type !== 'audio' || c.role !== 'music' || c.start + c.duration <= end) continue
      c.duration = end - c.start
      c.audio.fadeOut = Math.max(
        c.audio.fadeOut,
        Math.min(MUSIC_FADE_OUT, Math.floor(c.duration / 2)),
      )
    }
  }
}

/** Builds the timeline from `plan`. Throws OpError when no moment can be placed. */
export function assembleAutoEdit(
  p: Project,
  plan: AutoEditPlan,
  assets: Readonly<Record<string, Asset>>,
): AutoEditStats {
  const main = mainTrack(p)
  if (main.locked) throw new OpError('locked', 'The main track is locked')
  const music = plan.music
  const existingMusic = music?.clipId ? findClip(p, music.clipId) : undefined
  if (music?.clipId) {
    if (existingMusic?.clip.type !== 'audio')
      throw new OpError('no_music', 'The music clip was removed')
    assertUnlocked(existingMusic.track)
  }
  // Everything this run generates carries its origin, so the next run (Try another, a
  // second Auto edit) replaces it instead of adding a second layer.
  const run = newRun()
  const generated = origin('autoedit', run)
  // The shots are cut anew: a look's pacing is no longer in them (its colour is).
  if (p.look) delete p.look.pace
  clearBands(p)
  clearTechniques(p)
  const lengthBefore = reelLength(p)
  const min = minClipDuration(p.settings.fps)
  const creative = plan.creative
  const style = creative ? editStyle(creative.style) : undefined
  const rng = creative ? seededRng((creative.seed ^ hashSeed(creative.style)) >>> 0) : undefined
  const templates = new Map<string, MediaClip>()
  for (const c of main.clips)
    if ((c.type === 'video' || c.type === 'image') && !templates.has(c.assetId))
      templates.set(c.assetId, clone(c))

  // 1. Main track: the moments, in order.
  main.clips = []
  const momentOf = new Map<MediaClip, AutoEditMoment>()
  for (const m of plan.moments) {
    const asset = assets[m.assetId]
    if (!asset || asset.kind === 'audio') continue
    const span = Math.max(0, m.end - m.start)
    if (span < min) continue
    if (asset.kind === 'video') {
      const total = asset.duration ?? 0
      const start = Math.min(m.start, Math.max(0, total - min))
      const dur = Math.min(span, total - start)
      if (dur < min) continue
      const clip = insertMediaClip(p, {
        trackId: main.id,
        asset,
        index: main.clips.length,
        duration: dur,
      })
      clip.in = start
      const tpl = templates.get(asset.id)
      if (tpl?.type === 'video') carryOver(tpl, clip, asset)
      momentOf.set(clip, m)
    } else {
      const clip = insertMediaClip(p, {
        trackId: main.id,
        asset,
        index: main.clips.length,
        duration: span,
      })
      const tpl = templates.get(asset.id)
      // How all of it is seen follows from the time it gets (reel/whole.ts, reel/quick.ts).
      if (creative) clip.fit = 'cover'
      if (tpl) carryOver(tpl, clip, asset)
      // Creative edits move photos with keyframes chosen per shot (below).
      clip.autoMotion = creative
        ? 'none'
        : tpl?.autoMotion !== 'none' && tpl
          ? tpl.autoMotion
          : 'zoomIn'
      // The creator's own photo motion stays theirs; one Auto edit picked is generated.
      const own = tpl && tpl.autoMotion !== 'none' && !tpl.motionOrigin
      if (!creative && !own) clip.motionOrigin = clone(generated)
      momentOf.set(clip, m)
    }
  }
  if (!main.clips.length) throw new OpError('empty', 'None of the chosen moments could be placed')

  // 2. Look: one grade for the whole reel (+ legacy transitions).
  const mediaMain = (): MediaClip[] =>
    main.clips.filter((c): c is MediaClip => c.type === 'video' || c.type === 'image')
  const grade =
    (plan.look ? plan.filter : undefined) ??
    (creative && style?.id !== 'natural' ? mediaMain().find((c) => c.filter)?.filter : undefined)
  mediaMain().forEach((c, i) => {
    // A cut-only edit is still an edit. Persist the assembly origin across reopen.
    if (creative) c.origin = clone(generated)
    if (grade) c.filter = clone(grade)
    else if (creative && style?.id !== 'natural') delete c.filter
    // The style's light grade, unless the user graded the clip themselves.
    if (style && isAutoGrade(c.adjustments, c.autoGrade)) {
      const own = momentOf.get(c)?.direction?.grade
      c.adjustments = plan.look ? gradeOf(style, own) : clone(NEUTRAL)
      if (own && plan.look) c.autoGrade = clone(c.adjustments)
      else delete c.autoGrade
    }
    delete c.transitionIn
    const t = plan.transition
    // The hook → first moment cut stays hard: it is the beat the viewer is hooked on.
    if (!creative && t && i >= 2 && (i - 1) % Math.max(1, t.every ?? 1) === 0)
      c.transitionIn = { type: t.type, duration: t.duration }
  })
  normalizeMainTrack(p)

  // 3. Music at 0.
  let musicClip: AudioClip | undefined
  let beatSynced = false
  if (music) {
    if (existingMusic?.clip.type === 'audio') {
      musicClip = existingMusic.clip
    } else if (music.asset) {
      const total = music.asset.duration ?? 0
      const from = music.in ?? music.asset.music?.section?.start ?? 0
      musicClip = insertMusicClip(p, {
        asset: music.asset,
        ...(music.in !== undefined ? { sourceStart: music.in } : {}),
        // Creative timing needs the music that follows (the picture is fitted to it later).
        ...(creative && total > 0
          ? {
              length: Math.max(
                total - Math.min(from, total),
                Math.min(total, creative.target ?? 30 * SEC),
              ),
            }
          : {}),
        duck: music.duck ?? false,
        ...(music.beats ? { beats: music.beats } : {}),
        ...(music.downbeats ? { downbeats: music.downbeats } : {}),
      })
      musicClip.origin = clone(generated)
    }
  }
  const speech =
    !!plan.captions &&
    Object.values(plan.captions.transcripts).some((w) => w.some((x) => !x.filler))
  const template =
    !speech && creative?.template?.slots.some((s) => s.duration > 0) ? creative.template : undefined
  let beatUnit: AutoEditStats['beatUnit']
  let timeline: { beats: Us[]; downbeats: Us[]; energy?: number[]; end?: Us } | undefined
  if (musicClip && music) {
    if (music.clipId) {
      const assetDur = assets[musicClip.assetId]?.duration ?? musicClip.in + musicClip.duration
      if (music.in !== undefined) musicClip.in = Math.max(0, Math.min(music.in, assetDur - min))
      const full = Math.round(Math.max(0, assetDur - musicClip.in) / musicClip.speed)
      musicClip.start = 0
      musicClip.duration = Math.max(min, Math.min(full || musicClip.duration, assetDur))
    }
    if (music.volume !== undefined) musicClip.audio.volume = music.volume
    if (music.duck !== undefined) musicClip.duckUnderVoice = music.duck
    // The bed may temporarily span other clips while its full beat grid is mapped.
    if (music.beats?.length) {
      const mc = musicClip
      const toTimeline = (src: readonly Us[]): Array<{ t: Us; i: number }> =>
        src
          .map((b, i) => ({ t: sourceToTimeline(mc, b), i }))
          .filter((x): x is { t: Us; i: number } => x.t !== undefined && x.t > 0)
          .map((x) => ({ t: Math.round(x.t), i: x.i }))
      const mapped = toTimeline(music.beats)
      const downs = toTimeline(music.downbeats ?? []).map((x) => x.t)
      const energy = creative?.energy
      timeline = {
        beats: mapped.map((x) => x.t),
        downbeats: downs,
        ...(energy?.length === music.beats.length
          ? { energy: mapped.map((x) => energy[x.i] ?? 0.5) }
          : {}),
        end: musicClip.duration,
      }
      if (music.beatSync === false) timeline = { beats: [], downbeats: [], end: musicClip.duration }
    } else timeline = { beats: [], downbeats: [], end: musicClip.duration }
  } else if (music?.beats?.length && music.beatSync !== false) {
    // A song the creator adds when posting: its beat sets the cuts, the reel has no file of it.
    timeline = {
      beats: music.beats.filter((t) => t > 0),
      ...(creative?.energy?.length === music.beats.length
        ? { energy: creative.energy.filter((_, i) => music.beats![i]! > 0) }
        : {}),
      downbeats: [...(music.downbeats ?? [])],
    }
  }
  const said =
    speech &&
    creative &&
    sayWhole(p, plan.captions!.transcripts, assets, creative.target, (c) => {
      const m = momentOf.get(c)
      return m?.score ?? 0.5
    })
  // Legacy timing. Talking footage is cut where its sentences end.
  if (timeline?.beats.length && (!creative || speech) && !said) {
    const opts = musicSyncOptions(music?.every ?? 1, timeline.beats, timeline.downbeats)
    syncToBeats(p, timeline.beats, opts)
    beatSynced = true
    beatUnit = opts.unit ?? 'beat'
  }

  // 4. Creative timing: shots planned on the music (or a virtual grid at the style's tempo).
  let ending: AutoEditStats['ending']
  let transitions = 0
  let grid: MusicGrid | undefined
  let quick: QuickPlan | undefined
  const punched = new Set<MediaClip>()
  let hero: MediaClip | undefined
  let drop: MediaClip | undefined
  if (creative && style && rng) {
    const target = creative.target ?? 30 * SEC
    const selected = mediaMain()
    const limits = speech ? new Map<string, Us>() : sourceEnds(selected, assets, min)
    // Keep the first pick when two proposed moments begin on the same frame.
    const clips = selected.filter((c) => (limits.get(c.id) ?? Infinity) - c.in >= min)
    const length = clips.reduce((n, c) => n + c.duration, 0)
    const baseSlots = template ? adaptSlots(template.slots, clips.length) : undefined
    const montage = !speech ? creative.montage : undefined
    const slots = baseSlots && montage ? chapterWeights(baseSlots, target, montage) : baseSlots
    const bpm = template?.musicHint?.bpm
    grid = musicGrid(
      {
        ...(timeline?.beats.length ? { beats: timeline.beats } : {}),
        ...(timeline?.downbeats.length && timeline.beats.length
          ? hasClearDownbeats(timeline.beats, timeline.downbeats)
            ? { downbeats: timeline.downbeats }
            : {}
          : {}),
        ...(timeline?.energy ? { energy: timeline.energy } : {}),
        ...(timeline?.end !== undefined ? { end: timeline.end } : {}),
        length: speech ? length : Math.min(target, Math.max(length, target * 0.5)),
      },
      bpm && bpm >= 40 && bpm <= 240 ? { bpm, phraseBars: style.phraseBars } : style,
    )
    if (!speech) {
      const r = planCreative(
        p,
        clips,
        grid,
        style,
        rng,
        limits,
        momentOf,
        target,
        assets,
        creative.sightings ?? [],
        slots,
        creative.revealAt,
        creative.montage ||
          (template && !creative.signature) ||
          // Paper has its own way with quick pictures (reel/collage.ts).
          (creative.signature?.id === 'collage' && papersOf(assets).size > 0)
          ? undefined
          : { seed: creative.seed, ...(creative.signature ? { idea: creative.signature.id } : {}) },
      )
      quick = r.quick
      ending = r.ending
      beatSynced = !grid.synthetic
      beatUnit = 'beat'
      for (const c of r.punched) punched.add(c)
      hero = r.hero
      drop = r.drop
    } else {
      ending = said ? 'beat' : endOnBar(p, grid)
    }
    transitions = placeTransitions(
      p,
      grid,
      style,
      rng,
      plan.transition?.type,
      punched,
      speech,
      assets,
      slots,
      montage,
      momentOf,
      plan.creative?.template?.joins === true,
    )
  }

  // 5. The music ends exactly with the picture (never longer), fading out.
  if (musicClip) {
    const total = mainTrackLayout(p).at(-1)?.end ?? 0
    if (musicClip.duration > total) musicClip.duration = Math.max(min, total)
    // The fade starts on the last bar line before the end (the music's phrasing), else 3 beats.
    const bars = grid && !grid.synthetic ? [...grid.bars].map((i) => grid!.times[i]!) : []
    const fade =
      grid && bars.length
        ? musicEndFade(bars, musicClip.duration, grid.beat)
        : creative && grid
          ? Math.min(MUSIC_FADE_OUT, grid.beat * 3)
          : MUSIC_FADE_OUT
    musicClip.audio.fadeOut = Math.min(fade, Math.floor(musicClip.duration / 2))
  }
  fitMusicToPicture(p, assets)
  if (musicClip) {
    const { id, start, duration } = musicClip
    const owner = findClip(p, id)?.track
    if (owner && !isFree(owner, start, start + duration, id)) {
      owner.clips = owner.clips.filter((clip) => clip.id !== id)
      placeClip(p, owner, musicClip)
    } else if (owner && existingMusic) {
      sortTrack(owner)
    }
  }

  // 6. Captions through the final cuts.
  let captionWords = 0
  if (plan.captions) {
    const words = Object.values(plan.captions.transcripts).reduce((n, w) => n + w.length, 0)
    if (words > 0) {
      buildCaptions(p, plan.captions.transcripts, plan.captions.style, {
        ...(plan.captions.styleRef !== undefined && { styleRef: plan.captions.styleRef }),
        ...(plan.captions.language !== undefined && { language: plan.captions.language }),
      })
      captionWords = p.captions?.words.length ?? 0
    }
  }

  // 7. Motion and effects.
  if (creative && style && rng && grid) {
    moveShots(
      p,
      grid,
      style,
      rng,
      assets,
      creative.focus ?? {},
      punched,
      hero,
      drop,
      generated,
      !!template,
      momentOf,
      !!musicClip,
      sourceEnds(mediaMain(), assets, min),
      creative.sightings ?? [],
      speech,
    )
    if (creative.wrapOpening && !speech) wrapOpening(p, grid)
    if (!template || style.dropHit)
      addHits(p, style, creative.effects ?? {}, hero, creative.revealAt ? hero : drop)
  }

  // 8. Text: hook over the opening (unless the creator has a text there), lines, ending. What the
  // previous run generated goes; the creator's own texts stay, kept to the new length.
  // A title of its own that was restyled by hand is the creator's from then on.
  const titles = textSpans(p)
    .map((s) => s.clip)
    .filter((c) => c.start < HOOK_WINDOW && isGenerated(c, 'autoedit'))
  if (titles.some(isRestyled))
    for (const c of titles) {
      delete c.name
      if (titles.length > 1) delete c.origin
      else reoriginate(c, 'chat')
    }
  removeTexts(p, (c) => isGenerated(c, 'autoedit'))
  const fromTemplate = new Set(
    textSpans(p).flatMap((s) => (isUntouchedTemplateText(s.clip) ? [s.clip.id] : [])),
  )
  bringInside(p, lengthBefore, assets)
  trimToPicture(p, assets)
  // The stickers and photos over the pictures are where they stay: no line goes over them.
  const own = ownLayers(p, assets)
  let hookText = false
  let lines = 0
  let title: SignatureRun['title']
  const h = plan.hookText
  const hooks = (creative?.hooks ?? []).map((s) => s.trim()).filter(Boolean)
  // A title the creator asked for in the chat keeps its words (Auto edit only places it).
  // Any other text of theirs over the opening is the opening: no hook replaces it.
  const theirs = textsIn(p, 0, HOOK_MIN).filter((s) => !fromTemplate.has(s.clip.id))
  const first = theirs.length === 1 ? theirs[0]! : undefined
  const asked =
    first && first.start < HOOK_WINDOW && isGenerated(first.clip, 'chat') ? first : undefined
  const hookLine =
    asked || !theirs.length ? asked?.clip.text.trim() || hooks[0] || h?.text.trim() : undefined
  const layout = mainTrackLayout(p)
  const cutAt = (i: number): Us => {
    const e = layout[i]
    return e ? e.start + e.overlap / 2 : (layout.at(-1)?.end ?? 0)
  }
  const reelEnd = layout.at(-1)?.end ?? projectDuration(p)
  /**
   * Creative text: the preset's font and colours, the style's casing and tracking, sized
   * and line-broken for the role (`fitText`), readable on any photo.
   */
  let hookCap = 0
  const typeset = (
    text: string,
    role: keyof typeof TEXT_ROLES,
  ): { text: string; style: Partial<TextStyle> } => {
    const t = style!.text
    const base = h?.style ?? {}
    const shown = t.case === 'lower' ? text.toLowerCase() : text
    // The style's own typography wins over the pack preset's where it has one.
    const own: Partial<TextStyle> = {
      ...(t.font ? { fontFamily: t.font } : {}),
      ...(t.fontWeight ? { fontWeight: t.fontWeight } : {}),
      ...(t.italic !== undefined ? { italic: t.italic } : {}),
      ...(t.color ? { color: t.color } : {}),
      ...(t.box
        ? {
            color: t.box.text,
            backgroundColor: t.box.color,
            backgroundPadding: 18,
            backgroundRadius: 14,
            strokeWidth: 0,
            shadowColor: '#00000000',
            shadowBlur: 0,
            shadowY: 0,
          }
        : t.softShadow
          ? {
              strokeColor: '#000000',
              strokeWidth: 3,
              shadowColor: '#000000B3',
              shadowBlur: 14,
              shadowX: 0,
              shadowY: 2,
            }
          : {}),
    }
    const merged: Partial<TextStyle> = { ...base, ...own }
    // A style with its own type sets it on the photo, not in the preset's box: light text
    // (the preset's dark box text would otherwise come back boxed).
    if (!t.box && (t.font || t.softShadow) && base.backgroundColor) {
      delete merged.backgroundColor
      merged.color = t.color ?? '#FFFFFF'
    }
    const readable = readableTextStyle({
      ...merged,
      ...(t.case === 'upper'
        ? { uppercase: true }
        : t.case === 'lower'
          ? { uppercase: false }
          : {}),
      ...(t.letterSpacing !== undefined
        ? { letterSpacing: Math.max(base.letterSpacing ?? 0, t.letterSpacing) }
        : {}),
    })
    const r = TEXT_ROLES[role]
    // Kicker and ending lines stay readable at arm's length on a phone: at least 70 % of
    // the hook's cap height and `SECONDARY_MIN_CAP`, whatever the style's scale.
    const k = role === 'hook' ? t.size : Math.max(t.size, 0.85)
    const lo = Math.round(
      role === 'hook' ? r.cap[0] * k : Math.max(r.cap[0] * k, hookCap * 0.7, SECONDARY_MIN_CAP),
    )
    const hi = Math.max(lo + 8, Math.round(r.cap[1] * k))
    const fit = fitText(shown, readable, { cap: [lo, hi], maxLines: r.maxLines })
    if (role === 'hook')
      hookCap = capHeight({ ...TextStyle.parse(readable), fontSize: fit.fontSize })
    return {
      text: shown,
      style: {
        ...readable,
        fontSize: fit.fontSize,
        maxWidth: fit.maxWidth,
        lineHeight: fit.lineHeight,
      },
    }
  }
  // Captions own their band: creative text stays clear of it.
  const captionBand: Rect[] = p.captions
    ? (() => {
        const c = p.captions.style
        const half = c.base.fontSize * c.base.lineHeight * c.maxLines * 0.5 + 30
        return [{ x0: 0, x1: 1080, y0: c.y - half, y1: c.y + half }]
      })()
    : []
  /**
   * Moves a placed text to the height nearest `prefer` that keeps it off the subject, and
   * always off the creator's stickers and photos: where they leave no height it is shown for
   * the part of its time in which they do. Returns the share of the text that still covers the
   * subject; undefined when there is no place for it.
   */
  const placeY = (clip: TextClip, prefer: number, min: Us): number | undefined => {
    const b = textBlock(clip.text, clip.style)
    const avoidIn = (from: Us, to: Us) =>
      style ? subjectRects(p, assets, from, to, creative?.focus) : []
    const height = (from: Us, to: Us, never: readonly Rect[]): number =>
      chooseTextY(
        b.width,
        b.height + 2 * (never.length ? GAP : 0),
        avoidIn(from, to),
        prefer,
        style ? captionBand : [],
        clip.transform.x.value,
        never,
      )
    const at = (y: number): Rect => textRect(clip.text, clip.style, clip.transform.x.value, y)
    const spot = clearSpot(own, clip.start, clip.start + clip.duration, min, (from, to) => {
      const never = areasIn(own, from, to)
      const y = height(from, to, never)
      return never.some((r) => overlapArea(at(y), r) > 0) ? undefined : y
    })
    if (!spot) return undefined
    moveTo(clip, spot)
    const avoid = avoidIn(clip.start, clip.start + clip.duration)
    const box = at(spot.y)
    const area = (box.x1 - box.x0) * (box.y1 - box.y0)
    if (!avoid.length || area <= 0) return 0
    return avoid.reduce((n, r) => n + overlapArea(box, r), 0) / avoid.length / area
  }
  const animate = (clip: TextClip, secondary = false): void => {
    // Keep the hook's entrance, but leave short secondary lines at their readable size.
    const limit = Math.min(Math.floor(clip.duration / 2), secondary ? SECONDARY_FADE : Infinity)
    if (h?.animationIn)
      clip.animationIn = {
        ref: secondary ? 'essentials/fade-in' : h.animationIn.ref,
        duration: Math.min(h.animationIn.duration, limit),
      }
    if (h?.animationOut)
      clip.animationOut = {
        ref: secondary ? 'essentials/fade-out' : h.animationOut.ref,
        duration: Math.min(h.animationOut.duration, limit),
      }
  }
  if (hookLine) {
    const opening = layout.length > 1 ? cutAt(1) : HOOK_TEXT_MAX
    const max = creative && style ? style.hookMax : HOOK_TEXT_MAX
    const duration = Math.max(
      min,
      Math.min(
        h?.onOpening ? opening : (h?.duration ?? Math.max(HOOK_TEXT_MIN, Math.min(max, opening))),
        reelEnd,
        // Up to the creator's next text (none starts before `HOOK_MIN`), never over it.
        ...textSpans(p).flatMap((s) =>
          s.clip === asked?.clip || fromTemplate.has(s.clip.id) ? [] : [s.start],
        ),
      ),
    )
    // How the creator set it is how it stays.
    const kept = asked && isRestyled(asked.clip) ? clone(asked.clip) : undefined
    const set = kept
      ? { text: kept.text, style: kept.style }
      : style
        ? typeset(hookLine, 'hook')
        : { text: hookLine, style: h?.style ?? {} }
    const clip = placeHookText(p, {
      at: 0,
      duration,
      text: set.text,
      style: set.style,
      ...(h?.presetRef !== undefined ? { presetRef: h.presetRef } : {}),
    })
    clip.name = `${AUTO_TEXT_PREFIX} · hook`
    clip.origin = kept?.origin ?? (asked ? origin('chat') : clone(generated))
    if (asked) delete clip.name
    // Legacy: the upper third (captions sit lower, faces usually in the middle). Creative:
    // the style's height, moved off the subject of the opening shot.
    const y = style
      ? speech
        ? Math.min(style.text.hookY, SPEECH_END_Y)
        : style.text.hookY
      : HOOK_Y
    if (kept) {
      clip.transform = kept.transform
      if (kept.presetRef !== undefined) clip.presetRef = kept.presetRef
      for (const k of ['animationIn', 'animationOut', 'animationLoop'] as const)
        if (kept[k]) clip[k] = kept[k]
      if (kept.behindSubject) clip.behindSubject = true
      hookText = true
    } else {
      clip.transform.y.value = y
      // A title that was asked for stays all the same.
      hookText = placeY(clip, y, asked ? clip.duration : HOOK_MIN) !== undefined || !!asked
      if (hookText) animate(clip)
      else removeTexts(p, (c) => c.id === clip.id)
    }
    if (hookText) title = { id: clip.id, set: !!kept, asked: !!asked || !h?.onOpening }
  } else if (first && !first.clip.origin && first.start < HOOK_WINDOW) {
    title = { id: first.clip.id, set: true, asked: true }
  }
  if (creative && style && rng && grid) {
    lines = placeLines(p, {
      style,
      rng,
      grid,
      cutAt,
      layout: layout.length,
      reelEnd,
      speech,
      lines: (creative.lines ?? []).filter((l) => l.trim() && l.trim() !== hookLine),
      ending:
        creative.ending === false
          ? undefined
          : creative.ending?.trim() ||
            (!creative.template && style.endings.length ? rng.pick(style.endings) : undefined),
      typeset,
      placeY,
      animate: (clip) => animate(clip, true),
      presetRef: h?.presetRef,
      origin: generated,
    })
  }

  /** Where the pictures have come to stand decides where our own words can. */
  function offTheHeads(): void {
    const spans = textSpans(p)
    for (const { clip } of spans) {
      if (clip.origin?.run !== run || (title?.set && title.id === clip.id)) continue
      const [from, to] = [clip.start, clip.start + clip.duration]
      // Words that are set as one stay together.
      if (spans.some((s) => s.clip !== clip && s.start < to && s.end > from)) continue
      const [x, y] = [clip.transform.x.value, clip.transform.y.value]
      if (clip.transform.y.keyframes.length || clip.behindSubject) continue
      const avoid = subjectsShown(p, assets, from, to, creative?.focus)
      if (!avoid.length) continue
      const covers = (at: number): number => {
        const box = textRect(clip.text, clip.style, x, at)
        return avoid.reduce((n, r) => n + overlapArea(box, r), 0) / avoid.length
      }
      const b = textBlock(clip.text, clip.style)
      const at = chooseTextY(b.width, b.height, avoid, y, captionBand, x, areasIn(own, from, to))
      if (covers(at) < covers(y) * 0.7) clip.transform.y.value = Math.round(at)
    }
  }

  let formedBy: ReadonlySet<string> | undefined
  if (!speech && grid && creative?.montage === 'recap') filmStrips(p, assets, grid, generated)
  else if (!speech && grid && style && rng) {
    const formRun = { assets, beats: grid.times, beat: grid.beat, origin: generated, title }
    const formed = quick
      ? applyQuick(p, quick, formRun, style.transitions.feel !== 'soft', creative?.signature)
      : creative?.signature
        ? applySignature(p, creative.signature, formRun)
        : undefined
    formedBy = formed
    applyTechniques(p, {
      assets,
      beats: grid.times,
      beat: grid.beat,
      lively: style.transitions.feel === 'soft' ? 0 : Math.min(1, 0.4 + style.motion.punch),
      origin: generated,
      rng,
      among: formed?.size
        ? creative?.techniques?.filter((id) => WITH_A_FORM.has(id))
        : creative?.techniques,
      except: formed,
    })
  }
  // Moved behind the title, a template's text is still the template's.
  for (const { clip } of textSpans(p)) if (fromTemplate.has(clip.id)) signTemplateText(clip)
  if (creative && grid) {
    const st = new Stage(
      p,
      { assets, beats: grid.times, beat: grid.beat, origin: generated },
      false,
    )
    if (!speech)
      dressFootage(st, {
        origin: generated,
        beats: grid.times,
        seed: creative.seed,
        except: formedBy,
      })
    showWhole(p, st.shots, {
      assets,
      beats: grid.times,
      origin: generated,
      ground: groundOf(st, creative.seed),
      seed: creative.seed,
      pairs: !speech,
      travels:
        !style?.motion.moves || style.motion.moves.some((m) => m === 'left' || m === 'right'),
      kept: quick && formedBy,
    })
    if (creative.wrapOpening) endAsItBegins(p, assets)
  }
  if (creative && grid) offTheHeads()
  // A look that differs from this one later is the creator's.
  for (const { clip } of textSpans(p))
    if (clip.origin && clip.origin.by !== 'template' && !(title?.set && title.id === clip.id))
      if (clip.origin.run === run || clip.id === title?.id || clip.name === FORM_TEXT)
        signLook(clip)
  return {
    clips: main.clips.length,
    duration: projectDuration(p),
    beatSynced,
    captionWords,
    hookText,
    ...(musicClip ? { musicClipId: musicClip.id } : {}),
    ...(beatUnit ? { beatUnit } : {}),
    ...(creative ? { style: creative.style, seed: creative.seed, transitions, lines } : {}),
    ...(ending ? { ending } : {}),
    run,
  }
}

/* ------------------------------------------------------------------ creative timing */

/** The end of a reel that runs on into its beginning stands where the first shot begins. */
function endAsItBegins(p: Project, assets: Readonly<Record<string, Asset>>): void {
  const clips = mainTrack(p).clips
  const [first, last] = [clips[0], clips.at(-1)]
  if (first?.type !== 'image' || last?.type !== 'image' || first === last) return
  if (first.assetId !== last.assetId || !assets[first.assetId]) return
  last.fit = first.fit
  last.crop = clone(first.crop)
  if (first.backdrop) last.backdrop = first.backdrop
  else delete last.backdrop
  for (const k of ['x', 'y', 'scale'] as const) {
    const at = evaluate(first.transform[k], 0)
    // Slowly toward it, or it would stand still.
    const from = k === 'scale' ? at * 1.03 : at
    last.transform[k].value = from
    last.transform[k].keyframes = [key(0, from), key(last.duration, at)]
  }
}

/** Split one continuous photo move across playback's end and start.
 * Leave existing cuts on their beats and preserve the last source. */
function wrapOpening(p: Project, g: MusicGrid) {
  const main = mainTrack(p)
  const layout = mainTrackLayout(p)
  const first = layout[0]?.clip
  const end = layout.at(-1)
  if (layout.length < 3 || first?.type !== 'image' || !end || end.clip.type !== 'image') return
  const last = end.clip
  const room = last.duration - end.overlap - Math.max(320_000, minClipDuration(p.settings.fps))
  const beat = g.times.findLast(
    (t) => t <= end.end - 250_000 && t >= end.end - Math.min(room, 900_000),
  )
  const tail = beat === undefined ? Math.min(room, Math.round(g.beat * 0.75)) : end.end - beat
  if (tail < Math.max(180_000, minClipDuration(p.settings.fps))) return
  const whole = clone(first)
  const longer = whole.duration + tail
  scaleClipContent(whole, longer, longer / whole.duration)
  main.clips[0] = subClip(whole, tail, whole.duration, { keepId: true, head: false, tail: true })
  main.clips[main.clips.length - 1] = subClip(last, 0, last.duration - tail, {
    keepId: true,
    head: true,
    tail: false,
  })
  main.clips.push(subClip(whole, 0, tail, { keepId: false, head: true, tail: false }))
  normalizeMainTrack(p)
}

/** The strongest later moment (by score; else ~60 % through the reel). */
const heroIndex = (
  clips: readonly MediaClip[],
  momentOf: Map<MediaClip, AutoEditMoment>,
): number => {
  if (clips.length < 3) return -1
  let best = -1
  let bestScore = -Infinity
  clips.forEach((c, i) => {
    const s = momentOf.get(c)?.score
    if (i > 0 && s !== undefined && s > bestScore) {
      best = i
      bestScore = s
    }
  })
  return best >= 0 ? best : Math.max(1, Math.round((clips.length - 1) * 0.6))
}

/** Most photos that get a second round: more fill the time by themselves. */
const ENCORE_MAX = 12

/**
 * A few photos in a fast style: shown once in order, then again in a faster round (never the
 * same one twice in a row, the last photo still last).
 */
const withEncore = (clips: MediaClip[], style: EditStyle, target: Us): MediaClip[] => {
  const n = clips.length
  if (!style.encore || n < 3 || n > ENCORE_MAX || clips.some((c) => c.type !== 'image'))
    return clips
  const extra = Math.min(n, Math.round(target / SEC / style.encore) - n)
  if (extra < 2) return clips
  // Every other photo first, so the round is not a replay of the one before it.
  const order = [...clips.keys()].toSorted((a, b) => (a % 2) - (b % 2) || a - b)
  const round = order.filter((i) => i !== n - 1).slice(0, extra - 1)
  const again = [...round, n - 1].map((i) => ({ ...clone(clips[i]!), id: newId('c_') }))
  return [...clips, ...again]
}

type Slots = NonNullable<AutoEditCreative['template']>['slots']

/** Keep the opener and payoff when compressing a template. For a longer reel
 * repeat its middle rhythm, never the media, and keep the final hold for last. */
export function adaptSlots<T extends { duration: Us }>(input: readonly T[], count: number): T[] {
  const slots = input.filter((s) => s.duration > 0)
  const last = slots.length - 1
  return Array.from({ length: count }, (_, i) => {
    if (i === 0 || !last) return slots[0]!
    if (i === count - 1) return slots[last]!
    if (count <= slots.length) return slots[Math.round((i * last) / (count - 1))]!
    return slots[last === 1 ? 0 : 1 + ((i - 1) % (last - 1))]!
  })
}

/** Time the setup and release independently so the reveal actually hits the rise.
 * Within each section preserve the original slot proportions. */
function revealWeights(slots: Slots, grid: MusicGrid, target: Us, at?: number): number[] {
  const weights = slots.map((s) => s.duration)
  if (!at || at >= slots.length || grid.synthetic) return weights
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  const lead = sum(weights.slice(0, at)),
    tail = sum(weights.slice(at))
  const goal = (target * lead) / (lead + tail)
  const floor = Math.min(240_000, (0.9 * target) / slots.length)
  let hit = goal,
    best = 0.1
  for (let i = 2; i < grid.times.length; i++) {
    const t = grid.times[i]!
    if (t < target * 0.28 || t > target * 0.8) continue
    // A rise so early that the shots before it would strobe is not worth hitting.
    if (t / at < floor) continue
    const delta = grid.energy[i]! - (grid.energy[i - 1]! + grid.energy[i - 2]!) / 2
    const score = delta + (grid.bars.has(i) ? 0.08 : 0) - (0.8 * Math.abs(t - goal)) / target
    if (score > best) {
      best = score
      hit = t
    }
  }
  return weights.map((w, i) => w * (i < at ? hit / lead : (target - hit) / tail))
}

/**
 * Source ends that leave a close shot before its subject turns away: a shot that begins on a
 * face ends halfway to the look that no longer found one. Only while the rest of the footage
 * still fills the reel.
 */
function withHeads(
  clips: readonly MediaClip[],
  limits: ReadonlyMap<string, Us>,
  sightings: readonly Sighting[],
  target: Us,
): ReadonlyMap<string, Us> {
  const out = new Map(limits)
  for (const c of clips) {
    const end = limits.get(c.id)
    if (end === undefined) continue
    const looks = sightings
      .filter((s) => s.assetId === c.assetId && s.at >= c.in && s.at < end)
      .toSorted((a, b) => a.at - b.at)
    const gone = looks.findIndex((s) => s.focus?.cut)
    if (gone < 1 || !looks[gone - 1]!.focus?.head) continue
    const until = Math.round((looks[gone - 1]!.at + looks[gone]!.at) / 2)
    out.set(c.id, Math.max(c.in + 1.2 * SEC, until))
  }
  const room = clips.reduce(
    (n, c) => n + (out.has(c.id) ? (out.get(c.id)! - c.in) / c.speed : Infinity),
    0,
  )
  return room >= target * 1.02 ? out : limits
}

function planCreative(
  p: Project,
  shown: MediaClip[],
  grid: MusicGrid,
  style: EditStyle,
  rng: Rng,
  limits: ReadonlyMap<string, Us>,
  momentOf: Map<MediaClip, AutoEditMoment>,
  target: Us,
  assets: Readonly<Record<string, Asset>>,
  sightings: readonly Sighting[],
  slots?: Slots,
  revealAt?: number,
  quickly?: { seed: number; idea?: Signature['id'] },
): {
  quick?: QuickPlan
  ending: 'phrase' | 'bar' | 'beat'
  punched: MediaClip[]
  hero: MediaClip | undefined
  drop: MediaClip | undefined
} {
  const main = mainTrack(p)
  let clips = slots ? shown : withEncore(shown, style, target)
  const heroAt = revealAt ?? heroIndex(clips, momentOf)
  const frame = minClipDuration(p.settings.fps)
  const durations = slots
    ? revealWeights(slots, grid, target, revealAt).map(
        // A body without its head is not worth a long look.
        (d, i) => d * (momentOf.get(clips[i]!)?.focus?.cut ? 0.7 : 1),
      )
    : undefined
  if (durations) {
    shareWindows(clips, durations, assets, target, frame, Math.round(grid.beat * 0.75))
    limits = withHeads(clips, sourceEnds(clips, assets, frame), sightings, target)
  }
  const ask = (list: readonly MediaClip[]): ShotRequest[] =>
    list.map((c, i) => {
      const end = limits.get(c.id)
      const left = end === undefined ? undefined : Math.floor((end - c.in) / c.speed)
      return {
        ...(left !== undefined ? { maxLen: left } : {}),
        hero: i === heroAt,
        canPunch: true,
      }
    })
  const sizes = shown.map((c) => {
    const a = assets[c.assetId]
    return a?.width && a.height && c.fit === 'cover' && !Object.values(c.crop).some(Boolean)
      ? { aspect: a.width / a.height, moving: c.type === 'video' }
      : undefined
  })
  const quick =
    quickly && sizes.every((x) => x !== undefined)
      ? planQuick(sizes, { ...quickly, target, grid, fps: p.settings.fps })
      : undefined
  // Pictures that share the canvas are cut to when they come in, not one after the other.
  if (
    quick &&
    shown.every(
      (c, i) =>
        c.in + (quick.cuts[i + 1]! - quick.cuts[i]!) * c.speed <= (limits.get(c.id) ?? Infinity),
    )
  ) {
    shown.forEach((c, i) => (c.duration = quick.cuts[i + 1]! - quick.cuts[i]!))
    main.clips = shown
    normalizeMainTrack(p)
    return { quick, ending: 'beat', punched: [], hero: undefined, drop: undefined }
  }
  // One to three photos fill the time they are given: each is looked at in several ways
  // (reel/whole.ts). What they are stretched by later would only stand still.
  if (quickly && shown.length < 4 && shown.every((c) => c.type === 'image')) {
    const at = shown.map((_, i) => {
      const t = (i * target) / shown.length
      const beat = grid.times.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a), 0)
      return i && Math.abs(beat - t) < target / shown.length / 3 ? beat : Math.round(t)
    })
    shown.forEach((c, i) => (c.duration = Math.max(frame, (at[i + 1] ?? target) - at[i]!)))
    main.clips = shown
    normalizeMainTrack(p)
    return { ending: 'beat', punched: [], hero: undefined, drop: undefined }
  }
  const photos = clips.filter((c) => c.type === 'image').length
  // Few photos: hold each long enough to feel like a reel, not a flicker.
  const hold =
    clips.length > shown.length
      ? style.encore! * SEC * 0.7
      : ((style.minShot + style.maxShot) / 2) * 0.8
  const minTotal = Math.min(target, photos * hold)
  let plan = durations
    ? planEveryShot(ask(clips), grid, target, { durations, min: frame })
    : planShots(ask(clips), grid, style, rng, { target, minTotal })
  // The style's pace has no room for all of them: a faster pace, never fewer photos.
  if (plan.shots.length < clips.length) {
    clips = shown
    plan = planEveryShot(ask(clips), grid, target)
  }
  const min = minClipDuration(p.settings.fps)
  // A scene can end before the next beat. Refit all the shots instead of
  // overflowing that scene or holding the last frame to reach the beat.
  if (
    !slots &&
    plan.shots.some((shot) => {
      const c = clips[shot.index]!
      return c.in + (shot.end - shot.start) * c.speed > (limits.get(c.id) ?? Infinity)
    })
  ) {
    plan = planEveryShot(ask(clips), grid, target, {
      min,
      durations: plan.shots.map((s) => Math.max(min, s.end - s.start)),
    })
  }
  const out: MediaClip[] = []
  const punched: MediaClip[] = []
  let drop: MediaClip | undefined
  let dropRise = 0.15
  let prevEnergy: number | undefined
  for (const shot of plan.shots) {
    const c = clips[shot.index]!
    const pieces: Array<[Us, Us]> =
      shot.split !== undefined
        ? [
            [shot.start, shot.split],
            [shot.split, shot.end],
          ]
        : [[shot.start, shot.end]]
    pieces.forEach(([a, b], k) => {
      const piece = k === 0 ? c : { ...clone(c), id: newId('c_') }
      piece.duration = Math.max(min, b - a)
      if (k > 0) {
        if (piece.type === 'video') piece.in = c.in + Math.round((a - shot.start) * c.speed)
        punched.push(piece)
        const moment = momentOf.get(c)
        if (moment) momentOf.set(piece, moment)
      }
      out.push(piece)
    })
    // The drop: the biggest rise in energy at a cut.
    if (prevEnergy !== undefined && shot.energy - prevEnergy > dropRise) {
      dropRise = shot.energy - prevEnergy
      drop = c
    }
    prevEnergy = shot.energy
  }
  if (!drop && style.dropHit) {
    // No measured rise: hit the first phrase after the hook.
    const at = plan.shots.find((s, i) => i > 0 && grid.phrases.has(s.from))
    if (at) drop = clips[at.index]
  }
  main.clips = out
  normalizeMainTrack(p)
  return {
    ending: plan.ending,
    punched,
    hero: heroAt >= 0 && plan.shots.some((s) => s.index === heroAt) ? clips[heroAt] : undefined,
    drop,
  }
}

/** Talking footage: trims the last clip back to a bar so the music ends on one. */
function endOnBar(p: Project, grid: MusicGrid): 'bar' | 'beat' {
  const layout = mainTrackLayout(p)
  const last = layout.at(-1)
  if (!last) return 'beat'
  const min = minClipDuration(p.settings.fps)
  const bars = [...grid.bars].map((i) => grid.times[i]!).toSorted((a, b) => b - a)
  const bar = bars.find((t) => t <= last.end && t - last.start >= Math.max(min, 600_000))
  if (bar === undefined || last.end - bar > 2 * grid.beat * 4) return 'beat'
  if (bar < last.end) last.clip.duration = bar - last.start
  normalizeMainTrack(p)
  return 'bar'
}

const TRANSITION_MIN: Us = 100_000

/**
 * A few purposeful transitions: only at phrase boundaries, bars where the energy changes,
 * and the hero's entrance; never on the hook cut or a punch-in; at most one per
 * `style.transitions.every` cuts. Transition midpoints land on the cut (the beat).
 */
function placeTransitions(
  p: Project,
  grid: MusicGrid,
  style: EditStyle,
  rng: Rng,
  preferred: TransitionType | undefined,
  punched: ReadonlySet<MediaClip>,
  speech: boolean,
  assets: Readonly<Record<string, Asset>>,
  slots?: Slots,
  montage?: Montage,
  momentOf?: ReadonlyMap<MediaClip, AutoEditMoment>,
  joins = false,
): number {
  const layout = mainTrackLayout(p)
  const paired = montage === 'then-now'
  if (layout.length < (paired ? 2 : 3)) return 0
  if (montage === 'chaos' || montage === 'recap') return 0
  const T = grid.times
  const indexOf = (t: Us): number => {
    let best = -1
    for (let i = 0; i < T.length; i++)
      if (Math.abs(T[i]! - t) <= 30_000) {
        best = i
        break
      }
    return best
  }
  const cand: Array<{ k: number; score: number; rise: number }> = []
  for (let k = 2; k < layout.length; k++) {
    const e = layout[k]!
    if (punched.has(e.clip)) continue
    const gi = indexOf(e.start)
    let score = 0
    let rise = 0
    if (gi >= 0) {
      if (grid.phrases.has(gi)) score += 3
      else if (grid.bars.has(gi)) score += 1
      const before = grid.energy.slice(Math.max(0, gi - 4), gi)
      const after = grid.energy.slice(gi, gi + 4)
      const mean = (xs: number[]): number =>
        xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0.5
      rise = mean(after) - mean(before)
      if (Math.abs(rise) >= 0.2) score += 2
    } else if (speech) score += 1
    // Fast and sliding styles mark the music's own turns, whatever the format asks for.
    if (slots && (style.transitions.feel === 'soft' || montage)) {
      const hint = slots[k]?.transitionIn
      const before = layout[k - 1]!.clip
      // A slot is permission for a transition, never a demand. Preserve the first
      // cut, rapid runs and adjacent takes of the same footage as straight cuts.
      if (
        !hint ||
        before.assetId === e.clip.assetId ||
        Math.min(before.duration, e.clip.duration) < 900_000
      )
        continue
      if (style.id === 'natural' && rise > 0.12) continue
      cand.push({ k, score: score + (k === layout.length - 1 ? 2 : 0), rise })
      continue
    }
    // Let a change of scene breathe at a musical release. Cut directly on a rise,
    // through dialogue, and between takes from the same recording.
    if (style.id === 'natural') {
      const previous = layout[k - 1]!
      if (
        speech ||
        grid.synthetic ||
        previous.clip.assetId === e.clip.assetId ||
        Math.min(previous.clip.duration, e.clip.duration) < 1.4 * SEC ||
        rise > 0.08 ||
        (!grid.phrases.has(gi) && rise > -0.2)
      )
        continue
    }
    // Fast styles only mark phrase changes and drops; calm styles may dissolve on a bar.
    const needed = speech || !style.transitions.phrasesOnly ? 1 : 2
    if (score >= needed) cand.push({ k, score: score + rng.next() * 0.5, rise })
  }
  const max = Math.min(
    style.transitions.max,
    slots && style.transitions.feel === 'soft'
      ? Math.floor(layout.length / 4)
      : Math.floor((layout.length - 1) / style.transitions.every),
    speech ? 1 : Infinity,
  )
  const chosen: typeof cand = []
  // The edit's idea says where time passes: nowhere else is there anything but a cut.
  const wanted = layout.map((e) => momentOf?.get(e.clip)?.direction)
  const directed = !speech && !montage && wanted.some(Boolean)
  if (directed) {
    cand.length = 0
    wanted.forEach((d, k) => {
      if (k && d?.dissolve && !punched.has(layout[k]!.clip)) chosen.push({ k, score: 1, rise: 0 })
    })
    if (!chosen.length) return 0
  }
  for (const c of cand.toSorted((a, b) => b.score - a.score)) {
    if (chosen.length >= max) break
    if (chosen.some((x) => Math.abs(x.k - c.k) < style.transitions.every)) continue
    chosen.push(c)
  }
  const given = joins && slots && !montage && !speech
  if (given) {
    // Split shots and takes of one recording still meet in a plain cut.
    chosen.length = 0
    for (let k = 1; k < layout.length; k++)
      if (
        slots[k]?.transitionIn &&
        !punched.has(layout[k]!.clip) &&
        layout[k - 1]!.clip.assetId !== layout[k]!.clip.assetId
      )
        chosen.push({ k, score: 1, rise: 0 })
  } else if (paired || montage === 'travel') {
    chosen.length = 0
    chosen.push({ k: layout.length - 1, score: 1, rise: 0 })
  } else if (!chosen.length || (!directed && !style.transitions.types.length)) return 0
  const palette = [
    ...new Set([
      ...(preferred &&
      style.id !== 'natural' &&
      style.transitions.types.length &&
      styleAccepts(style, preferred)
        ? [preferred]
        : []),
      ...style.transitions.types,
    ]),
  ]
  let prevType: TransitionType | undefined
  const types = new Map<number, TransitionType>()
  for (const c of chosen.toSorted((a, b) => a.k - b.k)) {
    if (directed) {
      types.set(c.k, 'dissolve')
      continue
    }
    if (paired || montage === 'travel') {
      types.set(c.k, paired ? 'fade' : 'dissolve')
      continue
    }
    const hint = slots?.[c.k]?.transitionIn
    if (given && hint) {
      types.set(c.k, hint.type)
      continue
    }
    if (hint && (style.transitions.feel === 'soft' || montage)) {
      types.set(
        c.k,
        style.id !== 'natural' &&
          styleAccepts(style, hint.type) &&
          ['fade', 'dissolve', 'smoothleft', 'smoothright', 'smoothup', 'smoothdown'].includes(
            hint.type,
          )
          ? hint.type
          : 'fade',
      )
      continue
    }
    // Fast styles meet a rise with the punchiest move; otherwise vary, never twice running.
    let type: TransitionType =
      c.rise >= 0.2 && style.transitions.feel === 'fast'
        ? (palette.find((t) => t === 'zoomin' || t === 'flash') ?? palette[0]!)
        : rng.pick(palette.slice(0, 3))
    if (type === prevType && palette.length > 1) type = palette.find((t) => t !== prevType)!
    types.set(c.k, type)
    prevType = type
  }
  // Cuts (visible) stay where they are: each transition is centred on its cut.
  const cuts = layout.map((e, i) => (i === 0 ? 0 : e.start + e.overlap / 2))
  const end = layout.at(-1)!.end
  const shots = cuts.map((c, i) => (cuts[i + 1] ?? end) - c)
  const ov = layout.map((_, k) => {
    const type = types.get(k)
    if (!type) return 0
    const d = Math.min(
      directed
        ? wanted[k]!.dissolve!
        : paired
          ? 750_000
          : montage === 'travel'
            ? 450_000
            : given
              ? Infinity
              : style.transitions.duration,
      style.transitions.feel === 'soft' || montage || given
        ? (slots?.[k]?.transitionIn?.duration ?? Infinity)
        : Infinity,
      0.45 * shots[k - 1]!,
      0.45 * shots[k]!,
      grid.beat * 2,
    )
    return d >= TRANSITION_MIN ? Math.round(d / 2) * 2 : 0
  })
  // Punch cuts may have split a selected shot. Include their new in-points
  // when checking that the transition handles still fit the original scene.
  const limits = speech
    ? undefined
    : sourceEnds(
        layout.map((e) => e.clip),
        assets,
        minClipDuration(p.settings.fps),
      )
  layout.forEach((e, k) => {
    const c = e.clip
    const total =
      c.type === 'video' ? (limits?.get(c.id) ?? assets[c.assetId]?.duration) : undefined
    if (total === undefined) return
    const fits = (): boolean =>
      c.in + (shots[k]! + ov[k]! / 2 + (ov[k + 1] ?? 0) / 2) * c.speed <= total
    if (!fits() && ov[k + 1]) ov[k + 1] = 0
    if (!fits()) ov[k] = 0
  })
  let n = 0
  layout.forEach((e, k) => {
    const c = e.clip
    c.duration = Math.round(shots[k]! + ov[k]! / 2 + (ov[k + 1] ?? 0) / 2)
    if (ov[k]) {
      c.transitionIn = { type: types.get(k)!, duration: ov[k]! }
      n++
    } else delete c.transitionIn
  })
  normalizeMainTrack(p)
  return n
}

const FEELS: Readonly<Record<EditStyle['transitions']['feel'], readonly TransitionType[]>> = {
  fast: ['whip', 'flash', 'glitch', 'spin', 'zoomin'],
  soft: [
    'fade',
    'fadeblack',
    'dissolve',
    'hblur',
    'smoothup',
    'smoothleft',
    'smoothright',
    'smoothdown',
  ],
  slide: ['whip', 'slideleft', 'slideright', 'smoothleft', 'smoothright', 'wipeleft', 'wiperight'],
}

/** Whether a pack-preferred transition suits the style (keeps chill edits off whips). */
const styleAccepts = (style: EditStyle, t: TransitionType): boolean =>
  style.transitions.types.includes(t) || FEELS[style.transitions.feel].includes(t)

/* ------------------------------------------------------------------ motion + effects */

/** Pushes and pans in turn, so neighbouring shots never repeat the same camera move. */
const directedMove = (
  suited: readonly PhotoMove[],
  roomy: boolean,
  along: PhotoMove | undefined,
  prev: PhotoMove | undefined,
  prev2: PhotoMove | undefined,
  lastPan: PhotoMove | undefined,
  lastZoom: PhotoMove | undefined,
): PhotoMove => {
  const pans = suited.filter((m) => m !== 'in' && m !== 'out')
  // Neighbouring pans carry on the same way; after a push the camera may turn round.
  const pan = (from: readonly PhotoMove[]): PhotoMove | undefined =>
    lastPan && from.includes(lastPan)
      ? prev === lastPan
        ? lastPan
        : (from.find((m) => m !== lastPan) ?? lastPan)
      : from[0]
  // The canvas cannot hold the subject: travel along it instead of cropping an end off.
  // Two in a row are a move, a third is a conveyor belt.
  if (along && !(prev === along && prev2 === along)) return along
  const next = roomy && (prev === 'in' || prev === 'out') ? pan(pans) : undefined
  return next ?? (lastZoom === 'in' ? 'out' : 'in')
}

/**
 * Footage plays fast into the shot, then slows onto a beat. The mean speed stays 1, so the
 * shot uses the source it was planned with.
 */
const rampOnto = (duration: Us, beatAt: Us): Keyframe[] => {
  const slow = 0.65
  const b = beatAt / duration
  const fast = (0.99 - slow * (1.075 - b)) / (b - 0.075)
  const key = (t: number, value: number): Keyframe => ({
    t: Math.round(t * duration),
    value: Math.round(value * 1000) / 1000,
    easing: 'linear',
  })
  return [key(0, fast), key(b - 0.15, fast), key(b, slow), key(1, slow)]
}

function moveShots(
  p: Project,
  grid: MusicGrid,
  style: EditStyle,
  rng: Rng,
  assets: Readonly<Record<string, Asset>>,
  focus: Readonly<Record<string, Focus>>,
  punched: ReadonlySet<MediaClip>,
  hero: MediaClip | undefined,
  drop: MediaClip | undefined,
  generated: Origin,
  template: boolean,
  momentOf: ReadonlyMap<MediaClip, AutoEditMoment>,
  music: boolean,
  limits: ReadonlyMap<string, Us>,
  sightings: readonly Sighting[],
  speech: boolean,
): void {
  // Looks at every recording, the ranked moments' own included.
  const looks = new Map<string, Sighting[]>()
  for (const s of sightings) looks.set(s.assetId, [...(looks.get(s.assetId) ?? []), s])
  /** Wide shots of a recording since its last close one. */
  const wides = new Map<string, number>()
  const lively = style.motion.punch >= 0.35
  const layout = mainTrackLayout(p)
  /** Where the subject is as a shot begins and ends. */
  const ends = (c: MediaClip): [Focus | undefined, Focus | undefined] => {
    const known = looks.get(c.assetId)
    const span = c.type === 'video' ? Math.round(c.duration * c.speed) : 0
    const edge = Math.min(200_000, Math.round(span / 4))
    if (c.type !== 'video' || !known) return [momentOf.get(c)?.focus, momentOf.get(c)?.focus]
    const scenes = assets[c.assetId]?.scenes
    return [focusAt(known, c.in + edge, scenes), focusAt(known, c.in + span - edge, scenes)]
  }
  // One shot of the reel may be fitted on a blurred backdrop: the longest without a head, not
  // the opening, the closing or half of a split one, nor beside clips the creator fitted.
  const fitted =
    speech || layout.some((e) => e.clip.fit !== 'cover')
      ? undefined
      : layout
          .slice(1, -1)
          .map((e) => e.clip)
          .filter(
            (c, i) =>
              c.type === 'video' &&
              isHeadless(...ends(c)) &&
              [layout[i]!.clip, layout[i + 2]!.clip].every(
                (n) =>
                  n.type !== 'video' ||
                  n.assetId !== c.assetId ||
                  (Math.abs(n.in + n.duration * n.speed - c.in) > 2 &&
                    Math.abs(c.in + c.duration * c.speed - n.in) > 2),
              ),
          )
          .reduce<MediaClip | undefined>(
            (a, c) => (a && a.duration >= c.duration ? a : c),
            undefined,
          )
  let prev: PhotoMove | undefined
  let prev2: PhotoMove | undefined
  let lastPan: PhotoMove | undefined
  let lastZoom: PhotoMove | undefined
  const bars = [...grid.bars].map((i) => grid.times[i]!)
  for (const e of layout) {
    const c = e.clip
    const secs = c.duration / SEC
    const zoom = Math.max(
      style.motion.zoomMin,
      Math.min(style.motion.zoomMax, style.motion.zoomRate * secs),
    )
    const travel = Math.min(320, style.motion.panRate * secs)
    // A downbeat inside the shot (not at its edges) for an occasional punch-in.
    const inside = (t: Us): boolean =>
      t - e.start > c.duration * 0.3 && e.end - t > c.duration * 0.25
    const inner = bars.filter(inside)
    // Lively styles punch on any beat of a longer shot in a template's fixed rhythm.
    if (template && lively && !inner.length && secs >= 1) inner.push(...grid.times.filter(inside))
    const punchAt =
      (!template || lively) &&
      inner.length &&
      style.motion.punch > 0 &&
      (c === drop || rng.chance(style.motion.punch))
        ? inner[0]! - e.start
        : undefined
    if (c.type === 'video') {
      // Videos keep their own motion; energetic edits punch in on a downbeat.
      const t = c.transform
      const asset = assets[c.assetId]
      const plain =
        c.fit === 'cover' &&
        ![t.x, t.y, t.scale].some((a) => a.keyframes.length) &&
        t.x.value === 540 &&
        t.y.value === 960 &&
        t.scale.value === 1 &&
        !Object.values(c.crop).some(Boolean)
      const known = looks.get(c.assetId)
      if (plain && asset) {
        const span = Math.round(c.duration * c.speed)
        const wide = wides.get(c.assetId) ?? 0
        const [begin, end] = ends(c)
        // Somebody is in this recording: closer could miss them unless both ends were looked at.
        const seen = known?.filter((s) => s.focus)
        const lost =
          !!seen?.length &&
          ![c.in, c.in + span].every((t) => seen.some((s) => Math.abs(s.at - t) <= SEC))
        const framing = frameShot(asset, begin, end, c.duration, {
          // Neighbouring cuts of one take differ in size; long shots stay wide.
          close:
            !speech && !lost && wide > 0 && (c.duration <= 2.6 * SEC || c === hero || wide > 1),
          whole: c === fitted,
          end: known ? headEnd(known, c.in + span / 2, asset.scenes) : 0,
        })
        wides.set(c.assetId, framing.fit === 'cover' && framing.scale > 1 ? 0 : wide + 1)
        const { from, to } = framing
        if (framing.fit === 'contain') {
          c.fit = 'contain'
          p.settings.backgroundBlur = true
        }
        t.scale.value = framing.scale
        t.x.value = from.x
        t.y.value = from.y
        if (from.x !== to.x || from.y !== to.y)
          for (const axis of ['x', 'y'] as const)
            t[axis].keyframes = [
              { t: 0, value: from[axis], easing: 'linear' },
              { t: c.duration, value: to[axis], easing: 'linear' },
            ]
        if (framing.scale > 1 || from.x !== 540 || from.y !== 960 || t.x.keyframes.length)
          c.motionOrigin = clone(generated)
      }
      // One ramp per reel, on the shot the music lifts.
      const beatAt = grid.times.find(
        (x) => x - e.start >= c.duration * 0.38 && x - e.start <= c.duration * 0.62,
      )
      const ramped =
        music &&
        !grid.synthetic &&
        style.transitions.feel !== 'soft' &&
        c === (template && hero ? hero : drop) &&
        c.duration >= 1.2 * SEC &&
        c.speed === 1 &&
        !c.reverse &&
        !c.speedRamp.length &&
        beatAt !== undefined &&
        c.in + c.duration <= (limits.get(c.id) ?? Infinity)
      if (ramped) c.speedRamp = rampOnto(c.duration, beatAt - e.start)
      if (!ramped && punchAt !== undefined && !t.scale.keyframes.length && c.fit === 'cover') {
        const s = t.scale.value
        t.scale.keyframes = [
          { t: 0, value: s, easing: 'linear' },
          { t: Math.round(punchAt), value: s, easing: 'hold' },
          {
            t: Math.round(punchAt) + 90_000,
            value: Math.round(s * 1.08 * 1000) / 1000,
            easing: 'easeOut',
          },
        ]
        c.autoZoom = { intensity: 0.25 }
        c.motionOrigin = clone(generated)
      }
      prev2 = prev
      prev = undefined
      continue
    }
    const asset = assets[c.assetId]
    // The subject from the host's analysis (or the caller's override) frames every move.
    const f = focusOfAsset(asset, focus)
    let move: PhotoMove
    const direction = momentOf.get(c)?.direction
    if (direction?.frame && c.fit === 'cover') {
      for (const k of ['scale', 'x', 'y'] as const) {
        const value = direction.frame[k]
        c.transform[k].keyframes = [
          { t: 0, value, easing: 'linear' },
          { t: c.duration, value, easing: 'linear' },
        ]
      }
      c.transform.scale.value = direction.frame.scale
      c.autoMotion = 'none'
      c.motionOrigin = clone(generated)
      prev2 = prev
      prev = 'still'
      continue
    }
    if (direction?.move) move = direction.move
    else if (template) {
      // Carry the camera direction across adjacent photos. Keep the subject pinned
      // through a push, settle at a dissolve and avoid pans when a face fills the frame.
      const suited = movesFor(asset?.width, asset?.height, f)
      const drift = suited.find((m) => m !== 'in' && m !== 'out')
      const size = coverSize(asset?.width, asset?.height)
      const wide = (f?.box?.w ?? 0) * size.w > 1080 * 1.05
      if (
        c.duration < (lively ? 280_000 : 550_000) ||
        (c.transitionIn && !lively) ||
        (f?.box && (f.box.w >= 0.95 || f.box.h >= 0.95))
      )
        move = 'still'
      else if (c.fit === 'cover' && !f && drift && c !== hero) {
        move = prev && suited.includes(prev) && prev !== 'in' && prev !== 'out' ? prev : drift
      } else if (c.fit !== 'cover' || c.duration < (wide ? 500_000 : 800_000))
        move = lastZoom === 'in' ? 'out' : 'in'
      else
        move = directedMove(
          suited,
          size.w > 1080 * 1.15 && c !== hero,
          // Ends on the side the subject's focus is on, never on its tail.
          wide && f?.box ? (f.x >= f.box.x + f.box.w / 2 ? 'right' : 'left') : undefined,
          prev,
          prev2,
          lastPan,
          lastZoom,
        )
    } else if (punched.has(c) || (style.id === 'natural' && c.duration < 900_000)) move = 'still'
    else if (style.id === 'natural') {
      // Keep the eye travelling in one direction. Separate opposite pushes and pans
      // with a locked frame or a sideways drift. Settle after a dissolve.
      const suited = movesFor(asset?.width, asset?.height, f)
      const pan = suited.find((m) => m !== 'in' && m !== 'out')
      // On a frame-filling portrait only drift within the 4% safety margin.
      const drifting =
        c.fit === 'cover' &&
        !f?.box &&
        c !== hero &&
        (suited[0] === pan || (c.duration >= 1.6 * SEC && c.duration <= 2.3 * SEC))
          ? pan
          : undefined
      const zooming = prev === 'in' || prev === 'out'
      if (prev !== 'still' && (c.transitionIn || (prev && c.duration < 1.25 * SEC))) move = 'still'
      else if (drifting && (zooming || (!prev && rng.chance(0.45)))) move = drifting
      else if (zooming) move = 'still'
      else move = c === hero || rng.chance(0.72) ? 'in' : 'out'
    } else {
      // The moves that suit the photo, in the style's vocabulary.
      const suits = movesFor(asset?.width, asset?.height, f)
      const vocab = style.motion.moves
      const fitting = vocab ? vocab.filter((m) => suits.includes(m)) : suits
      if (!fitting.length) fitting.push(...suits)
      const order: PhotoMove[] = c === hero ? ['in', ...fitting] : fitting
      const fresh = [...new Set(order)].filter((m) => m !== prev && m !== prev2)
      const allowed = fresh.length ? fresh : order.filter((m) => m !== prev)
      // Seeded, weighted toward the move that suits the photo best.
      const weights = [0.5, 0.3, 0.15, 0.05]
      let x = rng.next() * allowed.reduce((a, _, k) => a + (weights[k] ?? 0.05), 0)
      move = allowed.find((_, k) => (x -= weights[k] ?? 0.05) < 0) ?? allowed[0] ?? 'still'
    }
    const calmZoom = style.id === 'natural' || style.id === 'minimal' ? 0.09 : 0.12
    const motion = photoMotion({
      move,
      lockFocus: template || style.id === 'natural',
      duration: c.duration,
      ...(asset?.width ? { width: asset.width } : {}),
      ...(asset?.height ? { height: asset.height } : {}),
      ...(f ? { focus: f } : {}),
      zoom: template
        ? // Enough to see on a phone, less in the calm styles.
          Math.max(lively ? zoom : 0, Math.min(calmZoom, Math.max(0.035, secs * 0.045)))
        : c === hero
          ? zoom * 0.8
          : zoom,
      travel: template && !lively ? Math.min(Math.max(travel, secs * 70), 150) : travel,
      easing: direction?.push || (template && !lively) ? 'linear' : style.motion.easing,
      // The second half of a punch-in double cut starts tighter.
      ...(punched.has(c) ? { base: 1 + Math.max(0.12, zoom) } : {}),
      ...(direction?.push ? { base: direction.push.base, zoom: direction.push.by } : {}),
      ...(punchAt !== undefined && move !== 'still' && c.fit === 'cover' ? { punchAt } : {}),
    })
    if (c.fit !== 'cover') {
      // Contain/fill frames show their edges anyway: zoom only, centred.
      c.transform.scale.keyframes = motion.scale
    } else {
      c.transform.scale.keyframes = motion.scale
      c.transform.x.keyframes = motion.x
      c.transform.y.keyframes = motion.y
      c.transform.x.value = 540
      c.transform.y.value = 960
    }
    c.transform.scale.value = motion.scale[0]!.value
    c.autoMotion = 'none'
    c.motionOrigin = clone(generated)
    prev2 = prev
    prev = move
    if (move === 'in' || move === 'out') lastZoom = move
    else if (move !== 'still') lastPan = move
  }
}

function addHits(
  p: Project,
  style: EditStyle,
  refs: NonNullable<AutoEditCreative['effects']>,
  hero: MediaClip | undefined,
  drop: MediaClip | undefined,
): void {
  const layout = mainTrackLayout(p)
  const fx = (c: MediaClip, ref: string, start: Us, duration: Us | undefined, intensity: number) =>
    c.effects.push({
      id: newId('e_'),
      ref,
      start,
      ...(duration !== undefined ? { duration: Math.min(duration, c.duration - start) } : {}),
      intensity,
    })
  if (style.dropHit && drop) {
    const e = layout.find((x) => x.clip === drop)
    if (e) {
      const at = Math.round(e.overlap / 2)
      // Bright enough to feel, never a blank white frame.
      if (refs.flash) fx(drop, refs.flash, at, 220_000, 0.35)
      if (refs.shake) fx(drop, refs.shake, at, 450_000, 0.6)
    }
  }
  if (style.heroGlow && hero && refs.glow) fx(hero, refs.glow, 0, undefined, 0.45)
}

/* ------------------------------------------------------------------ text */

function placeLines(
  p: Project,
  o: {
    style: EditStyle
    rng: Rng
    grid: MusicGrid
    cutAt: (i: number) => Us
    layout: number
    reelEnd: Us
    speech: boolean
    lines: readonly string[]
    ending: string | undefined
    typeset: (text: string, role: 'line' | 'end') => { text: string; style: Partial<TextStyle> }
    placeY: (clip: TextClip, prefer: number, min: Us) => number | undefined
    animate: (c: TextClip) => void
    presetRef: string | undefined
    origin: Origin
  },
): number {
  let n = 0
  const add = (text: string, at: Us, end: Us, y: number, role: 'line' | 'end'): void => {
    const set = o.typeset(text, role)
    const clip = placeText(
      p,
      {
        at,
        duration: end - at,
        text: set.text,
        style: set.style,
        ...(o.presetRef !== undefined ? { presetRef: o.presetRef } : {}),
      },
      { mode: 'avoid', minDuration: Math.min(800_000, end - at), latest: end },
    )
    if (!clip) return
    clip.name = `${AUTO_TEXT_PREFIX} · ${role}`
    clip.origin = clone(o.origin)
    // No clear spot beside a subject that fills the frame: the shot is better without a line.
    // Nor does any line go over a sticker or photo of the creator.
    const cover = o.placeY(clip, y, 800_000)
    if (cover === undefined || (cover >= MAX_COVER && role === 'line')) {
      removeTexts(p, (c) => c.id === clip.id)
      return
    }
    o.animate(clip)
    n++
  }
  // Kickers: on phrase / bar cuts after the hook, never on the closing shot; captions win.
  if (!o.speech && o.lines.length && o.style.kickers > 0) {
    const T = o.grid.times
    const onGrid = (t: Us, set: ReadonlySet<number>): boolean =>
      [...set].some((i) => Math.abs(T[i]! - t) <= 30_000)
    const slots: number[] = []
    // Leave a shot of breathing room before the ending line and between lines.
    for (let i = 2; i < o.layout - 2; i++) {
      const t = o.cutAt(i)
      const len = o.cutAt(i + 1) - t
      if (len < 700_000) continue
      if (onGrid(t, o.grid.phrases) || onGrid(t, o.grid.bars)) slots.push(i)
    }
    const picks: number[] = []
    for (const i of o.rng.shuffle(slots)) {
      if (picks.length >= Math.min(o.style.kickers, o.lines.length)) break
      if (picks.every((j) => Math.abs(i - j) >= 2)) picks.push(i)
    }
    picks.sort((a, b) => a - b)
    picks.forEach((i, k) => {
      const at = o.cutAt(i)
      const end = Math.min(o.cutAt(i + 1), at + 2_400_000)
      add(o.lines[k]!.trim(), at, end, o.style.text.lineY, 'line')
    })
  }
  // Ending line over the closing shot (from its start, or a beat in on long holds).
  if (o.ending && o.layout >= 2) {
    const start = o.cutAt(o.layout - 1)
    const len = o.reelEnd - start
    if (len >= 900_000) {
      const at = len > 2_000_000 ? start + Math.min(o.grid.beat, 600_000) : start
      add(o.ending, at, o.reelEnd, o.speech ? SPEECH_END_Y : o.style.text.endY, 'end')
    }
  }
  return n
}
