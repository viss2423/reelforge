/**
 * Auto Edit: raw clips → finished reel in one tap.
 *
 *   1. analyse on the host, reusing cached results: speech (transcribe), shots (scenes),
 *      music beats; add music from the library when the project has none;
 *   2. `highlights` (LLM, or the heuristic ranker) picks the hook and the best moments in
 *      story order, as 2–3 variants; `copywriter` writes the hook text (LLM only);
 *   3. each variant becomes an AutoEditPlan (style → trend-pack look, the music's beats and
 *      energy, captions, hook/lines/ending text, ducked music) that core's `assembleAutoEdit`
 *      applies as ONE undo step. The style + seed decide the creative choices (shot lengths
 *      on the music, photo moves, transitions, hits); "Try another" re-applies with a new
 *      seed, without asking the host again.
 *
 * Everything heavy runs on the host; this module only orchestrates jobs and builds data.
 */
import {
  assembleAutoEdit,
  beatEnergy,
  distinctSources,
  inViews,
  isView,
  editStyle,
  hashSeed,
  keepToPicture,
  meetGoal,
  OpError,
  origin,
  canCutOut,
  papersOf,
  reelLength,
  scoreReel,
  type AudioClip,
  type EditStyleId,
  type Asset,
  type AutoEditPlan,
  type AutoEditStats,
  type MediaClip,
  type MusicMood,
  type Project,
  type Sighting,
  type Track,
  type Us,
  type Word,
  withEverySource,
  musicFor,
  songWish,
  readReel,
  REEL_MIN,
  reelOfParts,
  PAPER_WAIT_MS,
  CONCEPT_IDS,
  ideasOf,
  formOf,
  namedIdea,
  asksForWords,
  wantsHandmade,
  type ReelRead,
  type TrendRecipe,
} from '@reelforge/core'
import type { Packs } from '../../../../api/schemas.ts'
import { sleep } from '../../../../lib/backoff.ts'
import { untilStays } from '../../../../lib/leaving.ts'
import type { EditorStoreApi } from '../../../../state/editorStore.ts'
import { isVideo, mainMediaClips } from '../../model/draft.ts'
import {
  analyze,
  analyzeEach,
  beatsJob,
  cachedBeats,
  distinct,
  ensureSameProject,
  musicClips,
  projectOf,
  readBeatTimes,
  renderCleanVoice,
  transcribe,
  type FlowContext,
} from '../flows.ts'
import { runJobs } from '../jobs.ts'
import {
  readCopy,
  readHighlights,
  readScenes,
  type Copy,
  type HighlightMoment,
  type Highlights,
} from '../results.ts'
import {
  type IdeasPort,
  type MusicPort,
  type MusicTrack,
  type TrendingSound,
  type TrendsPort,
} from './ports.ts'
import { importFirst, songHere, songBeats, songName, songProfile, type ReelSong } from './song.ts'
import {
  chooseCut,
  montageOf,
  withRecipe,
  withReference,
  rankBrief,
  withConcepts,
  trendForPhotos,
  selectedPreset,
  shapeVariant,
  type CreativeChoices,
  freshIdea,
} from './creative.ts'
import { compatibleTempo, type ReferenceTiming } from './reference.ts'
import { distinctViews, type Footage } from './visual.ts'
import { buildsUp, quickFirst, suggestMusic } from './selection.ts'
import { pickStyle, vibeById, type AutoStyle } from './style.ts'

const SPEECH_WORDS = 8
/**
 * Somebody says something in it. The noise of a café or a street reads as a word or two
 * ("Okay.", "Dá mais nada."), and one of those must not turn a reel of pictures into a talk.
 */
export const isSaid = (words: readonly Word[]): boolean => {
  const said = words.filter((w) => !w.filler)
  if (said.length >= SPEECH_WORDS) return true
  const sure = said.reduce((n, w) => n + (w.confidence ?? 1), 0) / (said.length || 1)
  return said.length >= 3 && sure >= 0.8
}

/** Said while nothing but the song is waited for. */
export const SONG_LABEL = 'Getting the song'
export const PAPER_LABEL = 'Cutting out your photos'
/** Notes: why a look asked for by name is not there, when the pictures would have done. */
export const UNREAD = 'pictures not looked at'
export const UNCUT = 'pictures not cut out'
const METADATA_BUDGET_MS = 2_000
const HOOK_BUDGET_MS = 12_000
/** When the edit is already on screen the words may take this long. */
const LATE_HOOK_BUDGET_MS = 60_000
const MUSIC_BUDGET_MS = 20_000
/** Nobody has to look on while the host makes it. */
const PATIENT_MUSIC_BUDGET_MS = 45_000
/** A song the creator chose is worth waiting for. */
const CHOSEN_MUSIC_BUDGET_MS = 30_000

/** Pictures that are still being looked at when the edit starts are waited for this long. */
const READS_BUDGET_MS = 60_000
/** The next picture is this far away at most: its thumbnail still to be made, or only read. */
const MAKING_STALL_MS = 25_000
const READ_STALL_MS = 6_000
/** After this long the edit goes on with what it knows, if that is most of them. */
const ENOUGH_MS = 30_000
/** Added just now: its reading is on the way. */
const FRESH_MS = 3 * 60_000

/** Lengths offered first; any other length can be typed. */
export const TARGETS = [5, 10, 15] as const
export const LONG_TARGETS = [30, 45, 60, 90] as const
export type TargetSeconds = number

export interface AutoEditOptions {
  target: TargetSeconds
  vibe: string
  reference?: ReferenceTiming
  templateRef?: string
  /** A trend to cut to, chosen from the suggestions. */
  recipe?: TrendRecipe
  trendHook?: string
  topic?: string
  /** What the person asked for in their own words: it sets the mood, never a title. */
  words?: string
  language: string
  /** Whether the host has the language model (hook text needs it). */
  llm: boolean
  /** Add music from the library when the project has none. */
  autoMusic?: boolean
  /** Music choices; everything optional (defaults follow the style). */
  music?: AutoEditMusicOptions
  /** The trending song the reel is made to. */
  song?: ReelSong
  /** Render Clean voice (DeepFilterNet3) for footage with speech and turn it on. */
  cleanVoice?: boolean
  packs?: Packs
  /**
   * Made by the host, where nobody has to look on: the pictures have been read before, and it
   * is better to wait for the words, a song and the cut-outs.
   */
  patient?: boolean
  /** The longest wait for the paper of a handmade edit, when it is not the usual one. */
  paperMs?: number
  /** Do not wait for the hook text: `AutoEditResult.words` has the variants with it later. */
  wordsLater?: boolean
  /** A look was asked for by name: the style may then change the colours of the pictures. */
  look?: boolean
  /** Ideas this reel has had, newest first: it gets another one. */
  had?: readonly string[]
  /** Creative seed (default: from the project id, so a re-run gives the same edit). */
  seed?: number
}

