/**
 * ReelForge project model — the single source of truth shared by the web editor,
 * the server, the preview engine and the export compiler.
 *
 * Conventions
 * - All times are integer MICROSECONDS (`Us`). 1 s = 1_000_000 us. Never floats.
 * - All spatial values are in OUTPUT pixels of the 1080x1920 canvas unless noted.
 *   (0,0) is top-left. Transform x/y is the clip's CENTER position.
 * - The model is plain JSON (no classes, no Dates) so it can be diffed, patched (Immer),
 *   persisted and sent over the wire as-is.
 * - Every object that can be selected in the UI has a stable string `id`.
 */
import { z } from 'zod'
import { FilmRead } from './reel/film.ts'
import { PictureRead } from './reel/read.ts'

export const SCHEMA_VERSION = 1 as const

/* ------------------------------------------------------------------ primitives */

export const Us = z.number().int().nonnegative()
export type Us = z.infer<typeof Us>
export const Id = z.string().min(1).max(64)
export type Id = z.infer<typeof Id>
export const HexColor = z.string().regex(/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/)
export type HexColor = z.infer<typeof HexColor>

export const Easing = z.enum([
  'linear',
  'easeIn',
  'easeOut',
  'easeInOut',
  'easeOutBack',
  'easeOutElastic',
  'hold',
])
export type Easing = z.infer<typeof Easing>

/** A keyframe; `t` is relative to the clip's timeline start. */
export const Keyframe = z.object({ t: Us, value: z.number(), easing: Easing.default('easeInOut') })
export type Keyframe = z.infer<typeof Keyframe>

/** A number that is either constant or animated by keyframes (sorted by t, unique t). */
export const Animatable = z.object({
  value: z.number(),
  keyframes: z.array(Keyframe).default([]),
})
export type Animatable = z.infer<typeof Animatable>

/* ------------------------------------------------------------------ settings */

/** Reels-only: the canvas is always 9:16. Resolution is chosen at export. */
export const ProjectSettings = z.object({
  width: z.literal(1080).default(1080),
  height: z.literal(1920).default(1920),
  fps: z
    .union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)])
    .default(30),
  background: HexColor.default('#000000'),
  /** Optional blurred-fill behind letterboxed media (very common on Reels). */
  backgroundBlur: z.boolean().default(false),
  /**
   * Cinematic bars: aspect ratio (width / height) of the visible band, e.g. 1.9 or 2.35.
   * Black bars cover the rest of the canvas above and below, over the picture and under
   * text and captions. Absent = no bars.
   */
  letterbox: z.number().min(0.5625).max(3).optional(),
})
export type ProjectSettings = z.infer<typeof ProjectSettings>

/* ------------------------------------------------------------------ transform & look */

export const Transform = z.object({
  x: Animatable.default({ value: 540, keyframes: [] }),
  y: Animatable.default({ value: 960, keyframes: [] }),
  /** 1 = the "fit" size given by `fit`. */
  scale: Animatable.default({ value: 1, keyframes: [] }),
  /** Degrees, clockwise. */
  rotation: Animatable.default({ value: 0, keyframes: [] }),
  /** 0..1 */
  opacity: Animatable.default({ value: 1, keyframes: [] }),
  flipH: z.boolean().default(false),
  flipV: z.boolean().default(false),
})
export type Transform = z.infer<typeof Transform>

/** Source crop in normalized 0..1 coordinates of the source frame. */
export const Crop = z.object({
  left: z.number().min(0).max(1).default(0),
  top: z.number().min(0).max(1).default(0),
  right: z.number().min(0).max(1).default(0),
  bottom: z.number().min(0).max(1).default(0),
})
export type Crop = z.infer<typeof Crop>

/** Colour adjustments. All default to neutral (0). Ranges are -100..100 unless noted. */
export const Adjustments = z.object({
  brightness: z.number().min(-100).max(100).default(0),
  contrast: z.number().min(-100).max(100).default(0),
  saturation: z.number().min(-100).max(100).default(0),
  exposure: z.number().min(-100).max(100).default(0),
  temperature: z.number().min(-100).max(100).default(0),
  tint: z.number().min(-100).max(100).default(0),
  highlights: z.number().min(-100).max(100).default(0),
  shadows: z.number().min(-100).max(100).default(0),
  vibrance: z.number().min(-100).max(100).default(0),
  /** 0..100 */
  sharpen: z.number().min(0).max(100).default(0),
  /** 0..100 */
  vignette: z.number().min(0).max(100).default(0),
  /** 0..100 */
  grain: z.number().min(0).max(100).default(0),
  /** 0..100 */
  blur: z.number().min(0).max(100).default(0),
})
export type Adjustments = z.infer<typeof Adjustments>

