/**
 * Tool panels slot (see ../README.md): the context-aware tool rail and, on phones, the open
 * panel docked above it (in the timeline's place, so the preview shrinks instead of being
 * covered). On desktop the rail is a compact strip above the timeline and the panels open in
 * the inspector column.
 *
 * Phones show every tool in one horizontally scrolling rail of icons with labels (the
 * project tools, or the selected clip's tools with "‹" pinned at the left); the pressed tool
 * is the one whose panel is open. Desktop has room for every tool: primary ones first, the
 * rest after a hairline.
 */
import { Check, ChevronLeft, ChevronRight, ChevronsLeft } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn.ts'
import { useKeyboardOpen } from '@/lib/keyboard.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { locateClip, useActivePanel, useEditor, useSelectedClip } from '@/state/selectors.ts'
import { useAnyAiRunning } from './ai/tasks.ts'
import { PHONE } from '../layout.ts'
import { useChat } from '../chat/chat.ts'
import { DockPanel } from './DockPanel.tsx'
import { isClipPanel, ROOT_PANEL } from './panelIds.ts'
import { SheetHeaderSlot } from './ui.tsx'
import { clipPanelApplies, panelDef } from './registry.tsx'
import { activateTool, dockFor, toolsFor, type Dock, type ToolDef } from './tools.tsx'

export interface ToolPanelsProps {
  /** 'mobile': bottom tool dock (+ its own sheets). 'desktop': strip above the timeline. */
  variant: 'mobile' | 'desktop'
}

/** Closes the open panel. */
export const closePanel = (store: EditorStoreApi = editorStore): void => {
  store.getState().setActivePanel(null)
  store.getState().setActiveTool(null)
}

/**
 * Keeps the open clip panel consistent with the selection: it closes when the selection is
 * cleared or the newly selected clip can't use it (e.g. Speed on a text clip), and stays
 * open when hopping between compatible clips.
 */
export const watchPanelSelection = (store: EditorStoreApi = editorStore): (() => void) =>
  store.subscribe((s, prev) => {
    if (s.selection === prev.selection && s.project === prev.project) return
    const panel = s.activePanel
    if (!isClipPanel(panel)) return
    const id = s.selection.clipIds.length === 1 ? s.selection.clipIds[0] : undefined
    const loc = id ? locateClip(s.project, id) : undefined
    if (!clipPanelApplies(panel, loc?.clip, loc?.track.kind)) closePanel(store)
  })

/** The dock for the current selection (re-computed only when the selection's clip changes). */
const useDock = (): Dock => {
  const clip = useSelectedClip()
  const where = useEditor((s) => {
    const loc = clip ? locateClip(s.project, clip.id) : undefined
    return loc ? `${loc.track.kind}:${loc.index}` : ''
  })
  const [kind, index] = where.split(':') as [string, string | undefined]
  const tools = toolsFor(
    clip,
    (kind || undefined) as Parameters<typeof toolsFor>[1],
    Number(index ?? 0),
  )
  return dockFor(tools, clip)
}

function ToolButton({
  tool,
  compact,
  active,
  busy,
}: {
  tool: ToolDef
  compact: boolean
  active: boolean
  busy: boolean
}) {
  const clip = useSelectedClip()
  const pressed = active || (clip && tool.pressed ? tool.pressed(clip) : false)
  const Icon = tool.icon
  if (compact)
    return (
      <button
        type="button"
        onClick={() => activateTool(tool)}
        aria-pressed={tool.panel || tool.pressed ? pressed : undefined}
        data-tool={tool.id}
        className={cn(
          'relative flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 text-small font-medium transition-colors duration-150',
          pressed ? 'bg-accent text-accent-fg' : 'text-muted hover:bg-surface-2 hover:text-fg',
        )}
      >
        <Icon size={16} strokeWidth={1.75} aria-hidden />
        <span>{tool.label}</span>
        {busy && (
          <span
            className="absolute top-1 right-1 size-1.5 rounded-full bg-accent"
            aria-label="Working"
          />
        )}
      </button>
    )
  // Phones: an icon over its label (CapCut). The pressed tool's icon sits on a soft pill.
  return (
    <button
      type="button"
      onClick={() => activateTool(tool)}
      aria-pressed={tool.panel || tool.pressed ? pressed : undefined}
      data-tool={tool.id}
      className={cn(
        'group relative flex self-stretch w-[var(--rf-tool,4.25rem)] shrink-0 snap-start flex-col items-center justify-center gap-0.5 text-label font-medium transition-colors duration-150',
        pressed ? 'text-fg' : 'text-muted hover:text-fg',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'grid h-7 w-12 place-items-center rounded-md transition-colors duration-150',
          pressed ? 'bg-accent text-accent-fg' : 'group-active:bg-surface-2',
        )}
      >
        <Icon size={22} strokeWidth={1.75} />
      </span>
      <span className="max-w-full truncate">{tool.label}</span>
      {busy && (
        <span
          className="absolute top-1 right-3 size-2 rounded-full bg-accent ring-2 ring-surface"
          aria-label="Working"
        />
      )}
    </button>
  )
}

function Divider() {
  return <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />
}

function DoneButton({ compact }: { compact: boolean }) {
  return (
    <button
      type="button"
      aria-label="Done"
      title="Done"
      onClick={() => {
        editorStore.getState().clearSelection()
        if (isClipPanel(editorStore.getState().activePanel)) closePanel()
      }}
      className={cn(
        'group grid shrink-0 place-items-center text-fg transition-colors duration-100',
        compact ? 'size-9 rounded-lg hover:bg-surface-2' : 'h-full w-12',
      )}
    >
      {compact ? (
        <ChevronLeft size={18} strokeWidth={1.75} />
      ) : (
        <span className="grid size-10 place-items-center rounded-full bg-surface-2 transition-colors duration-100 group-hover:bg-surface-3">
          <ChevronLeft size={22} strokeWidth={2} />
        </span>
      )}
    </button>
  )
}