/** The music options Auto edit offers next to the style ("energetic", "chill"…). */
export interface AutoEditMusicOptions {
  /** Music mood, independent of the visual style (default: the style's). */
  mood?: MusicMood
  /** Music volume 0..1 (default 1, 0.6 under speech). */
  volume?: number
  /** Cut on the music's beats (default true). */
  beatSync?: boolean
  /** Where the song enters: its hook / chorus / drop (default) or its beginning. */
  start?: 'drop' | 'start'
  /** A specific suggestion ("Swap song"); default the best match. */
  track?: MusicTrack
}

export interface AutoEditDeps {
  sampleFilmstrips?: (media: Asset[], signal: AbortSignal, partial: Footage) => Promise<Footage>
  music?: MusicPort
  trends?: TrendsPort
  /** One preview's worth of a trending song's beat. */
  soundBeats?: (
    sound: { title: string; artist?: string; bpm?: number },
    signal: AbortSignal,
  ) => Promise<{ beats: Us[]; downbeats: Us[]; duration: Us }>
  /** Waits until an imported asset is probed (duration known). */
  waitForAsset?: (asset: Asset, signal: AbortSignal) => Promise<Asset>
  /** Has the clearest photos' subjects cut out on the host, for the versions after this one. */
  cutOut?: (projectId: string, photos: readonly Asset[]) => void
  /** What the last reels were, so that this one is something else. */
  ideas?: IdeasPort
  /** The photos as paper pieces (core reel/paper.ts), for an edit made by hand. */
  papers?: (assetIds: readonly string[], signal: AbortSignal) => Promise<Asset[]>
  /** The music's waveform peaks (`waveform.json`), for its loudness per beat. */
  waveform?: (
    assetId: string,
    signal: AbortSignal,
  ) => Promise<{ bucketUs: number; peaks: ArrayLike<number> }>
}

export interface AutoEditVariant {
  id: string
  label: string
  originalMoments?: AutoEditPlan['moments']
  plan: AutoEditPlan
  /** Total length of the moments (µs) before beat sync. */
  duration: Us
}

export interface AutoEditResult {
  creativeChoices?: CreativeChoices
  /** Edit style and the seed the variants were planned with. */
  style: EditStyleId
  seed: number
  ranker: Highlights['ranker']
  variants: AutoEditVariant[]
  /** The same variants with the hook text in, once it is written (`wordsLater`). */
  words?: Promise<{ variants: AutoEditVariant[]; copy: Copy } | undefined>
  /** Assets the plans reference (includes imported music). */
  assets: Record<string, Asset>
  copy?: Copy
  music?: {
    title: string
    imported: boolean
    exactMatch?: boolean
    trendMatch?: { title: string; artist?: string }
    /** Library id of the imported track. */
    id?: string
    /** Not in the reel: the creator adds it in Instagram. */
    addWhenPosting?: boolean
  }
  /** Other good matches for "Swap song" (best first, the used one included). */
  musicChoices?: MusicTrack[]
  /** Keep the selected entry mode when changing songs. */
  musicStart?: AutoEditMusicOptions['start']
  /** Its music opens up in the middle: another song should too. */
  build?: boolean
  /** Today's trending sound to add when posting (never bundled or generated). */
  trendingSound?: TrendingSound
  /** Non-fatal problems ("no music library", "hook text unavailable"). */
  notes: string[]
  /** Assets with speech whose Clean voice rendering is ready: their clips get it switched on. */
  cleanVoice?: string[]
}

const SEC = 1_000_000

/** Source window a main clip plays (images: whole). */
const sourceOf = (c: MediaClip): { assetId: string; start?: Us; end?: Us } =>
  c.type === 'image'
    ? { assetId: c.assetId }
    : { assetId: c.assetId, start: c.in, end: c.in + Math.round(c.duration * c.speed) }

/** Styles whose pace needs more cuts than the ranker's longer moments give. */
const FAST_STYLES: ReadonlySet<EditStyleId> = new Set(['energetic', 'hype', 'beatdrop'])

/** Most sources the host ranks in one go; the rest are in the reel all the same. */
const MAX_RANKED = 60

/** The creator chose what is seen of it. */
const isShaped = (c: MediaClip): boolean =>
  c.fit !== 'cover' ||
  !!c.transform.rotation.value ||
  (!isView(c) && Object.values(c.crop).some(Boolean))

/** What the host ranks: each photo once, each part of a video. */
const rankable = (clips: readonly MediaClip[]) => {
  const photos = new Set(distinctSources(clips.filter((c) => !isVideo(c))))
  return clips
    .filter((c) => isVideo(c) || photos.has(c))
    .slice(0, MAX_RANKED)
    .map(sourceOf)
}

/** First words of the hook moment as fallback hook text (no LLM). */
export const fallbackHookText = (
  hook: HighlightMoment | undefined,
  transcripts: Readonly<Record<string, readonly Word[]>>,
  topic?: string,
): string | undefined => {
  if (topic?.trim()) return topic.trim()
  if (!hook) return undefined
  const words = (transcripts[hook.assetId] ?? []).filter(
    (w) => !w.filler && w.start >= hook.start - 100_000 && w.end <= hook.end + 200_000,
  )
  if (words.length < 3) return undefined
  const text = words
    .slice(0, 7)
    .map((w) => w.text.trim())
    .join(' ')
    .replace(/[,.;:]+$/, '')
  return words.length > 7 ? `${text}…` : text
}

export interface PlanInput {
  /** The style's colours were asked for. */
  look?: boolean
  moments: readonly HighlightMoment[]
  style: AutoStyle
  vibe: ReturnType<typeof vibeById>
  transcripts: Readonly<Record<string, readonly Word[]>>
  hasSpeech: boolean
  language: string
  hookText?: string
  /** Creative choices: seed, wanted length, the copywriter's lines. */
  seed?: number
  target?: Us
  copy?: Pick<Copy, 'hooks' | 'lines' | 'ending'>
  /** Energy 0..1 per music beat (same order as `music.beats`). */
  energy?: readonly number[]
  /** What was in shot at several times of the recordings. */
  sightings?: readonly Sighting[]
  music?: {
    clipId?: string
    asset?: Asset
    in?: Us
    beats: readonly Us[]
    /** Bar starts (source time): with a clear grid, bar-length cuts land on real bars. */
    downbeats?: readonly Us[]
    /** Music volume (default 1, 0.6 under speech). */
    volume?: number
    /** Cut on the beat (default true). */
    beatSync?: boolean
  }
}

/** How a pack's title is set. */
const titleLook = ({ hookText }: AutoStyle): Omit<NonNullable<AutoEditPlan['hookText']>, 'text'> =>
  hookText
    ? {
        style: hookText.item.style,
        presetRef: hookText.ref,
        ...(hookText.item.animationIn
          ? { animationIn: { ref: hookText.item.animationIn, duration: 400_000 } }
          : {}),
        ...(hookText.item.animationOut
          ? { animationOut: { ref: hookText.item.animationOut, duration: 300_000 } }
          : {}),
      }
    : {}

