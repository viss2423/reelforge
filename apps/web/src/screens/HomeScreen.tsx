import {
  AudioWaveform,
  Captions,
  Clapperboard,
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
import { AppFrame, SectionTitle } from './AppFrame.tsx'
import { AutoEditSheet } from './home/AutoEditSheet.tsx'
import { LibraryPicker } from './home/LibraryPicker.tsx'
import { ProjectCard } from './home/ProjectCard.tsx'
import { TemplateCarousel } from './home/Templates.tsx'
import { useStartProject } from './home/useImport.ts'

/** Projects shown before "Show all" (two rows on phones, one on wide screens). */
const PREVIEW = 6
const GRID = 'grid grid-cols-3 gap-x-2 gap-y-4 sm:grid-cols-4 lg:grid-cols-6'

/** One-tap tools: pick clips, then the editor opens on that tool. */
const QUICK: ReadonlyArray<{ tool: QuickToolId; label: string; icon: ReactNode }> = [
  { tool: 'captions', label: 'Auto captions', icon: <Captions size={20} strokeWidth={1.75} /> },
  {
    tool: 'silence',
    label: 'Remove silences',
    icon: <AudioWaveform size={20} strokeWidth={1.75} />,
  },
  { tool: 'reframe', label: 'Reframe', icon: <ScanFace size={20} strokeWidth={1.75} /> },
  { tool: 'voice', label: 'Clean audio', icon: <Mic size={20} strokeWidth={1.75} /> },
]

const QUICK_TILE =
  'flex h-11 shrink-0 items-center gap-2 rounded-xl bg-surface-2 px-3.5 text-small font-medium text-fg transition-colors duration-100 hover:bg-surface-3'

/** Home: two plain starts, quick tools, your projects, trending templates. */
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
  const shown = showAll ? sorted : sorted.slice(0, PREVIEW)

  return (
    <AppFrame title="Projects" logo>
      <div className="mt-1 grid grid-cols-2 gap-2 md:mt-6 md:max-w-xl">
        <button
          type="button"
          aria-label="New project"
          disabled={pending}
          onClick={() => void start()}
          className="flex h-24 flex-col justify-between rounded-xl bg-accent p-3 text-left text-accent-fg transition-colors duration-100 hover:bg-accent-hover disabled:opacity-60"
        >
          <Plus size={22} strokeWidth={2} aria-hidden />
          <span className="font-semibold">New project</span>
        </button>
        <button
          type="button"
          data-testid="auto-edit"
          onClick={openAutoEdit}
          className="flex h-24 flex-col justify-between rounded-xl bg-surface-2 p-3 text-left transition-colors duration-100 hover:bg-surface-3"
        >
          <Clapperboard size={22} strokeWidth={1.75} aria-hidden />
          <span className="flex min-w-0 flex-col">
            <span className="font-semibold">Auto edit</span>
            <span className="truncate text-small text-muted">Clips to a beat-cut reel</span>
          </span>
        </button>
      </div>
      <div
        role="group"
        aria-label="Quick tools"
        className="no-scrollbar -mx-4 mt-2 flex gap-2 overflow-x-auto px-4 md:mx-0 md:px-0"
      >
        <FileButton
          testId="import-media"
          onFiles={(files) => void start(files)}
          disabled={pending}
          className={QUICK_TILE}
        >
          <Upload size={20} strokeWidth={1.75} aria-hidden />
          Import
        </FileButton>
        <button
          type="button"
          data-testid="home-library"
          disabled={pending}
          onClick={() => setLibrary(true)}
          className={QUICK_TILE}
        >
          <FolderOpen size={20} strokeWidth={1.75} aria-hidden />
          From library
        </button>
        {QUICK.map((q) => (
          <FileButton
            key={q.tool}
            testId={`quick-${q.tool}`}
            label={q.label}
            onFiles={(files) => void start(files, q.tool)}
            disabled={pending}
            className={QUICK_TILE}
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
          sorted.length > PREVIEW && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              aria-expanded={showAll}
              className="-mr-2 h-8 rounded-md px-2 text-small font-medium text-accent hover:bg-surface-2"
            >
              {showAll ? 'Show less' : `Show all (${sorted.length})`}
            </button>
          )
        }
      >
        Your projects
      </SectionTitle>
      {projects.isPending ? (
        <ul className={GRID}>
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <Skeleton className="aspect-[9/16] w-full rounded-md" />
              <Skeleton className="mt-2 h-4 w-3/4" />
            </li>
          ))}
        </ul>
      ) : projects.isError ? (
        <EmptyState
          title="Couldn't load projects"
          description={projects.error.message}
          action={<Button onClick={() => void projects.refetch()}>Retry</Button>}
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

/** A quiet nudge when there's nothing yet. */
function EmptyProjects() {
  return (
    <div className="flex items-center gap-4 rounded-xl border border-line px-4 py-5">
      <div
        aria-hidden
        className="grid h-16 w-9 shrink-0 place-items-center rounded-sm bg-surface-2 text-muted"
      >
        <Clapperboard size={16} strokeWidth={1.75} />
      </div>
      <div className="min-w-0">
        <p className="font-medium">No reels yet</p>
        <p className="text-small text-muted">Start a new project or let Auto edit cut one.</p>
      </div>
    </div>
  )
}