/** A colour filter = LUT from a trend pack, mixed at `intensity`. */
export const FilterRef = z.object({
  /** `<packId>/<filterId>` */
  ref: z.string(),
  /** 0..1 */
  intensity: z.number().min(0).max(1).default(1),
})
export type FilterRef = z.infer<typeof FilterRef>

/** Transitions are attached to the INCOMING clip on the main track. */
export const TransitionType = z.enum([
  'fade',
  'fadeblack',
  'fadewhite',
  'dissolve',
  'wipeleft',
  'wiperight',
  'wipeup',
  'wipedown',
  'slideleft',
  'slideright',
  'slideup',
  'slidedown',
  'smoothleft',
  'smoothright',
  'smoothup',
  'smoothdown',
  'circleopen',
  'circleclose',
  'zoomin',
  'pixelize',
  'radial',
  'hblur',
  'squeezeh',
  'squeezev',
  'whip', // trend: fast whip-pan (directional motion blur + slide)
  'flash', // trend: white flash cut
  'glitch', // trend: RGB-split glitch
  'spin', // trend: rotational zoom
  // the whip the other ways: the picture leaves to the right, upwards, downwards
  'whipright',
  'whipup',
  'whipdown',
])
export type TransitionType = z.infer<typeof TransitionType>

export const Transition = z.object({
  type: TransitionType,
  /** Overlap with the previous clip. Must be <= half of either clip's duration. */
  duration: Us.min(50_000).max(3_000_000).default(400_000),
})
export type Transition = z.infer<typeof Transition>

/** Animated "effects" applied over a clip (shake, zoom pulse, rgb split...). From packs. */
export const EffectRef = z.object({
  id: Id,
  /** `<packId>/<effectId>` */
  ref: z.string(),
  /** Effect window relative to clip start; defaults to whole clip. */
  start: Us.default(0),
  duration: Us.optional(),
  intensity: z.number().min(0).max(1).default(1),
})
export type EffectRef = z.infer<typeof EffectRef>

export const ChromaKey = z.object({
  enabled: z.boolean().default(false),
  color: HexColor.default('#00ff00'),
  similarity: z.number().min(0).max(1).default(0.3),
  blend: z.number().min(0).max(1).default(0.1),
})
export type ChromaKey = z.infer<typeof ChromaKey>

/**
 * AI background for a video/image clip, computed from the subject matte the `matte` job
 * writes next to the asset. `keep` (or no matte yet) leaves the clip untouched.
 * - `remove`: the background becomes transparent (shows lower tracks / the project
 *   background), `blur`: the clip's own frame blurred behind the subject, `color`: a solid
 *   colour, `image`: an image asset cover-fitted to the clip's frame.
 */
export const BackgroundMode = z.enum(['keep', 'remove', 'blur', 'color', 'image'])
export type BackgroundMode = z.infer<typeof BackgroundMode>

export const ClipBackground = z.object({
  mode: BackgroundMode.default('keep'),
  color: HexColor.default('#000000'),
  /** Image asset for `image` mode. */
  assetId: Id.optional(),
  /** Background blur strength 0..100 (`blur` mode): σ = 0.4·blur canvas px. */
  blur: z.number().min(0).max(100).default(50),
  /** Edge softness 0..100: the matte is blurred with σ = 0.08·feather canvas px. */
  feather: z.number().min(0).max(100).default(0),
})
export type ClipBackground = z.infer<typeof ClipBackground>

/* ------------------------------------------------------------------ audio */

export const AudioProps = z.object({
  /** Linear gain 0..4 (1 = unity). */
  volume: z.number().min(0).max(4).default(1),
  muted: z.boolean().default(false),
  fadeIn: Us.default(0),
  fadeOut: Us.default(0),
  /** RNNoise-based voice clean-up. */
  denoise: z.boolean().default(false),
  /** Voice enhance: EQ + compression preset. */
  enhanceVoice: z.boolean().default(false),
  /**
   * Clean voice: play the asset's AI speech-enhanced audio (DeepFilterNet3, rendered by the
   * `denoise` job next to the original) instead of its own track. Non-destructive: turning it
   * off restores the original; without a ready rendering the original plays.
   */
  cleanVoice: z.boolean().default(false),
  /** Keep pitch when speed != 1. */
  preservePitch: z.boolean().default(true),
})
export type AudioProps = z.infer<typeof AudioProps>

/* ------------------------------------------------------------------ text styling */

export const TextAnimation = z.object({
  /** `<packId>/<animationId>` or a builtin id such as `builtin/pop`. */
  ref: z.string(),
  duration: Us.default(400_000),
})
export type TextAnimation = z.infer<typeof TextAnimation>

