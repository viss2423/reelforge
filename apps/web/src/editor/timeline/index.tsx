/**
 * Timeline slot (see ../README.md). React renders the lanes for the current render window
 * and zoom; everything that changes per frame — scroll, ruler, playhead, drag previews,
 * snapping guides — is painted imperatively by `TimelineView` in requestAnimationFrame,
 * driven by `TimelineGestures`. Edits are committed as single store dispatches.
 */
import { Music, Plus, Type } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { cn } from '@/lib/cn.ts'
import { useIsDesktop } from '@/lib/useMediaQuery.ts'
import { editorStore, useEditor, useFps, useTracks, useZoom } from '@/state/index.ts'
import { ASSET_DRAG_MIME } from '../media/MediaLibrary.tsx'
import { MEDIA_PANEL } from '../layout.ts'
import { activateTool, ROOT_TOOLS } from '../panels/tools.tsx'
import { dropAsset, trackAccepts } from './commands.ts'
import { ADD_TRACK_SPACE, RULER_HEIGHT } from './constants.ts'
import { TimelineViewContext } from './context.ts'
import {
  contentEnd,
  layoutRows,
  pxPerUs,
  rowAt,
  timeToX,
  type Row,
  type TimeWindow,
} from './geometry.ts'
import { TimelineGestures } from './gestures.ts'
import { CaptionLane, MarkerLane, TrackLane } from './Lanes.tsx'
import { TimelineOptions } from './TimelineOptions.tsx'
import { TrackHeaders } from './TrackHeaders.tsx'
import { TimelineView } from './view.ts'

const EMPTY_WORDS: never[] = []
const EMPTY_PINNED: ReadonlySet<string> = new Set()

const ASSET_CLIP_TYPE = { video: 'video', image: 'image', audio: 'audio' } as const

/** Height of every row of this reel on a phone, ruler included. */
export function useTimelineNeed(): number {
  const tracks = useTracks()
  const captions = useEditor((s) => (s.project?.captions?.words.length ?? 0) > 0)
  const markers = useEditor((s) => (s.project?.markers.length ?? 0) > 0)
  const empty = useEditor((s) => s.project?.tracks.every((t) => t.clips.length === 0) ?? true)
  return RULER_HEIGHT + layoutRows(tracks, captions, markers, empty ? false : 'one-row').height + 1
}

