/**
 * Pure timeline operations. Every mutating op takes a draft Project (Immer draft or plain
 * object) and mutates it in place; ops never perform I/O. Invalid input → OpError.
 *
 * Invariants maintained by every op (checked by validateProject):
 * - exactly one `main` track, holding only media clips, contiguous from 0 (magnetic);
 * - no overlaps within any other track; every clip at least one frame long;
 * - transitions only on main clips with index > 0, at most half of both neighbours;
 * - main-track timeline arguments are PLAYBACK times (see mainTrackLayout in project.ts).
 */
export { OpError, clone, type Range } from './errors.ts'
export {
  MIN_TRANSITION,
  addTrack,
  createProject,
  defaultTrack,
  effectiveOverlap,
  findClip,
  isFree,
  isMediaClip,
  mainTrack,
  mainTrackLayout,
  minClipDuration,
  placeClip,
  playbackStart,
  projectDuration,
  extendsReel,
  pruneEmptyTracks,
  removeTrack,
  trackAccepts,
  type MainLayoutEntry,
} from './project.ts'
export {
  clipTimeToSource,
  clipTimeToSourceExact,
  sourceRange,
  sourceSpan,
  sourceToClipTime,
  sourceToClipTimeExact,
  sourceToTimeline,
  speedAt,
  speedProfile,
  timelineToSource,
  type SpeedProfile,
  type TimedClip,
} from './timemap.ts'
export { captionWindows, mainIndexAt, normalizeMainTrack } from './main.ts'
export { sliceKeyframes } from './slice.ts'
export {
  DEFAULT_STILL_DURATION,
  insertAudioClip,
  insertMediaClip,
  insertStickerClip,
  insertTextClip,
} from './insert.ts'
export {
  deleteClips,
  duplicateClip,
  moveClip,
  removeSourceRanges,
  setClipSpeed,
  splitClip,
  trimClip,
} from './edit.ts'
export {
  clipRanges,
  fillerRanges,
  invertRanges,
  isFillerWord,
  mergeRanges,
  normalizeWord,
  silenceToKeepRanges,
} from './ranges.ts'
export { buildCaptions, isKeyword, keepCaptions } from './captions.ts'
export {
  beatGrid,
  retimeToBeats,
  syncToBeats,
  type BeatSyncOptions,
  type RetimeOptions,
} from './beats.ts'
export {
  applyTemplate,
  parseRef,
  resolveAnimationRef,
  resolvePackItem,
  type PackSection,
} from './template.ts'
export { applyReframe, type ReframePoint, type SourceGeometry } from './reframe.ts'
export { rollEdit, rollLimits, slipClip, slipLimits, type AssetDurations } from './slip.ts'
export {
  copyClips,
  moveClips,
  pasteClips,
  type ClipMove,
  type ClipboardData,
  type ClipboardEntry,
} from './clipboard.ts'
export {
  MUSIC_DEFAULT_LENGTH,
  MUSIC_FADE_IN,
  MUSIC_FADE_IN_ON_BEAT,
  MUSIC_FADE_IN_SOFT,
  MUSIC_FADE_OUT_MAX,
  applyMusicSetting,
  insertMusicClip,
  musicBed,
  musicClips,
  musicCredits,
  removeMusic,
  reelLength,
  setMusicMix,
  startMusicFrom,
  swapMusic,
  withoutMusic,
  type InsertMusicArgs,
  type MusicMix,
  type MusicStartArgs,
  type SwapMusicArgs,
} from './music.ts'
export { bringInside } from './inside.ts'
export { recutWith } from './recut.ts'
export {
  freezeMotion,
  hasGeneratedMotion,
  isGenerated,
  isMoving,
  isUntouchedTemplateText,
  newRun,
  origin,
  originOf,
  reoriginate,
  signLook,
  inheritLook,
  isRestyled,
} from './origin.ts'
export {
  barGrid,
  musicEndFade,
  musicGrids,
  pickMusicSection,
  type MusicGrids,
  type MusicSection,
  type SectionInput,
  loopBeats,
} from './musicgrid.ts'
export {
  AUTO_TEXT_PREFIX,
  adaptSlots,
  assembleAutoEdit,
  fitMusicToPicture,
  hasClearDownbeats,
  musicSyncOptions,
  type AutoEditCreative,
  type AutoEditMoment,
  type ShotDirection,
  type AutoEditPlan,
  type AutoEditStats,
} from './autoedit.ts'
export { sayWhole, sentenceSpans } from './speech.ts'
export {
  EDIT_STYLES,
  EDIT_STYLE_IDS,
  editStyle,
  type EditStyle,
  type EditStyleId,
} from './editstyle.ts'
export {
  beatEnergy,
  musicGrid,
  planShots,
  type GridInput,
  type MusicGrid,
  type Shot,
  type ShotPlan,
  type ShotRequest,
} from './rhythm.ts'
export { distinctSources, spreadOnBeat, withEverySource, type ReelSource } from './coverage.ts'
export { focusAt, headEnd, type Sighting } from './framing.ts'
export { isView, partOf } from './part.ts'
export { reshapePhoto, type PictureSize } from './shape.ts'
export {
  DEFAULT_FOCUS,
  classifyMove,
  coverSize,
  movesFor,
  photoMotion,
  subjectFocus,
  type Focus,
  type PhotoMotion,
  type PhotoMotionInput,
  type PhotoMove,
} from './kenburns.ts'
export {
  HOOK_MIN,
  HOOK_WINDOW,
  clearTextWindow,
  contrastRatio,
  freeTextWindows,
  luminance,
  addTextBeside,
  placeHookText,
  placeText,
  readableTextStyle,
  removeTexts,
  textOverlaps,
  textSpans,
  textsIn,
  type TextSpan,
} from './textlayout.ts'
export {
  SAFE_TEXT_WIDTH,
  SAFE_ZONE,
  TEXT_ROLES,
  capHeight,
  chooseTextY,
  fitText,
  focusOfAsset,
  subjectRect,
  subjectRects,
  textBlock,
  textRect,
  widthRatio,
  type Rect,
  type TextRole,
} from './textfit.ts'
export { hashSeed, seededRng, type Rng } from './seed.ts'
export { varietyReport, type VarietyReport } from './variety.ts'
export { applyCaptionEmphasis, type CaptionMark } from './emphasis.ts'
export {
  ZOOM_ATTACK,
  ZOOM_HOLD,
  ZOOM_RELEASE,
  applyAutoZoom,
  punchKeyframes,
  removeAutoZoom,
  zoomFactor,
  zoomMoments,
  type AutoZoomOptions,
  type ZoomMoment,
} from './zoom.ts'
export {
  LONG_PAUSE,
  PAUSE_KEEP,
  fillerCutRanges,
  longPauses,
  pauseCutRanges,
  removeTimelineRanges,
  transcriptFillers,
  wordsCutRange,
  type Pause,
} from './transcript.ts'
export { COVER_STYLES, COVER_TRACK_ID, COVER_Y, coverTime, setCover, withCover } from './cover.ts'
export {
  addCaptionTrack,
  captionPhrases,
  removeCaptionTrack,
  showCaptionTrack,
  splitWords,
  spokenLanguage,
  translatedWords,
  type Phrase,
} from './captionTracks.ts'
export { ASPECTS, aspectKey, restoreAspect, type Aspect } from './aspects.ts'
export {
  BRIGHTNESS_STEP,
  CLIP_SPEED_MAX,
  CLIP_SPEED_MIN,
  LETTERBOX_TALL,
  LETTERBOX_WIDE,
  LOOKS,
  LOOK_IDS,
  MUSIC_LEVEL_STEP,
  adjustBrightness,
  applyLook,
  cutReelEdge,
  dropLook,
  fitMusicToReel,
  gentleZoom,
  mixMotion,
  keepOnly,
  letterboxBar,
  mainClipAt,
  mediaClips,
  mostlyLandscape,
  moveShot,
  musicLevel,
  removeMotion,
  muteShot,
  moveToFront,
  nameMatches,
  punchZoom,
  removeGentleZoom,
  removeMainClip,
  removeTransitions,
  retimeShots,
  cutOnBeat,
  fitShotsTo,
  settleLength,
  scaleCaptions,
  setTransitions,
  stepTransitions,
  shotSpeed,
  shiftAdjustments,
  stepFilter,
  stepLetterbox,
  trimShot,
  type LookId,
  type LookOptions,
  type LookPart,
  type LookPreset,
  type StyleAssets,
  type StyleResult,
} from './style.ts'
export {
  REQUEST_TEXT_DURATION,
  TEXT_Y,
  deleteTexts,
  describePlaced,
  editText,
  followPicture,
  keepToPicture,
  moveTextInTime,
  placeTexts,
  putText,
  scaleTexts,
  textClips,
  textsMatching,
  trimToPicture,
  type TextRequest,
  type TextPlaced,
  type TextSpot,
} from './texts.ts'
