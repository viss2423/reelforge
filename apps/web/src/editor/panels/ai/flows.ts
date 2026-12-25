/**
 * AI editing flows. Each flow (1) works out which assets to analyse, (2) runs the host jobs
 * (or reuses analysis cached on the asset), then (3) applies the result to the project as
 * ONE `dispatch` — a single undo step, recorded against whatever the project is at that
 * moment (analysis is per asset, so edits made while the host worked are respected).
 */
import {
  applyReframe,
  assembleAutoEdit,
  buildCaptions,
  newId,
  OpError,
  removeSourceRanges,
  sourceToTimeline,
  splitClip,
  syncToBeats,
  type Asset,
  type AudioClip,
  type CaptionStyle,
  type MediaClip,
  type Project,
  type Range,
  type Us,
  type Word,
} from '@reelforge/core'
import type { EditorStoreApi } from '../../../state/editorStore.ts'
import { allClips, hasAudio, isAudioClip, isVideo, locate, mainMediaClips } from '../model/draft.ts'
import { clipRanges, fillerRanges, mergeRanges, overlapLength } from '../model/ranges.ts'
import { runJobs, type JobDeps, type JobInput } from './jobs.ts'
import {
  readBeats,
  readHighlights,
  readReframe,
  readScenes,
  readSilence,
  readTranscript,
  type HighlightMoment,
} from './results.ts'

export interface FlowContext {
  store: EditorStoreApi
  jobs: JobDeps
  signal: AbortSignal
  /** Overall progress 0..1 with a short status line. */
  report: (progress: number, label: string) => void
}

/** Per-asset source ranges to cut. */
export type CutRanges = Record<string, Range[]>

export interface CutPlan {
  ranges: CutRanges
  /** Clip kinds the cut applies to: silence → main track; fillers → main + voiceover. */
  scope: 'main' | 'speech'
}

export interface CutStats {
  /** Number of separate cuts across clips. */
  count: number
  /** Timeline time removed (µs). */
  removed: Us
}

/* ------------------------------------------------------------------ sources */

export const projectOf = (store: EditorStoreApi): Project => {
  const p = store.getState().project
  if (!p) throw new OpError('no_project', 'No project open')
  return p
}

const audible = (store: EditorStoreApi, assetId: string): boolean =>
  store.getState().assets[assetId]?.hasAudio !== false

/** Main-track video clips whose media carries audio. */
const mainSpeechClips = (p: Project, store: EditorStoreApi): MediaClip[] =>
  mainMediaClips(p).filter((c) => isVideo(c) && audible(store, c.assetId))

/** Clips whose speech becomes captions: main + overlay video, and voiceovers. */
export const speechClips = (p: Project, store: EditorStoreApi): Array<MediaClip | AudioClip> => {
  const out: Array<MediaClip | AudioClip> = []
  for (const t of p.tracks) {
    if (t.muted) continue
    for (const c of t.clips) {
      if (isVideo(c) && (t.kind === 'main' || t.kind === 'overlay') && audible(store, c.assetId))
        out.push(c)
      else if (isAudioClip(c) && c.role === 'voiceover') out.push(c)
    }
  }
  return out
}

export const distinct = (clips: readonly { assetId: string }[]): string[] => [
  ...new Set(clips.map((c) => c.assetId)),
]

/** Clips a cut plan touches in `p`. */
const cutTargets = (p: Project, store: EditorStoreApi, scope: CutPlan['scope']) =>
  scope === 'main'
    ? mainSpeechClips(p, store)
    : speechClips(p, store).filter((c) => {
        const loc = locate(p, c.id)
        return loc?.track.kind === 'main' || isAudioClip(c)
      })

/** Source window [in, in + span) a clip plays. Speed curves keep the span (mean 1). */
const sourceWindow = (c: MediaClip | AudioClip): [Us, Us] => [
  c.in,
  c.in + Math.round(c.duration * c.speed),
]

/* ------------------------------------------------------------------ analysis */