export function Timeline() {
  const [win, setWin] = useState<TimeWindow>({ start: 0, end: 0 })
  const [pinned, setPinned] = useState<ReadonlySet<string>>(EMPTY_PINNED)
  const [view] = useState(
    () => new TimelineView(editorStore, { onWindow: setWin, onPin: setPinned }),
  )
  const desktop = useIsDesktop()
  const [expandedPref, setExpanded] = useState<boolean | null>(null)
  const expanded = expandedPref ?? desktop

  const tracks = useTracks()
  const words = useEditor((s) => s.project?.captions?.words) ?? EMPTY_WORDS
  const captionsEnabled = useEditor((s) => s.project?.captions?.enabled ?? false)
  const markers = useEditor((s) => s.project?.markers) ?? EMPTY_WORDS
  const endUs = useEditor((s) => contentEnd(s.project))
  const empty = useEditor((s) => s.project?.tracks.every((t) => t.clips.length === 0) ?? true)
  const fps = useFps()
  const zoom = useZoom()
  const ppu = pxPerUs(zoom)
  const hasCaptions = words.length > 0
  // Placeholder rows once there is something on the timeline to add audio and text to.
  const placeholders = empty ? false : desktop || 'one-row'
  const layout = layoutRows(tracks, hasCaptions, markers.length > 0, placeholders)
  const rowsHeight = layout.height + (desktop ? ADD_TRACK_SPACE : 0)
  const mainRow = layout.rows.find((r) => r.type === 'track' && r.track.kind === 'main')

  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const rulerRef = useRef<HTMLCanvasElement>(null)
  const headersRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const playheadRef = useRef<HTMLDivElement>(null)
  const guideRef = useRef<HTMLDivElement>(null)
  const indicatorRef = useRef<HTMLDivElement>(null)
  const badgeRef = useRef<HTMLDivElement>(null)
  const marqueeRef = useRef<HTMLDivElement>(null)
  const ghostRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<readonly Row[]>(layout.rows)

  useLayoutEffect(() => {
    view.attach(
      {
        viewport: viewportRef.current!,
        content: contentRef.current!,
        ruler: rulerRef.current!,
        headers: headersRef.current,
        laneActions: actionsRef.current,
        playhead: playheadRef.current!,
        guide: guideRef.current!,
        indicator: indicatorRef.current!,
        badge: badgeRef.current!,
        marquee: marqueeRef.current,
        ghost: ghostRef.current,
      },
      { rowsHeight, endUs, fps },
    )
    const gestures = new TimelineGestures({ view, store: editorStore, rows: () => rowsRef.current })
    gestures.attach()
    return () => {
      gestures.destroy()
      view.destroy()
    }
    // Attach once per mount; layout updates flow through the effect below.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  useLayoutEffect(() => {
    rowsRef.current = layout.rows
    view.setLayout({ rowsHeight, endUs, fps })
  }, [view, layout.rows, rowsHeight, endUs, fps])

  // Headers live outside the viewport but scroll with it vertically.
  useLayoutEffect(() => {
    view.els.headers = headersRef.current
    if (headersRef.current)
      headersRef.current.style.transform = `translate3d(0,${-view.scrollY}px,0)`
    view.scrollTo(view.scrollX, view.scrollY)
  }, [view, expanded, desktop])

  /* ---------------------------------------------------------------- library drops */

  const dropTarget = (e: DragEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const pt = view.point(e.clientX, e.clientY, rect)
    const row = rowsRef.current[rowAt(rowsRef.current, pt.y, true)]
    return { t: Math.max(0, pt.t), row }
  }
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes(ASSET_DRAG_MIME)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    view.setGuide(dropTarget(e).t)
  }
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const id = e.dataTransfer.getData(ASSET_DRAG_MIME)
    view.setGuide(null)
    if (!id) return
    e.preventDefault()
    const asset = editorStore.getState().assets[id]
    if (!asset) return
    const { t, row } = dropTarget(e)
    const track =
      row?.type === 'track' && trackAccepts(row.track.kind, ASSET_CLIP_TYPE[asset.kind])
        ? row.track
        : undefined
    dropAsset(editorStore, asset, track?.id, t)
  }

  return (
    <TimelineViewContext value={view}>
      <div
        className="flex h-full min-h-0 flex-col bg-surface select-none [-webkit-touch-callout:none]"
        data-testid="timeline"
      >
        <div className="relative flex min-h-0 flex-1">
          {/* Phones skip the header column: track controls live in the timeline options. */}
          {desktop && (
            <TrackHeaders
              rows={layout.rows}
              rowsHeight={layout.height}
              expanded={expanded}
              onToggleExpanded={() => setExpanded(!expanded)}
              captionsEnabled={captionsEnabled}
              innerRef={headersRef}
            />
          )}
          <div
            ref={viewportRef}
            role="region"
            aria-label="Timeline"
            data-testid="timeline-viewport"
            className="relative min-w-0 flex-1 touch-none overflow-hidden overscroll-contain"
            onDragOver={onDragOver}
            onDragLeave={() => view.setGuide(null)}
            onDrop={onDrop}
          >
            <canvas
              ref={rulerRef}
              aria-hidden
              data-testid="timeline-ruler"
              className="absolute top-0 left-0 cursor-col-resize bg-surface"
              style={{ height: RULER_HEIGHT }}
            />
            <div
              className="absolute inset-x-0 bottom-0 overflow-hidden"
              style={{ top: RULER_HEIGHT }}
            >
              <div
                ref={contentRef}
                data-testid="timeline-content"
                className="absolute top-0 left-0"
                style={{ width: timeToX(Math.max(win.end, endUs), ppu), height: layout.height }}
              >
                {layout.rows.map((row) =>
                  row.type === 'track' ? (
                    <TrackLane
                      key={row.key}
                      row={row}
                      track={row.track}
                      ppu={ppu}
                      win={win}
                      pinned={pinned}
                    />
                  ) : row.type === 'placeholder' ? null : row.type === 'captions' ? (
                    <CaptionLane
                      key={row.key}
                      row={row}
                      words={words}
                      enabled={captionsEnabled}
                      ppu={ppu}
                      win={win}
                    />
                  ) : (
                    <MarkerLane key={row.key} row={row} markers={markers} ppu={ppu} win={win} />
                  ),
                )}
              </div>
            </div>
            <div
              ref={indicatorRef}
              hidden
              aria-hidden
              data-testid="insert-indicator"
              className="pointer-events-none absolute top-0 left-0 z-30 w-0.5 rounded-full bg-accent"
            />
            <div
              ref={guideRef}
              hidden
              aria-hidden
              data-testid="snap-guide"
              className={cn(
                'pointer-events-none absolute inset-y-0 left-0 z-30 w-px bg-warning',
                'data-[kind=playhead]:bg-fg data-[kind=marker]:bg-accent data-[kind=beat]:bg-accent/60 data-[kind=scene]:bg-info',
              )}
            />
            <div
              ref={ghostRef}
              hidden
              aria-hidden
              data-testid="slip-ghost"
              className="pointer-events-none absolute top-0 left-0 z-20 overflow-hidden rounded-sm opacity-90 ring-2 ring-warning data-[kind=audio]:bg-track-audio/60 data-[kind=video]:bg-track-video/60"
            />
            <div
              ref={marqueeRef}
              hidden
              aria-hidden
              data-testid="timeline-marquee"
              className="pointer-events-none absolute top-0 left-0 z-30 rounded-sm border border-accent bg-accent/15"
            />
            <div
              ref={badgeRef}
              hidden
              aria-hidden
              data-testid="drag-badge"
              className="pointer-events-none absolute top-0 left-0 z-40 rounded-sm bg-black/80 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums"
            />
            <div
              ref={playheadRef}
              aria-hidden
              data-testid="timeline-playhead"
              className="pointer-events-none absolute inset-y-0 left-0 z-30 w-0"
            >
              <div className="absolute inset-y-0 -left-px w-0.5 bg-fg" />
              <div className="absolute top-0 -left-[5px] h-3 w-2.5 bg-fg [clip-path:polygon(0_0,100%_0,100%_60%,50%_100%,0_60%)]" />
            </div>
            {/* Keep empty lane actions in view even at the far end of a long edit. */}
            <div
              className="pointer-events-none absolute inset-x-0 bottom-0 z-20 overflow-hidden"
              style={{ top: RULER_HEIGHT }}
            >
              <div ref={actionsRef} className="absolute inset-x-0 top-0">
                {layout.rows.map(
                  (row) =>
                    row.type === 'placeholder' && <PlaceholderLane key={row.key} row={row} />,
                )}
                {!desktop && mainRow && !empty && (
                  <AddToMain top={mainRow.y} height={mainRow.height} />
                )}
              </div>
            </div>
            <TimelineOptions
              view={view}
              desktop={desktop}
              rows={layout.rows}
              captionsEnabled={captionsEnabled}
            />
          </div>
        </div>
      </div>
    </TimelineViewContext>
  )
}

