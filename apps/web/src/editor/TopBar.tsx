import type { Job } from '@reelforge/core'
import { ChevronDown, ChevronLeft, CloudOff, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { isActiveJob, useJobs } from '@/api/queries.ts'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { ProgressRing } from '@/components/ProgressRing.tsx'

import { cn } from '@/lib/cn.ts'
import { formatEta } from '@/lib/format.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useProjectName, useSyncInfo } from '@/state/selectors.ts'
import { useUploads } from '@/state/uploads.ts'
import { ExportDialog, RESOLUTION_LABEL } from './export/ExportDialog.tsx'
import { loadExportSettings } from './export/estimate.ts'
import { setStageActionsSlot } from './layout.ts'
import { flushProject } from './session.ts'

const JOB_LABEL: Record<Job['kind'], string> = {
  probe: 'Reading media',
  proxy: 'Optimizing for preview',
  thumbnails: 'Making thumbnails',
  waveform: 'Analyzing audio',
  export: 'Exporting',
  transcribe: 'Transcribing',
  silence: 'Finding silences',
  beats: 'Detecting beats',
  scenes: 'Detecting scenes',
  reframe: 'Auto-reframing',
  denoise: 'Cleaning audio',
  preview: 'Rendering preview',
  matte: 'Separating subject',
  'music.suggest': 'Finding music',
  trends: 'Refreshing trends',
  highlights: 'Choosing best moments',
  copywriter: 'Writing copy',
  emphasis: 'Styling captions',
  cover: 'Rendering the cover',
  translate: 'Translating captions',
  assistant: 'Planning the edit',
  shorts: 'Finding shorts',
}

/**
 * Editable project name, styled as the screen title (tap to rename); commits on blur/Enter
 * as one undo step. The input sizes to its text (an invisible twin sets the width), so the
 * save dot sits right after the name.
 */
function ProjectName() {
  const name = useProjectName()
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? name
  const commit = () => {
    const next = draft?.trim()
    setDraft(null)
    if (next && next !== name) {
      editorStore.getState().dispatch('Rename project', (d) => {
        d.name = next.slice(0, 200)
      })
    }
  }
  return (
    <span className="relative inline-grid max-w-full min-w-0 shrink grid-cols-1">
      <span
        aria-hidden
        className="invisible col-start-1 row-start-1 overflow-hidden px-2 text-headline whitespace-pre"
      >
        {value || ' '}
      </span>
      <input
        aria-label="Project name"
        title="Rename"
        value={value}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            setDraft(null)
            requestAnimationFrame(() => (e.target as HTMLInputElement).blur())
          }
        }}
        maxLength={200}
        className="col-start-1 row-start-1 h-9 w-full min-w-0 truncate rounded-lg bg-transparent px-2 text-headline outline-none transition-colors duration-150 hover:bg-surface-2 focus:bg-surface-2"
      />
    </span>
  )
}

/** How long "Saved" stays up after a save. */
const SAVED_MS = 2000

/**
 * Save state in words after the title: "Saving…", then a brief "Saved"; offline and errors
 * stay up with an icon. The calm states are always announced to screen readers.
 */
function SyncBadge() {
  const { status, error } = useSyncInfo()
  const problem = status === 'offline' || status === 'error'
  const saving = status === 'saving' || status === 'pending'
  // "Saved" shows when a save lands, then fades after a moment.
  const [fresh, setFresh] = useState(false)
  const [prev, setPrev] = useState(status)
  if (status !== prev) {
    setPrev(status)
    setFresh(status === 'saved')
  }
  useEffect(() => {
    if (!fresh) return
    const t = setTimeout(() => setFresh(false), SAVED_MS)
    return () => clearTimeout(t)
  }, [fresh])
  const text = problem
    ? status === 'offline'
      ? 'Offline'
      : 'Not saved'
    : saving
      ? 'Saving…'
      : status === 'saved'
        ? 'Saved'
        : ''
  const visible = problem || saving || fresh
  return (
    <span
      role="status"
      title={problem ? (error ?? text) : text || undefined}
      className={cn(
        'flex shrink-0 items-center gap-1 text-xs',
        problem ? 'text-warning' : 'text-muted',
      )}
      data-testid="sync"
      data-status={status}
    >
      {problem &&
        (status === 'offline' ? (
          <CloudOff size={16} strokeWidth={1.75} aria-hidden />
        ) : (
          <TriangleAlert size={16} strokeWidth={1.75} aria-hidden />
        ))}
      {/* Phones keep the room for the project name: words only on wider screens. */}
      <span className={cn(visible ? 'max-sm:sr-only' : 'sr-only')}>{text}</span>
    </span>
  )
}