export const TextStyle = z.object({
  fontFamily: z.string().default('Montserrat'),
  fontWeight: z.number().int().min(100).max(900).default(800),
  italic: z.boolean().default(false),
  fontSize: z.number().min(8).max(400).default(72),
  color: HexColor.default('#FFFFFF'),
  /** Outline (stroke) */
  strokeColor: HexColor.default('#000000'),
  strokeWidth: z.number().min(0).max(40).default(6),
  shadowColor: HexColor.default('#00000099'),
  shadowBlur: z.number().min(0).max(40).default(0),
  shadowX: z.number().min(-50).max(50).default(0),
  shadowY: z.number().min(-50).max(50).default(4),
  /** Box behind text */
  backgroundColor: HexColor.optional(),
  backgroundPadding: z.number().min(0).max(80).default(16),
  backgroundRadius: z.number().min(0).max(80).default(12),
  align: z.enum(['left', 'center', 'right']).default('center'),
  letterSpacing: z.number().min(-20).max(60).default(0),
  lineHeight: z.number().min(0.6).max(3).default(1.1),
  uppercase: z.boolean().default(false),
  /**
   * Text wraps beyond this width, measured with the layout estimate (`measureText`): condensed
   * fonts set far narrower than it, so their styles may go past the canvas width.
   */
  maxWidth: z.number().min(100).max(3000).default(900),
})
export type TextStyle = z.infer<typeof TextStyle>

/** Moods a whole reel can be given (ops/style.ts). */
export const LookName = z.enum([
  'cinematic',
  'energetic',
  'calm',
  'vintage',
  'summer',
  'dreamy',
  'party',
  'sad',
  'moody',
  'luxury',
  'cozy',
  'romantic',
])
export type LookName = z.infer<typeof LookName>
/** The part of a text style that a look sets. */
export const LookType = z.object({
  fontFamily: z.string(),
  fontWeight: z.number(),
  italic: z.boolean().optional(),
  uppercase: z.boolean().optional(),
  letterSpacing: z.number(),
})
export type LookType = z.infer<typeof LookType>

/** Caption style: TextStyle + word-level emphasis behaviour (Hormozi/MrBeast-style captions). */
export const CaptionStyle = z.object({
  base: TextStyle,
  /** Colour applied to the currently spoken word. */
  activeColor: HexColor.default('#FFE400'),
  /** Optional box behind the active word. */
  activeBackgroundColor: HexColor.optional(),
  /** Scale of the active word (1 = none). */
  activeScale: z.number().min(1).max(2).default(1.15),
  /** How words appear. */
  mode: z
    .enum(['karaoke', 'word-by-word', 'line', 'pop', 'bounce', 'typewriter'])
    .default('karaoke'),
  maxWordsPerLine: z.number().int().min(1).max(12).default(3),
  maxLines: z.number().int().min(1).max(3).default(1),
  /** Vertical anchor of the caption block, in px (center). */
  y: z.number().min(0).max(1920).default(1300),
  /** Highlight emojis / keywords automatically (keyword colouring). */
  emphasizeKeywords: z.boolean().default(true),
  keywordColor: HexColor.default('#00E5FF'),
})
export type CaptionStyle = z.infer<typeof CaptionStyle>

/* ------------------------------------------------------------------ clips */

/**
 * Who generated an element: an Auto edit run, or a chat / Ask request. Absent = placed by
 * hand. A later run of the same kind replaces what the earlier one generated instead of
 * adding a second layer on top (two hooks, two music beds, motion on motion). `run` names
 * the run (one Auto edit, one chat turn) that made it; on a template's text it is the text's
 * own print, which tells whether it was changed since (ops/origin.ts).
 */
export const Origin = z.object({
  by: z.enum(['autoedit', 'chat', 'template']),
  run: z.string().max(40).optional(),
  /** On a text: the print of its look as generated, which tells whether it was restyled since. */
  look: z.string().max(40).optional(),
})
export type Origin = z.infer<typeof Origin>

const ClipBase = z.object({
  id: Id,
  /** Position on the timeline. */
  start: Us,
  /** Duration on the timeline (after speed is applied). */
  duration: Us.min(1),
  /** Optional user label */
  name: z.string().max(200).optional(),
  /** Set when the clip was generated (a hook, a line, an end card, a music bed). */
  origin: Origin.optional(),
})

export const ClipBorder = z.object({
  width: z.number().min(0).max(120),
  color: HexColor.default('#FFFFFF'),
})
export type ClipBorder = z.infer<typeof ClipBorder>

