/**
 * The reel's shots under the preview in AI mode, numbered the way the chat counts them
 * ("make the 2nd one slower"). Tapping one jumps to it and makes it what the next message is
 * about; tapping it again lets go.
 */
import { useEffect, useRef } from 'react'
import { api } from '@/api/index.ts'
import { cn } from '@/lib/cn.ts'
import { formatDuration } from '@/lib/format.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useEditor, useEditorShallow, usePlayhead, useSelection } from '@/state/selectors.ts'
import { mainMediaClips } from '../panels/model/draft.ts'

const NONE: never[] = []

export function ShotStrip() {
  const shots = useEditorShallow((s) => (s.project ? mainMediaClips(s.project) : NONE))
  const assets = useEditor((s) => s.assets)
  const selected = useSelection().clipIds
  const at = usePlayhead()
  const row = useRef<HTMLDivElement>(null)
  const current = shots.findIndex((c) => at >= c.start && at < c.start + c.duration)
  useEffect(() => {
    const el = row.current?.children[current]
    if (el instanceof HTMLElement && row.current)
      row.current.scrollTo({
        left: el.offsetLeft - row.current.clientWidth / 2 + el.offsetWidth / 2,
        behavior: 'smooth',
      })
  }, [current])
  if (shots.length < 2) return null
  return (
    <div
      ref={row}
      role="group"
      aria-label="Shots"
      data-testid="shot-strip"
      className="no-scrollbar relative flex shrink-0 gap-1.5 overflow-x-auto px-4 pt-1 pb-3"
    >
      {shots.map((c, i) => {
        const on = selected.includes(c.id)
        const seconds = formatDuration(c.duration)
        return (
          <button
            key={c.id}
            type="button"
            aria-label={`Shot ${i + 1}, ${seconds}`}
            aria-pressed={on}
            onClick={() => {
              const s = editorStore.getState()
              s.setPlaying(false)
              if (on) return s.clearSelection()
              s.setPlayhead(c.start)
              s.select([c.id])
            }}
            className={cn(
              'relative h-14 w-10 shrink-0 overflow-hidden rounded-lg bg-surface-2 transition-[box-shadow,opacity] duration-150',
              on
                ? 'ring-2 ring-accent'
                : i === current
                  ? 'ring-2 ring-fg'
                  : 'opacity-60 hover:opacity-100',
            )}
          >
            {assets[c.assetId] && (
              <img
                src={api.posterUrl(c.assetId)}
                alt=""
                draggable={false}
                onError={(e) => e.currentTarget.remove()}
                className="size-full object-cover"
              />
            )}
            <span className="scrim absolute bottom-0.5 left-0.5 min-w-4 rounded px-1 text-center text-label font-semibold tabular-nums">
              {i + 1}
            </span>
          </button>
        )
      })}
    </div>
  )
}