/** One variant's plan (pure; exported for tests). */
export const buildPlan = (i: PlanInput): AutoEditPlan => ({
  moments: i.moments.map((m) => ({
    assetId: m.assetId,
    start: m.start,
    end: m.end,
    role: m.role,
    ...(m.score !== undefined ? { score: m.score } : {}),
    ...(m.focus ? { focus: m.focus } : {}),
    ...(m.view ? { view: m.view } : {}),
  })),
  ...(i.look ? { look: true, ...(i.style.filter ? { filter: i.style.filter } : {}) } : {}),
  // Talking footage keeps hard cuts: transitions over speech feel like mistakes.
  ...(i.style.transition && !i.hasSpeech
    ? { transition: { ...i.style.transition, every: 1 } }
    : i.style.transition
      ? { transition: { ...i.style.transition, every: 3 } }
      : {}),
  ...(i.music
    ? {
        music: {
          ...(i.music.clipId ? { clipId: i.music.clipId } : {}),
          ...(i.music.asset ? { asset: i.music.asset } : {}),
          ...(i.music.in !== undefined ? { in: i.music.in } : {}),
          beats: i.music.beats,
          ...(i.music.downbeats?.length ? { downbeats: i.music.downbeats } : {}),
          // Speech sets the pace: cut on bars so sentences are not chopped.
          every: i.hasSpeech ? 4 : i.vibe.every,
          duck: i.hasSpeech,
          ...(i.music.volume !== undefined
            ? { volume: i.music.volume }
            : i.hasSpeech
              ? { volume: 0.6 }
              : {}),
          ...(i.music.beatSync === false ? { beatSync: false } : {}),
        },
      }
    : {}),
  ...(i.hasSpeech
    ? {
        captions: {
          transcripts: i.transcripts,
          style: i.style.caption.style,
          ...(i.style.caption.ref ? { styleRef: i.style.caption.ref } : {}),
          language: i.language,
        },
      }
    : {}),
  ...(i.hookText ? { hookText: { text: i.hookText, ...titleLook(i.style) } } : {}),
  creative: {
    style: i.vibe.id,
    seed: i.seed ?? 0,
    ...(i.target !== undefined ? { target: i.target } : {}),
    ...(i.energy?.length ? { energy: i.energy } : {}),
    ...(i.sightings?.length ? { sightings: i.sightings } : {}),
    // The copywriter's alternatives: "Try another" may pick another hook.
    ...(i.copy?.hooks.length && i.hookText === i.copy.hooks[0] ? { hooks: i.copy.hooks } : {}),
    ...(i.copy?.lines?.length ? { lines: i.copy.lines } : {}),
    ending: i.copy?.ending?.trim() || false,
    ...(i.style.effects ? { effects: i.style.effects } : {}),
  },
})

/** The same variant with another creative seed ("Try another"): the next hook line leads. */
export const reseed = (variant: AutoEditVariant, seed: number): AutoEditVariant => {
  const c = variant.plan.creative ?? { style: 'energetic' as const, seed: 0 }
  const hooks = c.hooks && c.hooks.length > 1 ? [...c.hooks.slice(1), c.hooks[0]!] : c.hooks
  return {
    ...variant,
    plan: { ...variant.plan, creative: { ...c, seed, ...(hooks ? { hooks } : {}) } },
  }
}

/** Loudness per beat from the waveform; undefined when it is not available. */
const musicEnergy = async (
  deps: AutoEditDeps,
  assetId: string,
  beats: readonly Us[],
  signal: AbortSignal,
): Promise<number[] | undefined> => {
  if (!deps.waveform || beats.length < 8) return undefined
  try {
    const w = await deps.waveform(
      assetId,
      AbortSignal.any([signal, AbortSignal.timeout(METADATA_BUDGET_MS)]),
    )
    return beatEnergy(w.peaks, w.bucketUs, beats)
  } catch (err) {
    if (signal.aborted) throw err
    return undefined
  }
}

/** The paper pieces are made while everything else is; then they are waited for this long. */
const PAPER_BUDGET_MS = 4000

/**
 * What the pictures show, together. The host reads them right after the import, a few at a
 * time: an edit made before that has no idea and no mood for its song, so they are waited for
 * as long as they keep coming. Old pictures nobody is reading are not.
 */
const seeReel = async (
  store: EditorStoreApi,
  media: readonly Asset[],
  signal: AbortSignal,
  report: FlowContext['report'],
  wait: boolean,
): Promise<ReelRead | undefined> => {
  const now = () => media.map((a) => store.getState().assets[a.id] ?? a)
  const state = () => {
    const unread = now().filter((a) => !a.read && a.kind !== 'audio')
    const making = unread.filter((a) => a.thumbnails === 'pending')
    const coming =
      making.length > 0 ||
      now().some((a) => a.read?.seen) ||
      unread.some((a) => Date.now() - Date.parse(a.createdAt) < FRESH_MS)
    return { left: coming ? unread.length : 0, making: making.length }
  }
  if (wait && state().left)
    await new Promise<void>((resolve) => {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(READS_BUDGET_MS)])
      let last = state()
      let late = false
      const enough = setTimeout(() => {
        late = true
        if (last.left * 4 <= media.length) done()
      }, ENOUGH_MS)
      let stall: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(stall)
        clearTimeout(enough)
        unsubscribe()
        resolve()
      }
      const say = () => {
        clearTimeout(stall)
        stall = setTimeout(done, last.making ? MAKING_STALL_MS : READ_STALL_MS)
        report(
          0.1 + 0.4 * (1 - last.left / media.length),
          `Looking at your clips, ${media.length - last.left} of ${media.length}`,
        )
      }
      const unsubscribe = store.subscribe(() => {
        const next = state()
        if (next.left === last.left && next.making === last.making) return
        last = next
        if (next.left > (late ? media.length / 4 : 0)) say()
        else done()
      })
      say()
      stop.addEventListener('abort', done, { once: true })
    })
  return readReel(now())
}

