/**
 * Auto Edit as an AI task, the variant switcher, and the hand-off from Home ("Auto edit"
 * with fresh uploads) to the editor, which starts the edit once every clip has landed.
 */
import {
  assembleAutoEdit,
  beatEnergy,
  distinctSources,
  mainTrackLayout,
  OpError,
  spokenLanguage,
  varietyReport,
  type Asset,
  type Project,
  type TrendRecipe,
} from '@reelforge/core'
import { useEffect } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { api } from '@/api/index.ts'
import { usePacks, useSystem } from '@/api/queries.ts'
import { toast } from '@/components/Toast.tsx'
import { cutOutSubjects } from './cutouts.ts'
import { sleep } from '@/lib/backoff.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import {
  lostClips,
  onLostClips,
  rememberedEdit,
  rememberEdit,
  waitingToResume,
} from '@/state/imports.ts'
import { useEditor } from '@/state/selectors.ts'
import { uploadsStore, soundtrackFailure } from '@/state/uploads.ts'
import type { EditorMode } from '../../../mode.ts'
import { soundPreviewStore } from '../../../soundPreview.ts'
import { mainMediaClips } from '../../model/draft.ts'
import { aiTasks, type AiTasks } from '../tasks.ts'
import {
  applyAutoEdit,
  AUTO_EDIT_LABEL,
  autoEdit,
  reseed,
  speechNote,
  type AutoEditDeps,
  type AutoEditOptions,
  type AutoEditResult,
  type AutoEditMusicOptions,
  type TargetSeconds,
} from './flow.ts'
import { sampleFilmstrips } from './filmstrip.ts'
import { activeConcept, nextIdea, shapeVariant, withRecipe, withReference } from './creative.ts'
import { httpMusic, httpTrends, rememberIdea, type MusicTrack } from './ports.ts'
import { importFirst, layOutReel, type ProReelOptions, type ReelSong } from './song.ts'

/* ------------------------------------------------------------------ variants */

export interface AutoEditSession {
  projectId: string
  result: AutoEditResult
  previousCombination?: { templateRef: string; ideaId: string; preserveOrder?: boolean }
  active: number
}

export const autoEditSessions = createStore<{ session: AutoEditSession | null }>()(() => ({
  session: null,
}))

// Whatever way an edit came to its idea, the next reel should get another one.
autoEditSessions.subscribe(({ session }, before) => {
  const choices = session?.result.creativeChoices
  const idea = choices && activeConcept(choices)
  if (idea && session !== before.session) rememberIdea(session.projectId, idea.id)
})

export const useAutoEditSession = (projectId: string | undefined): AutoEditSession | null =>
  useStore(autoEditSessions, (s) => (s.session?.projectId === projectId ? s.session : null))

/**
 * Whether the Auto edit can still be swapped for another take: once something was edited on
 * top, "Try another" would lose it, so it is not offered (undoing brings it back).
 */
export const useAutoEditOnTop = (): boolean =>
  useEditor((s) => s.history.undoLabel === AUTO_EDIT_LABEL)

/**
 * Swaps in another variant: undoes the Auto edit step and applies the other one, so the
 * history still holds a single "Auto edit". Refused once the user has edited on top.
 */
export const switchVariant = (index: number, store: EditorStoreApi = editorStore): boolean => {
  const s = autoEditSessions.getState().session
  const { project, history } = store.getState()
  const variant = s?.result.variants[index]
  if (!s || !variant || !project || s.projectId !== project.id || index === s.active) return false
  // The step on top of the undo stack must still be our Auto edit (nothing edited since).
  if (history.undoLabel !== AUTO_EDIT_LABEL) {
    toast.error('You edited after Auto edit', 'Undo your changes first, or run Auto edit again.')
    return false
  }
  store.getState().undo()
  applyAutoEdit(store, s.result, variant)
  autoEditSessions.setState({ session: { ...s, active: index } })
  return true
}