/** Video or still image placed on a visual track. */
export const MediaClip = ClipBase.extend({
  type: z.enum(['video', 'image']),
  assetId: Id,
  /** Source in-point (video only). */
  in: Us.default(0),
  /** Playback speed 0.1..16. Timeline duration = source span / speed. */
  speed: z.number().min(0.1).max(16).default(1),
  /** Optional speed ramp (value = speed multiplier) — keyframes over clip time. */
  speedRamp: z.array(Keyframe).default([]),
  reverse: z.boolean().default(false),
  fit: z.enum(['cover', 'contain', 'fill']).default('cover'),
  transform: Transform.default(Transform.parse({})),
  crop: Crop.default(Crop.parse({})),
  adjustments: Adjustments.default(Adjustments.parse({})),
  filter: FilterRef.optional(),
  effects: z.array(EffectRef).default([]),
  chromaKey: ChromaKey.optional(),
  /** AI background removal / replacement (needs the asset's matte). */
  background: ClipBackground.optional(),
  /** Transition INTO this clip from the previous clip on the main track. */
  transitionIn: Transition.optional(),
  /** Audio embedded in the video. */
  audio: AudioProps.default(AudioProps.parse({})),
  /**
   * A printed edge around the whole picture, inside its bounds: `width` in canvas px at scale 1
   * (it scales with the clip). None when the background is removed.
   */
  border: ClipBorder.optional(),
  /** A plain colour that fills the canvas behind this clip while it plays (overlay tracks). */
  backdrop: HexColor.optional(),
  /** Blend mode for overlay tracks. */
  blendMode: z
    .enum(['normal', 'screen', 'multiply', 'overlay', 'lighten', 'darken', 'add'])
    .default('normal'),
  /** Ken-Burns style auto motion for images. */
  autoMotion: z.enum(['none', 'zoomIn', 'zoomOut', 'panLeft', 'panRight']).default('none'),
  /**
   * Set when the clip's `transform.scale` keyframes were generated by Auto zoom (punch-ins on
   * emphasised words), so running it again replaces them; user scale keyframes are never
   * touched. `intensity` 0..1 is the strength it was made with.
   */
  autoZoom: z.object({ intensity: z.number().min(0).max(1) }).optional(),
  /**
   * Set when the clip's motion (its transform keyframes, or `autoMotion`) was generated:
   * Auto edit's Ken Burns moves and punch-ins, a look's push-in. A later look or "no zoom"
   * replaces it rather than stacking a second motion on top; a hand-made animation (no
   * flag) is never touched.
   */
  motionOrigin: Origin.optional(),
  /**
   * The grade Auto edit gave this clip. While `adjustments` still equals it nobody has
   * touched the colours and the next run may grade the clip anew.
   */
  autoGrade: Adjustments.optional(),
  /**
   * The part of the photo Auto edit chose for this shot, when it shows one photo several times.
   * While `crop` still equals it nobody has touched it and the next run starts from all of it.
   */
  view: Crop.optional(),
})
export type MediaClip = z.infer<typeof MediaClip>

export const AudioClip = ClipBase.extend({
  type: z.literal('audio'),
  assetId: Id,
  in: Us.default(0),
  speed: z.number().min(0.1).max(16).default(1),
  audio: AudioProps.default(AudioProps.parse({})),
  /** Automatically lower this clip under speech on other tracks. */
  duckUnderVoice: z.boolean().default(false),
  role: z.enum(['music', 'voiceover', 'sfx']).default('music'),
})
export type AudioClip = z.infer<typeof AudioClip>

export const TextClip = ClipBase.extend({
  type: z.literal('text'),
  text: z.string().max(2000),
  /** Optional preset ref the style originated from (`<packId>/<presetId>`). */
  presetRef: z.string().optional(),
  style: TextStyle.default(TextStyle.parse({})),
  transform: Transform.default(Transform.parse({})),
  animationIn: TextAnimation.optional(),
  animationOut: TextAnimation.optional(),
  animationLoop: TextAnimation.optional(),
  /**
   * "Text behind subject": drawn above the video but below the main-track subject (from its
   * matte), so people appear in front of the text. Plain text when no matte is available.
   */
  behindSubject: z.boolean().optional(),
})
export type TextClip = z.infer<typeof TextClip>

/** Sticker / emoji / shape (image asset or pack sticker), always on an overlay track. */
export const StickerClip = ClipBase.extend({
  type: z.literal('sticker'),
  /** Either a user asset or a pack sticker ref. */
  assetId: Id.optional(),
  ref: z.string().optional(),
  transform: Transform.default(Transform.parse({})),
  animationIn: TextAnimation.optional(),
  animationOut: TextAnimation.optional(),
})
export type StickerClip = z.infer<typeof StickerClip>

export const Clip = z.discriminatedUnion('type', [MediaClip, AudioClip, TextClip, StickerClip])
export type Clip = z.infer<typeof Clip>

