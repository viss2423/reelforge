import { Clapperboard, CloudOff } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { useProjects } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { EmptyState } from '@/components/EmptyState.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'

import { setEditorMode } from '@/editor/mode.ts'
import type { QuickToolId } from '@/editor/panels/ai/pendingTool.ts'
import { AppFrame, SectionAction, SectionTitle } from './AppFrame.tsx'
import type { AutoEditPrefill } from './home/AutoEditSheet.tsx'
import { LibraryPicker } from './home/LibraryPicker.tsx'
import { ProjectCard } from './home/ProjectCard.tsx'
import { TemplateCarousel } from './home/Templates.tsx'
import { useStartProject } from './home/useImport.ts'

/** Projects shown before "Show all" (one row on wide screens). */
const PREVIEW = 6
const GRID = 'grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 lg:grid-cols-6'

/** One-tap tools: pick clips, then the editor opens on that tool. */
const QUICK: ReadonlyArray<{ tool: QuickToolId; label: string }> = [
  { tool: 'captions', label: 'Auto captions' },
  { tool: 'silence', label: 'Remove silences' },
  { tool: 'reframe', label: 'Reframe' },
  { tool: 'voice', label: 'Clean audio' },
]

const loadSheet = () => import('./home/AutoEditSheet.tsx')
const AutoEditSheet = lazy(async () => ({ default: (await loadSheet()).AutoEditSheet }))

/** What the next tap needs, fetched once this screen is done: it then opens at once. */
const fetchAhead = () => {
  void loadSheet()
  void import('@/editor/EditorScreen.tsx')
}

const CHIP =
  'pressable flex h-11 shrink-0 items-center rounded-full px-4 text-small font-medium text-fg ring-1 ring-line-strong ring-inset hover:bg-surface-2'

/** Home: make a reel with the AI or yourself, quick tools, recent projects, templates. */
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
  // The song tapped on the trends screen.
  const song = (useLocation().state as { song?: AutoEditPrefill['song'] } | null)?.song

  useEffect(() => {
    const t = setTimeout(fetchAhead, 1500)
    return () => clearTimeout(t)
  }, [])

  const sorted = projects.data?.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)) ?? []
  // Projects nothing was ever added to wait behind "Show all".
  const started = sorted.filter((p) => p.duration > 0)
  const shown = showAll ? sorted : (started.length ? started : sorted).slice(0, PREVIEW)

  return (
    <AppFrame title="Projects" logo>
      <section
        aria-label="New reel"
        className="mt-2 flex flex-col gap-5 rounded-sheet bg-surface p-5 md:flex-row md:items-center md:justify-between md:p-8"
      >
        <h2 className="text-display text-balance">Make a reel</h2>
        <div className="grid grid-cols-2 gap-2 md:w-96">
          <Button
            variant="primary"
            size="lg"
            block
            data-testid="auto-edit"
            aria-label="Auto edit with AI"
            onClick={openAutoEdit}
          >
            With AI
          </Button>
          <Button
            size="lg"
            block
            aria-label="New project in Pro"
            disabled={pending}
            onClick={() => {
              setEditorMode('pro')
              void start()
            }}
            className="bg-surface-3"
          >
            In Pro
          </Button>
        </div>
      </section>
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
          Import
        </FileButton>
        <button
          type="button"
          data-testid="home-library"
          disabled={pending}
          onClick={() => setLibrary(true)}
          className={CHIP}
        >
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
        <Suspense>
          <AutoEditSheet
            open
            onClose={closeAutoEdit}
            prefill={{
              ...(topic ? { topic } : {}),
              ...(vibe ? { vibe } : {}),
              ...(song ? { song } : {}),
            }}
          />
        </Suspense>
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
              <Skeleton className="aspect-[4/5] w-full rounded-card" />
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
          action={<Button onClick={() => void projects.refetch()}>Try again</Button>}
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
          Your photos and videos, cut to a song in about a minute.
        </p>
      </div>
    </div>
  )
}