/** Analyses the project and returns the variants (does not edit the project). */
export const planAutoEdit = async (
  ctx: FlowContext,
  o: AutoEditOptions,
  deps: AutoEditDeps = {},
): Promise<AutoEditResult> => {
  const p = projectOf(ctx.store)
  const clips = mainMediaClips(p)
  if (!clips.length) throw new OpError('no_clips', 'Add some clips to the timeline first')
  const assets = { ...ctx.store.getState().assets }
  const vibe = vibeById(o.vibe)
  const notes: string[] = []
  const target = o.target * SEC
  const videoAssets = distinct(clips.filter(isVideo))
  const speechAssets = videoAssets.filter((id) => assets[id]?.hasAudio !== false)
  const existingMusic = musicClips(p)[0]

  const media = distinctSources(clips)
    .map((c) => assets[c.assetId])
    .filter((a): a is Asset => !!a)
  const partial: Footage = {}
  const filmController = new AbortController()
  const sample = () => {
    const signal = AbortSignal.any([ctx.signal, filmController.signal, AbortSignal.timeout(1500)])
    return deps.sampleFilmstrips?.(media, signal, partial).catch(() => undefined)
  }
  const reelP = seeReel(ctx.store, media, ctx.signal, ctx.report, !o.patient)
  const photos = [...new Set(clips.flatMap((c) => (c.type === 'image' ? [c.assetId] : [])))]
  let papersHere = false
  const paperController = new AbortController()
  const papersP: Promise<void> = (
    deps.papers && photos.length >= 3 && !o.templateRef && !o.reference && !o.recipe
      ? deps.papers(photos, AbortSignal.any([ctx.signal, paperController.signal])).then(
          (made) => {
            for (const a of made) if (!assets[a.id]) assets[a.id] = a
          },
          () => undefined,
        )
      : Promise.resolve()
  ).then(() => void (papersHere = true))
  const words = [o.words, o.topic].filter(Boolean).join(' ')
  let film = media.length >= 3 && media.length <= 40 ? sample() : undefined
  // 1. Analysis (host jobs run in parallel; cached results are reused).
  const parts = [0, 0, 0]
  const sub = (k: number, label: string): FlowContext => ({
    ...ctx,
    report: (v) => {
      parts[k] = v
      ctx.report(((parts[0]! + parts[1]! + parts[2]!) / 3) * 0.55, label)
    },
  })
  // What this reel is now and what the last ones are.
  const lately = deps.ideas?.(
    AbortSignal.any([ctx.signal, AbortSignal.timeout(METADATA_BUDGET_MS)]),
  )
  const othersP = lately?.catch(() => []) ?? Promise.resolve([])
  const label = 'Analysing your clips'
  const trendSignal = AbortSignal.any([ctx.signal, AbortSignal.timeout(METADATA_BUDGET_MS)])
  const trendsP = deps.trends?.get(trendSignal).catch(() => undefined) ?? Promise.resolve(undefined)
  // Optional, in parallel with the analysis (CPU, cached per asset); never fails the edit.
  const cleanP =
    o.cleanVoice && speechAssets.length
      ? renderCleanVoice({ ...ctx, report: () => undefined }, p.id, speechAssets).then(
          (r) => Object.keys(r.results),
          (err: unknown) => {
            if (ctx.signal.aborted) throw err
            notes.push('clean voice unavailable')
            return [] as string[]
          },
        )
      : Promise.resolve([] as string[])
  cleanP.catch(() => undefined)
  const [speech, cuts, beats] = await Promise.all([
    speechAssets.length
      ? analyzeEach(sub(0, label), speechAssets, (c, ids) => transcribe(c, ids, o.language))
      : Promise.resolve({ results: {} as Record<string, Word[]>, missing: [] }),
    videoAssets.length
      ? analyzeEach(sub(1, label), videoAssets, (c, ids) =>
          analyze(
            c,
            ids,
            (assetId) => ({
              kind: 'scenes',
              assetId,
              projectId: p.id,
              payload: { assetId, quick: true },
            }),
            readScenes,
            (a) => a?.scenes,
            label,
          ),
        )
      : Promise.resolve(undefined),
    existingMusic
      ? analyzeEach(sub(2, label), [existingMusic.assetId], (c, ids) =>
          analyze(c, ids, beatsJob(p.id), readBeatTimes, cachedBeats, label),
        )
      : Promise.resolve(undefined),
  ])
  const transcripts = speech.results
  const hasSpeech = Object.values(transcripts).some(
    (w) => w.filter((x) => !x.filler).length >= SPEECH_WORDS,
  )
  // Only news for somebody who wants captions, or sees them on some of the clips.
  if (speech.missing.length && (hasSpeech || p.captions || WANTS_CAPTIONS.test(o.words ?? '')))
    notes.push(speechUnread(speech.missing.length, videoAssets.length))
  const seed = o.seed ?? hashSeed(p.id)
  // Consume poster hints arriving during analysis without waiting for extra jobs.
  const readMedia = () =>
    media.map((a) => {
      const updated = ctx.store.getState().assets[a.id]
      const scenes = cuts?.results[a.id]
      if (scenes || updated?.sceneHint || updated?.subject)
        assets[a.id] = { ...a, ...updated, ...(scenes ? { scenes } : {}) }
      return assets[a.id] ?? a
    })
  const choose = (shots?: HighlightMoment[]) =>
    withRecipe(
      withReference(chooseCut(o, readMedia(), seed, o.song?.bpm ?? vibe.bpm, shots), o.reference),
      o.recipe,
      shots?.length ?? readMedia().length,
    )
  let choices = choose()
  let preset = selectedPreset(choices)
  if (!o.reference && o.templateRef && choices.templateRef !== o.templateRef)
    notes.push('template unavailable')
  const tempo =
    o.reference && o.music?.beatSync !== false && !hasSpeech
      ? compatibleTempo(o.reference, o.target, vibe.bpm)
      : undefined
  let selectedSound: TrendingSound | undefined
  // 2. Music: the user's track, else one from the library matched to the vibe. Found while the
  // moments and the words are chosen; neither depends on it.
  let music: PlanInput['music']
  let musicInfo: AutoEditResult['music']
  let musicChoices: MusicTrack[] | undefined
  let loudness: number[] | undefined
  const mo = o.music ?? {}
  const build =
    mo.start !== 'start' &&
    buildsUp({ length: target, pictures: media.length, hasSpeech, style: vibe.id, words })
  const musicOpts = {
    ...(mo.volume !== undefined ? { volume: Math.min(1, Math.max(0, mo.volume)) } : {}),
    ...(mo.beatSync === false ? { beatSync: false } : {}),
  }
  const findMusic = async (): Promise<void> => {
    if (existingMusic) {
      const times = beats?.results[existingMusic.assetId]
      music = {
        clipId: existingMusic.id,
        ...(mo.start === 'start' ? { in: 0 } : {}),
        beats: times?.beats ?? [],
        ...(times?.downbeats.length ? { downbeats: times.downbeats } : {}),
        ...musicOpts,
      }
      musicInfo = { title: existingMusic.name ?? 'Your music', imported: false }
    } else if (o.song?.use === 'song') {
      const grid = await songBeats(deps, o.song, target + 5 * SEC, ctx.signal)
      music = { beats: grid?.beats ?? [], downbeats: grid?.downbeats ?? [], ...musicOpts }
      musicInfo = { title: songName(o.song), imported: false, addWhenPosting: true }
    } else if (o.autoMusic !== false && deps.music) {
      // Before the clock starts: the pictures say what kind of song it is.
      const reel = hasSpeech || mo.track ? undefined : await reelP
      const signal = mo.track
        ? ctx.signal
        : AbortSignal.any([
            ctx.signal,
            AbortSignal.timeout(
              o.patient
                ? PATIENT_MUSIC_BUDGET_MS
                : o.song
                  ? CHOSEN_MUSIC_BUDGET_MS
                  : MUSIC_BUDGET_MS,
            ),
          ])
      try {
        const mood = (reel && musicFor(reel, words)) ?? choices.context?.mood
        // Many short shots need a beat for each: half as many beats is half the cuts off them.
        const cuts = (60 * media.length) / o.target
        const quick = !hasSpeech && !videoAssets.length && !preset?.musicHint && cuts > 110
        const wanted = tempo ?? (quick ? Math.min(160, Math.round(cuts)) : undefined)
        const found = mo.track
          ? []
          : await suggestMusic(
              deps.music,
              {
                target,
                hasSpeech,
                build,
                vibe:
                  !hasSpeech && vibe.id === 'natural' && mood && !mo.mood && !o.song
                    ? { ...vibe, mood }
                    : vibe,
                // A template or a reel to copy says itself what it sounds like.
                wish:
                  reel && !o.templateRef && !o.reference
                    ? songWish(reel, words, vibe.id === 'natural' ? undefined : vibe.mood)
                    : undefined,
                mood: mo.mood,
                song: o.song,
                musicHint: wanted
                  ? { title: 'Any track at ~' + wanted + ' BPM', bpm: wanted }
                  : preset?.musicHint,
                trends: trendsP,
                topic: o.topic,
                onReference: (sound) => {
                  selectedSound = sound
                },
              },
              signal,
            )
        // The host takes 80 BPM for 160 as well: here the faster one has the beats.
        const tracks: MusicTrack[] = quick ? quickFirst(found) : found
        const first = await importFirst(
          deps,
          mo.track ? [mo.track] : tracks.slice(0, 3),
          signal,
          target,
          build,
        )
        if (first) {
          const { imported, asset, track } = first
          // importFirst tries suggestions in order. Anything before the winner
          // already failed or timed out, so don't offer it for an immediate swap.
          musicChoices = mo.track ? [track] : tracks.slice(first.index, first.index + 5)
          loudness = imported.loudness
          assets[asset.id] = asset
          let times = imported.beats?.length
            ? { beats: imported.beats, downbeats: imported.downbeats ?? [] }
            : undefined
          if (!times) {
            const b = await analyze(
              { ...ctx, signal },
              [asset.id],
              beatsJob(p.id),
              readBeatTimes,
              cachedBeats,
              'Finding the beat',
              [0.86, 0.95],
            ).catch((err: unknown) => {
              if (ctx.signal.aborted) throw err
              return undefined
            })
            times = b?.results[asset.id]
          }
          const start = mo.start === 'start' ? 0 : (imported.section?.start ?? track.startAt)
          music = {
            asset,
            ...(start !== undefined ? { in: start } : {}),
            beats: times?.beats ?? [],
            ...(times?.downbeats.length ? { downbeats: times.downbeats } : {}),
            ...musicOpts,
          }
          musicInfo = {
            title: track.title,
            id: track.id,
            imported: true,
            ...(track.exactMatch ? { exactMatch: true } : {}),
            ...(track.trendMatch ? { trendMatch: track.trendMatch } : {}),
          }
        } else notes.push('no matching music found')
      } catch (err) {
        if (ctx.signal.aborted) throw err
        notes.push('music library unavailable')
      }
      // Never silent for want of an answer: a song of an earlier reel is on the host already.
      const own = !music && !mo.track && songHere(Object.values(ctx.store.getState().assets))
      if (own) {
        for (const n of ['music library unavailable', 'no matching music found'])
          if (notes.includes(n)) notes.splice(notes.indexOf(n), 1)
        assets[own.id] = own
        const start = mo.start === 'start' ? 0 : own.music?.section?.start
        music = {
          asset: own,
          ...(start !== undefined ? { in: start } : {}),
          beats: own.beats ?? [],
          ...(own.music?.downbeats?.length ? { downbeats: own.music.downbeats } : {}),
          ...musicOpts,
        }
        musicInfo = { title: own.music!.title, id: own.music!.trackId, imported: true }
      }
    }
  }
  // Waveform and trend metadata don't depend on ranking or copywriting.
  // Let them finish under those jobs rather than after the slowest one.
  const energyP = findMusic().then(async () => {
    const musicAsset = existingMusic?.assetId ?? music?.asset?.id
    const energy =
      loudness?.length && music
        ? beatEnergy(
            // As the waveform has it: the low and the high peak of every bucket.
            loudness.flatMap((db) => [10 ** (db / 20), 10 ** (db / 20)]),
            100_000,
            music.beats,
          )
        : music && musicAsset
          ? await musicEnergy(deps, musicAsset, music.beats, ctx.signal)
          : undefined

    return energy
  })
  let songHereYet = !!existingMusic || (o.autoMusic === false && !o.song)
  const settled = () => {
    songHereYet = true
  }
  energyP.then(settled, settled)

  // 3. Moments (+ hook copy).
  // The text model never sees pixels. With no transcript or user brief
  // the visual ranker already has the exact measurements it would paraphrase.
  const languageRanking = o.llm && (!!o.topic?.trim() || Object.values(transcripts).some(isSaid))
  ctx.report(0.58, languageRanking ? 'Choosing the best moments (AI)' : 'Choosing the best moments')
  // The visual pass works from the photo sequence locally.
  const inOrder = (): Highlights => ({
    ranker: 'heuristic',
    variants: [
      {
        id: 'story',
        label: 'In order',
        duration: target,
        moments: distinctSources(clips).map((c, i) => ({
          assetId: c.assetId,
          start: 0,
          // (Videos: when their moments could not be chosen.)
          end: Math.max(
            2 * SEC,
            assets[c.assetId]?.kind === 'video'
              ? Math.min(assets[c.assetId]!.duration ?? 0, Math.ceil(target / clips.length))
              : 0,
          ),
          role: i === 0 ? 'hook' : 'value',
          reason: '',
        })),
      },
    ],
  })
  const rank = async (): Promise<Highlights> => {
    const [hl] = await runJobs(
      ctx.jobs,
      [
        {
          kind: 'highlights',
          projectId: p.id,
          payload: {
            sources: rankable(clips),
            target,
            vibe: rankBrief(vibe.label.toLowerCase(), hasSpeech ? undefined : preset),
            useLlm: languageRanking,
            ...(o.topic ? { topic: o.topic } : {}),
          },
        },
      ],
      {
        signal: ctx.signal,
        onProgress: (v) => ctx.report(0.58 + 0.2 * v, 'Choosing the best moments'),
      },
    )
    return readHighlights(hl!.result)
  }
  const highlights = videoAssets.length
    ? await rank().catch((err: unknown) => {
        if (ctx.signal.aborted) throw err
        notes.push('moments not chosen')
        return inOrder()
      })
    : inOrder()
  const visualOnly = !Object.values(transcripts).some(isSaid)
  // Wait for the ranker before requesting a strip from one or two cameras.
  // Most short inputs don't yield three windows, and fresh thumbnails can
  // become available while the host is finding the scenes.
  const recordings =
    visualOnly &&
    media.length <= 2 &&
    media.every((a) => a.kind === 'video') &&
    (highlights.variants[0]?.moments.length ?? 0) >= 3
  if (recordings) film = sample()

  // Keep the creator's own topic verbatim on a Natural edit. Otherwise let the
  // footage and captions carry it, without a late copywriter job replacing the cut.
  const natural = vibe.id === 'natural'
  // What the pictures show decides, unless a format was chosen or the shots are parts of one
  // recording, which has a story of its own.
  const reel = await reelP
  // One, two or three photos are seen several times each, and need a look at them for that.
  const few = !videoAssets.length && media.length < REEL_MIN
  const looked =
    (few || media.length >= 3) && media.every((a) => ctx.store.getState().assets[a.id]?.read?.seen)
  const seen =
    (reel || looked) && visualOnly && !o.templateRef && !o.reference && !o.trendHook && !o.recipe
  // Such an edit has a title made from the pictures (or none): the copywriter knows less.
  const pictured = seen && !o.topic?.trim() && !choices.preserveOrder
  const writeCopy = async (): Promise<Copy | undefined> => {
    if (natural || pictured || !o.llm || (highlights.ranker !== 'llm' && hasSpeech))
      return undefined
    // Nothing is said and nobody asked for words: invented ones only stand in the way.
    if (!hasSpeech && !o.topic?.trim() && !asksForWords(words)) return undefined
    if (!o.wordsLater) ctx.report(0.8, 'Writing the hook')
    try {
      const [c] = await runJobs(
        ctx.jobs,
        [
          {
            kind: 'copywriter',
            projectId: p.id,
            payload: {
              assetIds: hasSpeech ? speechAssets : distinct(clips),
              language: o.language,
              vibe: vibe.label.toLowerCase(),
              ...(o.topic ? { topic: o.topic } : {}),
            },
          },
        ],
        {
          signal: AbortSignal.any([
            ctx.signal,
            AbortSignal.timeout(o.wordsLater || o.patient ? LATE_HOOK_BUDGET_MS : HOOK_BUDGET_MS),
          ]),
        },
      )
      return readCopy(c!.result)
    } catch (err) {
      if (ctx.signal.aborted) throw err
      notes.push('hook text unavailable')
      return undefined
    }
  }
  const copyP = writeCopy()
  copyP.catch(() => undefined)
  const copy = o.wordsLater ? undefined : await copyP

  // All that is left: a song that has to come from the internet can take longer than the rest.
  if (!songHereYet) ctx.report(0.86, SONG_LABEL)
  const [trends, energy] = await Promise.all([trendsP, energyP])
  const trendingSound: TrendingSound | undefined = o.song
    ? { ...songProfile(o.song), name: o.song.title }
    : musicInfo?.trendMatch && !musicInfo.exactMatch
      ? {
          name: musicInfo.trendMatch.title,
          ...(musicInfo.trendMatch.artist ? { artist: musicInfo.trendMatch.artist } : {}),
        }
      : musicInfo || o.autoMusic === false
        ? undefined
        : (selectedSound ?? trends?.sounds[0])
  // 4. Plans.

  const current = p.captions
    ? { style: p.captions.style, ...(p.captions.styleRef ? { ref: p.captions.styleRef } : {}) }
    : undefined
  const style = pickStyle(o.packs, vibe, trends, current)
  // Ranking opens the reel with the best shot; it never leaves a photo or a clip out.
  const best = highlights.best ?? []
  const sources = clips.map((c) => {
    const s = sourceOf(c)
    // A clip the ranking left out is shown at its best part, not at its first frame.
    const part = best.find(
      (b) => b.assetId === s.assetId && b.start >= (s.start ?? 0) && b.end <= (s.end ?? Infinity),
    )
    return { ...s, ...(part ? { start: part.start } : {}), image: !isVideo(c) }
  })
  const complete = highlights.variants.map((v) => ({
    ...v,
    moments: withEverySource(v.moments, sources, target).map((m) => {
      const focus =
        m.focus ?? best.find((b) => b.assetId === m.assetId && b.start === m.start)?.focus
      return focus ? { ...m, focus } : m
    }) as HighlightMoment[],
  }))
  // The quickest styles are built from many short moments rather than a few long ones.
  const quick = complete.findIndex((v) => v.id === 'punchy')
  if (quick > 0 && !hasSpeech && FAST_STYLES.has(vibe.id) && !o.reference && !o.templateRef)
    complete.unshift(...complete.splice(quick, 1))
  const selected = complete[0]?.moments
  if (!hasSpeech && selected?.some((m) => m.sceneHint)) {
    choices = choose(selected)
    preset = selectedPreset(choices)
  }
  if (film && visualOnly) {
    // Do not stall the preview behind an unfinished filmstrip.
    const samples = await Promise.race([
      film,
      new Promise<Footage>((resolve) => setTimeout(() => resolve({ ...partial }), 180)),
    ])
    if (
      !choices.shots &&
      !choices.context &&
      !o.templateRef &&
      !o.reference &&
      media.some((a) => !a.sceneHint && ctx.store.getState().assets[a.id]?.sceneHint)
    ) {
      choices = choose()
      preset = selectedPreset(choices)
    }
    const views = recordings && samples && selected && distinctViews(selected, samples)
    if (views && !choices.shots) {
      choices = choose(selected)
      preset = selectedPreset(choices)
    }
    if (
      samples &&
      (views ||
        (!recordings && Object.keys(samples).length >= Math.max(2, Math.ceil(media.length * 0.65))))
    ) {
      choices.frames = samples
      const mode = montageOf(preset)
      if (
        !o.reference &&
        !o.templateRef &&
        !o.recipe &&
        preset &&
        (views ? !mode || mode === 'recap' : !choices.shots && !mode) &&
        !o.trendHook &&
        !o.topic?.match(/before|after|chronolog|tutorial|step|order|recipe|skit|dialogue|reaction/i)
      ) {
        const hint = [preset.name, ...preset.tags].join(' ')
        if (!/recipe|tutorial|then.and.now|before|after|step.by.step|skit|reaction/i.test(hint)) {
          // Match the assembler's reveal window. A rise outside the selected
          // part of the soundtrack cannot motivate a change in the picture.
          const start = music?.in ?? existingMusic?.in ?? music?.asset?.music?.section?.start ?? 0
          const rise =
            views &&
            energy?.some((e, i) => {
              const t = (music?.beats[i] ?? 0) - start
              return (
                t >= target * 0.28 &&
                t <= target * 0.8 &&
                (music?.beats[i - 2] ?? 0) > start &&
                e - (energy[i - 1]! + energy[i - 2]!) / 2 > 0.1
              )
            })
          choices.ideaId =
            energy?.length &&
            music?.beatSync !== false &&
            !/loop|match.cut/i.test(hint) &&
            (!views || rise)
              ? 'drop'
              : 'loop'
        }
      }
    }
  }
  if (seen && complete.length) {
    // The host may have looked through the videos since the start.
    for (const a of media) {
      const { read, film } = ctx.store.getState().assets[a.id] ?? a
      assets[a.id] = { ...assets[a.id]!, ...(read ? { read } : {}), ...(film ? { film } : {}) }
    }
    if (few && !choices.preserveOrder && !clips.some(isShaped))
      for (const v of complete)
        v.moments = inViews(v.moments, assets, target, seed) as HighlightMoment[]
    const parts = reelOfParts(complete[0]!.moments, assets)
    const [now] = ideasOf(p)
    const others = (await othersP).filter((r) => r.id !== p.id).map((r) => r.idea)
    const recent = [...(now ? [now] : []), ...others].flatMap((r) =>
      CONCEPT_IDS.filter((id) => id === r),
    )
    // What has been made by now, whether or not the rest is.
    const asked = wantsHandmade(words)
    const pick = (paper: { torn: number; cut: number }): CreativeChoices => {
      const c = !parts
        ? choices
        : withConcepts(choices, parts.reel, {
            target,
            style: vibe.id,
            seed,
            recent,
            paper,
            ...(words ? { words } : {}),
          })
      if (!o.had || namedIdea(words)) return c
      // (Views of one to three photos have a form for each idea.)
      const each = few ? target : target / Math.max(1, parts?.reel.pictures.length ?? 1)
      return freshIdea(c, o.had, others[0], (id) => formOf(id, each))
    }
    // Paper is worth waiting for only where it would be the best idea with all of it there.
    const cuts = photos.filter((id) => canCutOut(assets[id]?.subject)).length
    const automaticRecipe =
      trends?.recipes?.length &&
      !asked &&
      !namedIdea(words) &&
      !choices.preserveOrder &&
      complete[0]!.moments.length === media.length &&
      !clips.some(isShaped)
        ? trendForPhotos(
            trends.recipes,
            media.map((a) => assets[a.id]!),
            o,
            [...ideasOf(p), ...others],
          )
        : undefined
    const byHand =
      !automaticRecipe && (asked || pick({ torn: photos.length, cut: cuts }).ideaId === 'collage')
    if (byHand) {
      if (!papersHere) ctx.report(0.9, PAPER_LABEL)
      const budget = o.paperMs ?? (asked || o.patient ? PAPER_WAIT_MS : PAPER_BUDGET_MS)
      await Promise.race([papersP, sleep(budget, ctx.signal).catch(() => undefined)])
    }
    // What is not there now comes too late for this reel.
    paperController.abort()
    for (const a of Object.values(ctx.store.getState().assets)) if (a.paper) assets[a.id] = a
    const pieces = papersOf(assets)
    const mine = media.flatMap((a) => pieces.get(a.id) ?? [])
    choices = pick({
      torn: mine.filter((x) => x.torn).length,
      // Chosen for what the photos show: a cut-out that comes too late does not change that.
      cut: byHand ? cuts : mine.filter((x) => x.cut).length,
    })
    if (
      asked &&
      choices.ideaId !== 'collage' &&
      pick({ torn: photos.length, cut: cuts }).ideaId === 'collage'
    )
      notes.push(UNCUT)
    // (One or two photos do not say what a whole reel would be about.)
    if (automaticRecipe) choices = withRecipe(choices, automaticRecipe, media.length)
    if (pictured && choices.concepts && !few && !automaticRecipe && asksForWords(words)) {
      choices.titles = titleLook(style)
      // The words are English: nobody who writes in another language gets them.
      choices.english = /^(auto|en)$/.test(o.language)
    }
  }
  if (visualOnly && media.some((a) => !(ctx.store.getState().assets[a.id] ?? a).read?.seen))
    notes.push(UNREAD)
  // Stop optional work when the cut is ready, including speech.
  filmController.abort()
  paperController.abort()
  const planned = (copy: Copy | undefined): AutoEditVariant[] => {
    const hookText =
      o.trendHook?.trim().slice(0, 100) ||
      (natural
        ? o.topic?.trim()
        : (copy?.hooks[0] ??
          // (What a noise was taken for is no title.)
          fallbackHookText(
            highlights.variants[0]?.moments[0],
            hasSpeech ? transcripts : {},
            o.topic,
          )))
    return complete.map((v) =>
      shapeVariant(
        {
          id: v.id,
          label: v.label,
          duration: v.duration,
          plan: buildPlan({
            moments: v.moments,
            ...(o.look ? { look: true } : {}),
            style,
            vibe,
            transcripts,
            hasSpeech,
            language: o.language,
            ...(hookText ? { hookText } : {}),
            ...(music ? { music } : {}),
            seed,
            target,
            ...(copy ? { copy } : {}),
            ...(energy ? { energy } : {}),
            ...(highlights.seen ? { sightings: highlights.seen } : {}),
          }),
        },
        v.id === 'chrono' ? { ...choices, ideaId: 'story', preserveOrder: true } : choices,
        assets,
      ),
    )
  }
  const late =
    o.wordsLater && !natural
      ? copyP.then((c) => (c?.hooks.length ? { copy: c, variants: planned(c) } : undefined))
      : undefined
  late?.catch(() => undefined)
  if (speechAssets.length) ctx.report(0.96, 'Cleaning voices')
  const cleaned = (await cleanP).filter(
    (id) => (transcripts[id]?.filter((w) => !w.filler).length ?? 0) >= 8,
  )
  // Last, when nothing of this edit waits for the host's one AI slot any more.
  const cutOut = () => {
    if (hasSpeech || ctx.signal.aborted) return
    const now = ctx.store.getState().assets
    deps.cutOut?.(
      p.id,
      media.map((a) => now[a.id] ?? a),
    )
  }
  void copyP.then(cutOut, cutOut)
  ctx.report(0.97, 'Editing')
  return {
    ...(cleaned.length ? { cleanVoice: cleaned } : {}),
    style: vibe.id,
    seed,
    ranker: highlights.ranker,
    ...(!hasSpeech && (complete[0]?.moments.length ?? 0) > 1 ? { creativeChoices: choices } : {}),
    variants: planned(copy),
    ...(late ? { words: late } : {}),
    assets,
    ...(copy ? { copy } : {}),
    ...(musicInfo ? { music: musicInfo } : {}),
    ...(musicChoices?.length ? { musicChoices } : {}),
    ...(mo.start ? { musicStart: mo.start } : {}),
    ...(build ? { build } : {}),
    ...(trendingSound ? { trendingSound } : {}),
    notes,
  }
}