/** Rebuild from the original take, keeping the current song, beat analysis and seed. */
export function remixAutoEdit(
  change: {
    templateRef?: string
    ideaId?: string
    reference?: AutoEditOptions['reference']
    recipe?: TrendRecipe
    preserveOrder?: boolean
  },
  store: EditorStoreApi = editorStore,
  another = false,
): boolean {
  const s = autoEditSessions.getState().session
  const before = s?.result.creativeChoices
  const { project, history, transaction } = store.getState()
  if (
    !s ||
    !before ||
    s.projectId !== project?.id ||
    transaction ||
    history.undoLabel !== AUTO_EDIT_LABEL
  )
    return false
  const { reference, recipe, ...selection } = change
  const shots = s.result.variants[s.active]?.plan.moments.length ?? 0
  const choices = {
    ...withRecipe(withReference(before, reference), recipe, shots),
    ...selection,
  }
  if (
    !choices.ideas.some((i) => i.id === choices.ideaId) ||
    (choices.templateRef !== 'none' &&
      !choices.templates.some((t) => t.ref === choices.templateRef))
  )
    return false
  if (before.templateRef === choices.templateRef && before.ideaId === choices.ideaId) return false
  // Another take also moves on to the copywriter's next line.
  const variants = s.result.variants.map((v, i) => {
    const seed = ((v.plan.creative?.seed ?? s.result.seed) + 1) >>> 0
    return shapeVariant(another && i === s.active ? reseed(v, seed) : v, choices, s.result.assets)
  })
  const variant = variants[s.active]
  if (!variant) return false
  const result = { ...s.result, creativeChoices: choices, variants }
  store.getState().undo()
  try {
    applyAutoEdit(store, result, variant)
  } catch {
    store.getState().redo()
    toast.error('Could not remix', 'Your previous edit is still here.')
    return false
  }
  store.getState().setPlayhead(0)
  autoEditSessions.setState({
    session: {
      ...s,
      result,
      previousCombination: {
        templateRef: before.templateRef,
        ideaId: before.ideaId,
        preserveOrder: before.preserveOrder ?? false,
      },
    },
  })
  return true
}

/** What a viewer sees of an edit: cut lengths, transitions, photo moves and hits. */
const editLook = (p: Project): string =>
  JSON.stringify([
    varietyReport(p).moves,
    mainTrackLayout(p).map((e) => [
      e.clip.duration,
      e.clip.transitionIn?.type,
      e.clip.effects.map((f) => f.ref),
    ]),
  ])

/**
 * "Try another": the same moments, music and style with a new creative seed (other shot
 * lengths, moves, transitions, lines), in place of the Auto edit step like `switchVariant`.
 */
export const tryAnother = (store: EditorStoreApi = editorStore): boolean => {
  const s = autoEditSessions.getState().session
  const { project, history } = store.getState()
  const variant = s?.result.variants[s.active]
  if (!s || !variant || !project || s.projectId !== project.id) return false
  if (history.undoLabel !== AUTO_EDIT_LABEL) {
    toast.error('You edited after Auto edit', 'Undo your changes first, or run Auto edit again.')
    return false
  }
  // A new seed alone cannot change a prescribed template rhythm. Rotate
  // through compatible formats, keeping the song, length and undo history.
  const choices = s.result.creativeChoices
  const options = choices?.alternatives
  if (choices && choices.ideaId === 'story' && options && options.length > 1) {
    const current = options.indexOf(choices.templateRef)
    if (current >= 0)
      return remixAutoEdit({ templateRef: options[(current + 1) % options.length]! }, store)
  }
  // Otherwise another structure: the same shots built up, looped, saved for last …
  const ideaId =
    choices && variant.id !== 'chrono' && variant.plan.moments.length >= 4
      ? nextIdea(choices)
      : undefined
  if (ideaId && remixAutoEdit({ ideaId }, store, true)) return true
  const shown = editLook(project)
  store.getState().undo()
  const base = store.getState().project
  const assets = { ...s.result.assets, ...store.getState().assets }
  // The next seed whose picture differs from what is on screen (a few seeds can coincide).
  const from = variant.plan.creative?.seed ?? s.result.seed
  let next = reseed(variant, (from + 1) >>> 0)
  for (let k = 1; base && k <= 8; k++) {
    const candidate = reseed(variant, (from + k) >>> 0)
    try {
      const draft = structuredClone(base)
      assembleAutoEdit(draft, candidate.plan, assets)
      next = candidate
      if (editLook(draft) !== shown) break
    } catch {
      break
    }
  }
  applyAutoEdit(store, s.result, next)
  const variants = s.result.variants.map((v, i) => (i === s.active ? next : v))
  autoEditSessions.setState({ session: { ...s, result: { ...s.result, variants } } })
  return true
}