interface Analysis<T> {
  results: Record<string, T>
}

/**
 * Runs one job kind for each asset, skipping assets whose cached analysis `cached` returns.
 * Progress maps onto [from, to] of the flow's bar.
 */
export const analyze = async <T>(
  ctx: FlowContext,
  assetIds: readonly string[],
  job: (assetId: string) => JobInput,
  read: (result: unknown) => T,
  cached: (asset: Asset | undefined) => T | undefined,
  label: string,
  [from, to]: [number, number] = [0, 1],
): Promise<Analysis<T>> => {
  const results: Record<string, T> = {}
  const pending: string[] = []
  const assets = ctx.store.getState().assets
  for (const id of assetIds) {
    const hit = cached(assets[id])
    if (hit !== undefined) results[id] = hit
    else pending.push(id)
  }
  ctx.report(from, label)
  const jobs = await runJobs(ctx.jobs, pending.map(job), {
    signal: ctx.signal,
    onProgress: (p) => ctx.report(from + (to - from) * p, label),
  })
  jobs.forEach((j, i) => {
    results[pending[i]!] = read(j.result)
  })
  return { results }
}

/**
 * `analyze` for work an edit can do without: each asset is read on its own, and one the
 * host could not read is listed in `missing` instead of stopping the rest.
 */
export const analyzeEach = async <T>(
  ctx: FlowContext,
  assetIds: readonly string[],
  run: (ctx: FlowContext, assetIds: string[]) => Promise<Analysis<T>>,
): Promise<Analysis<T> & { missing: string[] }> => {
  const results: Record<string, T> = {}
  const missing: string[] = []
  const done = assetIds.map(() => 0)
  await Promise.all(
    assetIds.map(async (id, i) => {
      const report: FlowContext['report'] = (v, label) => {
        done[i] = v
        ctx.report(done.reduce((sum, x) => sum + x, 0) / done.length, label)
      }
      try {
        Object.assign(results, (await run({ ...ctx, report }, [id])).results)
      } catch (err) {
        if (ctx.signal.aborted) throw err
        missing.push(id)
      }
    }),
  )
  return { results, missing }
}

const transcribeJob =
  (projectId: string, language: string) =>
  (assetId: string): JobInput => ({
    kind: 'transcribe',
    assetId,
    projectId,
    payload: language === 'auto' ? { assetId } : { assetId, language },
  })

const cachedTranscript = (language: string) => (a: Asset | undefined) =>
  language === 'auto' && a?.transcript ? a.transcript : undefined

export const transcribe = (
  ctx: FlowContext,
  assetIds: string[],
  language: string,
  span?: [number, number],
) =>
  analyze<Word[]>(
    ctx,
    assetIds,
    transcribeJob(projectOf(ctx.store).id, language),
    (r) => readTranscript(r).words,
    cachedTranscript(language),
    'Transcribing speech',
    span,
  )

export interface SilenceOptions {
  /** Fixed threshold (dBFS); default adaptive on the host. */
  thresholdDb?: number
  /** Shortest pause to cut (µs). */
  minSilence?: Us
  /** Breath kept around speech (µs). */
  padding?: Us
}

const silenceJob =
  (projectId: string, o: SilenceOptions) =>
  (assetId: string): JobInput => ({
    kind: 'silence',
    assetId,
    projectId,
    payload: { assetId, ...o },
  })

/* ------------------------------------------------------------------ cuts */

/** Stats a cut plan would have on project `p` (for the "saves 8.4 s" preview). */
export const cutStats = (p: Project, store: EditorStoreApi, plan: CutPlan): CutStats => {
  let count = 0
  let removed = 0
  for (const c of cutTargets(p, store, plan.scope)) {
    const ranges = plan.ranges[c.assetId]
    if (!ranges?.length) continue
    const [lo, hi] = sourceWindow(c)
    const inside = clipRanges(ranges, lo, hi)
    count += inside.length
    removed += overlapLength(inside, lo, hi) / c.speed
  }
  return { count, removed: Math.round(removed) }
}

