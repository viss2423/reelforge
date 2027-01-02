/**
 * Reel chat controller: one message in, one edit out. A request becomes `ChatIntent`s (the
 * on-device keyword parser, else the host model through the `assistant` job in chat mode),
 * host analysis runs first (a new royalty-free track, the best-shot ranking, Ask-to-edit
 * steps), then every change lands in ONE dispatch — one undo step per turn. The turn keeps
 * the inverse patches and the values they expect, so a saved turn can be safely undone
 * after reload or after unrelated edits.
 */
import {
  ideasOf,
  applyLook,
  adjustBrightness,
  aspectKey,
  bringsBack,
  clone,
  applyMusicSetting,
  cutReelEdge,
  describeIntent,
  editText,
  cutOnBeat,
  fitShotsTo,
  reelLength,
  lookIsSet,
  isClipIntent,
  keepOnly,
  keepsMusic,
  keepToPicture,
  LOOKS,
  mainClipAt,
  moveShot,
  moveToFront,
  musicLevel,
  muteShot,
  removeMotion,
  stepTransitions,
  newId,
  outOfReach,
  resolveReferences,
  chatClarify,
  asksLimit,
  chatModelReason,
  describeAction,
  isPlainAsk,
  isStructural,
  keepsEveryShot,
  correctedClip,
  correctedLength,
  meetGoal,
  planIntents,
  readPlain,
  readReel,
  reconcile,
  runStep,
  spokenLanguage,
  type LengthGoal,
  chatSuggestions,
  deleteTexts,
  scaleTexts,
  textsMatching,
  intentToRaw,
  normalizeIntents,
  OpError,
  parseChatRequest,
  removeMainClip,
  resolveFollowUp,
  retimeShots,
  scaleCaptions,
  shotSpeed,
  songAsked,
  songWish,
  swapMusic,
  trimShot,
  validateProject,
  type Aspect,
  type Asset,
  type ChatChip,
  type ChatIntent,
  type ChatMessage,
  type EditAction,
  type EditStep,
  type LookPart,
  type MediaClip,
  type MusicMood,
  type PlainRead,
  type Project,
  type StyleResult,
  type Us,
  musicBed,
  asksForCreative,
  dislikesIt,
  wantsAnother,
  offersSong,
  wantsSong,
  lookMissed,
} from '@reelforge/core'
import { applyPatches, type Patch } from 'immer'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { api, ApiError, events } from '@/api/index.ts'
import type { Packs } from '@/api/schemas.ts'
import { toast } from '@/components/Toast.tsx'
import { isAbortError } from '@/lib/backoff.ts'
import { untilStays } from '@/lib/leaving.ts'
import { idbDelete, idbGet, idbSet } from '@/lib/idb.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { describeError } from '../panels/model/commands.ts'
import { modeStore } from '../mode.ts'
import { ROOT_PANEL } from '../panels/panelIds.ts'
import { catalog } from '../panels/model/catalog.ts'
import { isVideo, mainMediaClips } from '../panels/model/draft.ts'
import { httpMusic } from '../panels/ai/autoedit/httpPorts.ts'
import type { MusicPort, MusicTrack } from '../panels/ai/autoedit/ports.ts'
import {
  assembleToLength,
  planAutoEdit,
  speechNote,
  UNCUT,
  UNREAD,
} from '../panels/ai/autoedit/flow.ts'
import { buildsUp } from '../panels/ai/autoedit/selection.ts'
import { songHere } from '../panels/ai/autoedit/song.ts'
import { soundPreviewStore } from '../soundPreview.ts'
import { dropAsk, keepAsk, openAsk } from './ask.ts'
import { autoEditDeps } from '../panels/ai/autoedit/session.ts'
import { bestMatch, vibeById } from '../panels/ai/autoedit/style.ts'
import { MAGIC_TOOL_LABELS, manualTool, routeAsk } from '../panels/ai/ask.ts'
import {
  analyze,
  beatsJob,
  cachedBeats,
  distinct,
  musicClips,
  projectOf,
  readBeatTimes,
  type BeatTimes,
  type FlowContext,
} from '../panels/ai/flows.ts'
import { type JobDeps } from '../panels/ai/jobs.ts'
import { planBestMoments } from '../panels/ai/llmtools.ts'
import { growsTo, keepsShots, orderActions, prepareSteps } from '../panels/ai/protools.ts'
import { learnRequest, learnUndone, rememberReader, type Ranker } from './learn.ts'
import { askDirector, MAX_MESSAGE, plainReel, stepWorld, type DirectedPlan } from './director.ts'
import {
  addTextRecipe,
  moveTexts,
  nextCaptionStyle,
  reelFacts,
  replacesText,
  sizeTarget,
  titlesFor,
} from './textEdits.ts'

/** "Add music and sync it": songs tried for a clear beat, and for how long. */
const BEAT_TRIES = 4
const BEAT_SEARCH_MS = 5_000

const NO_BEAT = 'No clear beat was found in the song, so the cuts stay'

/** A beat all the way through the reel, with at least one for every cut. */
const hasBeatFor = (beats: readonly Us[] | undefined, from: Us, reel: Us, shots: number) => {
  const b = (beats ?? []).filter((t) => t >= from && t <= from + reel)
  return b.length >= shots && b.at(-1)! - from >= reel * 0.9
}

const SEC = 1_000_000
const LOOK_MUSIC_TIMEOUT_MS = 4_000
const LOOK_PARTS: ReadonlySet<Aspect> = new Set<Aspect & LookPart>([
  'text',
  'length',
  'transitions',
  'movement',
  'colour',
])
/** Maximum size of a stored undo step, including the values it expects. */
const MAX_UNDO_BYTES = 2 * 1024 * 1024

type UndoExpectation = NonNullable<ChatMessage['undoExpected']>[number]

const childAt = (value: unknown, key: number | string): unknown =>
  value !== null && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string | number, unknown>)[key]
    : undefined

/** Project saves can reorder object keys, so compare values in a stable order. */
const undoValue = (value: unknown): string | undefined =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, childAt(item, key)]),
        )
      : item,
  )

const undoExpectations = (project: Project, inverse: readonly Patch[]): UndoExpectation[] => {
  const expected = new Map<string, UndoExpectation>()
  const remember = (path: Patch['path'], value: unknown) => {
    const key = JSON.stringify(path)
    if (expected.has(key)) return
    expected.set(key, { path, value: undoValue(value) })
  }
  for (const patch of inverse) {
    let value: unknown = project
    const path: Patch['path'] = []
    for (const [index, key] of patch.path.entries()) {
      const child = childAt(value, key)
      const last = index === patch.path.length - 1
      if (Array.isArray(value)) {
        const id = childAt(child, 'id')
        // A structural edit changes array positions. Verify the whole array in that case.
        // For a field on an existing clip or track, checking its ID preserves unrelated edits.
        if (last || typeof id !== 'string') {
          remember(path, value)
          break
        }
        remember([...path, key, 'id'], id)
      }
      path.push(key)
      value = child
      if (last) remember([...path], value)
    }
    if (!patch.path.length) remember([], value)
  }
  return [...expected.values()]
}

export interface ChatBusy {
  text: string
  progress: number
  message: string
  saving?: boolean
}

export interface ChatState {
  projectId: string | null
  messages: ChatMessage[]
  status: 'idle' | 'loading' | 'ready' | 'error'
  busy: ChatBusy | null
}

export const chatStore = createStore<ChatState>()(() => ({
  projectId: null,
  messages: [],
  status: 'idle',
  busy: null,
}))

export const useChat = <T>(selector: (s: ChatState) => T): T => useStore(chatStore, selector)

/** What was said and is not on the host yet, kept on this device (swapped in tests). */
export interface ChatOutbox {
  get(projectId: string): Promise<ChatMessage[] | undefined>
  /** An empty list removes it. */
  set(projectId: string, messages: ChatMessage[]): Promise<void>
}

const outboxKey = (projectId: string) => `chat:${projectId}`
const idbOutbox: ChatOutbox = {
  get: (id) => idbGet<ChatMessage[]>('drafts', outboxKey(id)),
  set: (id, m) =>
    m.length ? idbSet('drafts', outboxKey(id), m) : idbDelete('drafts', outboxKey(id)),
}

/** The host side of the chat (swapped in tests). */
export interface ChatHost {
  load(projectId: string, signal?: AbortSignal): Promise<ChatMessage[]>
  append(projectId: string, messages: ChatMessage[]): Promise<void>
  patch(projectId: string, id: string, patch: { undone?: boolean }): Promise<void>
}

export const httpChatHost: ChatHost = {
  load: async (projectId, signal) => (await api.chat(projectId, signal)).messages,
  append: async (projectId, messages) => void (await api.appendChat(projectId, messages)),
  patch: async (projectId, id, patch) => void (await api.patchChat(projectId, id, patch)),
}

export interface ChatDeps {
  store: EditorStoreApi
  jobs: JobDeps
  host: ChatHost
  outbox?: ChatOutbox
  music: MusicPort
}

const defaultDeps = (): ChatDeps => ({
  store: editorStore,
  jobs: { api, events },
  host: httpChatHost,
  music: httpMusic,
})

/** Opens the reel chat, prefilled with `text`. In AI mode it is always on screen. */
export const openReelChat = (text = ''): void => {
  editorStore.getState().setActivePanel(modeStore.getState().mode === 'ai' ? null : ROOT_PANEL.chat)
  editorStore.getState().setActiveTool(null)
  if (text.trim()) pendingChatText.value = text.trim()
}

/** Text the chat starts with when it opens. */
export const pendingChatText: { value: string } = { value: '' }

let controller: AbortController | null = null

/** `list` and what else there is (left from before, or said while the list was loading). */
const withMissing = (list: ChatMessage[], more: readonly ChatMessage[]): ChatMessage[] => {
  const all = new Map(list.map((m) => [m.id, m]))
  for (const m of more) if (!all.has(m.id)) all.set(m.id, m)
  return [...all.values()]
}

