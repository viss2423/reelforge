import { MonitorOff, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, events } from '@/api/index.ts'
import { useQueryClient } from '@tanstack/react-query'
import { qk, usePacks } from '@/api/queries.ts'
import type { Packs } from '@/api/schemas.ts'
import { FileButton } from '@/components/FileButton.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { cn } from '@/lib/cn.ts'
import { packFonts } from '@/lib/packs.ts'
import { useIsDesktop } from '@/lib/useMediaQuery.ts'
import { createPreviewEngine, type PreviewEngine } from '@/preview/index.ts'
import { editorStore, type Working } from '@/state/editorStore.ts'
import { useEditor } from '@/state/selectors.ts'
import { useImporting } from '../ImportBar.tsx'
import { enqueueUploads } from '@/state/uploads.ts'
import { MEDIA_PANEL } from '../layout.ts'
import { useEditorMode } from '../mode.ts'
import { bindPreviewEngine, startFallbackClock } from './bindEngine.ts'
import { NotifyMe } from './NotifyMe.tsx'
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
  const [waiting, setWaiting] = useState<false | 'picture' | 'sound'>(false)
  const [soundUnavailable, setSoundUnavailable] = useState(false)
  const working = useEditor((s) => s.working)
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
        soundUrl: (id) => api.soundUrl(id),
        photoUrl: (id, side) => api.photoUrl(id, side),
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
      onSoundUnavailable: setSoundUnavailable,
      onReconnect: (cb) => {
        const off = events.onReconnect(cb)
        // (A short loss does not end the socket.)
        window.addEventListener('online', cb)
        return () => {
          off()
          window.removeEventListener('online', cb)
        }
      },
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
        <div className="relative size-full overflow-hidden bg-preview">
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
          {waiting && !working && failure === null && (
            <div
              className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/30 text-white"
              data-testid="preview-buffering"
            >
              <Spinner size={28} />
              {waiting === 'sound' && (
                <span className="text-small font-medium">Loading the song</span>
              )}
            </div>
          )}
          {soundUnavailable && !pictureUnavailable && failure === null && !working && (
            <p
              role="status"
              className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/75 p-2 text-center text-xs text-white"
            >
              The song did not load. Press Play to try again.
            </p>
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
        {working && css.width > 0 && <WorkingStage working={working} />}
      </div>
    </div>
  )
}

/** Says what is being done to the reel, over its picture, until it can be played. */
function WorkingStage({ working }: { working: Working }) {
  const pct = Math.round(working.progress * 100)
  const unknown = pct === 0 && !working.detail
  return (
    <div
      className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-black/70 px-3 text-center text-white"
      data-testid="preview-working"
    >
      <p role="status" className="text-body font-semibold text-balance">
        {working.message}
      </p>
      {working.detail && (
        <p className="-mt-2 text-small text-white/75 tabular-nums">{working.detail}</p>
      )}
      <div
        role="progressbar"
        aria-label={working.message}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-0.5 w-32 max-w-full overflow-hidden bg-white/25"
      >
        <div
          className={cn(
            'h-full origin-left bg-white transition-transform duration-300',
            // Nothing is known of how far it is: a bar that breathes. Otherwise it starts small.
            unknown && 'animate-pulse',
          )}
          style={{ transform: `scaleX(${unknown ? 1 : Math.max(0.02, pct / 100)})` }}
        />
      </div>
      {working.note && <p className="text-small text-white/75">{working.note}</p>}
      <NotifyMe />
      {working.cancel && (
        <button
          type="button"
          onClick={working.cancel}
          className="pressable min-h-11 px-4 text-small font-medium text-white/75 hover:text-white"
        >
          Cancel
        </button>
      )}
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
    'pressable inline-flex h-11 shrink-0 items-center gap-2 rounded-md bg-accent px-5 text-body font-semibold text-accent-fg hover:bg-accent-hover @max-[142px]/picture:px-2 @max-[105px]/picture:min-w-11 @max-[105px]/picture:justify-center'
  const content = (
    <>
      <Plus size={19} strokeWidth={2} aria-hidden className="@min-[106px]/picture:hidden" />
      <span className="whitespace-nowrap @max-[105px]/picture:sr-only">Add clips</span>
    </>
  )
  return (
    <div
      className="@container/picture absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 bg-surface text-center"
      data-testid="empty-stage"
    >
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
    </div>
  )
}