/* ------------------------------------------------------------------ captions */

export const Word = z.object({
  text: z.string(),
  start: Us,
  end: Us,
  /** Whisper confidence 0..1 */
  confidence: z.number().min(0).max(1).default(1),
  /** Marked as filler ("um", "uh", ...) by the AI pass. */
  filler: z.boolean().default(false),
  /** Emphasised keyword (bigger / coloured). */
  emphasis: z.boolean().default(false),
  emoji: z.string().optional(),
})
export type Word = z.infer<typeof Word>

/** Captions are in TIMELINE time (already mapped through cuts/speed). */
export const Captions = z.object({
  enabled: z.boolean().default(true),
  language: z.string().default('auto'),
  /** The words are a translation: `language` is not the one spoken in the footage. */
  translated: z.boolean().optional(),
  words: z.array(Word).default([]),
  /** `<packId>/<styleId>` the style originated from */
  styleRef: z.string().optional(),
  style: CaptionStyle,
})
export type Captions = z.infer<typeof Captions>

/**
 * An alternative caption track (the original transcript or a translation). The shown track
 * is always `Project.captions`; switching swaps its words with a stored track, so text,
 * timing and style render through the same path in preview and export.
 */
export const CaptionTrack = z.object({
  id: Id,
  /** ISO 639 code (`en`, `es`, …) or `auto`. */
  language: z.string().max(20),
  label: z.string().max(60).optional(),
  translated: z.boolean().optional(),
  words: z.array(Word).default([]),
})
export type CaptionTrack = z.infer<typeof CaptionTrack>

/** Reel cover: the frame shown as thumbnail and post cover, with optional title text. */
export const ProjectCover = z.object({
  /** Timeline time of the cover frame. */
  t: Us,
  title: z.string().max(120).optional(),
  style: z.enum(['bold', 'box', 'clean']).default('bold'),
  position: z.enum(['top', 'middle', 'bottom']).default('middle'),
})
export type ProjectCover = z.infer<typeof ProjectCover>

/* ------------------------------------------------------------------ tracks */

/**
 * Track kinds:
 * - `main`    exactly one; magnetic (clips are contiguous from 0, no gaps, no overlaps);
 *             only MediaClips; supports transitions.
 * - `overlay` picture-in-picture / stickers / b-roll; free placement; MediaClip | StickerClip.
 * - `text`    TextClips; free placement.
 * - `audio`   AudioClips; free placement.
 * Within a non-main track clips must not overlap. Visual stacking: tracks later in the
 * array are drawn on top. Captions are always drawn above everything.
 */
export const TrackKind = z.enum(['main', 'overlay', 'text', 'audio'])
export type TrackKind = z.infer<typeof TrackKind>

export const Track = z.object({
  id: Id,
  kind: TrackKind,
  name: z.string().max(100).default(''),
  muted: z.boolean().default(false),
  hidden: z.boolean().default(false),
  locked: z.boolean().default(false),
  clips: z.array(Clip).default([]),
})
export type Track = z.infer<typeof Track>

export const Marker = z.object({
  id: Id,
  t: Us,
  kind: z.enum(['beat', 'scene', 'user']).default('user'),
  label: z.string().max(100).optional(),
})
export type Marker = z.infer<typeof Marker>

/* ------------------------------------------------------------------ project */

export const Project = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
  id: Id,
  name: z.string().min(1).max(200),
  createdAt: z.string(), // ISO-8601
  updatedAt: z.string(), // ISO-8601
  /** Monotonic revision for optimistic concurrency between devices. */
  revision: z.number().int().nonnegative().default(0),
  settings: ProjectSettings.default(ProjectSettings.parse({})),
  tracks: z.array(Track),
  captions: Captions.optional(),
  /** Stored caption tracks not currently shown (see CaptionTrack). */
  captionTracks: z.array(CaptionTrack).optional(),
  /** Chosen cover frame and title (absent = the first frame). */
  cover: ProjectCover.optional(),
  markers: z.array(Marker).default([]),
  /** Template this project was created from (`<packId>/<templateId>`). */
  templateRef: z.string().optional(),
  /**
   * The look a chat / Ask request gave the reel and how many steps of it ("more cinematic"
   * = 2). A different look replaces it (its colour, bars, pacing, transitions and motion
   * come off first) instead of compounding; asking for the same look again keeps it.
   * `filter`: the pack filter it put on the clips; `pace`: the shot-length factor it
   * applied since the shots were last cut (Auto edit re-cuts them and clears it).
   */
  look: z
    .object({
      id: LookName,
      level: z.number().int().min(1).max(3),
      filter: z.string().max(200).optional(),
      pace: z.number().positive().optional(),
      /** The pack effect it put on the clips. */
      effect: z.string().max(200).optional(),
      /** The type of each text (by clip id) before the look changed it. */
      type: z.record(z.string(), LookType).optional(),
    })
    .optional(),
  /**
   * The ideas behind the automatic edits this reel has had (reel/concept.ts), newest first, and
   * when it got that one. In the reel itself, so that whatever edits it, on whichever device,
   * and whoever undoes it, the next edit knows (`ideasOf`).
   */
  ideas: z
    .object({ had: z.array(z.string().max(40)).min(1).max(12), at: z.string().max(40) })
    .optional(),
})
export type Project = z.infer<typeof Project>

