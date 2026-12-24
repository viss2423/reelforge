/**
 * Phone panel dock: the open tool panel takes the timeline's place between the preview and
 * the tool rail, IN the layout, so the preview shrinks to stay fully visible instead of
 * being covered by a floating sheet (CapCut / VN). Drag the grabber (or the title row) to
 * resize between the snap points, or down to dismiss; the check, Escape or tapping the tool
 * again close it.
 *
 * While dragging, the panel grows over the preview as an overlay and the layout settles once
 * on release: resizing the preview's backing store on every pointer move would stutter.
 *
 * At rest the panel is as tall as the picture allows (layout.ts); pulled up it takes more.
 */
import { X } from 'lucide-react'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { resolveSnap } from '@/components/Sheet.tsx'
import { useBackCloses } from '@/lib/back.ts'
import { cn } from '@/lib/cn.ts'
import { haptic } from '@/lib/haptics.ts'
import { useAppHeight } from '@/lib/keyboard.ts'
import { useMediaQuery } from '@/lib/useMediaQuery.ts'
import { dockRoom } from '../layout.ts'

/** The dock never takes more than this share of the screen: the preview stays in view. */
export const DOCK_MAX = 0.72
/** Below this the panel is not worth showing (a drag that ends lower dismisses it). */
const DOCK_MIN_PX = 160

/** Snap heights in px for a viewport `vh` tall (ascending, capped, de-duplicated). */
export const dockHeights = (
  snaps: readonly number[],
  vh: number,
  fitH: number | null = null,
  /** What the picture leaves (layout.ts): the first stop at rest, and one more pulled up. */
  room?: { rest: number; tall: number },
): number[] => {
  const out: number[] = []
  const wanted = snaps.map((f) => Math.round(Math.min(f, DOCK_MAX) * vh))
  if (room) {
    const tall = Math.min(Math.round(DOCK_MAX * vh), room.tall)
    wanted.splice(0, wanted.length, Math.min(wanted[0] ?? room.rest, room.rest), tall)
  }
  for (let h of wanted) {
    if (fitH !== null) h = Math.min(h, fitH)
    h = Math.max(h, Math.min(DOCK_MIN_PX, fitH ?? DOCK_MIN_PX))
    if (!out.includes(h)) out.push(h)
  }
  return out.sort((a, b) => a - b)
}

export interface DockPanelProps {
  title: string
  /** Heights as fractions of the viewport, ascending (capped at DOCK_MAX). */
  snapPoints: readonly number[]
  /** Height of the other rows on screen (px): with it the picture keeps its size. */
  rows?: number
  /** Never taller than the content needs. */
  fit?: boolean
  onClose: () => void
  /** Header actions before the close button (the panel's Reset…). */
  headerAction?: ReactNode
  /** Close button: a check (live edits: "done") or a cross (chat: "dismiss"). */
  closeIcon?: ReactNode
  closeLabel?: string
  /** Children fill the height (they scroll themselves, e.g. the chat). */
  fill?: boolean
  children: ReactNode
  className?: string
}

