import { ClipFrames } from '@/components/ClipFrames.tsx'
import { MonitorOff, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/api/index.ts'
import { useQueryClient } from '@tanstack/react-query'
import { qk, usePacks } from '@/api/queries.ts'
import type { Packs } from '@/api/schemas.ts'
import { FileButton } from '@/components/FileButton.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { cn } from '@/lib/cn.ts'
import { packFonts } from '@/lib/packs.ts'
import { useIsDesktop } from '@/lib/useMediaQuery.ts'
import { createPreviewEngine, type PreviewEngine } from '@/preview/index.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useEditor } from '@/state/selectors.ts'
import { useImporting } from '../ImportBar.tsx'
import { enqueueUploads } from '@/state/uploads.ts'
import { MEDIA_PANEL } from '../layout.ts'
import { useEditorMode } from '../mode.ts'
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
        <div className="relative size-full overflow-hidden rounded-lg bg-preview lg:rounded-sm lg:ring-1 lg:ring-line">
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
              Picture unavailable. Press Play to retry.
            </p>
          )}
        </div>
        <TransformOverlay width={css.width} height={css.height} />
        {empty && css.width > 0 && <EmptyStage />}
      </div>
    </div>
  )
}

/** On desktop Pro the library is already present, so go straight to the file picker. */
function EmptyStage() {
  const desktop = useIsDesktop()
  const mode = useEditorMode()
  const projectId = useEditor((s) => s.project?.id)
  const importing = useImporting(projectId)
  const action =
    'pressable inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-accent px-4 text-small font-semibold text-accent-fg hover:bg-accent-hover @max-[142px]/picture:px-2 @max-[105px]/picture:min-w-11 @max-[105px]/picture:justify-center'
  const content = (
    <>
      <Plus size={19} strokeWidth={2} aria-hidden />
      <span className="whitespace-nowrap @max-[105px]/picture:sr-only">Add clips</span>
    </>
  )
  return (
    <div
      className="@container/picture absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 rounded-lg bg-surface-2 text-center"
      data-testid="empty-stage"
    >
      <div
        className="pointer-events-none absolute inset-3 text-subtle @max-[120px]/picture:hidden"
        aria-hidden
      >
        <span className="absolute top-0 left-0 size-3 border-t border-l" />
        <span className="absolute top-0 right-0 size-3 border-t border-r" />
        <span className="absolute bottom-0 left-0 size-3 border-b border-l" />
        <span className="absolute right-0 bottom-0 size-3 border-r border-b" />
      </div>
      <ClipFrames className="pointer-events-none w-[52%] max-w-36 @max-[145px]/picture:hidden" />
      {importing ? null : desktop && mode === 'pro' && projectId ? (
        <FileButton
          label="Add clips"
          className={action}
          testId="stage-upload"
          onFiles={(files) => enqueueUploads(files, { projectId, addToTimeline: true })}
        >
          {content}
        </FileButton>
      ) : (
        <button
          type="button"
          onClick={() => editorStore.getState().setActivePanel(MEDIA_PANEL)}
          data-testid="add-media"
          className={action}
        >
          {content}
        </button>
      )}
      <span
        aria-hidden
        className="absolute bottom-4 text-label font-medium text-muted tabular-nums @max-[120px]/picture:hidden"
      >
        9 : 16
      </span>
    </div>
  )
}
