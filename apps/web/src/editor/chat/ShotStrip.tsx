/**
 * The reel's shots under the preview in AI mode, numbered the way the chat counts them
 * ("make the 2nd one slower"). Tapping one jumps to it and makes it what the next message is
 * about; tapping it again lets go.
 */
import type { Us } from '@reelforge/core'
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

/**
 * Marks the shot that is playing and keeps it in view. A quick reel cuts every 0.3 s, just when
 * the player needs the time for its next pictures. So while it plays this touches the two tiles
 * it is about and nothing else: no React, no fade, no glide, and a jump only to a tile that is
 * out of sight. The strip of a reel that stands still moves as it always did.
 */
function followShots(row: HTMLElement, shots: readonly { start: Us; duration: Us }[]): () => void {
  const tiles = [...row.children].filter((e) => e instanceof HTMLElement)
  let places: { x: number; y: number; w: number; h: number }[] = []
  let [wide, high] = [0, 0]
  // Known beforehand: reading a place at the cut would make the browser lay out the page there.
  const measure = (): void => {
    places = tiles.map((e) => ({
      x: e.offsetLeft,
      y: e.offsetTop,
      w: e.offsetWidth,
      h: e.offsetHeight,
    }))
    wide = row.clientWidth
    high = row.clientHeight
  }
  measure()
  const resized = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
  resized?.observe(row)
  let marked = -1
  const mark = (s: { playhead: Us; playing: boolean }): void => {
    const c = shots[marked]
    if (c && s.playhead >= c.start && s.playhead < c.start + c.duration) return
    const now = shots.findIndex((x) => s.playhead >= x.start && s.playhead < x.start + x.duration)
    if (now === marked) return
    const at = places[now]
    if (at && s.playing) {
      const [x, y] = [row.scrollLeft, row.scrollTop]
      const seen = at.x >= x && at.x + at.w <= x + wide && at.y >= y && at.y + at.h <= y + high
      if (!seen) row.scrollTo({ left: at.x, top: at.y, behavior: 'instant' })
    } else if (at)
      row.scrollTo({
        left: at.x - wide / 2 + at.w / 2,
        top: at.y - high / 2 + at.h / 2,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
      })
    tiles[marked]?.removeAttribute('aria-current')
    tiles[now]?.setAttribute('aria-current', 'time')
    marked = now
  }
  mark(editorStore.getState())
  const stop = editorStore.subscribe((s, prev) => {
    if (s.playhead !== prev.playhead) mark(s)
  })
  return () => {
    stop()
    resized?.disconnect()
    tiles[marked]?.removeAttribute('aria-current')
  }
}

export function ShotStrip() {
  const shots = useEditorShallow((s) => (s.project ? mainMediaClips(s.project) : NONE))
  const assets = useEditor((s) => s.assets)
  const selected = useSelection().clipIds
  const playing = useEditor((s) => s.playing)
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => (row.current ? followShots(row.current, shots) : undefined), [shots])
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
            title={`Shot ${i + 1}, ${seconds}`}
            onClick={() => {
              const s = editorStore.getState()
              s.setPlaying(false)
              if (on) return s.clearSelection()
              s.setPlayhead(c.start)
              s.select([c.id])
            }}
            className={cn(
              'relative h-12 max-w-24 min-w-12 flex-1 overflow-hidden bg-surface-2 first:ml-auto last:mr-auto lg:max-w-20 beside:mx-0! beside:w-11 beside:flex-none beside:first:mt-auto beside:last:mb-auto [@media(max-height:800px)]:h-11',
              // Where you are is at full strength; what the next message is about has a frame.
              !on &&
                '[&>img]:opacity-55 hover:[&>img]:opacity-100 aria-[current=time]:[&>img]:opacity-100',
              // A fade at every cut costs the player its frames.
              !playing && '[&>img]:transition-opacity',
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