export function DockPanel({
  title,
  snapPoints,
  fit = false,
  onClose,
  headerAction,
  closeIcon,
  closeLabel = 'Close panel',
  fill = false,
  children,
  className,
  rows,
}: DockPanelProps) {
  const vh = useAppHeight()
  // Sideways the panel sits beside the picture and has the full height.
  const beside = useMediaQuery('(min-width: 640px) and (max-height: 540px)')
  const [snap, setSnap] = useState(0)
  const [dragH, setDragH] = useState<number | null>(null)
  const [chromeH, setChromeH] = useState(56)
  const [fitH, setFitH] = useState<number | null>(null)
  const panelRef = useRef<HTMLElement>(null)
  const handleRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    startY: number
    lastY: number
    lastT: number
    v: number
    h: number
  } | null>(null)

  const room = rows === undefined ? undefined : dockRoom(innerWidth, vh, rows)
  const heights =
    beside && room ? [room.beside] : dockHeights(snapPoints, vh, fit ? fitH : null, room)
  const settled = heights[Math.min(snap, heights.length - 1)] ?? DOCK_MIN_PX

  // Header height, and in fit mode the content's natural height (tabs and steps change it).
  useLayoutEffect(() => {
    const content = contentRef.current
    const handle = handleRef.current
    if (!content || !handle) return
    const measure = () => {
      const chrome = handle.offsetHeight
      if (chrome > 0) setChromeH(chrome)
      if (!fit) return
      const h = content.offsetHeight
      setFitH(h > 0 && chrome > 0 ? h + chrome : null)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(content)
    ro.observe(handle)
    return () => ro.disconnect()
  }, [fit])

  // Focus moves into the panel (unless a control in it already took focus, e.g. the text
  // field of a new text), so keyboard and screen-reader users land in it.
  useEffect(() => {
    const el = panelRef.current
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
  }, [])

  useBackCloses(true, onClose)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea'))
      return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { startY: e.clientY, lastY: e.clientY, lastT: e.timeStamp, v: 0, h: settled }
    setDragH(settled)
  }
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d) return
    const dt = Math.max(1, e.timeStamp - d.lastT)
    d.v = 0.7 * ((e.clientY - d.lastY) / dt) + 0.3 * d.v
    d.lastY = e.clientY
    d.lastT = e.timeStamp
    const raw = settled - (e.clientY - d.startY)
    const top = heights.at(-1) ?? settled
    d.h = Math.max(0, raw > top ? top + (raw - top) * 0.2 : raw)
    setDragH(d.h)
  }
  const onPointerUp = () => {
    const d = drag.current
    if (!d) return
    drag.current = null
    setDragH(null)
    // A tap on the grabber (no travel) steps to the next snap point.
    if (Math.abs(d.h - settled) < 4 && Math.abs(d.v) < 0.05) {
      if (heights.length > 1) {
        haptic(6)
        setSnap((i) => (i + 1) % heights.length)
      }
      return
    }
    const next = resolveSnap({ heights, current: d.h, velocity: d.v, dismissible: true })
    if (next === -1) {
      haptic(6)
      onClose()
    } else {
      if (next !== snap) haptic(6)
      setSnap(next)
    }
  }

  const height = dragH ?? settled
  return (
    // In-flow placeholder: its settled height is what the preview gives up.
    <div className="relative shrink-0" style={{ height: settled }}>
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="false"
        aria-label={title}
        tabIndex={-1}
        data-snap={snap}
        data-testid="dock-panel"
        className={cn(
          'animate-slide-up absolute inset-x-0 bottom-0 z-30 flex flex-col overflow-hidden rounded-t-sheet bg-surface shadow-sheet outline-none hairline-t short-wide:rounded-none short-wide:shadow-none',
          dragH === null && 'transition-[height] duration-200 ease-[var(--ease-spring)]',
          className,
        )}
        style={{ height }}
      >
        <div
          ref={handleRef}
          data-testid="sheet-handle"
          className="shrink-0 cursor-grab touch-none select-none active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <div aria-hidden className="mx-auto mt-2 h-1 w-9 rounded-full bg-line-strong" />
          <div className="flex min-h-11 items-center gap-1 pr-2 pl-4">
            <h2 className="min-w-0 flex-1 truncate text-headline">{title}</h2>
            {headerAction}
            <button
              type="button"
              aria-label={closeLabel}
              title={closeLabel}
              onClick={onClose}
              data-testid="sheet-done"
              className="grid size-11 shrink-0 place-items-center rounded-full text-fg transition-colors duration-100 hover:bg-surface-2"
            >
              {closeIcon ?? <X size={20} strokeWidth={2} />}
            </button>
          </div>
        </div>
        <div
          className={cn(
            'min-h-0 overflow-y-auto overscroll-contain',
            fill ? 'flex flex-1 flex-col' : 'flex-1',
          )}
          style={fill ? undefined : { maxHeight: Math.max(0, height - chromeH) }}
        >
          <div ref={contentRef} className={cn(fill && 'flex min-h-0 flex-1 flex-col')}>
            {children}
          </div>
        </div>
      </section>
    </div>
  )
}