/**
 * "Swap song": another of the suggested tracks replaces the music bed (never a second bed)
 * and the variants are re-planned on its beats. The active one replaces the Auto edit step.
 */
export const swapSong = (
  track: MusicTrack,
  store: EditorStoreApi = editorStore,
  deps: AutoEditDeps = autoEditDeps,
  tasks: AiTasks = aiTasks,
): void =>
  tasks.start('autoedit', 'Swap song', async (ctx) => {
    const s = autoEditSessions.getState().session
    const variant = s?.result.variants[s.active]
    const plan = variant?.plan
    if (!s || !variant || !plan?.music || plan.music.clipId || !deps.music)
      throw new OpError('no_music', 'This edit has no library music to swap')
    const ensureCurrentEdit = () => {
      ctx.signal.throwIfAborted()
      const { project, history, transaction } = store.getState()
      if (
        !project ||
        project.id !== s.projectId ||
        history.undoLabel !== AUTO_EDIT_LABEL ||
        transaction
      )
        throw new OpError('edited', 'You edited after Auto edit: undo your changes first')
      if (autoEditSessions.getState().session !== s)
        throw new OpError(
          'edited',
          'The edit changed while the song was loading. Try swapping again.',
        )
    }
    ensureCurrentEdit()
    const length = plan.creative?.target ?? variant.duration
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)])
    const picked = await importFirst(deps, [track], signal, length).catch((err: unknown) => {
      if (ctx.signal.aborted || !signal.aborted) throw err
      throw new Error('The song took too long to load. Your original music is still in place.')
    })
    if (!picked) throw new OpError('no_music', 'This song is unavailable')
    const { imported, asset } = picked
    const beats = imported.beats ?? asset.beats ?? []
    let energy: number[] | undefined
    if (deps.waveform && beats.length >= 8) {
      try {
        const w = await deps.waveform(
          asset.id,
          AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
        )
        energy = beatEnergy(w.peaks, w.bucketUs, beats)
      } catch (err) {
        if (ctx.signal.aborted) throw err
      }
    }
    ensureCurrentEdit()
    const start = s.result.musicStart === 'start' ? 0 : (imported.section?.start ?? track.startAt)
    const variants = s.result.variants.map((v) => {
      if (!v.plan.music) return v
      const music = { ...v.plan.music, asset, beats }
      if (imported.downbeats?.length) music.downbeats = imported.downbeats
      else delete music.downbeats
      if (start !== undefined) music.in = start
      else delete music.in
      const creative = v.plan.creative ? { ...v.plan.creative } : undefined
      if (creative) {
        if (energy) creative.energy = energy
        else delete creative.energy
      }
      return { ...v, plan: { ...v.plan, music, ...(creative ? { creative } : {}) } }
    })
    const result: AutoEditResult = {
      ...s.result,
      assets: { ...s.result.assets, [asset.id]: asset },
      music: {
        title: track.title,
        id: track.id,
        imported: true,
        ...(track.exactMatch ? { exactMatch: true } : {}),
        ...(track.trendMatch ? { trendMatch: track.trendMatch } : {}),
      },
      variants,
    }
    delete result.trendingSound
    store.getState().undo()
    let stats
    try {
      stats = applyAutoEdit(store, result, variants[s.active]!)
    } catch (err) {
      store.getState().redo()
      throw err
    }
    autoEditSessions.setState({ session: { ...s, result } })
    return {
      kind: 'done',
      message: `Music: ${track.title}${stats.beatSynced ? ' · cuts on its beat' : ''}`,
    }
  })

