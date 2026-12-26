import { formatTimecode } from '@reelforge/core'
import {
  ChevronFirst,
  ChevronLast,
  Maximize,
  Minimize,
  Pause,
  Play,
  Redo2,
  StepBack,
  StepForward,
  Undo2,
} from 'lucide-react'
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/lib/cn.ts'
import { formatDuration } from '@/lib/format.ts'
import { editorStore } from '@/state/editorStore.ts'
import {
  timelineEnd,
  useDuration,
  useHistoryFlags,
  useEditor,
  usePlaying,
} from '@/state/selectors.ts'
import { stepFrames } from '../actions.ts'

/** Hold on Play this long to reveal frame stepping. */
const LONG_PRESS_MS = 450
/** The frame stepper hides itself after this long without use. */
const STEPPER_IDLE_MS = 4000

/** The readout changes once per second, except for the exact end of the reel. */
function Timecode() {
  const total = useDuration()
  const t = useEditor((s) =>
    s.playhead >= total ? total : Math.floor(s.playhead / 1_000_000) * 1_000_000,
  )
  // Rounded like the project card and the export sheet, so a reel has one length everywhere.
  const length = formatDuration(total)
  return (
    <span
      className="text-small whitespace-nowrap text-muted tabular-nums @max-[340px]/stage:text-xs"
      data-testid="timecode"
    >
      <span className="font-semibold text-fg">
        {t >= total ? length : formatTimecode(t, false)}
      </span>
      <span className="text-muted"> / </span>
      {length}
    </span>
  )
}

/** Quiet icon-only button (44 px target): muted until hovered. */
function Quiet({
  label,
  icon,
  className,
  ...rest
}: { label: string; icon: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'grid size-11 shrink-0 place-items-center rounded-md text-muted transition-colors duration-100 hover:bg-surface-2 hover:text-fg disabled:text-subtle disabled:opacity-60 disabled:hover:bg-transparent',
        className,
      )}
      {...rest}
    >
      {icon}
    </button>
  )
}

/** Undo / redo: small ghost icons at the left of the transport. */
function History() {
  const history = useHistoryFlags()
  const s = editorStore.getState
  return (
    <>
      <Quiet
        label={history.undoLabel ? `Undo ${history.undoLabel}` : 'Undo'}
        icon={<Undo2 size={20} strokeWidth={1.75} />}
        disabled={!history.canUndo}
        onClick={() => s().undo()}
      />
      <Quiet
        label={history.redoLabel ? `Redo ${history.redoLabel}` : 'Redo'}
        icon={<Redo2 size={20} strokeWidth={1.75} />}
        disabled={!history.canRedo}
        onClick={() => s().redo()}
      />
    </>
  )
}

/**
 * The big play button. A long press (or right click) reveals the frame-step buttons; the
 * press that reveals them does not also toggle playback.
 */
function PlayButton({ onHold }: { onHold: () => void }) {
  const playing = usePlaying()
  const working = useEditor((s) => s.working !== null)
  const empty = useDuration() === 0
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const held = useRef(false)
  const cancel = () => clearTimeout(timer.current)
  useEffect(() => () => clearTimeout(timer.current), [])
  const hold = () => {
    held.current = true
    onHold()
  }
  return (
    <button
      type="button"
      aria-label={playing ? 'Pause' : 'Play'}
      disabled={working || empty}
      title={playing ? 'Pause (Space)' : 'Play (Space) · hold for frame step'}
      data-testid="play-toggle"
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return
        held.current = false
        cancel()
        timer.current = setTimeout(hold, LONG_PRESS_MS)
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => {
        e.preventDefault()
        cancel()
        hold()
      }}
      onClick={() => {
        if (held.current) {
          held.current = false
          return
        }
        editorStore.getState().togglePlaying()
      }}
      className="pressable grid size-11 shrink-0 place-items-center text-fg select-none [-webkit-touch-callout:none] hover:opacity-80 disabled:text-subtle disabled:opacity-60"
    >
      {playing ? (
        <Pause size={26} strokeWidth={1} fill="currentColor" />
      ) : (
        <Play size={26} strokeWidth={1} fill="currentColor" className="translate-x-px" />
      )}
    </button>
  )
}

export interface TransportProps {
  fullscreen: boolean
  onToggleFullscreen: () => void
  /** Extra controls on the left, after undo/redo. */
  leading?: ReactNode
  /** Extra controls on the right. */
  trailing?: ReactNode
  className?: string
}

/**
 * "0:02 / 0:11" on the left, play in the centre, and undo · redo ·
 * full screen on the right. On phones frame stepping is behind a long press on play (and the
 * arrow keys); the steps flank play for a few seconds. Desktop keeps quiet start / step / end
 * buttons around play.
 */
export function Transport({
  fullscreen,
  onToggleFullscreen,
  leading,
  trailing,
  className,
}: TransportProps) {
  const s = editorStore.getState
  const empty = useDuration() === 0
  const [stepper, setStepper] = useState(false)
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showStepper = () => {
    setStepper(true)
    clearTimeout(idle.current)
    idle.current = setTimeout(() => setStepper(false), STEPPER_IDLE_MS)
  }
  useEffect(() => () => clearTimeout(idle.current), [])
  const step = (n: number) => {
    stepFrames(editorStore, n)
    if (stepper) showStepper()
  }
  const prev = (cls?: string) => (
    <Quiet
      label="Previous frame"
      disabled={empty}
      icon={<StepBack size={18} />}
      className={cls}
      onClick={() => step(-1)}
    />
  )
  const next = (cls?: string) => (
    <Quiet
      label="Next frame"
      disabled={empty}
      icon={<StepForward size={18} />}
      className={cls}
      onClick={() => step(1)}
    />
  )
  // Available stage width can be much smaller than the viewport on a three-pane tablet.
  const pop = stepper ? '@max-[430px]/stage:bg-surface-2' : '@max-[430px]/stage:hidden'
  return (
    <div
      className={cn(
        'flex h-11 shrink-0 items-center gap-1 px-2 @max-[340px]/stage:gap-0 @max-[340px]/stage:px-1 lg:h-14',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <span className="min-w-0 overflow-hidden pl-2 @max-[340px]/stage:pl-0">
          <Timecode />
        </span>
        {leading}
      </div>
      <div className="flex items-center gap-1">
        <Quiet
          className="@max-[530px]/stage:hidden"
          label="Go to start"
          disabled={empty}
          icon={<ChevronFirst size={18} />}
          onClick={() => s().setPlayhead(0)}
        />
        {prev(pop)}
        <PlayButton onHold={showStepper} />
        {next(pop)}
        <Quiet
          className="@max-[530px]/stage:hidden"
          label="Go to end"
          disabled={empty}
          icon={<ChevronLast size={18} />}
          onClick={() => s().setPlayhead(timelineEnd(s().project))}
        />
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-end @max-[312px]/stage:flex-none">
        {/* A narrow phone has no room for both: the revealed steps take undo/redo's place. */}
        {!fullscreen && (
          <span className={cn('flex', stepper && '@max-[430px]/stage:hidden')}>
            <History />
          </span>
        )}
        {trailing}
        <Quiet
          label={fullscreen ? 'Exit full screen' : 'Full screen'}
          icon={
            fullscreen ? (
              <Minimize size={20} strokeWidth={1.75} />
            ) : (
              <Maximize size={20} strokeWidth={1.75} />
            )
          }
          onClick={onToggleFullscreen}
        />
      </div>
    </div>
  )
}