const WANTS_CAPTIONS = /caption|subtitle/i

/** Said when the host could not listen to some of the videos: those have no captions. */
const speechUnread = (n: number, of: number): string =>
  n < of
    ? `speech in ${n} of ${of} videos could not be read, so no captions there`
    : 'speech could not be read, so no captions'

/** The notes of a result the creator should hear about, in plain words. */
export const speechNote = (r: Pick<AutoEditResult, 'notes'>): string | undefined =>
  r.notes.find((n) => n.startsWith('speech '))

export const AUTO_EDIT_LABEL = 'Auto edit'

/**
 * The plan on the timeline, exactly as long as asked when the footage allows ("10 s" is
 * 10.0, not the last beat before it). Speech is only ever cut short, never padded out.
 */
export const assembleToLength = (
  d: Project,
  plan: AutoEditPlan,
  assets: Readonly<Record<string, Asset>>,
): AutoEditStats => {
  const stats = assembleAutoEdit(d, plan, assets)
  const target = plan.creative?.target
  if (target)
    keepToPicture(d, assets, () => {
      meetGoal(d, { seconds: target / SEC, atMost: !!plan.captions }, assets)
    })
  // Last, on the pictures as they now are. Nothing sounds over somebody talking.
  const style = plan.creative && !plan.captions ? editStyle(plan.creative.style) : undefined
  scoreReel(
    d,
    assets,
    style && {
      origin: origin('autoedit', stats.run),
      calm: style.id === 'natural' || style.transitions.feel === 'soft',
    },
  )
  return { ...stats, duration: reelLength(d) }
}