/** Applies per-asset cuts to every targeted clip of the draft (call inside a recipe). */
export const applyCuts = (d: Project, store: EditorStoreApi, plan: CutPlan): void => {
  // Resolve targets first: cutting splits clips into new ids.
  const targets = cutTargets(d, store, plan.scope).map((c) => c.id)
  for (const id of targets) {
    const c = locate(d, id)?.clip
    if (!hasAudio(c)) continue
    const ranges = plan.ranges[c.assetId]
    if (!ranges?.length) continue
    const [lo, hi] = sourceWindow(c)
    const inside = clipRanges(ranges, lo, hi)
    if (inside.length) removeSourceRanges(d, id, inside)
  }
}

/** Detects silences on the main track's audio. */
export const planSilence = async (ctx: FlowContext, o: SilenceOptions = {}): Promise<CutPlan> => {
  const p = projectOf(ctx.store)
  const assets = distinct(mainSpeechClips(p, ctx.store))
  if (!assets.length)
    throw new OpError('no_audio', 'Add a video with sound to the main track first')
  const { results } = await analyze(
    ctx,
    assets,
    silenceJob(p.id, o),
    readSilence,
    () => undefined,
    'Finding silences',
  )
  const ranges: CutRanges = {}
  for (const [id, r] of Object.entries(results)) ranges[id] = mergeRanges(r)
  return { ranges, scope: 'main' }
}

/** Finds filler words ("um", "uh"…) in the main track and voiceovers. */
export const planFillers = async (ctx: FlowContext, language = 'auto'): Promise<CutPlan> => {
  const p = projectOf(ctx.store)
  const assets = distinct(cutTargets(p, ctx.store, 'speech'))
  if (!assets.length) throw new OpError('no_audio', 'There is no speech to clean up')
  const { results } = await transcribe(ctx, assets, language)
  const ranges: CutRanges = {}
  for (const [id, words] of Object.entries(results)) ranges[id] = fillerRanges(words)
  return { ranges, scope: 'speech' }
}

/** Applies a cut plan as one undo step; returns what it removed. */
export const applyCutPlan = (store: EditorStoreApi, plan: CutPlan, label: string): CutStats => {
  const stats = cutStats(projectOf(store), store, plan)
  if (stats.count === 0) return stats
  store.getState().dispatch(label, (d) => applyCuts(d, store, plan))
  return stats
}

/* ------------------------------------------------------------------ captions */

export interface CaptionOptions {
  style: CaptionStyle
  styleRef?: string
  language: string
}

/** Transcribes every speech source and builds captions with `style`. Returns the word count. */
export const autoCaptions = async (ctx: FlowContext, o: CaptionOptions): Promise<number> => {
  const p = projectOf(ctx.store)
  const assets = distinct(speechClips(p, ctx.store))
  if (!assets.length) throw new OpError('no_audio', 'Add a clip with speech first')
  const { results } = await transcribe(ctx, assets, o.language, [0, 0.95])
  const total = Object.values(results).reduce((n, w) => n + w.length, 0)
  if (total === 0) throw new OpError('no_speech', 'No speech was found in this video')
  ctx.report(0.97, 'Building captions')
  return ensureSameProject(ctx, p.id, () =>
    ctx.store.getState().dispatch('Auto captions', (d) => {
      buildCaptions(d, results, o.style, captionOpts(o))
      return d.captions?.words.length ?? 0
    }),
  )
}

const captionOpts = (o: CaptionOptions) => ({
  language: o.language,
  ...(o.styleRef ? { styleRef: o.styleRef } : {}),
})

export const ensureSameProject = <R>(ctx: FlowContext, projectId: string, fn: () => R): R => {
  if (ctx.signal.aborted) throw ctx.signal.reason as Error
  if (ctx.store.getState().project?.id !== projectId)
    throw new OpError('project_changed', 'The project was closed before the result arrived')
  return fn()
}

