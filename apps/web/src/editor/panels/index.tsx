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
import { Check, ChevronLeft } from 'lucide-react'
import { useEffect, useState } from 'react'
import { cn } from '@/lib/cn.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { locateClip, useActivePanel, useEditor, useSelectedClip } from '@/state/selectors.ts'
import { useAnyAiRunning } from './ai/tasks.ts'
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
        'group relative flex h-16 w-[4.25rem] shrink-0 flex-col items-center justify-center gap-1 px-0.5 text-label font-medium transition-colors duration-150',
        pressed ? 'text-fg' : 'text-muted hover:text-fg',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'grid h-8 w-12 place-items-center rounded-md transition-colors duration-150',
          pressed ? 'bg-accent text-accent-fg' : 'group-active:bg-surface-2',
        )}
      >
        <Icon size={22} strokeWidth={1.75} />
      </span>
      <span className="max-w-full truncate">{tool.label}</span>
      {busy && (
        <span
          className="absolute top-2 right-3 size-2 rounded-full bg-accent ring-2 ring-surface"
          aria-label="Working"
        />
      )}
    </button>
  )
}

function Divider({ tall }: { tall?: boolean }) {
  return <span aria-hidden className={cn('mx-1 w-px shrink-0 bg-line', tall ? 'h-8' : 'h-5')} />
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
        compact ? 'size-9 rounded-lg hover:bg-surface-2' : 'h-16 w-14',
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
    <div className="flex h-16 items-stretch border-t border-line" role="toolbar" aria-label="Tools">
      {hasSelection && <DoneButton compact={false} />}
      <div className="no-scrollbar flex min-w-0 flex-1 items-center overflow-x-auto px-1">
        {dock.primary.map((t) => button(t))}
        {dock.more.map((g) => (
          <span key={g.title} role="group" aria-label={g.title} className="contents">
            {hasSelection && <Divider tall />}
            {g.tools.map((t) => button(t))}
          </span>
        ))}
      </div>
    </div>
  )
}

const EDITABLE =
  'textarea, [contenteditable=""], [contenteditable="true"], input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=color]):not([type=file])'

/**
 * True while the on-screen keyboard is up (phones): a text field has focus and the viewport
 * shrank (the app asks for `interactive-widget=resizes-content`). Focus alone is not
 * enough: Android's back gesture hides the keyboard but leaves the field focused.
 */
export const useKeyboardOpen = (): boolean => {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let tallest = window.innerHeight
    let width = window.innerWidth
    const check = () => {
      if (window.innerWidth !== width) {
        // Rotation or a new window size: start over.
        width = window.innerWidth
        tallest = window.innerHeight
      }
      tallest = Math.max(tallest, window.innerHeight)
      const el = document.activeElement
      const typing = el instanceof Element && el.matches(EDITABLE)
      setOpen(typing && window.innerHeight < tallest * 0.8)
    }
    window.addEventListener('resize', check)
    document.addEventListener('focusin', check)
    document.addEventListener('focusout', check)
    return () => {
      window.removeEventListener('resize', check)
      document.removeEventListener('focusin', check)
      document.removeEventListener('focusout', check)
    }
  }, [])
  return open
}

/** The open panel, docked between the preview and the tool rail (phones). */
export function DockedPanel({ panel }: { panel: string }) {
  const def = panelDef(panel)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  if (!def) return null
  const chat = panel === ROOT_PANEL.chat
  return (
    <DockPanel
      title={def.title}
      snapPoints={def.snap}
      fit={!def.fill}
      fill={def.fill}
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
      {open && <DockedPanel key={panel} panel={panel!} />}
      {rail && <ToolBar compact={false} />}
    </>
  )
}