/** Applies one variant as a single undo step. */
export const applyAutoEdit = (
  store: EditorStoreApi,
  result: Pick<AutoEditResult, 'assets' | 'cleanVoice'>,
  variant: AutoEditVariant,
  /** What the edit it takes the place of had noted: that one was seen, too. */
  seen?: Project['ideas'],
): AutoEditStats =>
  store.getState().dispatch(AUTO_EDIT_LABEL, (d: Project) => {
    if (seen) d.ideas = structuredClone(seen)
    const assets = { ...result.assets, ...store.getState().assets }
    // The scenes job can finish before its asset event reaches this device.
    for (const a of Object.values(result.assets)) {
      const latest = assets[a.id]
      if (a.scenes && latest && !latest.scenes) assets[a.id] = { ...latest, scenes: a.scenes }
    }
    const stats = assembleToLength(d, variant.plan, assets)
    const clean = new Set(result.cleanVoice ?? [])
    if (clean.size)
      for (const t of d.tracks)
        for (const c of t.clips)
          if ((c.type === 'video' || c.type === 'audio') && clean.has(c.assetId))
            c.audio = { ...c.audio, cleanVoice: true }
    return stats
  })

/** How the reel was changed while an Auto edit was being planned for it. */
type Meanwhile = 'same' | 'over' | 'other clips' | 'reworked'