/* ------------------------------------------------------------------ beats */

/** Maps beats (music source time) onto the timeline through the music clip. */
export const timelineBeats = (clip: AudioClip, beats: readonly Us[]): Us[] => {
  const out: Us[] = []
  for (const b of beats) {
    const t = sourceToTimeline(clip, b)
    if (t !== undefined) out.push(Math.round(t))
  }
  return [...new Set(out)].sort((a, b) => a - b)
}

/** Where beat sync cuts: every beat, every 2nd beat, every bar or every 2nd bar. */
export type BeatCut = 'beat' | 'beat2' | 'bar' | 'bar2'

/** Core sync options for a {@link BeatCut}. */
export const beatCutOptions = (cut: BeatCut): { unit: 'beat' | 'bar'; every: 1 | 2 } => ({
  unit: cut.startsWith('bar') ? 'bar' : 'beat',
  every: cut.endsWith('2') ? 2 : 1,
})

/** Beat analysis of one music asset (source time). */
export interface BeatTimes {
  beats: Us[]
  downbeats: Us[]
}

/** Replaces beat markers and re-times main-track cuts to the beats (call inside a recipe). */
export const applyBeats = (
  d: Project,
  musicClipId: string,
  times: BeatTimes,
  cut: BeatCut,
): number => {
  const clip = locate(d, musicClipId)?.clip
  if (!isAudioClip(clip)) throw new OpError('no_music', 'The music clip was removed')
  const beats = timelineBeats(clip, times.beats)
  if (!beats.length) throw new OpError('no_beats', 'No beats fall inside the music clip')
  const downbeats = timelineBeats(clip, times.downbeats)
  d.markers = [
    ...d.markers.filter((m) => m.kind !== 'beat'),
    ...beats.map((t) => ({ id: newId('m'), t, kind: 'beat' as const })),
  ]
  syncToBeats(d, beats, { ...beatCutOptions(cut), downbeats })
  return beats.length
}

export const beatsJob =
  (projectId: string) =>
  (assetId: string): JobInput => ({
    kind: 'beats',
    assetId,
    projectId,
    payload: { assetId },
  })

export const cachedBeats = (a: Asset | undefined): BeatTimes | undefined =>
  a?.beats?.length ? { beats: a.beats, downbeats: a.downbeats ?? [] } : undefined

export const readBeatTimes = (r: unknown): BeatTimes => {
  const { beats, downbeats } = readBeats(r)
  return { beats, downbeats }
}

/** Music clips (audio clips with the music role), longest first. */
export const musicClips = (p: Project): AudioClip[] =>
  allClips(p, isAudioClip)
    .map((x) => x.clip)
    .filter((c) => c.role === 'music')
    .sort((a, b) => b.duration - a.duration)

/** Detects the beats of a music clip and cuts the main track on them. Returns beats used. */
export const beatSync = async (
  ctx: FlowContext,
  o: { musicClipId: string; cut: BeatCut },
): Promise<number> => {
  const p = projectOf(ctx.store)
  const clip = locate(p, o.musicClipId)?.clip
  if (!isAudioClip(clip)) throw new OpError('no_music', 'Choose a music clip first')
  const { results } = await analyze(
    ctx,
    [clip.assetId],
    beatsJob(p.id),
    readBeatTimes,
    cachedBeats,
    'Detecting beats',
    [0, 0.95],
  )
  const beats = results[clip.assetId] ?? { beats: [], downbeats: [] }
  return ensureSameProject(ctx, p.id, () =>
    ctx.store.getState().dispatch('Beat sync', (d) => applyBeats(d, o.musicClipId, beats, o.cut)),
  )
}

/* ------------------------------------------------------------------ clean voice */

/** `denoise` job (DeepFilterNet3 Clean voice rendering) for one asset. */
export const cleanVoiceJob =
  (projectId: string) =>
  (assetId: string): JobInput => ({ kind: 'denoise', assetId, projectId, payload: { assetId } })

