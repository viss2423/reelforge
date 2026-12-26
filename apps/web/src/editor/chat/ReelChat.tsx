/**
 * Reel chat panel: talk to the editor about the reel ("more cinematic", "brighter", "put the
 * best shot first", "add text “Thanks for watching” at the end"). Each answer lists what
 * changed with an Undo for that turn; the preview updates as soon as the edit lands.
 *
 * This is the app's one AI: in AI mode it is the whole editor under the preview, in Pro mode
 * the AI tool opens it. The composer is always at the bottom, under a row of shortcuts (Auto
 * edit, Length, Music, Captions, Tools) that do the usual things without typing; ideas fill
 * the room above until the conversation starts. Clips
 * nobody edited yet start with the Auto edit card. A reply that needs an answer (which text?
 * what should it say?) or did nothing offers one-tap chips of its own, and the tool that
 * does the job when chat can't ("Open Stickers").
 *
 * In Pro mode phones dock it under the preview (see panels/DockPanel.tsx) and the desktop
 * shows it in the inspector column.
 */
import {
  isUntouched,
  reelLength,
  type ChatChip,
  type ChatMessage,
  type Project,
} from '@reelforge/core'
import {
  ArrowUp,
  ArrowUpLeft,
  Check,
  CornerDownRight,
  Info,
  Plus,
  RotateCcw,
  Square,
  X,
} from 'lucide-react'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { api } from '@/api/index.ts'
import { Button } from '@/components/Button.tsx'
import { LengthPicker } from '@/components/LengthPicker.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { cn } from '@/lib/cn.ts'
import { useKeyboardOpen } from '@/lib/keyboard.ts'
import { haptic } from '@/lib/haptics.ts'
import { useIsDesktop } from '@/lib/useMediaQuery.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useLostClips } from '@/state/imports.ts'
import { locateClip, useEditor, useSelectedClip } from '@/state/selectors.ts'
import { chatListHeight, MEDIA_PANEL } from '../layout.ts'
import { goOnWithout } from '../panels/ai/autoedit/host.ts'
import { pendingAutoEdit } from '../panels/ai/autoedit/session.ts'
import { useImporting } from '../ImportBar.tsx'
import { useReel } from '@/state/reels.ts'
import { AutoEditCard, AutoEditRow, useLlmInstalled } from '../panels/ai/AiAssistant.tsx'
import { TaskStrip } from '../panels/ai/TaskStrip.tsx'
import { useAnyAiRunning } from '../panels/ai/tasks.ts'
import { requestAiTool } from '../panels/ai/pendingTool.ts'
import { usePacksData } from '../panels/hooks.ts'
import { mainMediaClips } from '../panels/model/draft.ts'
import { isClipPanel, ROOT_PANEL } from '../panels/panelIds.ts'
import { clipPanelApplies } from '../panels/registry.tsx'
import {
  cancelChat,
  loadChat,
  resumeChat,
  pendingChatText,
  sendChat,
  suggestionsFor,
  undoTurn,
  useChat,
} from './chat.ts'
import { AutoEditSummary } from './AutoEditResult.tsx'
import { TrendRow } from './TrendRow.tsx'
import { MAX_MESSAGE } from './director.ts'
import { keepUnsentWords, unsentWords } from '@/state/unsentWords.ts'
import { alternativeFor, mergeChips, selectionChips, type Alternative } from './context.ts'

const CHIP =
  'inline-flex min-h-11 max-w-full shrink-0 items-center rounded-md bg-surface-2 px-3.5 py-1.5 text-left text-small text-fg [overflow-wrap:anywhere] transition-colors duration-100 hover:bg-surface-3 disabled:opacity-50'

function Chips({
  chips,
  onChip,
  disabled,
  testId,
  className,
  label,
  rows = false,
}: {
  rows?: boolean
  chips: readonly ChatChip[]
  onChip: (c: ChatChip) => void
  disabled: boolean
  testId: string
  className?: string
  label: string
}) {
  if (!chips.length) return null
  return (
    <div
      className={cn(
        'flex gap-2',
        rows && 'flex-col gap-0 divide-y divide-line border-b border-line',
        className,
      )}
      aria-label={label}
      role="group"
    >
      {chips.map((c) => (
        <button
          key={c.label}
          type="button"
          disabled={disabled}
          onClick={() => onChip(c)}
          className={
            rows
              ? 'flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left text-small font-medium text-fg [overflow-wrap:anywhere] hover:text-muted disabled:opacity-50'
              : CHIP
          }
          data-testid={testId}
        >
          {c.label}
          {rows && <ArrowUpLeft size={16} aria-hidden className="shrink-0 text-muted" />}
        </button>
      ))}
    </div>
  )
}