/**
 * What the change means for the plan. Texts, stickers and other layers over the pictures are
 * kept by any Auto edit ('over'). Clips added or taken out and another song need a plan of
 * the reel as it now is ('other clips'). Anything done to the clips or the song (order, length,
 * colours…) or taking the song off, a new edit would undo ('reworked').
 */
export const changedMeanwhile = (was: Project, now: Project): Meanwhile => {
  if (was.tracks === now.tracks) return 'same'
  const lanes = (p: Project, kind: Track['kind']) => p.tracks.filter((t) => t.kind === kind)
  const same = (kind: Track['kind']): boolean => {
    const [a, b] = [lanes(was, kind), lanes(now, kind)]
    return a.length === b.length && a.every((t, i) => t === b[i])
  }
  if (same('main') && same('audio')) return 'over'
  const [songs, played] = [musicClips(was), musicClips(now)]
  if (songs.length && !played.length) return 'reworked'
  // Its end follows the picture by itself: that alone does not count either.
  const sound = (c: AudioClip) =>
    JSON.stringify({ ...c, duration: 0, audio: { ...c.audio, fadeOut: 0 } })
  if (
    songs.some((s) =>
      played.some((c) => c.id === s.id && c.assetId === s.assetId && sound(c) !== sound(s)),
    )
  )
    return 'reworked'
  // Taking a clip out moves the ones after it: that alone does not count.
  const cuts = (p: Project) =>
    mainMediaClips(p).map((c) => [c.id, JSON.stringify({ ...c, start: 0 })] as const)
  const [before, after] = [cuts(was), cuts(now)]
  const [had, has] = [new Map(before), new Map(after)]
  const stayed = after.filter(([id]) => had.has(id))
  const untouched =
    stayed.every(([id, cut]) => had.get(id) === cut) &&
    before.filter(([id]) => has.has(id)).every(([id], i) => id === stayed[i]![0])
  // A second copy of a clip would be cut down to one again.
  const used = new Set(mainMediaClips(was).map((c) => c.assetId))
  const copied = mainMediaClips(now).some((c) => !had.has(c.id) && used.has(c.assetId))
  return untouched && !copied && after.length ? 'other clips' : 'reworked'
}