function ToolBar({ compact }: { compact: boolean }) {
  const dock = useDock()
  const panel = useActivePanel()
  const aiBusy = useAnyAiRunning()
  const hasSelection = useEditor((s) => s.selection.clipIds.length > 0)
  const button = (t: ToolDef) => (
    <ToolButton
      key={t.id}
      tool={t}
      compact={compact}
      active={!!t.panel && t.panel === panel}
      busy={t.id === 'ai' && aiBusy}
    />
  )
  const rest = dock.more.flatMap((g) => g.tools)

  if (compact) {
    return (
      <div
        className="no-scrollbar flex h-12 items-center gap-0.5 overflow-x-auto border-b border-line px-2"
        role="toolbar"
        aria-label="Tools"
      >
        {hasSelection && <DoneButton compact />}
        {dock.primary.map((t) => button(t))}
        {rest.length > 0 && <Divider />}
        {rest.map((t) => button(t))}
      </div>
    )
  }

  // Phones: one horizontally scrolling rail of every tool; a selected clip swaps in its own
  // tools with "‹" (Done) pinned at the left.
  return (
    <Rail
      tools={hasSelection ? 'clip' : 'root'}
      leading={hasSelection && <DoneButton compact={false} />}
      count={dock.primary.length + rest.length}
    >
      {dock.primary.map((t) => button(t))}
      {dock.more.map((g) => (
        <span key={g.title} role="group" aria-label={g.title} className="contents">
          {g.tools.map((t) => button(t))}
        </span>
      ))}
    </Rail>
  )
}

/** Narrowest tool that still shows its whole label (px). */
const TOOL_MIN_PX = 66

/**
 * The phone's tool rail: as many whole tools as fit, never half of one, and an arrow at the
 * end that goes through the rest (it scrolls and snaps by whole tools too).
 */
function Rail({
  tools,
  leading,
  count,
  children,
}: {
  /** Which set is showing: a new one starts at its first tool. */
  tools: string
  leading: ReactNode
  count: number
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState<'none' | 'next' | 'back'>('none')
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const w = el.clientWidth
      if (!w) return
      const fit = Math.min(count, Math.max(1, Math.floor(w / TOOL_MIN_PX)))
      el.style.setProperty('--rf-tool', `${w / fit}px`)
      const hidden = el.scrollWidth - w
      setMore(hidden < 2 ? 'none' : el.scrollLeft > hidden - 2 ? 'back' : 'next')
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    el.addEventListener('scroll', measure, { passive: true })
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', measure)
    }
  }, [tools, count])
  const page = () => {
    const el = ref.current
    if (!el) return
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({
      left: more === 'back' ? 0 : el.scrollLeft + el.clientWidth,
      behavior: still ? 'instant' : 'smooth',
    })
  }
  return (
    <div className="flex h-13 items-stretch border-t border-line" role="toolbar" aria-label="Tools">
      {leading}
      <div
        key={tools}
        ref={ref}
        className="no-scrollbar flex min-w-0 flex-1 snap-x snap-mandatory items-center overflow-x-auto"
      >
        {children}
      </div>
      {more !== 'none' && (
        <button
          type="button"
          aria-label={more === 'next' ? 'Next tools' : 'First tools'}
          title={more === 'next' ? 'Next tools' : 'First tools'}
          onClick={page}
          className="grid w-11 shrink-0 place-items-center text-muted hover:text-fg"
        >
          {more === 'next' ? <ChevronRight size={20} /> : <ChevronsLeft size={20} />}
        </button>
      )}
    </div>
  )
}

/** The open panel, docked between the preview and the tool rail (phones). */
export function DockedPanel({ panel, rows = 0 }: { panel: string; rows?: number }) {
  const def = panelDef(panel)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const chat = panel === ROOT_PANEL.chat
  // An empty chat takes the height of its field and shortcuts; a conversation fills the panel.
  const talking = useChat((s) => s.messages.length > 0 || !!s.busy)
  if (!def) return null
  const fill = def.fill && talking
  return (
    <DockPanel
      title={def.title}
      rows={rows}
      snapPoints={def.snap}
      fit={!fill}
      {...(fill && { fill })}
      onClose={() => closePanel()}
      closeLabel={chat ? 'Close chat' : 'Close panel'}
      // CapCut-style confirm: changes are live, so the check just closes the panel.
      closeIcon={chat ? undefined : <Check size={22} strokeWidth={2} />}
      headerAction={<div ref={setSlot} data-testid="sheet-header-action" className="contents" />}
    >
      <SheetHeaderSlot.Provider value={slot}>{def.render()}</SheetHeaderSlot.Provider>
    </DockPanel>
  )
}

export function ToolPanels({ variant }: ToolPanelsProps) {
  useEffect(() => watchPanelSelection(), [])
  const panel = useActivePanel()
  const keyboard = useKeyboardOpen()
  if (variant === 'desktop') return <ToolBar compact />
  const open = panelDef(panel) !== undefined
  // The chat brings its own composer, and while typing the keyboard needs the room: the
  // rail steps aside.
  const rail = !(open && panel === ROOT_PANEL.chat) && !keyboard
  return (
    <>
      {open && <DockedPanel key={panel} panel={panel!} rows={rail ? PHONE.rail : 0} />}
      {rail && <ToolBar compact={false} />}
    </>
  )
}