const cachedCleanVoice = (a: Asset | undefined): true | undefined =>
  a?.cleanVoice?.status === 'ready' ? true : undefined

/** Renders Clean voice for these assets on the host (cached renderings are reused). */
export const renderCleanVoice = (
  ctx: FlowContext,
  projectId: string,
  assetIds: readonly string[],
  range?: [number, number],
): Promise<Analysis<true>> =>
  analyze(
    ctx,
    assetIds,
    cleanVoiceJob(projectId),
    () => true,
    cachedCleanVoice,
    'Cleaning voices',
    range,
  )

/**
 * Clean voice (AI speech enhancement): renders each speech clip's asset once on the host,
 * then turns `audio.cleanVoice` on for those clips as ONE undo step. Non-destructive: the
 * export plays the rendering instead of the original track; turning it off restores it.
 * Returns the number of clips changed.
 */
export const cleanVoice = async (
  ctx: FlowContext,
  clipIds?: readonly string[],
): Promise<number> => {
  const p = projectOf(ctx.store)
  const clips = speechClips(p, ctx.store).filter((c) => !clipIds || clipIds.includes(c.id))
  if (!clips.length) throw new OpError('no_speech', 'Add a clip with sound first')
  await renderCleanVoice(ctx, p.id, distinct(clips), [0, 0.98])
  return ensureSameProject(ctx, p.id, () => {
    const ids = clips.map((c) => c.id).filter((id) => locate(projectOf(ctx.store), id))
    ctx.store.getState().dispatch('Clean voice', (d) => {
      for (const id of ids) {
        const c = locate(d, id)?.clip
        if (c && hasAudio(c)) c.audio = { ...c.audio, cleanVoice: true }
      }
    })
    return ids.length
  })
}

/* ------------------------------------------------------------------ scenes */

/** Splits main-track video clips at detected scene changes. Returns the number of splits. */
export const splitScenes = async (ctx: FlowContext): Promise<number> => {
  const p = projectOf(ctx.store)
  const clips = mainMediaClips(p).filter(isVideo)
  if (!clips.length) throw new OpError('no_video', 'Add a video to the main track first')
  const { results } = await analyze(
    ctx,
    distinct(clips),
    (assetId) => ({ kind: 'scenes', assetId, projectId: p.id, payload: { assetId } }),
    readScenes,
    (a) => a?.scenes,
    'Detecting scene changes',
    [0, 0.95],
  )
  return ensureSameProject(ctx, p.id, () =>
    ctx.store.getState().dispatch('Split at scenes', (d) => {
      let splits = 0
      for (const original of mainMediaClips(d).filter(isVideo)) {
        const cuts = results[original.assetId] ?? []
        const times = cuts
          .map((s) => sourceToTimeline(original, s))
          .filter((t): t is Us => t !== undefined)
          .sort((a, b) => a - b)
        let current = original.id
        for (const t of times) {
          try {
            current = splitClip(d, current, Math.round(t))[1].id
            splits++
          } catch (err) {
            // Cuts within a frame of a clip edge are not worth a split.
            if (!(err instanceof OpError)) throw err
          }
        }
      }
      return splits
    }),
  )
}

/* ------------------------------------------------------------------ reframe */

/** True for media wider than tall (after rotation metadata). */
export const isLandscape = (a: Asset | undefined): boolean => {
  if (!a?.width || !a.height) return false
  const quarter = Math.abs(Math.round((a.rotation ?? 0) / 90)) % 2 === 1
  return quarter ? a.height > a.width : a.width > a.height
}

/** Video clips (main or overlay) showing landscape media. */
export const landscapeClips = (p: Project, assets: Readonly<Record<string, Asset>>): MediaClip[] =>
  allClips(p, isVideo)
    .filter(({ track, clip }) => track.kind !== 'audio' && isLandscape(assets[clip.assetId]))
    .map((x) => x.clip)

