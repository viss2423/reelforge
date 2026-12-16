import {
  Clapperboard,
  CloudOff,
  Plus,
  Scissors,
  FolderOpen,
  Import,
  Captions,
  AudioLines,
  Scan,
  Mic,
  Search,
  X,
  LayoutGrid,
  List,
  type LucideIcon,
} from 'lucide-react'
import { useRef, lazy, Suspense, useEffect, useState } from 'react'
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
const GRID = 'grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 md:gap-x-4 lg:grid-cols-6'

/** One-tap tools: pick clips, then the editor opens on that tool. */
const QUICK: ReadonlyArray<{ tool: QuickToolId; label: string; icon: LucideIcon }> = [
  { tool: 'captions', label: 'Auto captions', icon: Captions },
  { tool: 'silence', label: 'Remove silences', icon: AudioLines },
  { tool: 'reframe', label: 'Reframe', icon: Scan },
  { tool: 'voice', label: 'Clean audio', icon: Mic },
]

const focusSearch = (node: HTMLInputElement | null) => node?.focus()

const loadSheet = () => import('./home/AutoEditSheet.tsx')
const AutoEditSheet = lazy(async () => ({ default: (await loadSheet()).AutoEditSheet }))

/** What the next tap needs, fetched once this screen is done: it then opens at once. */
const fetchAhead = () => {
  void loadSheet()
  void import('@/editor/EditorScreen.tsx')
}

const TOOL =
  'pressable flex min-h-14 flex-col items-center justify-center gap-1 rounded-md px-1 py-1 text-center text-label font-medium text-fg hover:bg-surface-2 sm:text-small lg:flex-row lg:gap-2'
const VIEW_BUTTON =
  'pressable grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg'

/** Home: make a reel with the AI or yourself, quick tools, recent projects, templates. */
export function HomeScreen() {
  const projects = useProjects()
  const { start, pending } = useStartProject()
  const [showAll, setShowAll] = useState(false)
  const searchButton = useRef<HTMLButtonElement>(null)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [list, setList] = useState(false)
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
  const term = query.trim().toLocaleLowerCase()
  const shown = term
    ? sorted.filter((p) => p.name.toLocaleLowerCase().includes(term))
    : showAll
      ? sorted
      : (started.length ? started : sorted).slice(0, PREVIEW)

  return (
    <AppFrame
      title="Projects"
      logo
      actions={
        <section aria-label="New reel" className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
          <Button
            variant="primary"
            icon={<Plus size={19} aria-hidden />}
            aria-label="New project"
            title="Open a blank project in Pro"
            disabled={pending}
            className="px-2 text-small sm:px-5 sm:text-body"
            onClick={() => {
              setEditorMode('pro')
              void start()
            }}
          >
            New project
          </Button>
          <Button
            icon={<Scissors size={17} aria-hidden />}
            data-testid="auto-edit"
            aria-label="Auto edit with AI"
            onClick={openAutoEdit}
            className="px-2 text-small sm:px-5 sm:text-body"
          >
            Auto edit
          </Button>
        </section>
      }
    >
      <div
        role="group"
        aria-label="Quick tools"
        className="grid grid-cols-3 gap-1 border-y border-line py-2 sm:grid-cols-6"
      >
        <FileButton
          testId="import-media"
          onFiles={(files) => void start(files)}
          disabled={pending}
          className={TOOL}
        >
          <Import size={20} strokeWidth={1.7} aria-hidden />
          Import
        </FileButton>
        <button
          type="button"
          data-testid="home-library"
          disabled={pending}
          onClick={() => setLibrary(true)}
          className={TOOL}
        >
          <FolderOpen size={20} strokeWidth={1.7} aria-hidden />
          From library
        </button>
        {QUICK.map(({ tool, label, icon: Icon }) => (
          <FileButton
            key={tool}
            testId={`quick-${tool}`}
            label={label}
            onFiles={(files) => void start(files, tool)}
            disabled={pending}
            className={TOOL}
          >
            <Icon size={20} strokeWidth={1.7} aria-hidden />
            {tool === 'silence' ? (
              <>
                <span className="sm:hidden">Trim pauses</span>
                <span className="hidden sm:inline">{label}</span>
              </>
            ) : (
              label
            )}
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
        className="mt-5"
        action={
          sorted.length > 0 && (
            <div className="-mr-2 flex items-center">
              {!term && (showAll || sorted.length > shown.length) && (
                <SectionAction onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
                  {showAll ? 'Show less' : `Show all (${sorted.length})`}
                </SectionAction>
              )}
              <button
                type="button"
                className={VIEW_BUTTON + ' ml-3'}
                ref={searchButton}
                aria-label="Search projects"
                aria-expanded={searching}
                onClick={() => {
                  setSearching(!searching)
                  setQuery('')
                }}
              >
                {searching ? <X size={18} /> : <Search size={18} />}
              </button>
              <button
                type="button"
                className={VIEW_BUTTON}
                aria-label={list ? 'Grid view' : 'List view'}
                onClick={() => setList((v) => !v)}
              >
                {list ? <LayoutGrid size={18} /> : <List size={20} />}
              </button>
            </div>
          )
        }
      >
        {term ? 'Results' : showAll ? 'All projects' : 'Recent'}
      </SectionTitle>
      {searching && (
        <input
          ref={focusSearch}
          type="search"
          aria-label="Project name search"
          placeholder="Search all projects"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setQuery('')
              setSearching(false)
              searchButton.current?.focus()
            }
          }}
          className="mb-4 h-11 w-full rounded-md border border-line-strong bg-canvas px-3 text-base"
        />
      )}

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
        <ul className={list ? 'divide-y divide-line' : GRID} data-testid="projects">
          {shown.length === 0 && (
            <li className="col-span-full py-5 text-muted" role="status">
              No matching projects
            </li>
          )}
          {shown.map((p) => (
            <li key={p.id}>
              <ProjectCard project={p} list={list} />
            </li>
          ))}
        </ul>
      )}

      {!term && <TemplateCarousel />}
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
          Import photos or clips to start your first edit.
        </p>
      </div>
    </div>
  )
}