/* ------------------------------------------------------------------ assets (server-owned) */

export const AssetKind = z.enum(['video', 'image', 'audio'])
export type AssetKind = z.infer<typeof AssetKind>

/** AI speech-enhanced audio of an asset (written by the `denoise` job as `voice-clean.flac`). */
export const AssetCleanVoice = z.object({
  status: z.enum(['processing', 'ready', 'failed']),
  /** Model id that produced it (`deepfilternet3`). */
  model: z.string(),
  /** Noise attenuation limit in dB it was rendered with (absent = unlimited). */
  attenLimitDb: z.number().optional(),
  /** Bumped on every rebuild. */
  version: z.number().int().nonnegative().default(0),
})
export type AssetCleanVoice = z.infer<typeof AssetCleanVoice>

/** Cached subject matte of an asset (written by the `matte` job). */
export const AssetMatte = z.object({
  status: z.enum(['processing', 'ready', 'failed']),
  /** Model id that produced it (`modnet`). */
  model: z.string(),
  /** Matte frame size and rate. */
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  fps: z.number().positive().optional(),
  /** Bumped on every rebuild so clients refetch the mask proxy. */
  version: z.number().int().nonnegative().default(0),
})
export type AssetMatte = z.infer<typeof AssetMatte>

const Unit = z.number().min(0).max(1)
/**
 * Where the subject of a photo is (from the host's `subject` analysis: faces when the face
 * model is installed, else a saliency map of edge density, colour contrast and skin tone).
 * All values are 0..1 of the displayed (rotated) frame. Auto edit frames its pan/zoom and
 * 9:16 crop on `fx, fy` and keeps text off the box.
 */
export const AssetSubject = z.object({
  /** Subject box (top-left, size). */
  x: Unit,
  y: Unit,
  w: Unit,
  h: Unit,
  /** Point to frame on: the face centre, else the saliency peak. */
  fx: Unit,
  fy: Unit,
  source: z.enum(['face', 'saliency']),
  /** Faces found (0 for saliency). */
  faces: z.number().int().nonnegative().default(0),
  /** How clearly something stands out (0 = flat / busy everywhere). */
  confidence: Unit.default(0.5),
  /** What the photo shows, biggest first ("cat", "2 people"); absent: not looked at yet. */
  labels: z.array(z.string().max(30)).max(6).optional(),
  /** The side the largest face is turned to; absent: to the camera, or no face. */
  facing: z.enum(['left', 'right']).optional(),
})
export type AssetSubject = z.infer<typeof AssetSubject>
/**
 * Where a music asset came from and how it may be used (set when a track is imported from
 * the royalty-free library or generated on the host). `attribution` is the credit line to
 * put in the post caption when the licence requires one.
 */
export const MusicMeta = z.object({
  /** Library source id (`openverse`, `ccmixter`, `jamendo`, `generated`, …). */
  source: z.string().max(40),
  /** `<source>:<foreign id>` */
  trackId: z.string().max(200),
  title: z.string().max(300),
  artist: z.string().max(300).default(''),
  licence: z.object({
    /** `cc0`, `pdm`, `by`, `generated`, … */
    code: z.string().max(20),
    name: z.string().max(100),
    url: z.string().max(500).optional(),
    attributionRequired: z.boolean().default(false),
  }),
  attribution: z.string().max(1000).optional(),
  /** The library no longer offers it. Reels keep it, but it is not chosen again. */
  leftOut: z.boolean().optional(),
  pageUrl: z.string().max(500).optional(),
  bpm: z.number().min(0).max(400).optional(),
  key: z.string().max(20).optional(),
  /** 0..1 overall energy (loudness/onset density), from the host analysis. */
  energy: z.number().min(0).max(1).optional(),
  /**
   * The part a reel uses, in source time, from the host analysis: the most energetic one, or for
   * a quick reel one that opens up in the middle. `rise` is the bar on which it does; missing when
   * the part has no such moment. In the reel it falls at `rise` less the music clip's `in`.
   * `soft`: somebody may be singing across its start.
   */
  section: z
    .object({ start: Us, end: Us, rise: Us.optional(), soft: z.boolean().optional() })
    .optional(),
  /** Bar starts in source time (subset of `Asset.beats`). */
  downbeats: z.array(Us).optional(),
})
export type MusicMeta = z.infer<typeof MusicMeta>