/** Loads the conversation of `projectId` (once per project). */
export const loadChat = async (
  projectId: string,
  deps: ChatDeps = defaultDeps(),
): Promise<void> => {
  const s = chatStore.getState()
  if (s.projectId === projectId && (s.status === 'ready' || s.status === 'loading')) return
  chatStore.setState({ projectId, messages: [], status: 'loading', busy: null })
  // Said while the host was away, before the app was closed.
  const left =
    (await outboxOf(deps)
      .get(projectId)
      .catch(() => undefined)) ?? []
  const unsent = withMissing(owed.get(projectId) ?? [], left)
  try {
    const messages = await deps.host.load(projectId)
    if (chatStore.getState().projectId !== projectId) return
    chatStore.setState((s) => ({
      messages: withMissing(messages, [...unsent, ...s.messages]),
      status: 'ready',
    }))
  } catch {
    if (chatStore.getState().projectId !== projectId) return
    // The chat still works; history just could not be read.
    chatStore.setState((s) => ({ messages: withMissing(unsent, s.messages), status: 'error' }))
  }
  if (!unsent.length) return
  owed.set(projectId, unsent)
  await persist(deps, projectId, [])
}

/** Test hook. */
export const resetChatForTests = (): void => {
  controller?.abort()
  controller = null
  owed.clear()
  offReconnect?.()
  offReconnect = undefined
  chatStore.setState({ projectId: null, messages: [], status: 'idle', busy: null })
}

const push = (...m: ChatMessage[]) =>
  chatStore.setState((s) => ({ messages: [...s.messages, ...m] }))
const replace = (m: ChatMessage) =>
  chatStore.setState((s) => ({ messages: s.messages.map((x) => (x.id === m.id ? m : x)) }))

const message = (role: ChatMessage['role'], text: string, extra: Partial<ChatMessage> = {}) =>
  ({ id: newId('m'), role, text, createdAt: new Date().toISOString(), ...extra }) as ChatMessage

/** Messages the host could not be reached for, by project: sent with the next ones. */
const owed = new Map<string, ChatMessage[]>()
let offReconnect: (() => void) | undefined

const outboxOf = (deps: ChatDeps): ChatOutbox => deps.outbox ?? idbOutbox
/** On this device too, so closing the app loses nothing. Without storage: memory only. */
const keep = (deps: ChatDeps, projectId: string, msgs: ChatMessage[]): Promise<void> =>
  outboxOf(deps)
    .set(projectId, msgs)
    .catch(() => undefined)

const persist = async (deps: ChatDeps, projectId: string, msgs: ChatMessage[]): Promise<void> => {
  // As they are now: a turn may have been undone since.
  const shown = new Map(chatStore.getState().messages.map((m) => [m.id, m]))
  const all = [...(owed.get(projectId) ?? []), ...msgs].map((m) => shown.get(m.id) ?? m)
  owed.delete(projectId)
  if (!all.length) return
  // Before sending: the app may be closed while the host is not answering.
  await keep(deps, projectId, all)
  try {
    await deps.host.append(projectId, all)
    await keep(deps, projectId, owed.get(projectId) ?? [])
  } catch (err) {
    if (!(err instanceof ApiError && err.retryable)) {
      await keep(deps, projectId, owed.get(projectId) ?? [])
      toast.error('Chat not saved', 'The conversation could not be stored on the host.')
      return
    }
    const unsent = [...all, ...(owed.get(projectId) ?? [])]
    owed.set(projectId, unsent)
    await keep(deps, projectId, unsent)
    offReconnect ??= events.onReconnect(() => {
      for (const id of owed.keys()) void persist(deps, id, [])
    })
  }
}

/** Turns that edited and are not undone yet, oldest first. */
export const activeTurns = (messages: readonly ChatMessage[]): ChatMessage[] =>
  messages.filter((m) => m.role === 'assistant' && m.undo?.length && !m.undone && !m.error)

/** Intents of the latest applied turn (for "more" / "less"). */
const lastIntents = (messages: readonly ChatMessage[]): ChatIntent[] => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'assistant' && m.intents?.length && !m.undone && !m.error)
      return m.intents as unknown as ChatIntent[]
  }
  return []
}

const gaveUp = (i: ChatIntent): boolean =>
  i.kind === 'removeClip' ||
  i.kind === 'keepOnly' ||
  i.kind === 'removeText' ||
  (i.kind === 'do' && ['remove', 'keep', 'keep_matching', 'remove_text'].includes(i.step.do))

