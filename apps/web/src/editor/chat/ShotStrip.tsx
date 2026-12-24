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
import { useEditor, useEditorShallow, useSelection } from '@/state/selectors.ts'
import { mainMediaClips } from '../panels/model/draft.ts'

const NONE: never[] = []
/** Height of the row on phones taller than 800 px (h-12 tiles and their padding). */
export const SHOT_STRIP = 56

export function ShotStrip() {
  const shots = useEditorShallow((s) => (s.project ? mainMediaClips(s.project) : NONE))
  const assets = useEditor((s) => s.assets)
  const selected = useSelection().clipIds
  const row = useRef<HTMLDivElement>(null)
  // Subscribe to the shot index so playback only repaints the strip at a cut.
  const current = useEditor((s) =>
    shots.findIndex((c) => s.playhead >= c.start && s.playhead < c.start + c.duration),
  )
  useEffect(() => {
    const el = row.current?.children[current]
    if (el instanceof HTMLElement && row.current)
      row.current.scrollTo({
        left: el.offsetLeft - row.current.clientWidth / 2 + el.offsetWidth / 2,
        top: el.offsetTop - row.current.clientHeight / 2 + el.offsetHeight / 2,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
      })
  }, [current])
  if (shots.length < 2) return null
  return (
    <div
      ref={row}
      role="group"
      aria-label="Shots"
      data-testid="shot-strip"
      className="no-scrollbar relative flex shrink-0 gap-0.5 keyboard:hidden overflow-x-auto pb-1.5 [@media(max-height:800px)]:pb-0.5 beside:absolute beside:top-2 beside:bottom-13 beside:left-1 beside:flex-col beside:overflow-x-hidden beside:overflow-y-auto beside:px-1.5 beside:py-0.5"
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
            aria-current={i === current ? 'time' : undefined}
            title={`Shot ${i + 1}, ${seconds}`}
            onClick={() => {
              const s = editorStore.getState()
              s.setPlaying(false)
              if (on) return s.clearSelection()
              s.setPlayhead(c.start)
              s.select([c.id])
            }}
            className={cn(
              'relative h-12 max-w-24 min-w-12 flex-1 overflow-hidden bg-surface-2 [&>img]:transition-opacity first:ml-auto last:mr-auto lg:max-w-20 beside:mx-0! beside:w-11 beside:flex-none beside:first:mt-auto beside:last:mb-auto [@media(max-height:800px)]:h-11',
              // Where you are is at full strength; what the next message is about has a frame.
              on || i === current ? '' : '[&>img]:opacity-55 hover:[&>img]:opacity-100',
              on &&
                "after:absolute after:inset-0 after:border-2 after:border-white after:content-['']",
            )}
          >
            {assets[c.assetId]?.thumbnails === 'ready' && (
              <img
                src={api.posterUrl(c.assetId)}
                alt=""
                draggable={false}
                loading="lazy"
                decoding="async"
                onError={(e) => {
                  e.currentTarget.hidden = true
                }}
                onLoad={(e) => {
                  e.currentTarget.hidden = false
                }}
                className="size-full object-cover"
              />
            )}
            <span className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/70 to-transparent pt-2 pb-0.5 pl-1.5 text-left text-label font-semibold text-white tabular-nums">
              {i + 1}
            </span>
          </button>
        )
      })}
    </div>
  )
}