/** A picture the host made of paper for Auto edit (reel/paper.ts). */
export const AssetPaper = z.object({
  as: z.enum(['cut', 'torn', 'sheet', 'scrap']),
  /** The photo it was made of. */
  of: Id.optional(),
  /** Where a cut-out is on its photo, 0..1 of it; its rim may reach past the edges. */
  box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
})
export type AssetPaper = z.infer<typeof AssetPaper>

/** Metadata about an uploaded media file. Owned by the server; read-only for the client. */
export const Asset = z.object({
  id: Id,
  kind: AssetKind,
  name: z.string(),
  size: z.number().int().nonnegative(),
  mime: z.string(),
  createdAt: z.string(),
  /** When it was taken, by the clock there and without a zone: `YYYY-MM-DDTHH:MM:SS`. */
  taken: z
    .string()
    .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/)
    .optional()
    .catch(undefined),
  /** Probe results */
  duration: Us.optional(),
  /** Of the picture as it is seen, turned the way it was held. */
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  fps: z.number().optional(),
  rotation: z.number().optional(),
  hasAudio: z.boolean().default(false),
  hasVideo: z.boolean().default(false),
  videoCodec: z.string().optional(),
  audioCodec: z.string().optional(),
  /** ffprobe `color_transfer` of the video stream (`arib-std-b67`/`smpte2084` = HDR). */
  colorTransfer: z.string().optional(),
  /** ffprobe `color_primaries` of the video stream (e.g. `bt709`, `bt2020`). */
  colorPrimaries: z.string().optional(),
  /** Processing state of derived files */
  proxy: z.enum(['pending', 'processing', 'ready', 'failed', 'not-needed']).default('pending'),
  thumbnails: z.enum(['pending', 'ready', 'failed']).default('pending'),
  waveform: z.enum(['pending', 'ready', 'failed', 'not-needed']).default('pending'),
  /** Cached AI analysis */
  transcript: z.array(Word).optional(),
  beats: z.array(Us).optional(),
  /** Bar starts (a subset of `beats`), from the same analysis. */
  downbeats: z.array(Us).optional(),
  scenes: z.array(Us).optional(),
  /** Sustained black video intervals, in source time, skipped by visual Auto edit. */
  blackRanges: z.array(z.object({ start: Us, end: Us })).optional(),
  /** Subject matte from the `matte` job (files `matte.mkv` + `matte-proxy.mp4` next to it). */
  matte: AssetMatte.optional(),
  /** Clean-voice rendering from the `denoise` job (file `voice-clean.flac` next to it). */
  cleanVoice: AssetCleanVoice.optional(),
  /** Photo subject (faces / salient region) from the `subject` analysis. */
  subject: AssetSubject.optional(),
  /** Broad visual context for Auto edit, never presented as caption text. */
  sceneHint: z.enum(['landscape', 'city', 'food', 'pets', 'sport', 'concert', 'other']).optional(),
  /** What the picture shows and feels like, for the idea of an edit (reel/read.ts). */
  read: PictureRead.optional().catch(undefined),
  /** The stretches of a video worth showing, and what they show (reel/film.ts). */
  film: FilmRead.optional().catch(undefined),
  /** Made by the host out of another picture, for its own edits. */
  paper: AssetPaper.optional(),
  /** Library / generated music provenance and licence (music imports only). */
  music: MusicMeta.optional(),
  /**
   * Content fingerprint (see `fingerprintPlan`): re-uploading the same file reuses this
   * asset instead of storing it again.
   */
  fingerprint: z.string().max(80).optional(),
  /** The same of the picture alone, for photos that differ each time they are picked. */
  picture: z.string().max(80).optional(),
})
export type Asset = z.infer<typeof Asset>

/* ------------------------------------------------------------------ export */

export const ExportSettings = z.object({
  resolution: z.enum(['720p', '1080p', '1440p', '2160p']).default('1080p'),
  fps: z
    .union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)])
    .optional(),
  codec: z.enum(['h264', 'hevc', 'av1']).default('h264'),
  /** 'auto' prefers GPU (AMF/NVENC/QSV/VideoToolbox) and falls back to CPU. */
  encoder: z.enum(['auto', 'gpu', 'cpu']).default('auto'),
  quality: z.enum(['draft', 'standard', 'high', 'max']).default('high'),
  /** Integrated loudness target for platforms (Reels/TikTok ≈ -14 LUFS). */
  loudnessTarget: z.number().min(-30).max(-5).default(-14),
  normalizeLoudness: z.boolean().default(true),
  /** Optional range export */
  range: z.object({ start: Us, end: Us }).optional(),
  /**
   * `none`: leave the music bed out (the creator adds a trending sound in Instagram);
   * voice, video audio and sound effects stay. Absent = keep.
   */
  music: z.enum(['keep', 'none']).optional(),
})
export type ExportSettings = z.infer<typeof ExportSettings>

