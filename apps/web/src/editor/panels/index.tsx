/**
 * Tool panels slot (see ../README.md): the context-aware tool dock and, on phones, the
 * non-modal bottom sheets for each panel. On desktop the dock is a compact strip above the
 * timeline and the panels open in the inspector column.
 *
 * Phones show every tool in one horizontally scrolling row of bare icons with labels (the
 * project tools, or the selected clip's tools with "‹" pinned at the left); the pressed tool
 * is the one whose panel is open. Desktop has room for every tool: primary ones first, the
 * rest after a hairline, quieter.
 */
import { Check, ChevronLeft } from 'lucide-react'
import { useEffect, useState } from 'react'
import { IconButton } from '@/components/IconButton.tsx'
import { Sheet } from '@/components/Sheet.tsx'
import { cn } from '@/lib/cn.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { locateClip, useActivePanel, useEditor, useSelectedClip } from '@/state/selectors.ts'
import { useAnyAiRunning } from './ai/tasks.ts'
import { isClipPanel } from './panelIds.ts'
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
  quiet,
}: {
  tool: ToolDef
  compact: boolean
  active: boolean
  busy: boolean
  /** Desktop secondary tools: muted until hovered. */
  quiet?: boolean
}) {
  const clip = useSelectedClip()
  const pressed = active || (clip && tool.pressed ? tool.pressed(clip) : false)
  const Icon = tool.icon
  return (
    <button
      type="button"
      onClick={() => activateTool(tool)}
      aria-pressed={tool.panel || tool.pressed ? pressed : undefined}
      data-tool={tool.id}
      className={cn(
        'relative flex shrink-0 items-center justify-center transition-colors duration-150',
        compact
          ? 'h-9 gap-1.5 rounded-lg px-2.5 text-small font-medium'
          : 'h-16 w-16 flex-col gap-1 px-0.5 text-label font-medium',
        pressed
          ? compact
            ? 'bg-surface-3 text-fg'
            : 'text-fg'
          : quiet
            ? 'text-muted hover:text-fg'
            : 'text-muted hover:text-fg',
      )}
    >
      <Icon size={compact ? 16 : 24} strokeWidth={1.75} aria-hidden />
      <span className={cn(!compact && 'max-w-full truncate')}>{tool.label}</span>
      {pressed && !compact && (
        <span aria-hidden className="absolute bottom-1 h-0.5 w-4 rounded-full bg-accent" />
      )}
      {busy && (
        <span
          className={cn(
            'absolute size-1.5 rounded-full bg-accent',
            compact ? 'top-1 right-1' : 'top-2.5 right-4',
          )}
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
        'grid shrink-0 place-items-center text-fg transition-colors duration-100 hover:bg-surface-2',
        compact ? 'size-9 rounded-lg' : 'h-16 w-12',
      )}
    >
      <ChevronLeft size={compact ? 18 : 24} strokeWidth={1.75} />
    </button>
  )
}

function ToolBar({ compact }: { compact: boolean }) {
  const dock = useDock()
  const panel = useActivePanel()
  const aiBusy = useAnyAiRunning()
  const hasSelection = useEditor((s) => s.selection.clipIds.length > 0)
  const button = (t: ToolDef, quiet?: boolean) => (
    <ToolButton
      key={t.id}
      tool={t}
      compact={compact}
      active={!!t.panel && t.panel === panel}
      busy={t.id === 'ai' && aiBusy}
      quiet={quiet}
    />
  )
  const rest = dock.more.flatMap((g) => g.tools)

  if (compact) {
    return (
      <div
        className="flex h-11 items-center gap-0.5 overflow-x-auto px-2"
        role="toolbar"
        aria-label="Tools"
      >
        {hasSelection && <DoneButton compact />}
        {dock.primary.map((t) => button(t))}
        {rest.length > 0 && <Divider />}
        {rest.map((t) => button(t, true))}
      </div>
    )
  }

  // Phones: one horizontally scrolling row of every tool; a selected clip swaps in its own
  // tools with "‹" (Done) pinned at the left.
  return (
    <div className="flex h-16 items-stretch" role="toolbar" aria-label="Tools">
      {hasSelection && (
        <>
          <DoneButton compact={false} />
          <span aria-hidden className="my-4 w-px shrink-0 bg-line" />
        </>
      )}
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

function PanelSheets() {
  const panel = useActivePanel()
  const open = panelDef(panel) !== undefined
  // Keep rendering the last panel while its sheet animates closed.
  const [shown, setShown] = useState(panel)
  if (open && panel !== shown) setShown(panel)
  const def = panelDef(open ? panel : shown)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  if (!def) return null
  return (
    <Sheet
      key={shown ?? ''}
      open={open}
      onClose={() => closePanel()}
      title={def.title}
      modal={false}
      snapPoints={def.snap}
      fit
      headerAction={
        <>
          <div ref={setSlot} data-testid="sheet-header-action" className="contents" />
          {/* CapCut-style confirm: changes are live, so the check just closes the panel. */}
          <IconButton
            label="Close panel"
            icon={<Check size={22} strokeWidth={2} />}
            onClick={() => closePanel()}
            data-testid="sheet-done"
          />
        </>
      }
    >
      <SheetHeaderSlot.Provider value={slot}>{def.render()}</SheetHeaderSlot.Provider>
    </Sheet>
  )
}

export function ToolPanels({ variant }: ToolPanelsProps) {
  useEffect(() => watchPanelSelection(), [])
  const compact = variant === 'desktop'
  return (
    <>
      <ToolBar compact={compact} />
      {!compact && <PanelSheets />}
    </>
  )
}