/** Follows the subject of landscape clips so they fill the 9:16 frame. Returns clips reframed. */
export const autoReframe = async (
  ctx: FlowContext,
  clipIds?: readonly string[],
  /** Camera tracking strength: 0 calm ... 1 tight (host default 0.5). */
  strength?: number,
): Promise<number> => {
  const p = projectOf(ctx.store)
  const clips = landscapeClips(p, ctx.store.getState().assets).filter(
    (c) => !clipIds || clipIds.includes(c.id),
  )
  if (!clips.length) throw new OpError('no_landscape', 'There are no landscape clips to reframe')
  const { results } = await analyze(
    ctx,
    distinct(clips),
    (assetId) => ({
      kind: 'reframe',
      assetId,
      projectId: p.id,
      payload: { assetId, ...(strength !== undefined ? { strength } : {}) },
    }),
    readReframe,
    () => undefined,
    'Tracking the subject',
    [0, 0.95],
  )
  return ensureSameProject(ctx, p.id, () =>
    ctx.store.getState().dispatch('Auto reframe', (d) => {
      let n = 0
      for (const c of clips) {
        const path = results[c.assetId]
        const live = locate(d, c.id)?.clip
        if (!path?.length || !isVideo(live)) continue
        applyReframe(d, c.id, path)
        n++
      }
      return n
    }),
  )
}

/* ------------------------------------------------------------------ magic edit */

export interface MagicOptions extends CaptionOptions {
  /** Beat-sync density used when a music clip is present (default every 2nd beat). */
  cut?: BeatCut
  /**
   * With the language model on the host: first cut long footage down to its best moments
   * (applies when the main track is longer than 1.5 × the target).
   */
  highlights?: { targetSeconds: number }
  /** Also render Clean voice (DeepFilterNet3) for the speech clips and turn it on. */
  cleanVoice?: boolean
}

export interface MagicSummary {
  silences: number
  fillers: number
  removed: Us
  captionWords: number
  beatSynced: boolean
  /** Moments kept when Quick clean also cut to the highlights. */
  moments?: number
  /** Clips switched to Clean voice. */
  cleanVoice?: number
}

/**
 * One tap: cut silences and filler words, cut on the beat when there is music, then caption
 * the result. All analysis runs in parallel on the host; the edit is ONE undo step, applied
 * in the order that keeps everything consistent: cuts → beat sync → captions (captions are
 * mapped through the final cuts).
 */