/** "What changed" under a turn that edited: one line per change, and its Undo. */
function Changes({ m }: { m: ChatMessage }) {
  const changes = m.changes ?? []
  const canUndo = !!m.undo?.length && !m.undone
  if (!changes.length && !canUndo && !m.undone) return null
  return (
    <div className={cn('flex flex-col gap-1', m.undone && 'opacity-70')}>
      <div className="flex min-h-8 items-center gap-2">
        <span className="flex-1 text-overline text-muted">
          {changes.length === 1 ? '1 change' : `${changes.length} changes`}
        </span>
        {canUndo ? (
          <button
            type="button"
            onClick={() => undoTurn(m.id)}
            data-testid="chat-undo"
            className="relative inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-small font-medium text-fg transition-colors duration-100 before:absolute before:-inset-1.5 before:content-[''] hover:bg-surface-3"
          >
            <RotateCcw size={14} aria-hidden />
            Undo
          </button>
        ) : m.undone ? (
          <span
            className="inline-flex h-8 items-center rounded-full px-3 text-small text-muted"
            data-testid="chat-undone"
          >
            Undone
          </span>
        ) : null}
      </div>
      {changes.length > 0 && (
        <ul
          className="flex flex-col gap-1.5 text-small text-fg"
          aria-label="What changed"
          data-testid="chat-changes"
        >
          {changes.map((c) => (
            <li key={c} className="flex items-start gap-2">
              <Check
                size={14}
                strokeWidth={2.5}
                aria-hidden
                className={cn('mt-0.5 shrink-0', m.undone ? 'text-subtle' : 'text-fg')}
              />
              <span
                className={cn(
                  'min-w-0 [overflow-wrap:anywhere]',
                  m.undone && 'text-muted line-through',
                )}
              >
                {c}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Turn({
  m,
  onChip,
  busy,
  latest,
  alternative,
  onAlternative,
}: {
  m: ChatMessage
  onChip: (c: ChatChip) => void
  busy: boolean
  latest: boolean
  /** The tool that does what this reply couldn't (latest reply only). */
  alternative?: Alternative
  onAlternative: (a: Alternative) => void
}) {
  if (m.role === 'user')
    return (
      <li className="flex justify-end" data-testid="chat-user">
        <p className="max-w-[85%] rounded-md bg-surface-2 px-3.5 py-2 text-fg whitespace-pre-wrap [overflow-wrap:anywhere]">
          {m.text}
        </p>
      </li>
    )
  const offers = latest && ((m.chips?.length ?? 0) > 0 || alternative)
  return (
    <li
      className="flex min-w-0 flex-col gap-2.5"
      data-testid="chat-reply"
      data-error={m.error ? 'true' : undefined}
      data-undone={m.undone ? 'true' : undefined}
    >
      <p className={cn('flex items-start gap-2', m.error ? 'text-muted' : 'text-fg')}>
        {m.error && <Info size={18} aria-hidden className="mt-px shrink-0 text-muted" />}
        <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</span>
      </p>
      <Changes m={m} />
      {/* Answers and alternatives stay tappable on the latest reply only. */}
      {offers && (
        <div className="flex flex-wrap gap-2">
          {alternative && (
            <button
              type="button"
              onClick={() => onAlternative(alternative)}
              data-testid="chat-alternative"
              className="inline-flex min-h-11 max-w-full shrink-0 items-center gap-1.5 rounded-md bg-surface-2 px-3.5 text-small font-medium text-fg transition-colors duration-100 hover:bg-surface-3"
            >
              <CornerDownRight size={15} aria-hidden />
              {alternative.label}
            </button>
          )}
          {m.chips && (
            <Chips
              chips={m.chips}
              onChip={onChip}
              disabled={busy}
              testId="chat-reply-chip"
              className="contents"
              label="Answers"
            />
          )}
        </div>
      )}
    </li>
  )
}

/** The turn in progress: what it is doing, how far along, and Stop. */
function Busy() {
  const busy = useChat((s) => s.busy)
  if (!busy) return null
  return (
    <li className="flex flex-col gap-2 pr-6" data-testid="chat-busy">
      <span className="flex items-center gap-2.5 text-muted">
        <Spinner size={16} className="shrink-0 text-fg" />
        <span className="min-w-0 truncate" role="status">
          {busy.message}…
        </span>
      </span>
      {busy.progress > 0 && (
        <span
          role="progressbar"
          aria-label={busy.message}
          aria-valuenow={Math.round(Math.min(1, busy.progress) * 100)}
          className="h-1 w-full overflow-hidden rounded-full bg-surface-3"
        >
          <span
            className="block h-full rounded-full bg-accent transition-[width] duration-300"
            style={{ width: `${Math.round(Math.min(1, busy.progress) * 100)}%` }}
          />
        </span>
      )}
    </li>
  )
}

/** Nothing but clips on the timeline: no cut, song, text or look yet. */
export const isUnedited = (p: Project): boolean => mainMediaClips(p).length > 0 && isUntouched(p)

/** What the chat shows before the first message, by how far the reel is. */
function Start({
  project,
  compact,
  onOptions,
}: {
  project: Project | null
  /** One row per state (phones): the picture needs the room. */
  compact: boolean
  onOptions: () => void
}) {
  const running = useAnyAiRunning()
  const sending = useImporting(project?.id)
  const owed = useLostClips(project?.id) > 0
  const reel = useReel(project?.id)
  // The host can have the last clip before its answer is here.
  const importing = sending && reel?.state !== 'working'
  const queued =
    !!project && (reel?.state === 'waiting' || pendingAutoEdit(project.id) !== undefined)
  // Nothing is on its way any more: what it waits for, and the way on. (A reel that is there
  // and only takes in a late clip does not wait: the bar above tells of the others.)
  const waits = !sending && reel?.state === 'waiting' && (!project || isUntouched(project))
  const missing = (waits && reel.clips?.missing.length) || 0
  if (missing)
    return (
      <li className="flex items-center gap-3 py-1" data-testid="chat-waits">
        <p className={cn('min-w-0 flex-1', compact ? 'text-headline' : 'text-title')}>
          Your reel waits for {missing === 1 ? '1 clip' : `${missing} clips`}
        </p>
        {!!reel?.clips?.there && (
          <Button className="shrink-0" onClick={() => goOnWithout(reel.projectId)}>
            Make it without
          </Button>
        )}
      </li>
    )
  // The bar above counts them in. An edit asked for on Home starts by itself after that.
  if (importing || (queued && (owed || isUnedited(project))))
    return (
      <li className="py-1" data-testid="chat-importing">
        <p className={compact ? 'text-headline' : 'text-title'}>
          {queued ? 'Your reel is next' : 'Adding your clips'}
        </p>
      </li>
    )
  if (!project || mainMediaClips(project).length === 0)
    return compact ? null : (
      <li className="flex flex-col items-start gap-3 py-1">
        <p className="text-title">Add photos or videos</p>
        <Button
          variant="primary"
          icon={<Plus size={18} />}
          onClick={() => editorStore.getState().setActivePanel(MEDIA_PANEL)}
          data-testid="chat-add-first"
        >
          Add clips
        </Button>
      </li>
    )
  if (isUnedited(project) && !running)
    return (
      <li className="flex min-w-0 flex-col gap-4 py-1" data-testid="chat-first-edit">
        {compact ? <AutoEditRow onOptions={onOptions} /> : <AutoEditCard />}
        <TrendRow />
      </li>
    )
  if (compact)
    return (
      <li className="flex min-w-0 flex-col gap-3 empty:hidden [@media(max-height:800px)]:hidden">
        <AutoEditSummary />
        <TrendRow />
      </li>
    )
  return (
    <li className="flex min-w-0 flex-col gap-4 pt-1">
      <p className="text-headline">Some ideas</p>
      <TrendRow />
    </li>
  )
}

type Tray = 'auto' | 'length'

function Shortcut({
  label,
  open,
  onClick,
  disabled,
}: {
  label: string
  open?: boolean
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={open}
      data-testid={`chat-tool-${label.toLowerCase().replaceAll(' ', '-')}`}
      className={cn(
        'flex min-h-11 min-w-11 items-center justify-center px-2 text-[0.9375rem] whitespace-nowrap transition-colors duration-100 disabled:text-subtle disabled:opacity-60',
        open
          ? 'font-semibold text-fg underline decoration-2 underline-offset-8'
          : 'font-medium text-fg hover:text-muted',
      )}
    >
      <span>{label}</span>
    </button>
  )
}

/** The choices behind a shortcut, right above the composer. */
function TrayBox({
  label,
  onClose,
  children,
}: {
  label: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-testid="chat-tray"
      className="panels-enter relative min-h-0 max-h-[calc(var(--rf-app-h,100dvh)*0.6)] shrink-0 overflow-y-auto overscroll-contain px-4 pt-2 pb-3 [@media(max-height:800px)]:py-1"
    >
      <div className="-mt-1 mb-1 flex h-11 [@media(max-height:800px)]:mb-0 items-center justify-between">
        <h3 className="font-display text-headline">{label}</h3>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="-mr-2 grid size-11 place-items-center rounded-full text-muted hover:text-fg"
        >
          <X size={18} aria-hidden />
        </button>
      </div>
      {children}
    </div>
  )
}

function LengthTray({ project, onApply }: { project: Project; onApply: (s: number) => void }) {
  const now = Math.round(reelLength(project) / 100_000) / 10
  const [seconds, setSeconds] = useState(() => (now >= 1 ? Math.min(180, now) : 10))
  return (
    <div className="flex flex-col gap-3">
      <LengthPicker label="Reel length" value={seconds} onChange={setSeconds} />
      <Button
        variant="primary"
        block
        disabled={seconds === now}
        onClick={() => onApply(seconds)}
        data-testid="length-apply"
      >
        {seconds === now ? `It is ${now} s now` : `Make it ${seconds} s`}
      </Button>
    </div>
  )
}

const NO_MESSAGES: ChatMessage[] = []

/**
 * Scrolls to the newest messages. Where the list is only as tall as it needs to be (`trim`) it
 * gives up what would show a slice of an older message, so it starts with a whole one; an
 * answer longer than the list starts at its first line.
 */
const showLatest = (el: HTMLElement, trim: boolean) => {
  el.scrollTop = el.scrollHeight
  const room = el.clientHeight
  if (!room || !trim || el.scrollHeight <= room + 1) return
  const items = [...el.children].filter((c) => c.clientHeight > 0)
  const box = el.getBoundingClientRect()
  /** How far an item's top is above the end of the list, with a little air. */
  const fromEnd = (c: Element) =>
    el.scrollHeight - (c.getBoundingClientRect().top - box.top + el.scrollTop) + 4
  const reply = items.findLast(
    (c) => c.querySelector('[data-testid=chat-reply]') ?? c.matches('[data-testid=chat-reply]'),
  )
  if (reply && fromEnd(reply) > room) {
    el.scrollTop = el.scrollHeight - fromEnd(reply)
    return
  }
  const first = items.find((c) => fromEnd(c) <= room)
  if (first) el.style.setProperty('--rf-turn', `${Math.ceil(fromEnd(first))}px`)
  el.scrollTop = el.scrollHeight
}

const LIST_MAX = { low: undefined, fit: chatListHeight('fit'), high: chatListHeight('high') }
const REACHES: readonly Reach[] = ['low', 'fit', 'high']
/** Travel (px) that takes the conversation one step further up or down. */
const STEP_PX = 48

/**
 * The bar above the conversation: drag it up to read more, down to put the conversation
 * away, or tap it to go between the two. While a finger is on it the chat lies over the
 * preview and the layout settles once on release, like the panels do (DockPanel).
 */
function useChatDrag(reach: Reach, setReach: (r: Reach) => void) {
  const sheet = useRef<HTMLElement>(null)
  const start = useRef<{ y: number; h: number; dy: number } | null>(null)
  const [height, setHeight] = useState<number | null>(null)
  const end = () => {
    const s = start.current
    start.current = null
    setHeight(null)
    const parent = sheet.current?.parentElement
    if (parent) parent.style.minHeight = ''
    if (!s) return
    const at = REACHES.indexOf(reach)
    if (Math.abs(s.dy) < 4) return setReach(reach === 'fit' ? 'high' : 'fit')
    if (Math.abs(s.dy) < STEP_PX / 2) return
    const steps = s.dy < -3 * STEP_PX || s.dy > 3 * STEP_PX ? 2 : 1
    const next = REACHES[Math.max(0, Math.min(2, at - Math.sign(s.dy) * steps))]!
    if (next !== reach) {
      haptic(6)
      setReach(next)
    }
  }
  const handle = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      const el = sheet.current
      if (e.button !== 0 || !el) return
      e.currentTarget.setPointerCapture(e.pointerId)
      start.current = { y: e.clientY, h: el.offsetHeight, dy: 0 }
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const s = start.current
      const el = sheet.current
      if (!s || !el) return
      s.dy = e.clientY - s.y
      // The room it had stays taken, so the preview keeps its size until the end.
      if (el.parentElement) el.parentElement.style.minHeight = `${s.h}px`
      setHeight(Math.max(STEP_PX * 2, Math.min(s.h - s.dy, innerHeight * 0.75)))
    },
    onPointerUp: end,
    onPointerCancel: end,
  }
  return {
    handle,
    sheet,
    dragging: height !== null,
    sheetStyle: height === null ? undefined : { height },
  }
}

/** How much of the conversation shows (phones): none, as fits the picture, most of it. */
type Reach = 'low' | 'fit' | 'high'

/** An on-screen keyboard is up. */
const typing = (): boolean => document.documentElement.hasAttribute('data-keyboard')
const onButton = (t: EventTarget): boolean => t instanceof Element && !!t.closest('button')

export function ReelChat({
  grow = false,
  onTray,
}: {
  /** Takes the height of what is in it, up to what the picture leaves (AI mode on phones). */
  grow?: boolean
  onTray?: (open: boolean) => void
}) {
  const project = useEditor((s) => s.project)
  const assets = useEditor((s) => s.assets)
  const selected = useSelectedClip()
  const trackKind = useEditor((s) =>
    selected ? locateClip(s.project, selected.id)?.track.kind : undefined,
  )
  const projectId = project?.id
  const messages = useChat((s) => (s.projectId === projectId ? s.messages : NO_MESSAGES))
  const status = useChat((s) => s.status)
  const busy = useChat((s) => !!s.busy)
  const saving = useChat((s) => s.busy?.saving === true)
  const llm = useLlmInstalled()
  const packs = usePacksData()
  const [q, setQ] = useState(() => {
    const text = pendingChatText.value
    pendingChatText.value = ''
    return text || unsentWords(projectId)
  })
  useEffect(() => keepUnsentWords(projectId, q), [projectId, q])
  const list = useRef<HTMLUListElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const [tray, setTrayState] = useState<Tray | null>(null)
  const setTray = (t: Tray | null) => {
    setTrayState(t)
    onTray?.(t !== null)
  }
  const phone = !useIsDesktop()
  const [reach, setReach] = useState<Reach>('fit')
  const { handle, dragging, sheetStyle, sheet } = useChatDrag(reach, setReach)
  const media = useEditor((x) => (x.project ? mainMediaClips(x.project).length : 0))
  const hasCaptions = (project?.captions?.words.length ?? 0) > 0
  const fresh = messages.length === 0
  // Asks about the selection first, then chips for the reel as it is now (they follow every
  // turn and every manual edit).
  const suggestions = useMemo(
    () =>
      project
        ? mergeChips(selectionChips(project, selected), suggestionsFor(project, assets, messages))
        : [],
    [project, assets, messages, selected],
  )
  const last = messages.at(-1)
  // When the latest reply did nothing, the tool that does it (one tap).
  const alternative = useMemo(() => {
    if (!last || last.role !== 'assistant' || !last.error || last.undo?.length) return undefined
    const request = messages.findLast((m) => m.role === 'user')?.text
    const alt = request ? alternativeFor(request, selected) : undefined
    if (alt?.panel && isClipPanel(alt.panel) && !clipPanelApplies(alt.panel, selected, trackKind))
      return undefined
    return alt
  }, [last, messages, selected, trackKind])

  useEffect(() => {
    if (projectId) void loadChat(projectId)
  }, [projectId])
  // A message this reel was left with is answered now.
  const mine = useChat((s) => s.projectId === projectId)
  useEffect(() => {
    if (!projectId || !mine || (status !== 'ready' && status !== 'error')) return
    void resumeChat(projectId, { llm: llm !== false, ...(packs ? { packs } : {}) })
    // Once for each opening of the conversation.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, mine, status])
  // Opening a photo edit shouldn't load a multi-GB model. Warm it as typing starts.
  const composing = q.length > 0
  useEffect(() => {
    if (llm && composing) void api.warmAi(false, true)
  }, [llm, composing])
  // The box grows with the message, up to five lines.
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 136)}px`
  }, [q])
  // Keep the newest message in view.
  const keyboard = useKeyboardOpen()
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    el.style.removeProperty('--rf-turn')
    el.scrollTop = 0
    if (messages.length || busy) showLatest(el, grow)
  }, [messages.length, busy, grow, reach, keyboard, dragging, tray])

  const send = (text: string) => {
    if (!text.trim() || busy) return
    // On an iPhone the keyboard covers half the app: put it away to show the edit.
    if (typing()) input.current?.blur()
    setQ('')
    setTray(null)
    // The answer should be seen, however far the conversation was put away.
    if (reach === 'low') setReach('fit')
    void sendChat(text, {
      // (Not known yet is not "no": asking a host without the model falls back by itself.)
      llm: llm !== false,
      ...(packs ? { packs } : {}),
    })
  }
  const chip = (c: ChatChip) => {
    const start = c.fill
    if (start === undefined) return send(c.send ?? c.label)
    // The chip starts the request; the creator types the rest.
    setQ(start)
    const el = input.current
    if (!el) return
    el.focus()
    requestAnimationFrame(() => el.setSelectionRange(start.length, start.length))
  }
  const openAlternative = (a: Alternative) => {
    const s = editorStore.getState()
    if (a.aiTool) requestAiTool(a.aiTool)
    else if (a.panel) s.setActivePanel(a.panel)
    s.setActiveTool(null)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    send(q)
  }
  // Enter sends, Shift+Enter starts a new line.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    send(q)
  }
  const openPanel = (panel: string) => {
    setTray(null)
    editorStore.getState().setActivePanel(panel)
  }
  const toggle = (t: Tray) => setTray(tray === t ? null : t)
  const talking = grow && (!fresh || busy) && !tray

  return (
    <section
      ref={sheet}
      aria-label="Reel chat"
      className={cn(
        'flex min-h-0 min-w-0 flex-1 flex-col',
        grow && 'bg-surface pb-safe',
        dragging && 'absolute inset-x-0 bottom-0 z-30 hairline-t',
      )}
      style={sheetStyle}
      data-testid="reel-chat"
      // With the keyboard up, pressing a button would take the focus from the field, the
      // keyboard would go and the button would move away under the finger. The press leaves the
      // focus alone; the tap, once it has landed, puts the keyboard away.
      onMouseDown={(e) => {
        if (typing() && onButton(e.target)) e.preventDefault()
      }}
      onClickCapture={(e) => {
        if (typing() && onButton(e.target)) input.current?.blur()
      }}
    >
      {talking && (
        <div
          {...handle}
          data-testid="chat-handle"
          className="relative h-4 shrink-0 cursor-grab touch-none select-none before:absolute before:inset-x-0 before:top-0 before:-bottom-7 before:z-10 before:mx-auto before:w-40 before:content-[''] active:cursor-grabbing"
        >
          <span aria-hidden className="mx-auto mt-2 block h-1 w-9 rounded-full bg-line-strong" />
        </div>
      )}
      <ul
        ref={list}
        className={cn(
          'flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-4 empty:hidden',
          grow && !dragging ? 'shrink' : 'flex-1',
          grow && fresh && !busy ? 'gap-2 pt-3' : 'pt-1 pb-3',
          tray && 'max-lg:hidden',
          talking && !dragging && reach === 'low' && 'hidden',
        )}
        style={
          talking && !dragging
            ? { maxHeight: `min(${LIST_MAX[reach] ?? '0px'}, var(--rf-turn, 100dvh))` }
            : undefined
        }
        aria-live="polite"
      >
        {fresh && status !== 'loading' && (
          <Start project={project} compact={phone} onOptions={() => setTray('auto')} />
        )}
        {fresh && status !== 'loading' && media > 0 && project && !isUnedited(project) && (
          <li className="min-w-0">
            <Chips
              chips={suggestions.slice(0, 4)}
              onChip={chip}
              disabled={busy}
              testId="chat-suggestion"
              rows={!phone}
              className={phone ? 'no-scrollbar -mx-4 overflow-x-auto px-4' : undefined}
              label="Suggestions"
            />
          </li>
        )}
        {messages.map((m) => (
          <Turn
            key={m.id}
            m={m}
            onChip={chip}
            busy={busy}
            latest={m.id === last?.id}
            alternative={m.id === last?.id ? alternative : undefined}
            onAlternative={openAlternative}
          />
        ))}
        <Busy />
      </ul>
      <div
        className={cn(
          'flex max-h-full shrink-0 flex-col gap-1 overflow-y-auto pt-1',
          grow ? 'pb-1' : 'pb-3',
        )}
      >
        <TaskStrip className="px-3" />
        {tray === 'auto' && project && (
          <TrayBox label="Auto edit" onClose={() => setTray(null)}>
            <AutoEditCard onStart={() => setTray(null)} />
          </TrayBox>
        )}
        {tray === 'length' && project && (
          <TrayBox label="Length" onClose={() => setTray(null)}>
            <LengthTray project={project} onApply={(s) => send(`make it ${s} seconds`)} />
          </TrayBox>
        )}
        {/* Ideas for whatever is selected; before the first message they are above. */}
        {!tray && media > 0 && !fresh && selected && project && !isUnedited(project) && (
          <Chips
            chips={suggestions}
            onChip={chip}
            disabled={busy}
            testId="chat-suggestion"
            className="no-scrollbar shrink-0 overflow-x-auto px-3"
            label="Suggestions"
          />
        )}
        <div
          role="group"
          aria-label="Shortcuts"
          className="flex shrink-0 justify-between px-2.5 keyboard:hidden"
        >
          <Shortcut
            label="Auto edit"
            open={tray === 'auto'}
            disabled={busy || !media}
            onClick={() => toggle('auto')}
          />
          <Shortcut
            label="Length"
            open={tray === 'length'}
            disabled={busy || !media}
            onClick={() => toggle('length')}
          />
          <Shortcut label="Music" onClick={() => openPanel(ROOT_PANEL.audio)} />
          <Shortcut
            label="Captions"
            disabled={busy || !media}
            onClick={() => (hasCaptions ? openPanel(ROOT_PANEL.captions) : send('add captions'))}
          />
          <Shortcut label="Tools" onClick={() => openPanel(ROOT_PANEL.ai)} />
        </div>
        <form
          onSubmit={submit}
          className={cn(
            'mx-3 flex shrink-0 items-end rounded-md bg-surface-2 focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-fg',
            // A tray's own buttons are the answer while it is open.
            tray && 'max-lg:hidden',
          )}
        >
          <button
            type="button"
            aria-label="Add photos or videos"
            title="Add photos or videos"
            onClick={() => openPanel(MEDIA_PANEL)}
            data-testid="chat-add"
            className="grid size-11 shrink-0 place-items-center rounded-md text-fg transition-colors duration-100 hover:bg-surface-3"
          >
            <Plus size={22} strokeWidth={2} aria-hidden />
          </button>
          <textarea
            ref={input}
            rows={1}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={
              selected?.type === 'text'
                ? 'What about this text?'
                : selected
                  ? 'What about this clip?'
                  : 'What should change?'
            }
            aria-label="Message"
            data-testid="chat-input"
            enterKeyHint="send"
            autoComplete="off"
            maxLength={MAX_MESSAGE}
            className="no-scrollbar min-h-11 min-w-0 flex-1 resize-none bg-transparent px-1 py-2.5 text-base leading-6 text-fg outline-none placeholder:text-muted"
          />
          {busy && !saving ? (
            <button
              type="button"
              onClick={cancelChat}
              aria-label="Stop"
              title="Stop"
              data-testid="chat-stop"
              className="relative m-1 grid size-9 shrink-0 place-items-center rounded-md bg-surface-3 text-fg transition-colors duration-100 before:absolute before:-inset-1 before:content-[''] hover:bg-line-strong"
            >
              <Square size={14} fill="currentColor" aria-hidden />
            </button>
          ) : (
            <button
              type="submit"
              aria-label="Send"
              title="Send"
              disabled={busy || q.trim() === ''}
              data-testid="chat-send"
              className="relative m-1 grid size-9 shrink-0 place-items-center rounded-md bg-accent text-accent-fg transition-colors duration-100 before:absolute before:-inset-1 before:content-[''] hover:bg-accent-hover disabled:bg-transparent disabled:text-subtle"
            >
              <ArrowUp size={20} strokeWidth={2.25} aria-hidden />
            </button>
          )}
        </form>
      </div>
    </section>
  )
}
