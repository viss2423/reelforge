/**
 * The pro AI tools: Auto zoom, caption translation, shorts from a long video and the
 * "Ask to edit" bar. Each runs as an AI task; host analysis happens first and the edit lands
 * as ONE dispatch (one undo step).
 */
import {
  addCaptionTrack,
  applyAutoZoom,
  applyCaptionEmphasis,
  assembleAutoEdit,
  buildCaptions,
  captionPhrases,
  clone,
  insertMediaClip,
  keepCaptions,
  LANGUAGES,
  OpError,
  asksLimit,
  cutOnBeat,
  fitShotsTo,
  reelLength,
  textClips,
  punchKeyframes,
  setClipSpeed,
  showCaptionTrack,
  spokenLanguage,
  translatedWords,
  zoomFactor,
  zoomMoments,
  type Asset,
  type EditAction,
  type MediaClip,
  type Project,
  type Us,
  type Word,
  type ZoomMoment,
  withEverySource,
} from '@reelforge/core'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { api } from '@/api/index.ts'
import type { Packs } from '@/api/schemas.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { isVideo, mainMediaClips } from '../model/draft.ts'
import { addHookText, setBackground } from '../model/edits.ts'
import {
  analyze,
  applyBeats,
  applyCuts,
  beatsJob,
  cachedBeats,
  distinct,
  ensureSameProject,
  musicClips,
  planFillers,
  planSilence,
  projectOf,
  readBeatTimes,
  renderCleanVoice,
  speechClips,
  transcribe,
  type BeatTimes,
  type FlowContext,
} from './flows.ts'
import { runJobs } from './jobs.ts'
import { captionStyleFor } from './launch.ts'
import { hookPreset, planBestMoments } from './llmtools.ts'
import { readCopy, readEmphasis, readScenes } from './results.ts'
import { aiTasks, type AiTasks } from './tasks.ts'

const SEC = 1_000_000
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** Zoom strengths offered in the panel. */
export const ZOOM_LEVELS = [
  { value: 'subtle', label: 'Subtle', intensity: 0.25 },
  { value: 'medium', label: 'Medium', intensity: 0.5 },
  { value: 'strong', label: 'Strong', intensity: 0.85 },
] as const
export type ZoomLevel = (typeof ZOOM_LEVELS)[number]['value']

/* ------------------------------------------------------------------ shared analysis */

/** Source-time transcripts of every speech clip (cached on the assets when possible). */
const speechTranscripts = async (
  ctx: FlowContext,
  span: [number, number],
): Promise<Record<string, Word[]>> => {
  const p = projectOf(ctx.store)
  const assets = distinct(speechClips(p, ctx.store))
  if (!assets.length) return {}
  return (await transcribe(ctx, assets, spokenLanguage(p), span)).results
}

/** Timeline words of `d`: its captions, or (without captions) the transcripts mapped through it. */
const timelineWords = (
  d: Project,
  transcripts: Readonly<Record<string, Word[]>>,
  packs?: Packs,
): Project => {
  if (d.captions?.words.length) return d
  const scratch = clone(d)
  buildCaptions(scratch, transcripts, captionStyleFor(packs).style)
  return scratch
}

/* ------------------------------------------------------------------ auto zoom */

export interface ZoomPlan {
  /** Emphasis picked by the language model, applied to the captions with the zooms. */
  marks?: { index: number; text: string; emoji?: string }[]
  transcripts: Record<string, Word[]>
}

/**
 * Prepares Auto zoom: transcribes when there are no captions, and asks the local model to
 * choose the key words when the captions have no emphasis yet (the emphasis job).
 */
export const planZoom = async (ctx: FlowContext, llm: boolean): Promise<ZoomPlan> => {
  const p = projectOf(ctx.store)
  const words = p.captions?.words ?? []
  const transcripts = words.length ? {} : await speechTranscripts(ctx, [0, 0.6])
  if (!llm || !words.length || words.some((w) => w.emphasis)) return { transcripts }
  ctx.report(0.6, 'Choosing key words')
  const texts = words.map((w) => w.text)
  const [job] = await runJobs(
    ctx.jobs,
    [
      {
        kind: 'emphasis',
        projectId: p.id,
        payload: { words: texts, language: p.captions?.language ?? 'auto' },
      },
    ],
    { signal: ctx.signal, onProgress: (v) => ctx.report(0.6 + 0.38 * v, 'Choosing key words') },
  )
  const marks = readEmphasis(job!.result)
    .marks.filter((m) => texts[m.index] !== undefined)
    .map((m) => ({ ...m, text: texts[m.index]! }))
  return { marks, transcripts }
}

