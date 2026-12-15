import { MonitorOff, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/api/index.ts'
import { useQueryClient } from '@tanstack/react-query'
import { qk, usePacks } from '@/api/queries.ts'
import type { Packs } from '@/api/schemas.ts'
import { Spinner } from '@/components/Spinner.tsx'
import { cn } from '@/lib/cn.ts'
import { packFonts } from '@/lib/packs.ts'
import { createPreviewEngine, type PreviewEngine } from '@/preview/index.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useEditor } from '@/state/selectors.ts'
import { MEDIA_PANEL } from '../layout.ts'
import { ROOT_PANEL } from '../panels/panelIds.ts'
import { bindPreviewEngine, startFallbackClock } from './bindEngine.ts'
import { fitAspect } from './fit.ts'
import { packLookups } from './packLookups.ts'
import { TransformOverlay } from './overlay/TransformOverlay.tsx'

/**
 * The 9:16 preview surface. Sizes the canvas to the largest 9:16 box that fits its
 * container, creates the preview engine
 * and binds it to the editor store. If the engine can't start (unsupported GPU, or not
 * built yet) it shows a fallback and a plain clock keeps playback/timeline working.
 */
export function PreviewCanvas({ className }: { className?: string }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const engineRef = useRef<PreviewEngine | null>(null)
  const [css, setCss] = useState({ width: 0, height: 0 })
  const [failure, setFailure] = useState<string | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [pictureUnavailable, setPictureUnavailable] = useState(false)
  const qc = useQueryClient()
  const packs = usePacks()
  // Fonts come from packs; wait for that request to settle (success or not) so text renders
  // with the right faces from the first frame.
  const packsSettled = !packs.isPending
  const empty = useEditor((s) => s.project?.tracks.every((t) => t.clips.length === 0) ?? false)

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return
      const fit = fitAspect(entry.contentRect.width, entry.contentRect.height)
      setCss((c) => (c.width === fit.width && c.height === fit.height ? c : fit))
    })
    ro.observe(box)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (!packsSettled) return
    const canvas = canvasRef.current
    if (!canvas) return
    let engine: PreviewEngine
    try {
      engine = createPreviewEngine(canvas, {
        mediaUrl: (id, variant) => api.mediaUrl(id, variant),
        posterUrl: (id) => api.posterUrl(id),
        matteUrl: (id, version) => api.matteUrl(id, version),
        assUrl: (id, rev) => api.assUrl(id, rev),
        packFileUrl: (p) => api.packFileUrl(p),
        ...packLookups(() => qc.getQueryData<Packs>(qk.packs)),
        // Read once: fonts are fixed for the engine's lifetime (pack updates apply on reopen).
        fonts: packFonts(qc.getQueryData<Packs>(qk.packs), (p) => api.packFileUrl(p)),
      })
    } catch (err) {
      // The engine is an external system; its construction outcome can only be known here.
      // oxlint-disable-next-line react/set-state-in-effect
      setFailure(err instanceof Error ? err.message : String(err))
      return startFallbackClock(editorStore)
    }
    setFailure(null)
    engine.setQuality('auto')
    engineRef.current = engine
    const unbind = bindPreviewEngine(engine, editorStore, {
      onWaiting: setWaiting,
      onPictureUnavailable: setPictureUnavailable,
    })
    return () => {
      unbind()
      engineRef.current = null
      engine.destroy()
    }
  }, [packsSettled, qc])

  // Resize only when the engine can draw into the new backing store.
  useEffect(() => {
    engineRef.current?.resize()
  }, [css])

  return (
    <div ref={boxRef} className={cn('relative grid min-h-0 min-w-0 place-items-center', className)}>
      {/* The overlay sits outside the clipped box so handles stay grabbable past the edges. */}
      <div className="relative" style={{ width: css.width, height: css.height }}>
        <div className="relative size-full overflow-hidden rounded-xl bg-preview">
          <canvas
            ref={canvasRef}
            width={1}
            height={1}
            className="block size-full"
            data-testid="preview-canvas"
          />
          {failure !== null && (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-white/70"
              data-testid="preview-fallback"
            >
              <MonitorOff size={28} />
              <p className="text-sm font-semibold">Preview unavailable</p>
              <p className="text-xs text-white/50">{failure}</p>
            </div>
          )}
          {waiting && failure === null && (
            <div
              className="pointer-events-none absolute inset-0 grid place-items-center bg-black/20 text-white"
              data-testid="preview-buffering"
            >
              <Spinner size={28} />
            </div>
          )}
          {pictureUnavailable && failure === null && (
            <p
              role="status"
              className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/75 p-2 text-center text-xs text-white"
            >
              Photo preview unavailable
            </p>
          )}
        </div>
        <TransformOverlay width={css.width} height={css.height} />
        {empty && css.width > 0 && <EmptyStage />}
      </div>
    </div>
  )
}

/** An empty project's stage: one "Add clips" action, and Auto edit as the quiet aside. */
function EmptyStage() {
  const s = editorStore.getState
  return (
    <div
      className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 overflow-hidden rounded-xl bg-surface-2 p-4 text-center"
      data-testid="empty-stage"
    >
      <button
        type="button"
        onClick={() => s().setActivePanel(MEDIA_PANEL)}
        data-testid="add-media"
        className="inline-flex h-12 items-center gap-2 rounded-full bg-accent px-6 font-semibold text-accent-fg transition-colors duration-100 hover:bg-accent-hover"
      >
        <Plus size={20} strokeWidth={2} aria-hidden />
        Add clips
      </button>
      <button
        type="button"
        onClick={() => {
          s().setActivePanel(ROOT_PANEL.ai)
          s().setActiveTool('ai')
        }}
        aria-label="Or try Auto edit"
        className="inline-flex h-11 items-center rounded-full px-4 text-small font-medium whitespace-nowrap text-muted transition-colors duration-100 hover:bg-surface-3 hover:text-fg"
      >
        or try Auto edit
      </button>
    </div>
  )
}