/** Every shot as Auto edit left it. */
export const isEdited = (p: Project | null): boolean => {
  const clips = p ? mainMediaClips(p) : []
  return clips.length > 0 && clips.every((c) => c.origin?.by === 'autoedit')
}

/** How often a reel that keeps changing is planned anew. */
const MAX_PLANS = 3

/**
 * Plans then applies the first variant. A reel edited in the meantime is edited as it now is,
 * unless that would undo what the creator did (`changedMeanwhile`).
 */
export const autoEdit = async (
  ctx: FlowContext,
  o: AutoEditOptions,
  deps: AutoEditDeps = {},
): Promise<{ result: AutoEditResult; stats: AutoEditStats }> => {
  const { id: projectId } = projectOf(ctx.store)
  for (let plans = 1; ; plans++) {
    const planned = projectOf(ctx.store)
    const result = await planAutoEdit(ctx, o, deps)
    const first = result.variants[0]
    // Made of requests that were broken off: nothing to keep.
    if (await untilStays(ctx.signal)) continue
    if (!first) throw new OpError('no_moments', 'No usable moments were found')
    const stats = ensureSameProject(ctx, projectId, () => {
      const now = projectOf(ctx.store)
      const change = changedMeanwhile(planned, now)
      // The same edit, from the page this reel was left on: not the creator's work.
      const ours = change === 'reworked' && !isEdited(planned) && isEdited(now)
      if ((change === 'other clips' || ours) && plans < MAX_PLANS) return undefined
      if (change === 'other clips' || change === 'reworked')
        throw new OpError(
          'timeline_changed',
          'The timeline changed while Auto Edit was running. Run it again to use the latest edit.',
        )
      return applyAutoEdit(ctx.store, result, first)
    })
    if (stats) return { result, stats }
  }
}