/** Applies a zoom plan to a draft (inside a recipe). Returns the punch-ins placed. */
export const applyZoomPlan = (
  d: Project,
  plan: ZoomPlan,
  intensity: number,
  extra: readonly ZoomMoment[] = [],
  packs?: Packs,
): number => {
  if (plan.marks?.length) applyCaptionEmphasis(d, plan.marks)
  const moments = [...extra, ...zoomMoments(timelineWords(d, plan.transcripts, packs))].toSorted(
    (a, b) => a.start - b.start,
  )
  if (!moments.length)
    throw new OpError('no_moments', 'No speech or beats to zoom on: add captions or music first')
  return applyAutoZoom(d, moments, { intensity })
}

export const startAutoZoom = (
  o: { intensity: number; llm: boolean; packs?: Packs },
  tasks: AiTasks = aiTasks,
): void =>
  tasks.start('zoom', 'Auto zoom', async (ctx) => {
    const p = projectOf(ctx.store)
    if (!mainMediaClips(p).length) throw new OpError('no_clips', 'Add a clip first')
    const plan = await planZoom(ctx, o.llm)
    const n = ensureSameProject(ctx, p.id, () =>
      ctx.store
        .getState()
        .dispatch('Auto zoom', (d) => applyZoomPlan(d, plan, o.intensity, [], o.packs)),
    )
    return n
      ? { kind: 'done', message: `Added ${plural(n, 'zoom')} on key words` }
      : { kind: 'done', message: 'No key words to zoom on', undoable: false }
  })

/* ------------------------------------------------------------------ translation */

export const readTranslation = (result: unknown): string[] => {
  if (!isObj(result) || !Array.isArray(result.lines))
    throw new Error('The host returned an unexpected translation result')
  return result.lines.map((l) => (typeof l === 'string' ? l : ''))
}

/** Translates `words` with the host model; resolves with timed words in `language`. */
export const translateWords = async (
  ctx: FlowContext,
  words: readonly Word[],
  language: string,
  from: string,
  span: [number, number] = [0, 1],
): Promise<Word[]> => {
  const phrases = captionPhrases(words)
  const [job] = await runJobs(
    ctx.jobs,
    [
      {
        kind: 'translate',
        projectId: projectOf(ctx.store).id,
        payload: { phrases: phrases.map((ph) => ph.text), language, from },
      },
    ],
    {
      signal: ctx.signal,
      onProgress: (v) =>
        ctx.report(span[0] + (span[1] - span[0]) * v, `Translating to ${LANGUAGES[language]}`),
    },
  )
  return translatedWords(words, phrases, readTranslation(job!.result))
}

const sameWords = (a: readonly Word[], b: readonly Word[]): boolean =>
  a.length === b.length && a.every((w, i) => w.start === b[i]!.start && w.text === b[i]!.text)

export const startTranslate = (language: string, tasks: AiTasks = aiTasks): void =>
  tasks.start('translate', 'Translate captions', async (ctx) => {
    const p = projectOf(ctx.store)
    const words = p.captions?.words ?? []
    if (!words.length) throw new OpError('no_captions', 'Generate captions first')
    if (p.captions?.language === language)
      throw new OpError('same_language', `The captions are already in ${LANGUAGES[language]}`)
    const out = await translateWords(ctx, words, language, p.captions?.language ?? 'auto')
    ensureSameProject(ctx, p.id, () =>
      ctx.store.getState().dispatch('Translate captions', (d) => {
        if (!sameWords(d.captions?.words ?? [], words))
          throw new OpError('changed', 'The captions changed while translating: try again')
        addCaptionTrack(d, { language, words: out })
      }),
    )
    return {
      kind: 'done',
      message: `Captions in ${LANGUAGES[language]} (the original is kept in Languages)`,
    }
  })

/* ------------------------------------------------------------------ shorts */

