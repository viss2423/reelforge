import {
  AudioWaveform,
  Captions,
  Clapperboard,
  CloudOff,
  FolderOpen,
  Mic,
  Plus,
  ScanFace,
  Upload,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { useProjects } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { EmptyState } from '@/components/EmptyState.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'

import type { QuickToolId } from '@/editor/panels/ai/pendingTool.ts'
import { AppFrame, SectionAction, SectionTitle } from './AppFrame.tsx'
import { AutoEditSheet } from './home/AutoEditSheet.tsx'
import { LibraryPicker } from './home/LibraryPicker.tsx'
import { ProjectCard } from './home/ProjectCard.tsx'
import { TemplateCarousel } from './home/Templates.tsx'
import { useStartProject } from './home/useImport.ts'

/** Projects shown before "See all" (two rows on phones, one on wide screens). */
const PREVIEW = 6
const GRID = 'grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 lg:grid-cols-6'

const ICON = { size: 18, strokeWidth: 1.85 } as const

/** One-tap tools: pick clips, then the editor opens on that tool. */
const QUICK: ReadonlyArray<{ tool: QuickToolId; label: string; icon: ReactNode }> = [
  { tool: 'captions', label: 'Auto captions', icon: <Captions {...ICON} /> },
  { tool: 'silence', label: 'Remove silences', icon: <AudioWaveform {...ICON} /> },
  { tool: 'reframe', label: 'Reframe', icon: <ScanFace {...ICON} /> },
  { tool: 'voice', label: 'Clean audio', icon: <Mic {...ICON} /> },
]

/** A pill on the canvas: white card in the light theme, raised surface in the dark one. */
const CHIP =
  'pressable flex h-10 shrink-0 items-center gap-2 rounded-full bg-surface pr-4 pl-3.5 text-small font-medium text-fg shadow-card hover:bg-surface-2'

/** Home: one obvious start, Auto edit beside it, quick tools, recent projects, templates. */
export function HomeScreen() {
  const projects = useProjects()
  const { start, pending } = useStartProject()
  const [showAll, setShowAll] = useState(false)
  const [library, setLibrary] = useState(false)
  // `?autoedit=1&topic=…&vibe=…` (from the trends screen) opens Auto edit prefilled.
  const [params, setParams] = useSearchParams()
  const autoEditOpen = params.get('autoedit') === '1'
  const openAutoEdit = () => setParams({ autoedit: '1' })
  const closeAutoEdit = () => setParams({}, { replace: true })
  const topic = params.get('topic') ?? undefined
  const vibe = params.get('vibe') ?? undefined

  const sorted = projects.data?.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)) ?? []
  // Projects nothing was ever added to wait behind "Show all".
  const started = sorted.filter((p) => p.duration > 0)
  const shown = showAll ? sorted : (started.length ? started : sorted).slice(0, PREVIEW)

  return (
    <AppFrame title="Projects" logo>
      <div className="mt-2 grid grid-cols-2 gap-3 md:max-w-xl">
        <button
          type="button"
          aria-label="New project"
          disabled={pending}
          onClick={() => void start()}
          className="pressable flex min-h-28 flex-col justify-between gap-3 rounded-card bg-accent p-4 text-left text-accent-fg hover:bg-accent-hover disabled:opacity-60"
        >
          <span aria-hidden className="grid size-9 place-items-center rounded-full bg-accent-fg/10">
            <Plus size={20} strokeWidth={2.25} />
          </span>
          <span className="text-headline">New project</span>
        </button>
        <button
          type="button"
          data-testid="auto-edit"
          onClick={openAutoEdit}
          className="pressable flex min-h-28 flex-col justify-between gap-3 rounded-card bg-surface p-4 text-left shadow-card hover:bg-surface-2"
        >
          <span aria-hidden className="grid size-9 place-items-center rounded-full bg-surface-2">
            <Clapperboard size={18} strokeWidth={1.85} />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="text-headline">Auto edit</span>
            <span className="line-clamp-2 text-small text-muted">Clips to a beat-cut reel</span>
          </span>
        </button>
      </div>
      <div
        role="group"
        aria-label="Quick tools"
        className="no-scrollbar -mx-5 mt-3 flex gap-2 overflow-x-auto px-5 py-1 md:mx-0 md:flex-wrap md:px-0"
      >
        <FileButton
          testId="import-media"
          onFiles={(files) => void start(files)}
          disabled={pending}
          className={CHIP}
        >
          <Upload {...ICON} aria-hidden className="text-muted" />
          Import
        </FileButton>
        <button
          type="button"
          data-testid="home-library"
          disabled={pending}
          onClick={() => setLibrary(true)}
          className={CHIP}
        >
          <FolderOpen {...ICON} aria-hidden className="text-muted" />
          From library
        </button>
        {QUICK.map((q) => (
          <FileButton
            key={q.tool}
            testId={`quick-${q.tool}`}
            label={q.label}
            onFiles={(files) => void start(files, q.tool)}
            disabled={pending}
            className={CHIP}
          >
            <span aria-hidden className="text-muted">
              {q.icon}
            </span>
            {q.label}
          </FileButton>
        ))}
      </div>
      <LibraryPicker
        open={library}
        onClose={() => setLibrary(false)}
        confirmLabel={(n) => `New reel with ${n}`}
        onPick={(assets) => {
          setLibrary(false)
          void start(assets)
        }}
      />
      {autoEditOpen && (
        <AutoEditSheet
          open
          onClose={closeAutoEdit}
          prefill={{ ...(topic ? { topic } : {}), ...(vibe ? { vibe } : {}) }}
        />
      )}

      <SectionTitle
        action={
          (showAll || sorted.length > shown.length) && (
            <SectionAction onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
              {showAll ? 'Show less' : `Show all (${sorted.length})`}
            </SectionAction>
          )
        }
      >
        Recent
      </SectionTitle>
      {projects.isPending ? (
        <ul className={GRID} aria-label="Loading projects">
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <Skeleton className="aspect-[9/16] w-full rounded-xl" />
              <Skeleton className="mt-2 h-4 w-3/4 rounded-md" />
              <Skeleton className="mt-1.5 h-3 w-1/3 rounded-md" />
            </li>
          ))}
        </ul>
      ) : projects.isError ? (
        <EmptyState
          tone="danger"
          icon={<CloudOff />}
          title="Couldn't load projects"
          description={projects.error.message}
          action={
            <Button pill onClick={() => void projects.refetch()}>
              Try again
            </Button>
          }
          className="rounded-card bg-surface py-10 shadow-card"
        />
      ) : sorted.length === 0 ? (
        <EmptyProjects />
      ) : (
        <ul className={GRID} data-testid="projects">
          {shown.map((p) => (
            <li key={p.id}>
              <ProjectCard project={p} />
            </li>
          ))}
        </ul>
      )}

      <TemplateCarousel />
    </AppFrame>
  )
}

/** A quiet nudge when there's nothing yet (the start buttons are right above). */
function EmptyProjects() {
  return (
    <div className="flex items-center gap-4 rounded-card bg-surface p-4 shadow-card">
      <div
        aria-hidden
        className="grid h-16 w-10 shrink-0 place-items-center rounded-md bg-surface-2 text-muted"
      >
        <Clapperboard size={18} strokeWidth={1.75} />
      </div>
      <div className="min-w-0">
        <p className="font-medium">No reels yet</p>
        <p className="mt-0.5 text-small text-muted">
          Start a new project, or let Auto edit cut one from your clips.
        </p>
      </div>
    </div>
  )
}