/**
 * Muted "Add audio" / "Add text" row under the main track while those tracks are empty
 * (CapCut): the whole row is the button, and it runs the dock's Audio / Text tool.
 */
function PlaceholderLane({ row }: { row: Extract<Row, { type: 'placeholder' }> }) {
  const Icon = row.kind === 'audio' ? Music : Type
  const label = row.kind === 'audio' ? 'Add audio' : 'Add text'
  return (
    <button
      type="button"
      data-tl-ignore
      data-testid={`timeline-add-${row.kind}`}
      onClick={() => {
        const tool = ROOT_TOOLS.find((t) => t.id === row.kind)
        if (tool) activateTool(tool, editorStore)
      }}
      className={cn(
        'pointer-events-auto absolute flex items-center gap-2 rounded-md bg-surface-2 pr-3 pl-4 text-xs font-medium text-muted transition-colors duration-100 hover:bg-surface-3 hover:text-fg lg:pl-6',
        row.half === 'right' ? 'left-[calc(50%+2px)]' : 'left-1',
        row.half === 'left' ? 'right-[calc(50%+2px)]' : 'right-1',
      )}
      style={{ top: row.y, height: row.height }}
    >
      <Icon size={14} strokeWidth={1.75} aria-hidden />
      {label}
      <Plus className="ml-auto" size={14} strokeWidth={1.75} aria-hidden />
    </button>
  )
}

/**
 * CapCut-style "+" pinned to the right end of the main track (phones), in its own column so
 * it never sits on a clip; it opens the media library.
 */
function AddToMain({ top, height }: { top: number; height: number }) {
  const size = Math.min(32, height - 8)
  return (
    <div className="absolute right-0 flex items-center pr-2 pl-2" style={{ top, height }}>
      <div
        aria-hidden
        className="absolute inset-y-0 right-0 left-0 border-l border-line bg-surface"
      />
      <button
        type="button"
        data-tl-ignore
        aria-label="Add media"
        title="Add media"
        data-testid="add-media"
        onClick={() => editorStore.getState().setActivePanel(MEDIA_PANEL)}
        className="pointer-events-auto relative grid place-items-center rounded-md bg-surface-3 text-fg transition-colors duration-100 before:absolute before:-inset-1.5 before:content-[''] hover:bg-line-strong"
        style={{ width: size, height: size }}
      >
        <Plus size={20} strokeWidth={2} />
      </button>
    </div>
  )
}