export interface ShortProposal {
  start: Us
  end: Us
  title: string
  score: number
  reason: string
  hook: string
}

export const readShorts = (result: unknown): ShortProposal[] => {
  if (!isObj(result) || !Array.isArray(result.shorts))
    throw new Error('The host returned an unexpected shorts result')
  const out: ShortProposal[] = []
  for (const s of result.shorts) {
    if (!isObj(s) || typeof s.start !== 'number' || typeof s.end !== 'number') continue
    out.push({
      start: Math.round(s.start),
      end: Math.round(s.end),
      title: typeof s.title === 'string' ? s.title : 'Short',
      score: typeof s.score === 'number' ? Math.round(s.score) : 0,
      reason: typeof s.reason === 'string' ? s.reason : '',
      hook: typeof s.hook === 'string' ? s.hook : '',
    })
  }
  return out
}

export interface ShortsState {
  projectId: string
  assetId: string
  shorts: ShortProposal[]
}

export const shortsResults = createStore<{ current: ShortsState | null }>()(() => ({
  current: null,
}))

export const useShortsResult = (projectId: string | undefined): ShortsState | undefined =>
  useStore(shortsResults, (s) =>
    s.current?.projectId === projectId ? (s.current ?? undefined) : undefined,
  )

/** The longest video on the main track (the long recording to cut shorts from). */
export const longestVideo = (p: Project, assets: Readonly<Record<string, Asset>>) =>
  mainMediaClips(p)
    .filter(isVideo)
    .map((c) => assets[c.assetId])
    .filter((a): a is Asset => !!a && a.kind === 'video')
    .toSorted((a, b) => (b.duration ?? 0) - (a.duration ?? 0))[0]

export const startShorts = (
  o: { targetSeconds: number; count: number },
  tasks: AiTasks = aiTasks,
): void =>
  tasks.start('shorts', 'Find shorts', async (ctx) => {
    const p = projectOf(ctx.store)
    const asset = longestVideo(p, ctx.store.getState().assets)
    if (!asset) throw new OpError('no_video', 'Add a long video to the timeline first')
    if ((asset.duration ?? 0) < o.targetSeconds * SEC * 1.5)
      throw new OpError(
        'too_short',
        `This video is too short for several ${o.targetSeconds} s shorts`,
      )
    const label = 'Reading the video'
    await Promise.all([
      asset.hasAudio ? transcribe(ctx, [asset.id], 'auto', [0, 0.5]) : Promise.resolve(undefined),
      analyze(
        ctx,
        [asset.id],
        (assetId) => ({ kind: 'scenes', assetId, projectId: p.id, payload: { assetId } }),
        readScenes,
        (a) => a?.scenes,
        label,
        [0, 0.5],
      ),
    ])
    ctx.report(0.55, 'Finding the best clips')
    const [job] = await runJobs(
      ctx.jobs,
      [
        {
          kind: 'shorts',
          projectId: p.id,
          assetId: asset.id,
          payload: { assetId: asset.id, target: o.targetSeconds * SEC, count: o.count },
        },
      ],
      {
        signal: ctx.signal,
        onProgress: (v) => ctx.report(0.55 + 0.43 * v, 'Finding the best clips'),
      },
    )
    const shorts = readShorts(job!.result)
    shortsResults.setState({ current: { projectId: p.id, assetId: asset.id, shorts } })
    return {
      kind: 'done',
      message: `${plural(shorts.length, 'short')} found: open one as its own project`,
      undoable: false,
    }
  })

/**
 * Creates a new project holding just one proposed short (the asset trimmed to its range),
 * captioned from the asset's transcript when it has one. Resolves with the project id.
 */
export const openShortAsProject = async (
  asset: Asset,
  short: ShortProposal,
  o: { name: string; packs?: Packs; deviceId: string },
): Promise<string> => {
  const created = await api.createProject({ name: o.name.slice(0, 200) || 'Short' })
  const p = clone(created)
  const main = p.tracks.find((t) => t.kind === 'main')!
  main.clips = []
  const start = Math.max(0, short.start)
  const duration = Math.max(1, short.end - start)
  const clip = insertMediaClip(p, { trackId: main.id, asset, duration }) as MediaClip
  clip.in = start
  if (asset.transcript?.length) {
    const c = captionStyleFor(o.packs, editorStore)
    buildCaptions(p, { [asset.id]: asset.transcript }, c.style, c.ref ? { styleRef: c.ref } : {})
  }
  await api.saveProject(p, created.revision, o.deviceId)
  return p.id
}

