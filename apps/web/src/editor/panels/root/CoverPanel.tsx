/**
 * Cover picker: scrub to the frame, add an optional title (look + position), save. While
 * the panel is open the preview shows the frame with the title (the same libass text the
 * host burns into the cover image). Saving is one undo step and renders the cover on the
 * host for the projects grid and the share screen.
 */
import { coverTime, formatTimecode, withCover, type ProjectCover } from '@reelforge/core'
import { Download, ImageIcon, RotateCcw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '@/api/index.ts'
import { Button } from '@/components/Button.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { Slider } from '@/components/Slider.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useDuration, useEditor } from '@/state/selectors.ts'
import { renderCover, saveCover, useCoverRender } from '../../cover/cover.ts'
import { edit } from '../model/commands.ts'
import { mainClipAt, mainMediaClips } from '../model/draft.ts'
import { setPreviewOverride } from '../../viewer/previewOverride.ts'
import { Chips, Hint, PanelBody } from '../ui.tsx'

const STYLES: ReadonlyArray<{ value: ProjectCover['style']; label: string }> = [
  { value: 'bold', label: 'Bold' },
  { value: 'box', label: 'Box' },
  { value: 'clean', label: 'Clean' },
]
const POSITIONS: ReadonlyArray<{ value: ProjectCover['position']; label: string }> = [
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
]

/** Frame step for the scrubber (µs). */
const STEP = 1_000_000 / 30

export function CoverPanel() {
  const projectId = useEditor((s) => s.project?.id)
  const stored = useEditor((s) => s.project?.cover)
  const duration = useDuration()
  const render = useCoverRender(projectId)
  const [draft, setDraft] = useState<ProjectCover>(() => {
    const p = editorStore.getState().project
    return (
      stored ?? {
        t: p ? coverTime(p) : 0,
        style: 'bold',
        position: 'middle',
      }
    )
  })
  const max = Math.max(0, duration - 1)
  const t = Math.min(draft.t, max)

  // Show the cover frame; leave the playhead where it was when the panel closes.
  useEffect(() => {
    const s = editorStore.getState()
    const before = s.playhead
    s.setPlaying(false)
    s.setPlayhead(t)
    return () => {
      setPreviewOverride(null)
      editorStore.getState().setPlayhead(before)
    }
    // Only on open/close: scrubbing moves the playhead itself.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Live title over the frame (nothing to override without a title).
  const project = useEditor((s) => s.project)
  useEffect(() => {
    if (!project || !draft.title?.trim()) {
      setPreviewOverride(null)
      return
    }
    setPreviewOverride(withCover(project, { ...draft, t }, 3_600_000_000))
  }, [project, draft, t])

  const shots = project ? mainMediaClips(project) : []
  const shown = project ? mainClipAt(project, t)?.id : undefined

  const set = (patch: Partial<ProjectCover>) => setDraft((d) => ({ ...d, ...patch }))
  const scrub = (v: number) => {
    set({ t: Math.round(v) })
    editorStore.getState().setPlayhead(Math.round(v))
  }

  const save = async () => {
    if (!projectId) return
    const cover: ProjectCover = { ...draft, t }
    saveCover(cover)
    try {
      await renderCover(projectId, editorStore.getState().project?.cover)
      toast.success('Cover saved')
    } catch (err) {
      toast.error('Could not render the cover', err instanceof Error ? err.message : undefined)
    }
  }

  if (duration === 0) return <Hint>Add a clip first, then choose its cover frame.</Hint>

  const rendered = render?.status === 'ready' && render.version !== undefined
  return (
    <PanelBody>
      <div className="flex flex-col gap-1.5" data-testid="cover-picker">
        {shots.length > 1 && (
          <div
            role="group"
            aria-label="Shots"
            className="no-scrollbar -mx-4 mb-1 flex gap-2 overflow-x-auto px-4 py-0.5"
          >
            {shots.map((c, i) => (
              <button
                key={c.id}
                type="button"
                aria-label={`Shot ${i + 1}`}
                aria-pressed={c.id === shown}
                // Its middle: a join on either side is over by then.
                onClick={() => scrub(Math.min(max, c.start + c.duration / 2))}
                className={cn(
                  'aspect-[9/16] w-14 shrink-0 overflow-hidden rounded-md bg-surface-2',
                  c.id === shown && 'ring-2 ring-fg',
                )}
              >
                <img
                  src={api.posterUrl(c.assetId)}
                  alt=""
                  draggable={false}
                  loading="lazy"
                  decoding="async"
                  className="size-full object-cover"
                />
              </button>
            ))}
          </div>
        )}
        <Slider
          label="Cover frame"
          min={0}
          max={max}
          step={STEP}
          value={t}
          onChange={scrub}
          format={(v) => formatTimecode(v)}
          showValue
        />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => scrub(Math.min(max, editorStore.getState().playhead))}
        >
          Use the frame at the playhead
        </Button>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-overline text-muted">Title (optional)</span>
        <input
          data-testid="cover-title"
          value={draft.title ?? ''}
          maxLength={120}
          placeholder="Add a cover title"
          onChange={(e) => set({ title: e.target.value })}
          className="h-11 rounded-lg bg-surface-2 px-3 text-base text-fg outline-none placeholder:text-muted focus:ring-2 focus:ring-accent-line"
        />
      </label>
      <Chips
        label="Title style"
        options={STYLES}
        value={draft.style}
        onChange={(v) => set({ style: v })}
      />
      <SegmentedControl
        label="Title position"
        size="sm"
        options={POSITIONS}
        value={draft.position}
        onChange={(v) => set({ position: v })}
      />
      <div className="flex gap-2">
        <Button
          variant="primary"
          block
          icon={<ImageIcon size={18} />}
          loading={render?.status === 'rendering'}
          onClick={() => void save()}
          data-testid="cover-save"
        >
          Save cover
        </Button>
        {stored && (
          <Button
            variant="ghost"
            icon={<RotateCcw size={16} />}
            aria-label="Reset to the first frame"
            onClick={() => {
              edit('Remove cover', (d) => {
                delete d.cover
              })
              setDraft({ t: 0, style: 'bold', position: 'middle' })
              scrub(0)
            }}
          >
            Reset
          </Button>
        )}
      </div>
      {rendered && projectId && (
        <div className="flex items-center gap-3 rounded-xl bg-surface-2 p-2">
          <img
            data-testid="cover-image"
            src={api.coverUrl(projectId, { thumb: true, v: render.version })}
            alt="Rendered cover"
            className="aspect-[9/16] w-16 rounded-md object-cover"
          />
          <p className="min-w-0 flex-1 text-small text-muted">
            Used for the project thumbnail and offered when you share.
          </p>
          <a
            href={api.coverUrl(projectId, { download: true, v: render.version })}
            download
            className="inline-flex h-11 items-center gap-1.5 rounded-lg px-3 text-small font-medium text-fg hover:bg-surface-3"
          >
            <Download size={16} />
            Download
          </a>
        </div>
      )}
      {stored === undefined && !draft.title && (
        <p className="text-small text-muted">{`Cover at ${formatTimecode(t)}.`}</p>
      )}
    </PanelBody>
  )
}