/* ------------------------------------------------------------------ task */

/** Polls the host until an imported asset is probed. */
export const waitForProbe = async (asset: Asset, signal: AbortSignal): Promise<Asset> => {
  for (let i = 0; i < 240; i++) {
    const a = await api.asset(asset.id, signal)
    if (a.duration) return a
    await sleep(500, signal)
  }
  throw new Error('The music took too long to process')
}

/** The music's waveform peaks (tries for a short while: a fresh import may still be drawing it). */
export const fetchWaveform: NonNullable<AutoEditDeps['waveform']> = async (assetId, signal) => {
  for (let i = 0; ; i++) {
    try {
      return await api.request<{ bucketUs: number; peaks: number[] }>(
        'GET',
        `/api/assets/${encodeURIComponent(assetId)}/waveform.json`,
        { signal },
      )
    } catch (err) {
      if (signal.aborted || i >= 5) throw err
      await sleep(1000, signal)
    }
  }
}

export const autoEditDeps: AutoEditDeps = {
  sampleFilmstrips,
  cutOut: cutOutSubjects,
  papers: (ids, signal) => api.papers(ids, signal),
  music: httpMusic,
  trends: httpTrends,
  waitForAsset: waitForProbe,
  waveform: fetchWaveform,
  soundBeats: ({ title, artist, bpm }, signal) =>
    api.soundBeats({ title, ...(artist ? { artist } : {}), ...(bpm ? { bpm } : {}) }, signal),
}

/**
 * The hook text arrives after the edit is on screen: it goes into the Auto edit step, unless
 * the creator has gone on (an edit, another version, another reel) in the meantime.
 */
const addWords = async (result: AutoEditResult, store: EditorStoreApi): Promise<void> => {
  const late = await result.words?.catch(() => undefined)
  const s = autoEditSessions.getState().session
  const { project, history, transaction } = store.getState()
  if (!late || s?.result !== result || s.projectId !== project?.id) return
  if (history.undoLabel !== AUTO_EDIT_LABEL || transaction) return
  const next: AutoEditResult = { ...result, variants: late.variants, copy: late.copy }
  const { playhead } = store.getState()
  store.getState().undo()
  applyAutoEdit(store, next, next.variants[s.active] ?? next.variants[0]!)
  store.getState().setPlayhead(playhead)
  autoEditSessions.setState({ session: { ...s, result: next } })
}

/** "All 12 clips": nothing the creator put in was left out. */
const everyClip = (p: Project | null): string => {
  const n = p ? distinctSources(mainMediaClips(p)).length : 0
  return n > 1 ? `All ${n} clips` : '1 clip'
}

const seconds = (us: number): string => `${Math.round(us / 1_000_000)} s`

export const startAutoEdit = (
  o: AutoEditOptions,
  deps: AutoEditDeps = autoEditDeps,
  tasks: AiTasks = aiTasks,
): void =>
  tasks.start('autoedit', 'Auto edit', async (ctx) => {
    const { result, stats } = await autoEdit(ctx, { wordsLater: true, ...o }, deps)
    const projectId = ctx.store.getState().project?.id ?? ''
    autoEditSessions.setState({
      session: { projectId, result, active: 0 },
    })
    void addWords(result, ctx.store)
    const added = result.music?.addWhenPosting
    // The export then leaves the music out: Instagram adds it.
    if (added) soundPreviewStore.getState().pick(o.song)
    const bits = [
      everyClip(ctx.store.getState().project),
      seconds(stats.duration),
      added ? `cut to ${result.music?.title}` : stats.beatSynced && 'on the beat',
      stats.captionWords > 0 && 'captioned',
      result.notes.includes('music library unavailable') && 'song unavailable',
      speechNote(result),
    ].filter(Boolean)
    return { kind: 'done', message: bits.join(' · ') }
  })