/* ------------------------------------------------------------------ ask to edit */

/** Order the steps run in: cuts first, then timing, then captions and effects on top. */
const ORDER: readonly EditAction['op'][] = [
  'length',
  'silences',
  'fillers',
  'speed',
  'beats',
  'captions',
  'translate',
  'zoom',
  'hook',
  'background',
  'voice',
]
export const orderActions = (actions: readonly EditAction[]): EditAction[] =>
  actions.toSorted((a, b) => ORDER.indexOf(a.op) - ORDER.indexOf(b.op))

/** A clip's speed after a relative whole-reel change: `now` × `factor`, within 0.25..4. */
export const wholeReelSpeed = (now: number, factor: number): number =>
  Math.min(4, Math.max(0.25, Math.round(now * factor * 1000) / 1000))

const PACE_SILENCE: Record<'natural' | 'tight' | 'fast', Us> = {
  natural: 700_000,
  tight: 400_000,
  fast: 200_000,
}

type Recipe = (d: Project) => void

/** First sentence of the reel's speech, as a fallback hook line (≤ 8 words). */
const firstLine = (d: Project): string | undefined => {
  const words = d.captions?.words ?? []
  const out: string[] = []
  for (const w of words) {
    out.push(w.text)
    if (out.length >= 8 || /[.!?]$/.test(w.text)) break
  }
  return out.length ? out.join(' ').replace(/[.,;:]$/, '') : undefined
}

/** A punch-in on the first clip's opening (unless it carries its own scale animation). */
const hookPunch = (d: Project): void => {
  const first = mainMediaClips(d)[0]
  if (!first || (first.transform.scale.keyframes.length && !first.autoZoom)) return
  const keys = punchKeyframes(
    [{ start: 150_000, end: 1_100_000 }],
    first.duration,
    first.transform.scale.value,
    zoomFactor(0.6),
  )
  if (!keys.length) return
  first.transform.scale.keyframes = keys
  first.autoZoom = { intensity: 0.6 }
}

export interface AskOptions {
  request: string
  /** Host has the language model. */
  llm: boolean
  packs?: Packs
  /** The caller checks the final length itself (the chat does, after every other step). */
  lenient?: boolean
}

/**
 * Whether a length is reached by playing every shot shorter instead of picking the best
 * moments: when asked to keep them all, when the reel is not longer than that anyway, and
 * always for photos: a photo is only left out when the creator says so. (With clips among
 * them too: a length alone is no reason for another order.)
 */
export const keepsShots = (p: Project, a: { seconds: number; keepAll?: boolean }): boolean => {
  const shots = mainMediaClips(p)
  return a.keepAll === true || reelLength(p) <= a.seconds * SEC || shots.some((c) => !isVideo(c))
}

/** Whether a length asked for makes the reel longer ("make it 12 seconds" on a 5 s reel). */
export const growsTo = (
  p: Project,
  a: { seconds: number; atMost?: boolean },
  request: string,
): boolean =>
  reelLength(p) > 0 && reelLength(p) < a.seconds * SEC && !(a.atMost ?? asksLimit(request))