/** Change lines that say why nothing was done ("Clip 1 is already muted"). */
const WHY_NOT = /\b(?:already|not|no|nothing|none|every|stays?|cannot)\b|n['’]t\b/i
/** Whether two reels are the same picture, sound, words and settings. */
const sameReel = (a: Project, b: Project): boolean =>
  a === b ||
  [a.tracks, a.captions, a.settings, a.look, a.markers].map(undoValue).join() ===
    [b.tracks, b.captions, b.settings, b.look, b.markers].map(undoValue).join()

/** The pack filter that best fits a look (newest/trendiest among equal tag matches). */
export const lookFilter = (packs: Packs | undefined, look: keyof typeof LOOKS) => {
  const preset = LOOKS[look]
  const best = bestMatch(catalog(packs, 'filters'), preset.filterTags)
  if (!best || !best.item.tags.some((t) => preset.filterTags.includes(t))) return null
  return { ref: best.ref, intensity: preset.filterIntensity }
}

/** The pack effect that belongs to a look, for the looks that have one. */
export const lookEffect = (packs: Packs | undefined, look: keyof typeof LOOKS) => {
  const want = LOOKS[look].effect
  const best = want && bestMatch(catalog(packs, 'effects'), want.tags)
  if (!best || !best.item.tags.some((t) => want.tags.includes(t))) return null
  return { ref: best.ref, intensity: want.intensity }
}

/** Main clip that holds most of a source moment (the best shot). */
export const clipForMoment = (
  clips: readonly MediaClip[],
  m: { assetId: string; start: Us; end: Us },
): MediaClip | undefined => {
  let best: MediaClip | undefined
  let bestOverlap = -1
  for (const c of clips) {
    if (c.assetId !== m.assetId) continue
    const from = c.type === 'image' ? m.start : c.in
    const to = c.type === 'image' ? m.end : c.in + c.duration * c.speed
    const overlap = Math.min(to, m.end) - Math.max(from, m.start)
    if (overlap > bestOverlap) {
      best = c
      bestOverlap = overlap
    }
  }
  return best
}

export interface SendOptions {
  /** Host has the language model. */
  llm: boolean
  packs?: Packs
}

type Recipe = (d: Project, changes: string[]) => void

/** Sends one chat message and applies the edit it asks for. */
export const sendChat = async (
  text: string,
  o: SendOptions,
  deps: ChatDeps = defaultDeps(),
  /** Said before the reel was left: it is on the list already. */
  again?: ChatMessage,
): Promise<void> => {
  const request = text.trim().slice(0, MAX_MESSAGE)
  const project = deps.store.getState().project
  if (!request || !project || chatStore.getState().busy) return
  const projectId = project.id
  if (chatStore.getState().projectId !== projectId)
    chatStore.setState({ projectId, messages: [], status: 'ready' })
  const user = again ?? message('user', request)
  if (!again) push(user)
  keepAsk(projectId, user.id, request)
  // Applied: from here on it must never run twice.
  const offApplied = deps.store.getState().subscribeChanges((c) => {
    if (c.source === 'dispatch' && c.label.startsWith('Chat: ')) dropAsk(projectId)
  })
  void keep(deps, projectId, [...(owed.get(projectId) ?? []), user])
  const turn = new AbortController()
  controller = turn
  const signal = turn.signal
  const isCurrent = () => controller === turn && chatStore.getState().projectId === projectId
  const report = (progress: number, msg: string) => {
    if (isCurrent())
      chatStore.setState((s) => (s.busy ? { busy: { ...s.busy, progress, message: msg } } : {}))
  }
  chatStore.setState({ busy: { text: request, progress: 0, message: 'Reading your request' } })
  const ctx: FlowContext = { store: deps.store, jobs: deps.jobs, signal, report }
  try {
    let reply: ChatMessage
    try {
      reply = await runTurn(request, o, deps, ctx)
    } catch (err) {
      reply =
        isAbortError(err) || signal.aborted
          ? message('assistant', 'Stopped. Nothing was changed.', { error: true })
          : message(
              'assistant',
              err instanceof DOMException && err.name === 'TimeoutError'
                ? 'The editing assistant is taking too long: the computer is busy. Nothing was changed. Try again in a moment.'
                : describeError(err),
              { error: true },
            )
    }
    // Broken off because the page is closing: still to be answered when it is opened again.
    if (!reply.undo?.length) await untilStays(signal).catch(() => false)
    const now = deps.store.getState().project
    if (now?.id !== projectId || !isCurrent()) return
    dropAsk(projectId)
    // Nothing was done: offer one-tap requests that work on this reel.
    if (!reply.undo?.length && !reply.reverts && !reply.chips && !signal.aborted) {
      const chips = helpChips(now, deps)
      if (chips.length) reply = { ...reply, chips }
    }
    chatStore.setState({
      busy: { text: request, progress: 0, message: 'Saving conversation', saving: true },
    })
    // A reload after the visible reply must be able to read this turn from the host.
    await persist(deps, projectId, [user, reply])
    if (isCurrent() && deps.store.getState().project?.id === projectId) push(reply)
  } finally {
    offApplied()
    if (signal.aborted) dropAsk(projectId)
    if (controller === turn) {
      controller = null
      if (chatStore.getState().projectId === projectId) chatStore.setState({ busy: null })
    }
  }
}

/** Answers the message a reel was left with. Call it with the conversation loaded. */
export const resumeChat = async (
  projectId: string,
  o: SendOptions,
  deps: ChatDeps = defaultDeps(),
): Promise<void> => {
  const ask = openAsk(projectId)
  const s = chatStore.getState()
  if (!ask || s.projectId !== projectId || s.busy) return
  const last = s.messages.at(-1)
  const said = s.messages.find((m) => m.id === ask.id)
  // Answered after all, or the conversation went on.
  if (said && said !== last) return dropAsk(projectId)
  if (said) return sendChat(ask.text, o, deps, said)
  const missing = {
    id: ask.id,
    role: 'user',
    text: ask.text,
    createdAt: new Date(ask.at).toISOString(),
  }
  push(missing as ChatMessage)
  return sendChat(ask.text, o, deps, missing as ChatMessage)
}

/** Up to three asks that would work on the reel now. */
const helpChips = (p: Project, deps: ChatDeps): ChatChip[] =>
  chatSuggestions(reelFacts(p, deps.store.getState().assets), [], 3)

/** Suggestion chips under the chat for the reel as it is now (after the latest turn). */
export const suggestionsFor = (
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  messages: readonly ChatMessage[],
): ChatChip[] => chatSuggestions(reelFacts(p, assets), lastIntents(messages))

/**
 * The reply when no intent fits: says where it is done when chat can't do it ("add a
 * sticker" → Stickers; "remove the background noise" → Clean audio), else what chat can
 * change, with examples.
 */
export const notUnderstood = (request: string, llm: boolean): ChatMessage => {
  const manual = manualTool(request)
  const route = routeAsk(request)
  const tool =
    route.kind === 'tool'
      ? `the “${MAGIC_TOOL_LABELS[route.id]}” tool in the AI panel`
      : route.kind === 'music'
        ? 'the Audio panel'
        : route.kind === 'autoedit'
          ? 'Auto Edit in the AI panel'
          : undefined
  // Short: the reply offers one-tap asks that work on this reel (and the tool, when one
  // does it), so a list of examples would only push them out of view on a phone.
  const examples = 'Try “more cinematic”, “brighter” or “slow motion on the 2nd clip”.'
  const text = manual
    ? `Chat can’t ${manual.what} yet; ${manual.how}.`
    : tool
      ? `Chat can’t do that directly yet; ${tool} does.`
      : `I couldn’t work out what to change${llm ? '' : ' (without the AI model on the computer, only simple asks work)'}. One short ask at a time works best. ${examples}`
  return message('assistant', text, { error: true })
}

/** Stops the turn in progress (nothing is applied). */
export const cancelChat = (): void => controller?.abort(new DOMException('Cancelled', 'AbortError'))

/** "Mute this clip" with a shot picked is "mute clip 2" for the keywords. */
const nameSelected = (text: string, p: Project, selected: readonly string[]): string => {
  const at = selected.length === 1 ? mainMediaClips(p).findIndex((c) => c.id === selected[0]) : -1
  return at < 0
    ? text
    : text.replace(/\bthis (?:one|clip|photo|picture|pic|shot|video)\b/gi, `clip ${at + 1}`)
}

const runTurn = async (
  typed: string,
  o: SendOptions,
  deps: ChatDeps,
  ctx: FlowContext,
): Promise<ChatMessage> => {
  const store = deps.store
  const p = projectOf(store)
  const before = chatStore.getState().messages
  const seconds = correctedLength(typed, lastIntents(before))
  if (seconds !== undefined)
    return rememberReader(
      await applyIntents(typed, [{ kind: 'fit', seconds }], o, deps, ctx, true),
      'keywords',
    )
  // "I don't like it" right after a change is about that change, not about the whole reel.
  const latest = before.at(-2)
  if (dislikesIt(typed) && latest && activeTurns(before).at(-1) === latest) {
    const did = lastIntents(before).map((i) => (i.kind === 'do' ? i.step.do : i.kind))
    if (did.length && did.every((k) => k === 'music'))
      return rememberReader(
        await applyIntents(typed, [{ kind: 'music' }], o, deps, ctx, true),
        'keywords',
      )
    if (!did.some((k) => k === 'autoEdit' || k === 'auto_edit')) return undoTurns(1, deps)
  }
  const named = nameSelected(typed, p, store.getState().selection.clipIds)
  const keywords = parseChatRequest(resolveReferences(named, lastIntents(before)))
  const plain = isPlainAsk(typed, keywords)
  // "No the other one, the dinner": the same ask again, about the clip they mean.
  if (!plain && before.at(-2)?.reverts?.length && bringsBack(typed) && redoTarget(before))
    return redoTurn(o, deps, ctx)
  const other = plain ? undefined : correctedOther(typed, deps)
  if (other) return correctTurn(typed, { kind: 'correct' }, other, o, deps, ctx, true)
  // "Where is the music?", "add it yourself": a silent reel gets its song.
  const answered = before.at(-2)
  if (
    wantsSong(typed, {
      silent: !musicBed(p) && !soundPreviewStore.getState().sound,
      offered:
        answered?.role === 'assistant' && !answered.undo?.length && offersSong(answered.text),
    })
  )
    return rememberReader(
      await applyIntents(typed, [{ kind: 'music' }], o, deps, ctx, true),
      'keywords',
    )
  // "A hindi song", "calmer music", "a song like …": known without the model, too.
  const song = keepsMusic(typed)
    ? undefined
    : songAsked(typed, { about: lastIntents(before).some((i) => i.kind === 'music') })
  if (song) {
    const { named, chart, ...wish } = song
    const done = rememberReader(
      await applyIntents(typed, [{ kind: 'music', ...wish }], o, deps, ctx, true),
      'keywords',
    )
    if (!named && !chart) return done
    const why = named
      ? `I can’t add “${named}”: only free-to-use songs are possible here.`
      : 'Songs from the charts can’t be saved in the reel, so this one is free to use.'
    return { ...done, text: `${done.text} ${why} You can add it in Instagram when you post.` }
  }
  // Understood word for word: no need to wait for the model.
  const read = readPlain(named, plainReel(p, store.getState().assets, before.slice(0, -1)))
  const run = (steps: EditStep[], note = '') =>
    directedTurn(
      typed,
      { think: '', steps, reply: '', cannot: note },
      o,
      deps,
      ctx,
      { ...read, rest: [] },
      'keywords',
    )
  if (!plain && read.steps.length && !read.rest.length && (o.llm || !keywords.length))
    return run(read.steps)
  // A spoken voice and nothing else: the answer is known.
  if (!read.steps.length && read.rest.length === 1 && outOfReach(typed).voice) return run([])
  if (o.llm && !plain) {
    ctx.report(0.05, 'Looking at your reel')
    try {
      // The message itself is already on the list; the model gets it on its own.
      const plan = await askDirector(typed, before.slice(0, -1), o.packs, deps.jobs, ctx, store)
      // Nothing back at all: a request the keywords read for certain still runs.
      const empty = !plan.steps.length && !plan.reply && !plan.cannot
      if (!empty || !keywords.length || chatModelReason(typed, keywords))
        return await directedTurn(typed, plan, o, deps, ctx, read)
    } catch (err) {
      if (ctx.signal.aborted || err instanceof OpError) throw err
      // The model is slow or down: what the keywords read for certain is still done. A
      // doubtful reading is not: it could do the opposite of the request.
      if (!keywords.length || chatModelReason(typed, keywords)) {
        if (!read.steps.length) throw err
        return run(read.steps, `Not done, the model did not answer: “${read.rest.join('”, “')}”.`)
      }
    }
  }
  if (!o.llm && !keywords.length && read.steps.length)
    return run(read.steps, `I did not understand “${read.rest.join('”, “')}”.`)
  const request = resolveReferences(named, lastIntents(before))
  let intents = keywords
  const ranker: Ranker = 'keywords'
  // A request that could mean several things on this reel gets a one-tap question.
  const control = intents.some((i) =>
    ['undo', 'redo', 'revert', 'more', 'less', 'correct'].includes(i.kind),
  )
  const clarify = control
    ? undefined
    : chatClarify(request, intents, reelFacts(p, store.getState().assets))
  if (clarify) return message('assistant', clarify.text, { chips: clarify.chips })
  if (!intents.length) {
    learnRequest({ surface: 'chat', request, intents: [], outcome: 'not_understood', ranker })
    return notUnderstood(request, o.llm)
  }

  const first = intents[0]!
  if (first.kind === 'undo') return undoTurns(first.count ?? 1, deps)
  if (first.kind === 'revert') return undoTurns('all', deps)
  if (first.kind === 'redo') return redoTurn(o, deps, ctx)
  if (first.kind === 'correct') return correctTurn(request, first, intents.slice(1), o, deps, ctx)
  if (first.kind === 'more' || first.kind === 'less') {
    intents = resolveFollowUp(first.kind, lastIntents(chatStore.getState().messages))
    if (!intents.length)
      return message(
        'assistant',
        `${first.kind === 'more' ? 'More' : 'Less'} of what? Try “more cinematic” or “brighter”.`,
        {
          error: true,
        },
      )
  }
  return rememberReader(await applyIntents(request, intents, o, deps, ctx), ranker)
}

const DID =
  '(?:added|adjusted|applied|boosted|brightened|changed|chosen|created|cropped|cut|darkened|deleted|done|edited|fixed|given|increased|kept|lowered|made|moved|muted|picked|placed|put|reduced|removed|reordered|replaced|reversed|set|shortened|slowed|sped|swapped|switched|synced|taken|trimmed|turned|undone|updated|used)'
/** A sentence, or the end of one, in which the model says it did (or will do) something. */
const CLAIMS = new RegExp(
  [
    String.raw`\b(?:i|we)(?:['’]ve| have|['’]ll| will)?(?: just| now| also| already| instead| then)* ${DID}\b`,
    String.raw`\b(?:i|we)(?:['’]ll| will) (?!need|have to|not)\w+`,
    String.raw`\b(?:has|have) (?:now |just |already )?been ${DID}\b`,
    String.raw`\b(?:is|are) now ${DID}\b`,
    // ("Cut the first clip" is advice.)
    String.raw`^(?:all )?(?!(?:cut|put|set) )${DID}\b`,
    String.raw`^(?:all set|here(?:['’]s| is) your)\b`,
  ].join('|'),
  'i',
)

/** It has the whole reel in its hands: "I don't have access to your video" is never so. */
const EXCUSE =
  /\b(?:don['’]?t|do not|can['’]?t|cannot|no|not|unable|without)\b.*\b(?:access|see|view|open|watch)\b.*\b(?:video|footage|clips?|photos?|files?|reel|music|media)\b|\bas an? (?:ai|language model|assistant)\b/i
const withoutExcuses = (text: string): string =>
  text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !EXCUSE.test(s))
    .join(' ')