export const startProReel = (
  o: ProReelOptions,
  deps: AutoEditDeps = autoEditDeps,
  tasks: AiTasks = aiTasks,
): void =>
  tasks.start('autoedit', 'New reel', async (ctx) => {
    const r = await layOutReel(ctx, o, deps)
    const bits = [
      everyClip(ctx.store.getState().project),
      `${o.target} s`,
      r.title ? `cut to ${r.title}` : r.note,
    ].filter(Boolean)
    return { kind: 'done', message: bits.join(' · ') }
  })

/* ------------------------------------------------------------------ Home → editor hand-off */

export interface PendingAutoEdit {
  target: TargetSeconds
  vibe: string
  reference?: AutoEditOptions['reference']
  templateRef?: string
  trendHook?: string
  topic?: string
  /** Music mood, where the song starts, beat sync (Home sheet "Song & topic"). */
  music?: AutoEditMusicOptions
  /** The trending song the reel is made to. */
  song?: ReelSong
  /** `pro`: the clips laid out on the song's beat, the rest by hand. Default `ai`. */
  by?: EditorMode
}

const pending = new Map<string, PendingAutoEdit>()

/** Remembers an Auto edit to run when the new project's uploads have landed. */
export const queueAutoEdit = (projectId: string, o: PendingAutoEdit): void => {
  pending.set(projectId, o)
  rememberEdit(projectId, o)
}

export const pendingAutoEdit = (projectId: string): PendingAutoEdit | undefined =>
  pending.get(projectId)

/** True once every timeline upload of the project is placed (or failed) and clips exist. */
export const uploadsLanded = (projectId: string, project: Project | null): boolean => {
  if (!project || project.id !== projectId) return false
  const tasks = uploadsStore
    .getState()
    .tasks.filter((t) => t.projectId === projectId && t.addToTimeline)
  // Clips that can still arrive are waited for: an edit without them would leave them out.
  if (lostClips(projectId) > 0 || waitingToResume(projectId)) return false
  const open = tasks.some(
    (t) => !t.inserted && t.status !== 'cancelled' && (t.status !== 'error' || t.retryable),
  )
  return !open && mainMediaClips(project).length > 0
}

/** Editor hook: starts a queued Auto edit as soon as the project's clips are in place. */
export const useAutoEditLauncher = (projectId: string): void => {
  const { data: packs, isPending: waitingForPacks } = usePacks()
  const system = useSystem()
  const llm = system.data?.llm?.installed ?? false
  const ready = !system.isPending && !waitingForPacks
  useEffect(() => {
    if (!ready) return
    const check = (): void => {
      const o = pending.get(projectId)
      if (!o || !uploadsLanded(projectId, editorStore.getState().project)) return
      pending.delete(projectId)
      rememberEdit(projectId, undefined)
      const failure = soundtrackFailure(projectId)
      if (failure)
        toast.error(
          'Your soundtrack could not be added',
          failure + '. The picture will be edited without replacement music.',
        )
      if (o.by === 'pro') return startProReel(o, failure ? {} : autoEditDeps)
      startAutoEdit({
        ...o,
        ...(failure ? { autoMusic: false } : {}),
        language: spokenLanguage(editorStore.getState().project),
        llm,
        ...(packs ? { packs } : {}),
      })
    }
    // Asked for before the app was closed: it still goes ahead once the clips are in.
    const owed = rememberedEdit(projectId) as PendingAutoEdit | undefined
    if (owed && !pending.has(projectId)) pending.set(projectId, owed)
    check()
    const offs = [uploadsStore.subscribe(check), editorStore.subscribe(check), onLostClips(check)]
    return () => {
      for (const off of offs) off()
    }
  }, [projectId, packs, llm, ready])
}