export const magicEdit = async (ctx: FlowContext, o: MagicOptions): Promise<MagicSummary> => {
  const p = projectOf(ctx.store)
  const silenceAssets = distinct(mainSpeechClips(p, ctx.store))
  const speechAssets = distinct(speechClips(p, ctx.store))
  const music = musicClips(p)[0]
  if (!silenceAssets.length && !speechAssets.length && !music)
    throw new OpError('empty', 'Add some clips first')
  const label = music ? 'Analysing speech and music' : 'Analysing speech'
  // Analyses in parallel; each owns an equal share of the progress bar.
  const voiceAssets = o.cleanVoice ? speechAssets : []
  const parts = [0, 0, 0, 0]
  const n = voiceAssets.length ? 4 : 3
  const sub = (i: number): FlowContext => ({
    ...ctx,
    report: (v) => {
      parts[i] = v
      ctx.report((parts.reduce((a, b) => a + b, 0) * 0.95) / n, label)
    },
  })
  const cleaned = voiceAssets.length
    ? renderCleanVoice(sub(3), p.id, voiceAssets).then(
        (r) => new Set(Object.keys(r.results)),
        (err: unknown) => {
          // Optional step: Quick clean still finishes without it (unless cancelled).
          if (ctx.signal.aborted) throw err
          return new Set<string>()
        },
      )
    : Promise.resolve(new Set<string>())
  const [silence, speech, beats, voice] = await Promise.all([
    analyze(sub(0), silenceAssets, silenceJob(p.id, {}), readSilence, () => undefined, label),
    transcribe(sub(1), speechAssets, o.language),
    music
      ? analyze(sub(2), [music.assetId], beatsJob(p.id), readBeatTimes, cachedBeats, label)
      : Promise.resolve(undefined),
    cleaned,
  ])
  let moments: HighlightMoment[] | undefined
  const mainLength = mainMediaClips(p).reduce((n, c) => n + c.duration, 0)
  if (o.highlights && mainLength > o.highlights.targetSeconds * 1_500_000) {
    ctx.report(0.9, 'Choosing the best moments')
    const [job] = await runJobs(
      ctx.jobs,
      [
        {
          kind: 'highlights',
          projectId: p.id,
          payload: {
            sources: mainMediaClips(p).map((c) =>
              c.type === 'image'
                ? { assetId: c.assetId }
                : { assetId: c.assetId, start: c.in, end: c.in + Math.round(c.duration * c.speed) },
            ),
            target: o.highlights.targetSeconds * 1_000_000,
          },
        },
      ],
      { signal: ctx.signal },
    )
    moments = readHighlights(job!.result).variants[0]?.moments
  }
  ctx.report(0.97, 'Editing')
  const silenceRanges: CutRanges = {}
  for (const [id, r] of Object.entries(silence.results)) silenceRanges[id] = mergeRanges(r)
  const fillerPlan: CutPlan = { ranges: {}, scope: 'speech' }
  for (const [id, words] of Object.entries(speech.results))
    fillerPlan.ranges[id] = fillerRanges(words)
  const silencePlan: CutPlan = { ranges: silenceRanges, scope: 'main' }

  return ensureSameProject(ctx, p.id, () => {
    let now = projectOf(ctx.store)
    if (moments?.length) {
      // Stats are measured on the highlight cut the edit will start from.
      const scratch = structuredClone(now)
      assembleAutoEdit(scratch, { moments }, ctx.store.getState().assets)
      now = scratch
    }
    const s1 = cutStats(now, ctx.store, silencePlan)
    // Fillers inside an already-cut silence would be double counted: count on the union.
    const union: CutPlan = { ranges: {}, scope: 'speech' }
    for (const id of new Set([...Object.keys(silenceRanges), ...Object.keys(fillerPlan.ranges)]))
      union.ranges[id] = mergeRanges([
        ...(silenceRanges[id] ?? []),
        ...(fillerPlan.ranges[id] ?? []),
      ])
    const sAll = cutStats(now, ctx.store, union)
    let beatSynced = false
    let voiced = 0
    const captionWords = ctx.store.getState().dispatch('Quick clean', (d) => {
      if (moments?.length) assembleAutoEdit(d, { moments }, ctx.store.getState().assets)
      applyCuts(d, ctx.store, silencePlan)
      applyCuts(d, ctx.store, fillerPlan)
      if (music && beats) {
        const b = beats.results[music.assetId]
        if (b?.beats.length && isAudioClip(locate(d, music.id)?.clip)) {
          applyBeats(d, music.id, b, o.cut ?? 'beat2')
          beatSynced = true
        }
      }
      // Clean voice only for clips that actually carry speech.
      if (voice.size)
        for (const c of speechClips(d, ctx.store)) {
          const words = speech.results[c.assetId]?.filter((w) => !w.filler).length ?? 0
          if (voice.has(c.assetId) && words >= 3 && !c.audio.cleanVoice) {
            c.audio = { ...c.audio, cleanVoice: true }
            voiced++
          }
        }
      const words = Object.values(speech.results).reduce((n, w) => n + w.length, 0)
      if (words > 0) buildCaptions(d, speech.results, o.style, captionOpts(o))
      return d.captions?.words.length ?? 0
    })
    return {
      silences: s1.count,
      fillers: Math.max(0, sAll.count - s1.count),
      removed: sAll.removed,
      captionWords,
      beatSynced,
      ...(moments?.length ? { moments: moments.length } : {}),
      ...(voiced ? { cleanVoice: voiced } : {}),
    }
  })
}
