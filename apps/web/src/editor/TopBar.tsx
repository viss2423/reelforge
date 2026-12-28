import { isUntouched, type Job } from '@reelforge/core'
import { Check, ChevronDown, ChevronLeft, CloudOff, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { isActiveJob, useJobs } from '@/api/queries.ts'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { ProgressRing } from '@/components/ProgressRing.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'

import { cn } from '@/lib/cn.ts'
import { useIsPhone } from '@/lib/useMediaQuery.ts'
import { AutoEditResultTools } from './chat/AutoEditResult.tsx'
import { useAutoEditSession } from './panels/ai/autoedit/session.ts'
import { formatEta } from '@/lib/format.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useEditor, useSyncInfo } from '@/state/selectors.ts'
import { useUploads } from '@/state/uploads.ts'
import { ExportDialog, RESOLUTION_LABEL } from './export/ExportDialog.tsx'
import { loadExportSettings } from './export/estimate.ts'
import { VideoBar } from './export/VideoBar.tsx'
import { setStageActionsSlot } from './layout.ts'
import { ProjectName } from './ProjectName.tsx'
import { setEditorMode, useEditorMode } from './mode.ts'
import { flushProject } from './session.ts'

const JOB_LABEL: Record<Job['kind'], string> = {
  probe: 'Reading media',
  proxy: 'Optimizing for preview',
  thumbnails: 'Making thumbnails',
  waveform: 'Analyzing audio',
  export: 'Exporting',
  'export.ahead': 'Exporting',
  transcribe: 'Transcribing',
  silence: 'Finding silences',
  beats: 'Detecting beats',
  scenes: 'Detecting scenes',
  film: 'Looking through videos',
  head: 'Reading photos',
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
  autoedit: 'Making your reel',
}

const MODES = [
  { value: 'ai', label: 'AI' },
  { value: 'pro', label: 'Pro' },
] as const

/** AI does the editing, or every control by hand with the AI beside it. */
function ModeSwitch() {
  const mode = useEditorMode()
  return (
    <SegmentedControl
      label="Editor mode"
      size="sm"
      options={MODES}
      value={mode}
      onChange={(m) => {
        editorStore.getState().setActivePanel(null)
        editorStore.getState().setActiveTool(null)
        setEditorMode(m)
      }}
      plain
      className="shrink-0"
    />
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
  // On a phone the actions of an Auto edit have the room of the quiet marks; trouble still shows.
  const room = !useAutoEditSession(useEditor((s) => s.project?.id))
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
      {saving && room && (
        <span aria-hidden className="size-1.5 rounded-full bg-fg max-[360px]:hidden sm:hidden" />
      )}
      {fresh && room && <Check aria-hidden size={15} className="max-[360px]:hidden sm:hidden" />}
      <span className={cn(visible ? 'max-sm:sr-only' : 'sr-only')}>{text}</span>
    </span>
  )
}

/** Host jobs + uploads in flight; tap for details. */
function Activity() {
  // Looking through videos is for later: nothing waits for it.
  const jobs =
    useJobs((l) => l.filter((j) => isActiveJob(j) && j.kind !== 'film' && j.kind !== 'head'))
      .data ?? []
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
        <span className="max-lg:sr-only">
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
 * Editor header: back, the AI | Pro switch, the project title (tap to rename; phones
 * have it in the export sheet) with its save state, background activity, the preview options, a quality chip and the screen's one primary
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
  const phone = useIsPhone()
  const ai = useEditorMode() === 'ai'
  const ready = useEditor((x) => !!x.project && (ai ? !isUntouched(x.project) : true))
  // Re-read on every render: the dialog saves the choice as it changes.
  const resolution = RESOLUTION_LABEL[loadExportSettings().resolution]
  return (
    <>
      <header className="flex h-11 shrink-0 items-center pr-2 sm:gap-1 sm:pl-2 min-[430px]:pr-3 text-fg lg:h-14 lg:pr-4">
        <IconButton
          label="Back to your reels"
          icon={<ChevronLeft size={24} strokeWidth={1.75} />}
          onClick={() => {
            // Leave immediately; the session keeps flushing in the background.
            void flushProject().catch(() => undefined)
            void navigate('/')
          }}
        />
        <ModeSwitch />
        <div className="flex min-w-0 flex-1 items-center gap-1 max-sm:justify-end max-sm:overflow-hidden sm:ml-3">
          <span className="contents max-sm:hidden">
            <ProjectName />
          </span>
          <SyncBadge />
        </div>
        {phone && <AutoEditResultTools />}
        <Activity />
        <div ref={setStageActionsSlot} className="contents" />
        <button
          type="button"
          onClick={openExport}
          aria-label={`Export settings: ${resolution}`}
          data-testid="export-quality"
          // On phones Export opens the same settings.
          className="inline-flex h-11 shrink-0 items-center gap-1 rounded-md px-2.5 text-small font-medium text-muted tabular-nums transition-colors duration-100 hover:bg-surface-2 hover:text-fg max-sm:hidden"
        >
          {resolution}
          <ChevronDown size={14} aria-hidden />
        </button>
        <button
          type="button"
          onClick={openExport}
          data-testid="export-open"
          // Extend the hit area vertically without encroaching on Preview options.
          className={cn(
            "pressable relative ml-1 inline-flex h-9 shrink-0 items-center rounded-md px-3 text-small font-semibold before:absolute before:-inset-y-1 before:inset-x-0 before:content-[''] sm:px-4",
            // Solid once there is an edit to export; before that the solid button is the edit itself.
            ready ? 'bg-accent text-accent-fg hover:bg-accent-hover' : 'text-fg hover:bg-surface-2',
          )}
        >
          Export
        </button>
        <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />
      </header>
      {!exportOpen && <VideoBar onOpen={openExport} />}
    </>
  )
}