/** Host jobs + uploads in flight; tap for details. */
function Activity() {
  const jobs = useJobs((l) => l.filter(isActiveJob)).data ?? []
  const uploads = useUploads((s) => s.tasks).filter(
    (t) => t.status === 'uploading' || t.status === 'queued',
  )
  const [open, setOpen] = useState(false)
  const count = jobs.length + uploads.length
  if (count === 0) return null
  const progress =
    (jobs.reduce((s, j) => s + j.progress, 0) +
      uploads.reduce((s, u) => s + (u.size ? u.loaded / u.size : 0), 0)) /
    count
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${count} task${count === 1 ? '' : 's'} running`}
        title="Background tasks"
        className="touch-target flex items-center justify-center gap-1.5 rounded-lg px-1.5 text-xs text-muted hover:text-fg"
        data-testid="activity"
      >
        <ProgressRing
          value={progress}
          size={18}
          stroke={2.5}
          label="Background tasks"
          className="text-fg"
        />
        <span className="max-sm:sr-only">
          {uploads.length > 0 ? `Uploading ${uploads.length}` : 'Working'}
        </span>
      </button>
      <AdaptiveModal
        open={open}
        onClose={() => setOpen(false)}
        title="Working on it"
        snapPoints={[0.5]}
      >
        <ul className="flex flex-col gap-3">
          {uploads.map((u) => (
            <li key={u.id} className="flex items-center gap-3">
              <ProgressRing
                value={u.size ? u.loaded / u.size : undefined}
                size={32}
                stroke={3}
                label="Upload"
                className="text-fg"
              />
              <span className="min-w-0 flex-1 truncate">Uploading {u.name}</span>
            </li>
          ))}
          {jobs.map((j) => (
            <li key={j.id} className="flex items-center gap-3">
              <ProgressRing
                value={j.status === 'queued' ? undefined : j.progress}
                size={32}
                stroke={3}
                label={JOB_LABEL[j.kind]}
                className="text-muted"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{JOB_LABEL[j.kind]}</span>
                <span className="block truncate text-small text-muted tabular-nums">
                  {j.status === 'queued'
                    ? 'Queued'
                    : [j.message, formatEta(j.eta)].filter(Boolean).join(' · ')}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </AdaptiveModal>
    </>
  )
}

/**
 * Editor header (48 px): back, the project title (tap to rename) with its save state,
 * background activity, the preview options, a quality chip and the screen's one primary
 * action, Export. Undo/redo live in the transport.
 */
export function TopBar() {
  const navigate = useNavigate()
  const [exportOpen, setExportOpen] = useState(false)
  const s = editorStore.getState
  const openExport = () => {
    s().setPlaying(false)
    setExportOpen(true)
  }
  // Re-read on every render: the dialog saves the choice as it changes.
  const resolution = RESOLUTION_LABEL[loadExportSettings().resolution]
  return (
    <header className="flex h-12 shrink-0 items-center gap-0.5 bg-canvas pr-3 pl-1 sm:gap-1 lg:h-14 lg:border-b lg:border-line lg:bg-surface">
      <IconButton
        label="Back to projects"
        icon={<ChevronLeft size={24} strokeWidth={1.75} />}
        onClick={() => {
          // Leave immediately; the session keeps flushing in the background.
          void flushProject().catch(() => undefined)
          void navigate('/')
        }}
      />
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <ProjectName />
        <SyncBadge />
      </div>
      <Activity />
      <div ref={setStageActionsSlot} className="contents" />
      <button
        type="button"
        onClick={openExport}
        aria-label={`Export settings: ${resolution}`}
        data-testid="export-quality"
        // Phones give its room to the project name (Export opens the same settings).
        className="inline-flex h-9 shrink-0 items-center gap-0.5 rounded-full px-2.5 text-small font-medium text-muted tabular-nums transition-colors duration-100 hover:bg-surface-2 hover:text-fg max-sm:hidden"
      >
        {resolution}
        <ChevronDown size={14} aria-hidden />
      </button>
      <button
        type="button"
        onClick={openExport}
        data-testid="export-open"
        // 44 px hit area around the 36 px pill.
        className="relative ml-1 inline-flex h-9 shrink-0 items-center rounded-full bg-accent px-4 font-semibold text-accent-fg transition-colors duration-100 before:absolute before:-inset-1 before:content-[''] hover:bg-accent-hover"
      >
        Export
      </button>
      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />
    </header>
  )
}