/**
 * The model's words without what it claims to have done: only the list of changes, taken from
 * the reel itself, says that.
 */
export const withoutClaims = (text: string): string =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((s) => {
      if (!CLAIMS.test(s)) return s
      // "I can't do that, so I added a text": the first half is still true.
      const head = s.split(/,? (?:so|but|and|instead)[, ]+(?=i\b|i['’]|we\b|instead)/i)[0]!
      return head !== s && !CLAIMS.test(head) ? `${head.replace(/[,;]$/, '')}.` : ''
    })
    .filter(Boolean)
    .join(' ')

/** What was asked for and the song that was found is not. */
const lackNote = (t: MusicTrack, request: string, like: string | undefined): string | undefined => {
  // The model may look for words of its own: only what was said is answered for.
  const missed = t.misses?.filter((w) => request.toLowerCase().includes(w.slice(0, 3)))
  if (!missed?.length) return undefined
  if (like) return `I don’t know how “${like}” sounds, so this one goes with your reel`
  const what = missed.join(' ')
  return t.held
    ? `The free songs for “${what}” may get a copyright claim on Instagram, so I took another. They are in Pro, Audio, Songs`
    : `I found no free song for “${what}”, so this one comes closest`
}

const NOTHING_CHANGED = 'Nothing in the reel has changed. Try saying it another way.'

/** Runs the director's plan, or passes its answer on when there is nothing to edit. */
const directedTurn = async (
  request: string,
  plan: DirectedPlan,
  o: SendOptions,
  deps: ChatDeps,
  ctx: FlowContext,
  /** What was read for certain without the model: it counts over the plan. */
  read: PlainRead,
  ranker: Ranker = 'llm',
): Promise<ChatMessage> => {
  const reel = projectOf(deps.store)
  const seen = mainMediaClips(reel).map((c) => c.id)
  // Read word for word: nothing to mend. (An answer without steps is an answer, unless it
  // only says what cannot be done.)
  const steps =
    ranker === 'keywords' || (!plan.steps.length && plan.cannot)
      ? read.steps
      : reconcile(plan.steps, read)
  const keepSong = read.keeps.has('song') || keepsMusic(request)
  const never = outOfReach(request)
  plan = { ...plan, reply: withoutExcuses(plan.reply), cannot: withoutExcuses(plan.cannot) }
  if (never.voice)
    plan = {
      ...plan,
      cannot:
        'I can’t make a voice speak. Record it yourself in Pro mode, Audio, Voiceover, or ask me to write the words on the reel.',
    }
  else if (never.song && !keepSong)
    plan = {
      ...plan,
      cannot: `I can’t add “${never.song}”: only free-to-use songs are possible here.`,
    }
  const all = planIntents(steps, ranker === 'keywords' ? '' : request, {
    seconds: reelLength(reel) / SEC,
    clips: mainMediaClips(reel).map((c) => c.duration / SEC),
    // "And the one after it", right after a removal.
    goesOn: lastIntents(chatStore.getState().messages).some(gaveUp),
    reel: plainReel(reel, deps.store.getState().assets, chatStore.getState().messages),
  })
    .filter((i) => !(keepSong && i.kind === 'music'))
    // What a voice should have said is not written on the picture instead.
    .filter((i) => !(never.voice && i.kind === 'do' && i.step.do === 'add_text'))
  if (!all.length) {
    const told = never.voice || never.song ? plan.cannot : plan.reply || plan.cannot
    if (told) {
      // Nothing ran, so whatever it says it did is not so. (A step taken out of the plan is not
      // a claim, but the answer that came with it was written for it.)
      const text = never.voice || never.song ? told : withoutClaims(told)
      const answer = text === told && !plan.steps.length
      return message(
        'assistant',
        answer ? text : [text, NOTHING_CHANGED].filter(Boolean).join(' '),
        {
          chips: [],
        },
      )
    }
    learnRequest({
      surface: 'chat',
      request,
      intents: [],
      outcome: 'not_understood',
      ranker: 'llm',
    })
    return notUnderstood(request, true)
  }
  const control = all.find((i) => i.kind === 'undo' || i.kind === 'redo' || i.kind === 'revert')
  let edits = all.filter((i) => i !== control)
  let head: ChatMessage | undefined
  if (control) {
    head =
      control.kind === 'redo'
        ? await redoTurn(o, deps, ctx)
        : control.kind === 'undo' && control.match
          ? await undoEarlier(control.match, o, deps, ctx)
          : undoTurns(control.kind === 'undo' ? (control.count ?? 1) : 'all', deps)
    if (!edits.length) return head
    // The plan counts the clips as they were on screen; undoing may have moved them.
    edits = edits.map((i) => renumbered(i, seen, projectOf(deps.store)))
  }
  const done = rememberReader(
    await applyIntents(request, edits, o, deps, ctx, true, read.keeps),
    ranker,
  )
  const text = [
    head && !head.error ? head.text : '',
    done.text,
    never.voice || never.song ? plan.cannot : withoutClaims(plan.cannot),
  ]
    .filter(Boolean)
    .join(' ')
  return { ...done, text, ...(head?.reverts ? { reverts: head.reverts } : {}) }
}

/** A step's clip numbers, given for the reel with clips `seen`, as numbers on `p`. */
const renumbered = (i: ChatIntent, seen: readonly string[], p: Project): ChatIntent => {
  if (i.kind !== 'do' || !i.step.clips) return i
  const now = mainMediaClips(p).map((c) => c.id)
  const clips = i.step.clips.map((n) => {
    const at = now.indexOf(seen[n < 0 ? seen.length + n : n - 1] ?? '')
    return at < 0 ? n : at + 1
  })
  return { ...i, step: { ...i.step, clips } }
}

/** The reel as it was before each turn of this chat, the latest first. */
const pastReels = (p: Project): Project[] => {
  const out: Project[] = []
  let cur = p
  for (const turn of activeTurns(chatStore.getState().messages).toReversed()) {
    if (!fits(cur, turn)) break
    cur = applyPatches(cur, turn.undo as Patch[])
    out.push(cur)
  }
  return out
}

/** The last turn's intents about the clip a correction names instead, or undefined. */
const correctedOther = (typed: string, deps: ChatDeps): ChatIntent[] | undefined => {
  const past = pastReels(projectOf(deps.store))[0]
  const last = activeTurns(chatStore.getState().messages).at(-1)
  if (!past || !last) return undefined
  const n = correctedClip(typed, plainReel(past, deps.store.getState().assets))
  if (!n) return undefined
  const intents = (last.intents ?? []) as unknown as ChatIntent[]
  const about = intents.filter(
    (i) => isClipIntent(i) || (i.kind === 'do' && i.step.clips?.length === 1),
  )
  // About one clip, whatever else the turn did: that part is done again as it was.
  const which = new Set(
    about.map((i) => (i.kind === 'do' ? i.step.clips![0] : isClipIntent(i) ? i.index : 0)),
  )
  const many = intents.some((i) => i.kind === 'do' && (i.step.clips?.length ?? 0) > 1)
  if (which.size !== 1 || many) return undefined
  return intents.map((i) =>
    !about.includes(i)
      ? i
      : i.kind === 'do'
        ? { ...i, step: { ...i.step, clips: [n] } }
        : ({ ...i, index: n } as ChatIntent),
  )
}

/** Songs a reel has had that are not suggested again, and how many are kept out for good. */
const MAX_USED = 1000
const RECENT_SONGS = 8

/** One part of a request that did not work, while the others did. */
const failNote = (what: string, err: unknown): string =>
  err instanceof OpError ? err.message : `${what}: this did not work, the rest is done`

const applyIntents = async (
  request: string,
  intents: ChatIntent[],
  o: SendOptions,
  deps: ChatDeps,
  ctx: FlowContext,
  /** The intents come from the director: lengths and clips are exact, the answer is measured. */
  directed = false,
  /** What the message says to leave as it is. */
  keeps: ReadonlySet<Aspect> = new Set(),
): Promise<ChatMessage> => {
  const store = deps.store
  const p = projectOf(store)
  const projectId = p.id
  const world = stepWorld(p, o.packs, store)
  world.replacesText = replacesText(request)
  world.past = (d, side, first) => {
    const was = pastReels(p).filter((r) => aspectKey(r, side) !== aspectKey(d, side))
    return first ? was.at(-1) : was[0]
  }
  // Run in this order whatever order they were asked in: which shots and how long, what the
  // host prepared, the look, the song, the length asked for, and then words and levels,
  // which go by the finished timing.
  const shots: Recipe[] = []
  const prepared: Recipe[] = []
  const looks: Recipe[] = []
  const songs: Recipe[] = []
  const words: Recipe[] = []
  const add = (i: ChatIntent, r: Recipe) =>
    (laneOf(i) === 'shots' ? shots : laneOf(i) === 'looks' ? looks : words).push(r)
  const notes: string[] = []
  const assets = (): Readonly<Record<string, Asset>> => store.getState().assets
  const hasSpeech = !!p.captions?.words.length

  // One-clip intents name clips by their position in the reel as the creator sees it now.
  // Resolved before anything changes, so a removal earlier in the turn shifts nothing, and
  // a clip number the reel does not have is answered before any host work.
  const clipIds = new Map<ChatIntent, string>()
  for (const i of intents)
    if (isClipIntent(i) || (i.kind === 'noZoom' && i.index !== undefined))
      clipIds.set(i, mainClipAt(p, i.index!).id)
  const clipRecipe =
    (i: ChatIntent, op: (d: Project, id: string) => StyleResult): Recipe =>
    (d, ch) =>
      ch.push(...op(d, clipIds.get(i)!).changes)

  // 1. Host work first (nothing is applied until everything is ready).
  const actions: EditAction[] = []
  let syncNew = false
  let musicMood: MusicMood | undefined
  let musicQuery: string | undefined
  let musicLike: string | undefined
  let wantMusic = false
  let goal: LengthGoal | undefined
  if (keeps.has('length') && !intents.some((i) => i.kind === 'fit'))
    goal = { seconds: reelLength(p) / SEC, atMost: false }
  const clipLengths = intents.flatMap((i) =>
    i.kind === 'do' && i.step.do === 'clip_length' ? [i.step] : [],
  )
  for (const i of intents) {
    if (i.kind === 'edit' && i.action.op === 'length')
      goal = { seconds: i.action.seconds, atMost: i.action.atMost ?? asksLimit(request) }
    if (i.kind === 'edit')
      // Said as it is done: every shot stays, nothing is picked.
      actions.push(
        i.action.op === 'length' && keepsShots(p, i.action)
          ? { ...i.action, keepAll: true }
          : i.action,
      )
    if (i.kind === 'music') {
      wantMusic = true
      musicMood = i.mood ?? musicMood
      musicQuery = i.query
      musicLike = i.like
    }
    if (i.kind === 'fit') {
      // "Each photo 1 second" already says how long the reel is, whatever sum came with it.
      if (clipLengths.some((c) => c.value && !c.clips?.length)) continue
      goal = { seconds: i.seconds, atMost: i.atMost === true }
      const photos = mainMediaClips(p).every((c) => !isVideo(c))
      // Clips with a length of their own keep it: only the others make room (meetGoal).
      if (clipLengths.length && photos) continue
      actions.push({
        op: 'length',
        seconds: i.seconds,
        atMost: i.atMost === true,
        ...(photos || keepsEveryShot(request) ? { keepAll: true } : {}),
      })
    }
    if (i.kind === 'look' && i.amount > 0) {
      // A look changes the music only when the current track came from the library (or
      // there is none): the creator's own song is never swapped without asking.
      const current = musicClips(p)[0]
      const own = current && !assets()[current.assetId]?.music
      // …nor one the creator said to keep ("more cinematic but keep the song").
      if (!own && !lookMusicDone(i.look) && !keepsMusic(request) && !keeps.has('song')) {
        wantMusic = true
        musicMood ??= LOOKS[i.look].music
      }
    }
    if (i.kind === 'length' && i.direction === 'shorter') {
      const total = mainMediaClips(p).reduce((n, c) => n + c.duration, 0)
      if (mainMediaClips(p).some(isVideo) && total > 8 * SEC)
        actions.push({ op: 'length', seconds: Math.max(5, Math.round((total * 0.7) / SEC)) })
    }
  }
  // "Add music and sync to the beats": the cuts go to the new song, not the old one. Asked
  // to sync a reel with no music, it gets a song to sync to.
  const beatsAt = actions.findIndex((a) => a.op === 'beats')
  if (beatsAt >= 0 && (intents.some((i) => i.kind === 'music') || !musicClips(p).length)) {
    actions.splice(beatsAt, 1)
    wantMusic = true
    syncNew = true
  }
  // "Make a reel of these": the whole edit first, then whatever else was asked on top.
  const auto = intents.find((i) => i.kind === 'autoEdit')
  if (auto) {
    const edit = await autoRecipe(auto, musicQuery ? undefined : musicMood, o, deps, ctx, request)
    prepared.push(edit.recipe)
    notes.push(...edit.notes)
    goal ??= edit.goal
    if (!musicQuery) wantMusic = false
  }
  if (actions.length) {
    const prepare = (list: EditAction[]) =>
      prepareSteps(ctx, orderActions(list), {
        request,
        llm: o.llm,
        lenient: true,
        ...(o.packs ? { packs: o.packs } : {}),
      })
    const push = (steps: ((d: Project) => void)[], list: EditAction[]) =>
      prepared.push((d, ch) => {
        for (const step of steps) step(d)
        for (const a of list) if (a.op !== 'length') ch.push(describeAction(a))
      })
    try {
      push(await prepare(actions), actions)
    } catch (err) {
      // A length is still met without the host's scan of the footage (meetGoal trims).
      const trims = goal !== undefined && actions.some((a) => a.op === 'length')
      if (ctx.signal.aborted || (intents.length < 2 && !trims)) throw err
      // One of them cannot be done ("no speech to caption"): the rest still is.
      for (const a of actions)
        try {
          push(await prepare([a]), [a])
        } catch (e) {
          if (ctx.signal.aborted) throw e
          if (a.op === 'length' && goal) continue
          notes.push(failNote(describeAction(a), e))
        }
    }
  }
  // Cutting out or blurring behind someone needs the subject found first.
  const backs = intents.flatMap((i) =>
    i.kind === 'do' && i.step.do === 'background' && i.step.text !== 'keep' ? [i.step] : [],
  )
  if (backs.length) {
    const ids = new Set(backs.flatMap((b) => world.targets.ids(p, b.clips)))
    const need = distinct(mainMediaClips(p).filter((c) => ids.has(c.id)))
    if (need.length)
      try {
        await analyze<true>(
          ctx,
          need,
          (assetId) => ({
            kind: 'matte',
            assetId,
            projectId,
            payload: { assetId, model: 'auto' },
          }),
          () => true,
          (x) => (x?.matte?.status === 'ready' ? true : undefined),
          'Finding the subject',
          [0.3, 0.7],
        )
      } catch (err) {
        if (ctx.signal.aborted || intents.length < 2) throw err
        notes.push(failNote('Finding the subject', err))
      }
  }

  let bestClipId: string | undefined
  if (intents.some((i) => i.kind === 'bestFirst')) {
    ctx.report(0.3, 'Finding the best shot')
    const total = mainMediaClips(p).reduce((n, c) => n + c.duration, 0)
    const moments = await planBestMoments(ctx, Math.max(5, Math.round(total / SEC))).then(
      (r) => r.highlights.variants[0]?.moments ?? [],
      (err: unknown) => {
        if (ctx.signal.aborted || intents.length < 2) throw err
        return []
      },
    )
    const best = moments.find((m) => m.role === 'hook') ?? moments[0]
    bestClipId = best ? clipForMoment(mainMediaClips(p), best)?.id : undefined
    if (!bestClipId) notes.push('Could not tell which shot is best')
  }

  let track: { asset: Asset; start?: Us; beats?: Us[]; downbeats?: Us[]; title: string } | undefined
  if (wantMusic) {
    const explicitMusic = syncNew || intents.some((i) => i.kind === 'music')
    // A style change still works if the optional soundtrack search or import is slow.
    const signal = explicitMusic
      ? ctx.signal
      : AbortSignal.any([ctx.signal, AbortSignal.timeout(LOOK_MUSIC_TIMEOUT_MS)])
    ctx.report(0.6, 'Finding music')
    const reel = mainMediaClips(p).reduce((n, c) => n + c.duration, 0)
    const current = musicClips(p)[0]
    const currentTrack = current ? assets()[current.assetId]?.music?.trackId : undefined
    // Newest first, each once.
    const used = [
      ...new Set(
        Object.values(assets())
          .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
          .flatMap((a) => (a.music ? [a.music.trackId] : [])),
      ),
    ]
    /** When the library does not answer: a song the host already has. */
    const songOfHost = (): boolean => {
      const own = songHere(Object.values(assets()), new Set(currentTrack ? [currentTrack] : []))
      if (!own) return false
      const start = own.music!.section?.start
      track = {
        asset: own,
        title: own.music!.title,
        ...(start !== undefined ? { start } : {}),
        ...(own.beats?.length ? { beats: own.beats } : {}),
        ...(own.music!.downbeats?.length ? { downbeats: own.music!.downbeats } : {}),
      }
      return true
    }
    // What goes with these pictures, as when the reel was made; a mood asked for stays.
    const pictures = readReel(
      mainMediaClips(p).flatMap((c) => (assets()[c.assetId] ? [assets()[c.assetId]!] : [])),
    )
    const fitting = pictures && songWish(pictures, undefined, musicMood)
    const build = buildsUp({
      length: reel,
      pictures: mainMediaClips(p).length,
      hasSpeech,
      style: 'natural',
    })
    try {
      // Royalty-free only, ranked by similarity to today's trending sounds. Never generated.
      const search = async (exclude: string[]) =>
        (
          await deps.music.suggest(
            {
              ...(fitting ? { styles: fitting.styles, not: fitting.not } : {}),
              ...(musicMood || fitting?.mood ? { mood: musicMood ?? fitting!.mood } : {}),
              ...(build ? { build } : {}),
              ...(musicLike
                ? { vibe: musicLike, asked: 'like' }
                : musicQuery
                  ? { vibe: musicQuery, asked: 'words' }
                  : {}),
              order: 'trend',
              duration: reel,
              hasSpeech,
              fast: true,
              exclude,
            },
            signal,
          )
        ).filter((t) => t.id !== currentTrack)
      // "Some other songs": none this reel has had. When it has had them all, the ones from
      // longest ago come round again.
      let found = await search(used.slice(0, MAX_USED))
      if (!found.length && used.length > RECENT_SONGS)
        found = await search(used.slice(0, RECENT_SONGS))
      const shots = mainMediaClips(p).length
      const searching = Date.now()
      // For a cut to the beat the song needs one: a few are tried, the first is the fallback.
      // A song that will not download gives way to the next one.
      let failed: unknown
      let lacks: string | undefined
      for (const pick of found.slice(0, Math.max(3, syncNew ? BEAT_TRIES : 1))) {
        if (track && (!syncNew || Date.now() - searching > BEAT_SEARCH_MS)) break
        const imported = await deps.music
          .import(pick, signal, reel, build)
          .catch((err: unknown) => {
            if (signal.aborted) throw err
            failed = err
          })
        if (!imported) continue
        const next: NonNullable<typeof track> = {
          asset: imported.asset,
          title: pick.title,
          ...(imported.section?.start !== undefined || pick.startAt !== undefined
            ? { start: imported.section?.start ?? pick.startAt }
            : {}),
          ...(imported.beats?.length ? { beats: imported.beats } : {}),
          ...(imported.downbeats?.length ? { downbeats: imported.downbeats } : {}),
        }
        if (!next.asset.duration) {
          track ??= next
          continue
        }
        store.getState().upsertAsset(next.asset)
        if (syncNew && !next.beats?.length && !next.asset.beats?.length)
          Object.assign(next, await detectBeats(ctx, projectId, next.asset.id))
        const steady = hasBeatFor(next.beats ?? next.asset.beats, next.start ?? 0, reel, shots)
        if (!track?.asset.duration || steady) track = next
        if (track === next) lacks = lackNote(pick, request, musicLike)
        if (steady) break
      }
      if (track) {
        if (!track.asset.duration) notes.push('The new track is still being processed')
        if (lacks) notes.push(lacks)
      } else if (failed) throw failed
      else if (!songOfHost())
        notes.push(
          current
            ? 'The music stays: no other matching royalty-free track was found'
            : 'No free song could be found',
        )
    } catch (err) {
      if (ctx.signal.aborted) throw err
      // A second try that failed leaves the first song.
      if (!track && !songOfHost())
        notes.push(
          `${current ? 'The music stays' : 'No song was added'}: ${
            signal.aborted
              ? 'finding a song that fits took too long'
              : 'the music library is not reachable right now'
          }`,
        )
    }
  }

  // 2. Every change in one dispatch.
  for (const i of intents) {
    switch (i.kind) {
      case 'look':
        add(i, (d, ch) => {
          // "Make it cinematic" twice is once; "more cinematic" is a step further. Another
          // look on the reel comes off first: looks replace each other, never compound.
          // An edit was made to a length: its shots do not get longer for a look.
          const made = mainMediaClips(d).some((c) => c.origin?.by === 'autoedit')
          const r = applyLook(d, i.look, i.amount, {
            assets: assets(),
            filter: lookFilter(o.packs, i.look),
            effect: lookEffect(o.packs, i.look),
            set: lookIsSet(request),
            keep: new Set([
              ...[...keeps].filter((k): k is LookPart => LOOK_PARTS.has(k)),
              ...(made ? (['length'] as const) : []),
            ]),
          })
          ch.push(...r.changes)
        })
        break
      case 'brightness':
        add(i, (d, ch) => ch.push(...adjustBrightness(d, i.amount).changes))
        break
      case 'captionSize':
        add(i, (d, ch) =>
          ch.push(
            ...(sizeTarget(d, i) === 'titles'
              ? scaleTexts(titlesFor(d, request), i.amount)
              : scaleCaptions(d, i.amount).changes),
          ),
        )
        break
      case 'addText':
        add(i, (d, ch) => ch.push(addTextRecipe(d, i.text, i.at, o.packs, replacesText(request))))
        break
      case 'textMove':
        add(i, (d, ch) => ch.push(...moveTexts(d, i)))
        break
      case 'removeText':
        add(i, (d, ch) => ch.push(...deleteTexts(d, textsMatching(d, i.query))))
        break
      case 'editText':
        add(i, (d, ch) => ch.push(editText(d, i.text, i.query)))
        break
      case 'transitions':
        add(i, (d, ch) => ch.push(...stepTransitions(d, i.amount).changes))
        break
      case 'noZoom':
        add(i, (d, ch) => ch.push(...removeMotion(d, clipIds.get(i)).changes))
        break
      case 'captionStyle':
        add(i, (d, ch) => ch.push(nextCaptionStyle(d, o.packs)))
        break
      case 'removeClip':
        add(
          i,
          clipRecipe(i, (d, id) => {
            const at = mainMediaClips(d).findIndex((c) => c.id === id)
            if (at < 0) throw new OpError('no_clip', 'That clip is not in the reel any more')
            return removeMainClip(d, at + 1, assets())
          }),
        )
        break
      case 'clipTrim':
        add(
          i,
          clipRecipe(i, (d, id) => trimShot(d, id, i.seconds, assets())),
        )
        break
      case 'clipSpeed':
        // "Slower" / "faster" multiply the clip's speed as it is when the turn applies.
        add(
          i,
          clipRecipe(i, (d, id) =>
            shotSpeed(d, id, i.factor, assets(), { relative: i.relative === true }),
          ),
        )
        break
      case 'clipMute':
        add(i, clipRecipe(i, muteShot))
        break
      case 'clipMove':
        add(
          i,
          clipRecipe(i, (d, id) => moveShot(d, id, i.to)),
        )
        break
      case 'keepOnly':
        add(i, (d, ch) =>
          ch.push(
            ...keepOnly(d, assets(), {
              ...(i.query ? { query: i.query } : {}),
              ...(i.media ? { media: i.media } : {}),
            }).changes,
          ),
        )
        break
      case 'bestFirst':
        if (bestClipId) {
          const id = bestClipId
          add(i, (d, ch) => ch.push(...moveToFront(d, id).changes))
        }
        break
      case 'length':
        if (i.direction === 'longer' || !actions.some((a) => a.op === 'length'))
          add(i, (d, ch) => {
            const n = retimeShots(d, i.direction === 'longer' ? 1.3 : 0.75, assets(), {
              videos: true,
            })
            if (n)
              ch.push(
                i.direction === 'longer'
                  ? 'Longer shots, a longer reel'
                  : 'Shorter shots, a shorter reel',
              )
          })
        break
      case 'cutEdge':
        add(i, (d, ch) => ch.push(...cutReelEdge(d, i.edge, i.seconds, assets()).changes))
        break
      case 'do':
        add(i, (d, ch) => ch.push(...runStep(d, i.step, world)))
        break
      case 'fit':
      case 'autoEdit':
      case 'edit':
      case 'music':
      case 'musicSet':
      case 'musicVolume':
      case 'correct':
      case 'more':
      case 'less':
      case 'undo':
      case 'redo':
      case 'revert':
        break
    }
  }
  if (track?.asset.duration) {
    const t = track
    // A reel cut on the old song's beats stays on the beat: its cuts move to the new song's.
    const onBeat = p.markers.some((m) => m.kind === 'beat') && musicClips(p).length > 0
    const length = actions.find((a) => a.op === 'length')
    const refit = !!length && keepsShots(p, length) && !world.pinned.size
    songs.push((d, ch) => {
      // Replaces the bed (never stacks) and keeps its volume; speech always ducks it.
      swapMusic(d, {
        asset: t.asset,
        assets: assets(),
        ...(t.start !== undefined ? { sourceStart: t.start } : {}),
        ...(hasSpeech ? { duck: true } : {}),
        ...(t.beats ? { beats: t.beats } : {}),
        ...(t.downbeats ? { downbeats: t.downbeats } : {}),
        retime: false,
      })
      const song = { beats: t.beats ?? t.asset.beats ?? [], downbeats: t.downbeats ?? [] }
      // The shots share the length asked for again, now on the beat of the new song. (Cuts
      // moved to a beat must not push the reel past that length either.)
      const cuts =
        // Clips given a length of their own keep it: the cuts stay where they were put.
        !refit && !world.pinned.size && song.beats.length && (syncNew || (onBeat && !hasSpeech))
          ? cutOnBeat(d, assets(), song)
          : 0
      if (length && (refit || reelLength(d) > length.seconds * SEC)) {
        const fill = growsTo(p, length, request)
        // "Under 10 s" on a reel of 6 s keeps it at 6 s.
        const most = length.seconds * SEC
        fitShotsTo(d, fill ? most : Math.min(most, reelLength(p)), assets(), { fill, song })
      }
      if (syncNew && !cuts && !refit) notes.push(NO_BEAT)
      ch.push(`Music: “${t.title}”`)
      if (cuts) ch.push(`${cuts} cuts moved to the new beat`)
    })
  }
  // Apply playback settings to the new bed when this turn also picked a track.
  for (const i of intents) {
    if (i.kind !== 'musicVolume' && i.kind !== 'musicSet') continue
    words.push((d, ch) => {
      try {
        if (i.kind === 'musicVolume') ch.push(...musicLevel(d, i.amount).changes)
        else ch.push(...applyMusicSetting(d, assets(), i.setting))
      } catch (err) {
        if (!(err instanceof OpError) || err.code !== 'no_music') throw err
        notes.push('The reel has no music yet: ask for some music first')
      }
    })
  }

  const recipes = [...shots, ...prepared, ...looks, ...songs, ...words]
  if (!recipes.length && !goal)
    return message('assistant', notes.join('. ') || 'Nothing to change.', { error: true })
  if (store.getState().project?.id !== projectId)
    throw new OpError('project_changed', 'The project was closed before the edit was ready')

  const label = `Chat: ${request.slice(0, 40)}`
  const changes: string[] = []
  let inverse: Patch[] = []
  const off = store.getState().subscribeChanges((c) => {
    if (c.source === 'dispatch' && c.label === label) inverse = [...c.inversePatches]
  })
  try {
    store.getState().dispatch(label, (draft) => {
      const d = draft as Project
      const failed: OpError[] = []
      const run = (list: Recipe[]) => {
        for (const r of list)
          try {
            r(d, changes)
          } catch (err) {
            // "No texts and under 10 seconds" on a reel without texts: the rest still runs.
            // (These are thrown before anything is touched.)
            if (!(err instanceof OpError)) throw err
            failed.push(err)
          }
      }
      const was = reelLength(d)
      // A whole new edit is made first: the order asked for is the order of its shots. What
      // comes on top is a change of that edit, whose sounds are held to its pictures.
      if (auto) keepToPicture(d, world.assets, () => run(prepared))
      // Music, texts and stickers keep to the picture when the turn changed its length.
      keepToPicture(d, world.assets, () => {
        run(auto ? [...shots, ...looks, ...songs] : [...shots, ...prepared, ...looks, ...songs])
        // Measured, not assumed: the reel is as long as asked, or the reason is given. Another
        // song on its own never changes the length.
        const now = reelLength(d)
        // Every clip was given a length ("equally" gives none): those count, not a total that
        // says otherwise. A total they nearly come to is met exactly (transitions overlap the
        // clips a little).
        const all = mainMediaClips(d).every((c) => world.pinned.has(c.id))
        const off = goal ? Math.abs(now - goal.seconds * SEC) : 0
        const other = all && clipLengths.some((c) => c.value) && !goal?.atMost && off > 0.7 * SEC
        const want =
          goal ??
          (songs.length && !shots.length && !prepared.length && !looks.length
            ? { seconds: was / SEC, atMost: false }
            : undefined)
        const short =
          want && !other
            ? meetGoal(d, want, world.assets, all ? new Set() : world.pinned)
            : undefined
        if (short) notes.push(short)
      })
      run(words)
      const after = reelLength(d)
      if (Math.abs(after - was) > 50_000)
        changes.push(`Length ${secondsOf(was)} → ${secondsOf(after)}`)
      if (failed.length && failed.length === recipes.length) throw failed[0]!
      notes.push(...failed.map((e) => e.message))
    })
  } finally {
    off()
  }
  const lines = [...new Set(changes)]
  // The turn is stored for "more" / "less" with each clip at its position after the turn: a
  // removal or a move in it renumbered the clips, and the follow-up means the same clip.
  const after = mainMediaClips(store.getState().project!)
  const stored = intents.map((i) => {
    if (!isClipIntent(i) || i.kind === 'removeClip') return i
    const at = after.findIndex((c) => c.id === clipIds.get(i))
    return at < 0 ? i : { ...i, index: at + 1 }
  }) as unknown as Record<string, unknown>[]
  // Compared as a whole too: a step can write the values that were there.
  if (!inverse.length || sameReel(p, store.getState().project!))
    return message(
      'assistant',
      // Ops that found nothing to do say why ("Clip 1 is already muted").
      [
        'Nothing needed changing.',
        ...new Set(changes.filter((l) => WHY_NOT.test(l)).map((l) => `${l}.`)),
        ...notes,
      ].join(' '),
      {
        intents: stored,
      },
    )
  if (track && musicMood) markLookMusic(intents, musicMood)
  const undoExpected = undoExpectations(store.getState().project!, inverse)
  const undo = JSON.stringify({ inverse, undoExpected }).length <= MAX_UNDO_BYTES
  // Things that did not happen ("no other track found") go in the text, not the change list.
  const misses = [...new Set(notes)]
  // A song that could not be had is not "done", and neither are cuts on its beat.
  const did = intents.filter(
    (i) =>
      !(syncNew && i.kind === 'edit' && i.action.op === 'beats' && notes.includes(NO_BEAT)) &&
      (track?.asset.duration ||
        !(i.kind === 'music' || (syncNew && i.kind === 'edit' && i.action.op === 'beats'))),
  )
  const said = did.map((i) =>
    i.kind === 'edit' && i.action.op === 'length'
      ? { ...i, action: actions.find((a) => a.op === 'length') ?? i.action }
      : i,
  )
  const done = !lines.length
    ? misses.length
      ? ''
      : 'Nothing needed changing.'
    : directed
      ? measured(lines)
      : said.length
        ? summary(said)
        : ''
  const text = [done, ...misses.map((n) => `${n}.`)].filter(Boolean).join(' ')
  return message('assistant', text, {
    changes: lines.slice(0, 40),
    intents: stored,
    label,
    ...(undo ? { undo: clone(inverse), undoExpected } : {}),
  })
}

/** Beats of a song just added; none when they cannot be found (the music is still added). */
const detectBeats = async (
  ctx: FlowContext,
  projectId: string,
  assetId: string,
): Promise<Partial<BeatTimes>> => {
  try {
    const { results } = await analyze(
      ctx,
      [assetId],
      beatsJob(projectId),
      readBeatTimes,
      cachedBeats,
      'Detecting beats',
      [0.7, 0.95],
    )
    return results[assetId] ?? {}
  } catch (err) {
    if (ctx.signal.aborted) throw err
    return {}
  }
}

const secondsOf = (us: Us): string => `${Math.round(us / 100_000) / 10} s`

/** When an intent runs: which shots play and for how long, how they look, or on top. */
const laneOf = (i: ChatIntent): 'shots' | 'looks' | 'words' => {
  switch (i.kind) {
    case 'removeClip':
    case 'clipTrim':
    case 'clipSpeed':
    case 'clipMute':
    case 'clipMove':
    case 'keepOnly':
    case 'bestFirst':
    case 'length':
    case 'cutEdge':
      return 'shots'
    case 'look':
    case 'brightness':
    case 'noZoom':
    case 'transitions':
      return 'looks'
    case 'do':
      // After a whole new edit its own cuts are the ones to change.
      return isStructural(i.step) ? (i.step.do === 'transition' ? 'looks' : 'shots') : 'words'
    default:
      return 'words'
  }
}

/** The answer after a directed edit: what was done, from the changes that really landed. */
const measured = (lines: readonly string[]): string => {
  const length = lines.find((l) => l.startsWith('Length '))
  const rest = lines.filter((l) => l !== length)
  const first = rest.slice(0, 3).map((l, k) => (k ? l.charAt(0).toLowerCase() + l.slice(1) : l))
  const more = rest.length - first.length
  return [
    first.length ? `${first.join(', ')}${more > 0 ? ` and ${more} more` : ''}.` : '',
    length ? `The reel is ${length.split(' → ')[1]} now.` : '',
  ]
    .filter(Boolean)
    .join(' ')
}

/** A length that suits the clips when none was asked for. */
export const autoSeconds = (p: Project): number => {
  const clips = mainMediaClips(p)
  if (clips.some(isVideo)) return Math.min(30, Math.max(5, Math.round(reelLength(p) / SEC)))
  const each = clips.length * 1.4
  return each <= 6 ? 5 : each <= 12 ? 10 : 15
}

/** How many clips the reel is of: a photo that is seen several times is one. */
const shownOf = (p: Project): number =>
  mainMediaClips(p).filter(
    (c, i, all) => c.type === 'video' || all.findIndex((x) => x.assetId === c.assetId) === i,
  ).length

/** Auto edit as one step of a chat turn. */
/** Ideas each reel has had in this session, newest first. */
const hadIdeas = new Map<string, string[]>()
/** How often another idea was asked for since the page was loaded. */
let asked = 0
const wishesOf = (request: string): string[] =>
  request.toLowerCase().split(/ ?[,.;!] ?| and (?:then )?/)

const autoRecipe = async (
  i: Extract<ChatIntent, { kind: 'autoEdit' }>,
  mood: MusicMood | undefined,
  o: SendOptions,
  deps: ChatDeps,
  ctx: FlowContext,
  request: string,
): Promise<{ recipe: Recipe; notes: string[]; goal?: LengthGoal }> => {
  const p = projectOf(deps.store)
  // A reel that was edited before keeps its length.
  const edited = mainMediaClips(p).some((c) => c.origin?.by === 'autoedit')
  const seconds = i.seconds ?? (edited ? Math.max(1, reelLength(p) / SEC) : autoSeconds(p))
  // "More creative": every time another idea, as long as there are any.
  const more = wantsAnother(request) || wishesOf(request).some(asksForCreative)
  // (One that was undone was seen as well.)
  const had = [...new Set([...ideasOf(p), ...(hadIdeas.get(p.id) ?? [])])]
  const { revision } = deps.store.getState().sync
  const result = await planAutoEdit(
    ctx,
    {
      // Another one each time, also after the app was closed: every edit is saved as a revision.
      ...(more ? { had, seed: revision + had.length + ++asked } : {}),
      target: seconds,
      vibe: i.style ?? 'natural',
      ...(i.style ? { look: true } : {}),
      words: request,
      language: spokenLanguage(p),
      llm: o.llm,
      ...(mood ? { music: { mood } } : {}),
      ...(o.packs ? { packs: o.packs } : {}),
    },
    { ...autoEditDeps, music: deps.music },
  )
  const variant = result.variants[0]
  if (!variant) throw new OpError('no_moments', 'No usable moments were found')
  for (const a of Object.values(result.assets))
    if (!deps.store.getState().assets[a.id]) deps.store.getState().upsertAsset(a)
  const choices = result.creativeChoices
  const idea = choices?.ideas.find((x) => x.id === choices.ideaId)
  const speech = !!variant.plan.captions
  const unread = speechNote(result)
  const missed = speech
    ? undefined
    : lookMissed(
        request,
        variant.plan.creative?.idea,
        result.notes.includes(UNREAD)
          ? 'unread'
          : result.notes.includes(UNCUT)
            ? 'uncut'
            : undefined,
      )
  return {
    recipe: (d, ch) => {
      assembleToLength(d, variant.plan, { ...result.assets, ...deps.store.getState().assets })
      ch.push(
        more && idea
          ? `New idea: ${idea.name}`
          : `${vibeById(result.style).label} edit of ${shownOf(d)} clips`,
      )
      if (idea) hadIdeas.set(p.id, [idea.id, ...had.filter((x) => x !== idea.id)])
      if (result.music) ch.push(`Music: “${result.music.title}”`)
    },
    notes: [
      ...(result.notes.includes('music library unavailable')
        ? ['The music library is not reachable right now']
        : []),
      ...(unread ? [unread.charAt(0).toUpperCase() + unread.slice(1)] : []),
      ...(missed ? [missed] : []),
    ],
    ...(i.seconds ? { goal: { seconds, atMost: speech } } : {}),
  }
}

/** One line for the turn. */
const summary = (intents: readonly ChatIntent[]): string => {
  // The creator's own words keep their capitals.
  const parts = intents.map((i) => {
    const s = describeIntent(i)
    return s.charAt(0).toLowerCase() + s.slice(1)
  })
  return `Done: ${parts.join(', ')}.`
}

/** Looks whose music change already happened in this session (no new track every "more"). */
const lookMusic = new Map<string, MusicMood>()
const lookMusicDone = (look: keyof typeof LOOKS): boolean =>
  lookMusic.get(chatStore.getState().projectId ?? '') === LOOKS[look].music
const markLookMusic = (intents: readonly ChatIntent[], mood: MusicMood) => {
  if (intents.some((i) => i.kind === 'look' || i.kind === 'music'))
    lookMusic.set(chatStore.getState().projectId ?? '', mood)
}

/** Undo the latest `count` active turns, or every one of them ("start over"). */
const undoTurns = (count: number | 'all', deps: ChatDeps): ChatMessage => {
  const turns = activeTurns(chatStore.getState().messages)
  const pick = count === 'all' ? turns : turns.slice(-Math.max(1, count))
  if (!pick.length)
    return message('assistant', 'There is nothing to undo from this chat.', { error: true })
  revertTurns(pick, deps)
  learnUndone(pick, chatStore.getState().messages, 1)
  const n = `${pick.length} change${pick.length === 1 ? '' : 's'}`
  return message(
    'assistant',
    count === 'all'
      ? `Back to how it was before the chat (${n} undone).`
      : pick.length === 1
        ? `Undid “${pick[0]!.label?.replace(/^Chat: /, '') ?? 'the last change'}”.`
        : `Undid the last ${n}.`,
    { reverts: pick.map((m) => m.id) },
  )
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** The applied turn whose message shares the most words with `match` (the latest on a tie). */
export const turnAbout = (
  messages: readonly ChatMessage[],
  match: string,
): ChatMessage | undefined => {
  const want = new Set(wordsOf(match))
  let best: ChatMessage | undefined
  let most = 0
  for (const m of activeTurns(messages)) {
    const asked = messages[messages.indexOf(m) - 1]
    const said = new Set(wordsOf(asked?.role === 'user' ? asked.text : (m.label ?? '')))
    const score = [...want].filter((w) => said.has(w)).length
    if (score > 0 && score >= most) [best, most] = [m, score]
  }
  return best
}

/**
 * "Undo the length change but keep the text": one earlier turn taken back. When later turns
 * built on it, everything from it on is taken back and the later turns are made again.
 */
const undoEarlier = async (
  match: string,
  o: SendOptions,
  deps: ChatDeps,
  ctx: FlowContext,
): Promise<ChatMessage> => {
  const messages = chatStore.getState().messages
  const turns = activeTurns(messages)
  const turn = turnAbout(messages, match)
  const later = turn ? turns.slice(turns.indexOf(turn) + 1) : []
  if (!turn || !later.length) return undoTurns(1, deps)
  const said = `Undid “${turn.label?.replace(/^Chat: /, '') ?? match}” and kept the rest.`
  try {
    revertTurns([turn], deps)
    return message('assistant', said, { reverts: [turn.id] })
  } catch (err) {
    if (!(err instanceof OpError)) throw err
  }
  const again = later.flatMap((t) => (t.intents ?? []) as unknown as ChatIntent[])
  const all = [turn, ...later]
  revertTurns(all, deps)
  const done = await applyIntents(said, again, o, deps, ctx, true)
  return {
    ...done,
    text: done.error ? `${said} ${done.text}` : said,
    reverts: all.map((t) => t.id),
  }
}

/**
 * The turn "redo" brings back: the latest undone turn, unless a newer change was made
 * since (as in any editor, a new edit ends the redo).
 */
export const redoTarget = (messages: readonly ChatMessage[]): ChatMessage | undefined => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role !== 'assistant' || m.error || !m.undo?.length) continue
    return m.undone && m.intents?.length ? m : undefined
  }
  return undefined
}

/** Redo: the latest undone turn's intents, applied again as a new turn. */
const redoTurn = async (o: SendOptions, deps: ChatDeps, ctx: FlowContext): Promise<ChatMessage> => {
  const messages = chatStore.getState().messages
  const turn = redoTarget(messages)
  if (!turn) return message('assistant', 'There is nothing to redo.', { error: true })
  const intents = normalizeIntents(
    (turn.intents as unknown as ChatIntent[]).map((i) => intentToRaw(i)),
  )
  const asked = turn.label?.replace(/^Chat: /, '') ?? 'the last change'
  // A length or a step planned by the model runs as exactly as it did the first time.
  const exact = intents.some((i) => i.kind === 'do' || i.kind === 'fit')
  return applyIntents(asked, intents, o, deps, ctx, exact)
}

/**
 * "No, I meant…": the latest turn is undone, then the corrected ask runs: the intents that
 * came with the correction, or (with only a clip named) the latest turn's one-clip asks on
 * that clip ("slow down clip 3" → "no, the second one" slows down clip 2).
 */
const correctTurn = async (
  request: string,
  correction: Extract<ChatIntent, { kind: 'correct' }>,
  asked: ChatIntent[],
  o: SendOptions,
  deps: ChatDeps,
  ctx: FlowContext,
  directed = false,
): Promise<ChatMessage> => {
  const messages = chatStore.getState().messages
  const last = activeTurns(messages).at(-1)
  let next = asked
  if (!next.length && correction.index !== undefined) {
    const before = (last?.intents ?? []) as unknown as ChatIntent[]
    next = before.filter(isClipIntent).map((i) => ({ ...i, index: correction.index! }))
    if (!next.length)
      return message(
        'assistant',
        last
          ? 'The last change was not about one clip. Say what to do with it, e.g. “slow down clip 2”.'
          : 'There is no change to correct yet. Say what to do, e.g. “slow down clip 2”.',
        { error: true },
      )
  }
  if (!last) return applyIntents(request, next, o, deps, ctx)
  // The wrong reading was a miss: the learning log keeps it.
  learnUndone([last], messages, 1)
  revertTurns([last], deps)
  try {
    const reply = await applyIntents(request, next, o, deps, ctx, directed)
    return { ...reply, reverts: [last.id] }
  } catch (err) {
    if (ctx.signal.aborted) throw err
    return message(
      'assistant',
      `Undid “${last.label?.replace(/^Chat: /, '') ?? 'the last change'}”, but: ${describeError(err)}`,
      { error: true, reverts: [last.id] },
    )
  }
}

/** Whether what a turn changed is still as it left it, so its undo step fits. */
const fits = (p: Project, turn: ChatMessage): boolean =>
  !!turn.undoExpected?.length &&
  turn.undoExpected.every(
    ({ path, value }) => undoValue(path.reduce<unknown>(childAt, p)) === value,
  )

/**
 * Reverts turns (newest first) and marks them undone: back in the history when nothing else was
 * changed since (what came before the chat, an Auto edit, is the last step again), else as one
 * new undo step. Throws when the reel changed since in a way the patches no longer fit.
 */
const revertTurns = (turns: readonly ChatMessage[], deps: ChatDeps): void => {
  const store = deps.store
  const label =
    turns.length === 1 ? `Undo ${turns[0]!.label ?? 'chat change'}` : 'Undo chat changes'
  const without = (from: Project): Project => {
    let next = from
    for (const turn of turns.toReversed()) {
      if (!fits(next, turn))
        throw new OpError(
          'cannot_undo',
          'The reel changed after this turn. Use the editor history.',
        )
      next = applyPatches(next, turn.undo as Patch[])
    }
    return next
  }
  const shown = store.getState().project
  if (!shown || !store.getState().undoTo(without(shown)))
    store.getState().dispatch(label.slice(0, 60), (d) => {
      const next = without(d as Project)
      if (next !== d) Object.assign(d, next)
      if (validateProject(d as Project).length)
        throw new OpError(
          'cannot_undo',
          'The reel changed too much since; use Undo in the top bar instead',
        )
    })
  const projectId = store.getState().project?.id ?? ''
  for (const t of turns) {
    replace({ ...t, undone: true })
    void deps.host.patch(projectId, t.id, { undone: true }).catch(() => undefined)
  }
  const unsent = owed.get(projectId)
  if (unsent) {
    const undone = new Set(turns.map((t) => t.id))
    const now = unsent.map((m) => (undone.has(m.id) ? { ...m, undone: true } : m))
    owed.set(projectId, now)
    void keep(deps, projectId, now)
  }
}

/** The Undo button on one turn. */
export const undoTurn = (id: string, deps: ChatDeps = defaultDeps()): void => {
  const turn = chatStore.getState().messages.find((m) => m.id === id)
  if (!turn?.undo?.length || turn.undone) return
  try {
    revertTurns([turn], deps)
    learnUndone([turn], chatStore.getState().messages, 0)
    toast('Change undone', { tone: 'success' })
  } catch (err) {
    toast.error('Could not undo', describeError(err))
  }
}