/** Runs each step's host analysis (in order) and returns the recipes to apply. */
export const prepareSteps = async (
  ctx: FlowContext,
  actions: readonly EditAction[],
  o: AskOptions,
): Promise<Recipe[]> => {
  const store: EditorStoreApi = ctx.store
  const p = projectOf(store)
  const recipes: Recipe[] = []
  /** The project as it will be after the recipes so far (for steps that read the result). */
  const simulate = (): Project => {
    const scratch = clone(projectOf(store))
    for (const r of recipes) r(scratch)
    return scratch
  }
  const n = actions.length
  const span = (i: number): [number, number] => [0.15 + (0.83 * i) / n, 0.15 + (0.83 * (i + 1)) / n]
  let transcripts: Record<string, Word[]> | undefined
  const speech = async (i: number) => (transcripts ??= await speechTranscripts(ctx, span(i)))
  const hasZoom = actions.some((a) => a.op === 'zoom')
  for (const [i, a] of actions.entries()) {
    switch (a.op) {
      case 'length': {
        const length = mainMediaClips(p).reduce((s, c) => s + c.duration, 0)
        // Photos (and any reel whose shots must all stay) only play shorter: nothing to rank,
        // so it needs no host work.
        const shots = mainMediaClips(p)
        if (keepsShots(p, a)) {
          const now = reelLength(p)
          const fill = growsTo(p, a, o.request)
          if (now <= a.seconds * SEC && !fill) break
          recipes.push((d) => {
            const ok = fitShotsTo(d, a.seconds * SEC, store.getState().assets, { fill })
            if (o.lenient) return
            if (fill && reelLength(d) <= now * 1.02)
              throw new OpError(
                'too_long',
                `There is not enough footage for ${a.seconds} s: add a clip or a photo`,
              )
            if (!ok)
              throw new OpError(
                'too_short',
                `${shots.length} shots do not fit in ${a.seconds} s: pick a longer length`,
              )
          })
          break
        }
        // A little over: the last sentence is trimmed (the final fit), nothing is picked.
        if (length <= a.seconds * SEC * 1.1) break
        const { highlights } = await planBestMoments(ctx, a.seconds)
        const v = highlights.variants[0]
        if (!v) break
        recipes.push((d) => {
          // Clips removed earlier in the same request do not come back with their moments.
          const left = new Set(mainMediaClips(d).map((c) => c.assetId))
          // …and every clip that is still there has at least a moment in it.
          const moments = withEverySource(
            v.moments.filter((m) => left.has(m.assetId)),
            mainMediaClips(d).map((c) => ({
              assetId: c.assetId,
              image: !isVideo(c),
              ...(isVideo(c) ? { start: c.in, end: c.in + Math.round(c.duration * c.speed) } : {}),
            })),
            a.seconds * SEC,
          )
          if (!moments.length) return
          // The best moments, in the order the reel has now.
          const place = (m: { assetId: string; start: Us }): number => {
            const all = mainMediaClips(d)
            const at = all.findIndex(
              (c) =>
                c.assetId === m.assetId &&
                (!isVideo(c) ||
                  (m.start >= c.in && m.start < c.in + Math.round(c.duration * c.speed))),
            )
            return at < 0 ? all.findIndex((c) => c.assetId === m.assetId) : at
          }
          const ordered = moments.toSorted((a, b) => place(a) - place(b) || a.start - b.start)
          keepCaptions(d, () => assembleAutoEdit(d, { moments: ordered }, store.getState().assets))
        })
        break
      }
      case 'silences': {
        const plan = await planSilence(ctx, { minSilence: PACE_SILENCE[a.pace] })
        recipes.push((d) => applyCuts(d, store, plan))
        break
      }
      case 'fillers': {
        const plan = await planFillers(ctx, spokenLanguage(p))
        recipes.push((d) => applyCuts(d, store, plan))
        break
      }
      case 'speed':
        recipes.push((d) => {
          // "Faster" / "a bit slower" change each clip's speed as it is now (a 2x clip made
          // "faster" never drops to 1.25x); "2x" / "normal speed" set it.
          for (const c of mainMediaClips(d))
            if (isVideo(c))
              setClipSpeed(d, c.id, a.relative ? wholeReelSpeed(c.speed, a.factor) : a.factor)
        })
        break
      case 'beats': {
        const music = musicClips(p)[0]
        if (!music) throw new OpError('no_music', 'Add music first to cut on the beat')
        const { results } = await analyze<BeatTimes>(
          ctx,
          [music.assetId],
          beatsJob(p.id),
          readBeatTimes,
          cachedBeats,
          'Detecting beats',
          span(i),
        )
        const times = results[music.assetId]
        // On the beat, as long as it was: asking for the beat is not asking for a shorter reel.
        if (times)
          recipes.push((d) => {
            if (!cutOnBeat(d, store.getState().assets, times))
              applyBeats(d, music.id, times, 'beat2')
          })
        break
      }
      case 'captions': {
        const words = await speech(i)
        if (!Object.values(words).some((w) => w.length))
          throw new OpError('no_speech', 'No speech was found to caption')
        const c = captionStyleFor(o.packs, store)
        recipes.push((d) =>
          buildCaptions(d, words, c.style, {
            language: spokenLanguage(d),
            ...(c.ref ? { styleRef: c.ref } : {}),
          }),
        )
        break
      }
      case 'translate': {
        const after = simulate()
        const words = after.captions?.words ?? []
        if (!words.length)
          throw new OpError('no_captions', 'Add captions first, then translate them')
        // "Back to English": the words as spoken are kept with the reel, better than a
        // translation of a translation.
        const back = /\b(back|original)\b/i.test(o.request)
        const kept = (d: Project) =>
          d.captionTracks?.find(
            (t) => t.language === a.language || (back && !t.translated && t.language === 'auto'),
          )
        if (after.captions?.translated && kept(after)) {
          recipes.push((d) => {
            const track = kept(d)
            if (track) showCaptionTrack(d, track.id)
          })
          break
        }
        const out = await translateWords(
          ctx,
          words,
          a.language,
          after.captions?.language ?? 'auto',
          span(i),
        )
        recipes.push((d) => {
          if (d.captions?.language !== a.language)
            addCaptionTrack(d, { language: a.language, words: out })
        })
        break
      }
      case 'background': {
        const clips = mainMediaClips(p)
        if (!clips.length) throw new OpError('no_clips', 'Add a clip first')
        if (a.mode === 'keep') {
          if (!clips.some((c) => c.background && c.background.mode !== 'keep'))
            throw new OpError('nothing', 'The background is already as filmed')
        } else {
          await analyze<true>(
            ctx,
            distinct(clips),
            (assetId) => ({
              kind: 'matte',
              assetId,
              projectId: p.id,
              payload: { assetId, model: 'auto' },
            }),
            () => true,
            (x) => (x?.matte?.status === 'ready' ? true : undefined),
            'Finding the subject',
            span(i),
          )
        }
        recipes.push((d) => {
          for (const c of mainMediaClips(d))
            if (a.mode !== 'keep' || c.background) setBackground(d, c.id, { mode: a.mode })
        })
        break
      }
      case 'voice': {
        const clips = speechClips(p, store)
        if (!clips.length) throw new OpError('no_speech', 'Add a clip with sound first')
        if (clips.every((c) => c.audio.cleanVoice))
          throw new OpError('nothing', 'The voice is already cleaned')
        const ids = distinct(clips)
        await renderCleanVoice(ctx, p.id, ids, span(i))
        // By footage, not by clip: an earlier step may have cut the clips up.
        recipes.push((d) => {
          for (const c of speechClips(d, store))
            if (ids.includes(c.assetId)) c.audio = { ...c.audio, cleanVoice: true }
        })
        break
      }
      case 'zoom': {
        const plan = await planZoom(ctx, o.llm)
        const hook = actions.some((x) => x.op === 'hook')
        recipes.push(
          (d) =>
            void applyZoomPlan(
              d,
              plan,
              a.intensity,
              hook ? [{ start: 150_000, end: 1_100_000 }] : [],
              o.packs,
            ),
        )
        break
      }
      case 'hook': {
        let title: string | undefined
        const said = textClips(p)
          .map((c) => c.text.trim())
          .filter(Boolean)
          .join('. ')
          .slice(0, 160)
        if (o.llm) {
          const [job] = await runJobs(
            ctx.jobs,
            [
              {
                kind: 'copywriter',
                projectId: p.id,
                payload: {
                  assetIds: distinct(speechClips(p, store)),
                  language: p.captions?.language ?? 'auto',
                  // What the reel already says is all there is to go by without speech.
                  ...(said ? { topic: said } : {}),
                },
              },
            ],
            { signal: ctx.signal },
          )
          title = readCopy(job!.result).hooks[0]
        }
        title ??= firstLine(timelineWords(simulate(), await speech(i), o.packs))
        const preset = hookPreset(o.packs)
        recipes.push((d) => {
          // Replaces an earlier hook instead of stacking a second text over it.
          if (title) addHookText(d, title, preset)
          if (!hasZoom) hookPunch(d)
        })
        break
      }
    }
  }
  if (!recipes.length) throw new OpError('nothing', 'Nothing to change: the reel already fits')
  return recipes
}