/* ------------------------------------------------------------------ jobs */

export const JobKind = z.enum([
  'probe',
  'proxy',
  'thumbnails',
  'film',
  'head',
  'waveform',
  'export',
  'export.ahead',
  'transcribe',
  'silence',
  'beats',
  'scenes',
  'reframe',
  'denoise',
  'preview',
  'matte',
  'music.suggest',
  'trends',
  'highlights',
  'copywriter',
  'emphasis',
  'cover',
  'translate',
  'assistant',
  'shorts',
  'autoedit',
])
export type JobKind = z.infer<typeof JobKind>

export const JobStatus = z.enum(['queued', 'running', 'done', 'failed', 'cancelled'])
export type JobStatus = z.infer<typeof JobStatus>

export const Job = z.object({
  id: Id,
  kind: JobKind,
  status: JobStatus,
  /** 0..1 */
  progress: z.number().min(0).max(1).default(0),
  /** Human status line ("Encoding 512/900 frames · 2.4x") */
  message: z.string().optional(),
  projectId: Id.optional(),
  assetId: Id.optional(),
  createdAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
  /** Kind-specific result payload (e.g. export output id, transcript words). */
  result: z.unknown().optional(),
  /** ETA in microseconds */
  eta: Us.optional(),
})
export type Job = z.infer<typeof Job>

/* ------------------------------------------------------------------ reels the host makes */

/**
 * How far a reel is that the host edits by itself: the one answer for Home, the editor and the
 * notification. `ready` means it can be watched as it will be: edited, its song and everything
 * the picture needs prepared.
 */
export const ReelStatus = z.object({
  projectId: Id,
  /** Which making of the reel this is: asked for again, it is another one. */
  run: z.string(),
  /** `waiting`: for clips that are still being sent. */
  state: z.enum(['waiting', 'working', 'ready', 'failed', 'cancelled']),
  message: z.string(),
  /** 0..1 */
  progress: z.number().min(0).max(1),
  /** Seconds left, once that can be told. */
  eta: z.number().nonnegative().optional(),
  /** It takes longer than such a reel normally does. */
  late: z.boolean().optional(),
  /** The finished reel is there meanwhile; it only gets clips that came late. */
  adding: z.boolean().optional(),
  /** Clips that are here, of how many, and the places of the others (also of a finished reel). */
  clips: z
    .object({
      there: z.number().int(),
      of: z.number().int(),
      missing: z.array(z.number().int()),
      /** Left out: they could not be read. */
      lost: z.number().int().optional(),
    })
    .optional(),
  error: z.string().optional(),
  /** The project's revision the edit was saved as. */
  revision: z.number().int().optional(),
  /** When it got into this state. */
  since: z.string(),
})
export type ReelStatus = z.infer<typeof ReelStatus>

/** Said wherever such a reel is: a clip never goes missing without a word. */
export const unreadableNote = (n: number | undefined): string | undefined =>
  n ? `${n === 1 ? '1 clip' : `${n} clips`} could not be read` : undefined

export const notArrivedNote = (n: number | undefined): string | undefined =>
  n ? `${n === 1 ? '1 clip' : `${n} clips`} did not arrive` : undefined

/* ------------------------------------------------------------------ realtime events (server -> client, WebSocket) */

export const ServerEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('job'), job: Job }),
  z.object({ type: z.literal('asset'), asset: Asset }),
  z.object({
    type: z.literal('project'),
    projectId: Id,
    revision: z.number().int(),
    /** Device id that made the change, so it can ignore its own echo. */
    origin: z.string(),
  }),
  z.object({ type: z.literal('reel'), reel: ReelStatus }),
  /** Who has this reel on the screen? The app answers `{ type: 'showing', projectId }`. */
  z.object({ type: z.literal('ask'), projectId: Id }),
  z.object({ type: z.literal('packs'), version: z.string() }),
  z.object({
    type: z.literal('hello'),
    serverVersion: z.string(),
    deviceId: z.string(),
    /** Commit the server runs. */
    build: z.string().optional(),
    /** Commit the served web app was built from (the PWA compares it with its own). */
    webBuild: z.string().optional(),
  }),
])
export type ServerEvent = z.infer<typeof ServerEvent>
