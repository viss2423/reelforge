import { ClipFrames } from '@/components/ClipFrames.tsx'
import {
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
  ArrowDownWideNarrow,
  type LucideIcon,
} from 'lucide-react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { memo, useRef, lazy, Suspense, useEffect, useState, useMemo } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { prefetchAssets, useProjects } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { EmptyState } from '@/components/EmptyState.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'

import { setEditorMode } from '@/editor/mode.ts'
import type { QuickToolId } from '@/editor/panels/ai/pendingTool.ts'
import { hasOpenImport } from '@/state/imports.ts'
import { AppFrame, SectionAction, SectionTitle } from './AppFrame.tsx'
import type { AutoEditPrefill } from './home/AutoEditSheet.tsx'
import { LibraryPicker } from './home/LibraryPicker.tsx'
import { ProjectCard } from './home/ProjectCard.tsx'
import { TemplateCarousel } from './home/Templates.tsx'
import { useStartProject } from './home/useImport.ts'

const Templates = memo(TemplateCarousel)

/** Projects shown before "Show all" (one row on wide screens). */
const PREVIEW = 6
const GRID_BASE = 'grid grid-cols-2 gap-x-3 gap-y-5 min-[540px]:grid-cols-3 md:gap-x-4'
const GRID = GRID_BASE + ' lg:grid-cols-6'
const VIEW_KEY = 'reelforge.projects.view'
const titles = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function prefersList() {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list'
  } catch {
    return false
  }
}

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
const fetchAhead = (qc: QueryClient) => {
  void prefetchAssets(qc)
  void loadSheet().catch(() => undefined)
  void import('@/editor/EditorScreen.tsx').catch(() => undefined)
}

const TOOL =
  'pressable flex min-h-11 flex-col items-center justify-center gap-1 rounded-lg text-center text-xs font-medium text-fg hover:bg-surface-2 [&>svg]:shrink-0 [&>svg]:size-9 [&>svg]:rounded-xl [&>svg]:bg-surface [&>svg]:p-2'
const VIEW_BUTTON =
  'pressable grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg'

/** Home: make a reel with the AI or yourself, quick tools, recent projects, templates. */
export function HomeScreen() {
  const projects = useProjects()
  const qc = useQueryClient()
  const { start, pending } = useStartProject()
  const [showAll, setShowAll] = useState(false)
  const searchButton = useRef<HTMLButtonElement>(null)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [list, setList] = useState(prefersList)
  const [order, setOrder] = useState('updated')
  const toggleView = () => {
    setList(!list)
    try {
      localStorage.setItem(VIEW_KEY, list ? 'grid' : 'list')
    } catch {
      // Private browsing may allow the change only for this visit.
    }
  }
  const [library, setLibrary] = useState(false)
  // `?autoedit=1&topic=…&vibe=…` (from the trends screen) opens Auto edit prefilled.
  const [params, setParams] = useSearchParams()
  const autoEditOpen = params.get('autoedit') === '1'
  const openAutoEdit = () => setParams({ autoedit: '1' })
  const closeAutoEdit = () => setParams({}, { replace: true })
  const topic = params.get('topic') ?? undefined
  const vibe = params.get('vibe') ?? undefined
  const templateRef = params.get('template')
  const trendHook = params.get('hook')
  // The song tapped on the trends screen.
  const { song, recording } = (useLocation().state as AutoEditPrefill | null) ?? {}

  useEffect(() => {
    const t = setTimeout(() => fetchAhead(qc), 1500)
    return () => clearTimeout(t)
  }, [qc])

  const sorted = useMemo(
    () => projects.data?.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)) ?? [],
    [projects.data],
  )
  // Projects nothing was ever added to wait behind "Show all" (one whose clips are still
  // owed is not one of those).
  const started = sorted.filter((p) => p.duration > 0 || hasOpenImport(p.id))
  const term = query.trim().toLocaleLowerCase()
  const browsing = showAll || searching
  const matches = term
    ? sorted.filter((p) => p.name.toLocaleLowerCase().includes(term))
    : browsing
      ? sorted
      : (started.length ? started : sorted).slice(0, PREVIEW)
  const shown =
    !browsing || order === 'updated'
      ? matches
      : matches.toSorted((a, b) =>
          order === 'title' ? titles.compare(a.name, b.name) : b.duration - a.duration,
        )

  const featured = !browsing && !list ? started[0] : undefined
  const rest = featured ? shown.slice(1) : shown
  return (
    <AppFrame
      title="Projects"
      logo
      actions={
        sorted.length > 0 && (
          <button
            type="button"
            className={VIEW_BUTTON + ' bg-surface rounded-full!'}
            ref={searchButton}
            aria-label="Search projects"
            title={searching ? 'Close search' : 'Search projects'}
            aria-expanded={searching}
            onClick={() => {
              setSearching(!searching)
              setQuery('')
            }}
          >
            {searching ? <X size={18} /> : <Search size={18} />}
          </button>
        )
      }
    >
      <div className={featured ? 'grid items-center gap-4 lg:grid-cols-[1.25fr_1fr] lg:gap-8' : ''}>
        {featured && <ProjectCard key={featured.id} project={featured} featured />}
        <div className="min-w-0">
          <section aria-label="New reel" className="grid w-full grid-cols-2 gap-3">
            <Button
              variant="primary"
              icon={<Plus size={20} aria-hidden />}
              aria-label="New project"
              title="Open a blank project in Pro"
              disabled={pending}
              className="h-13 rounded-xl! px-1! text-small whitespace-nowrap sm:text-body"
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
              className="h-13 rounded-xl! px-1! text-small whitespace-nowrap sm:text-body"
            >
              Auto edit
            </Button>
          </section>
          <div
            role="group"
            aria-label="Quick tools"
            className="mt-4 grid grid-cols-3 gap-x-1 gap-y-2 sm:grid-cols-6 lg:mt-5 lg:grid-cols-3"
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
        </div>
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
        <Suspense
          fallback={
            <div
              role="status"
              className="fixed inset-x-0 top-1/2 z-50 mx-auto w-fit rounded-xl bg-accent px-4 py-3 text-small text-accent-fg shadow-lg"
            >
              Opening Auto edit…
            </div>
          }
        >
          <AutoEditSheet
            open
            onClose={closeAutoEdit}
            prefill={{
              ...(topic ? { topic } : {}),
              ...(vibe ? { vibe } : {}),
              ...(templateRef ? { templateRef } : {}),
              ...(trendHook ? { trendHook } : {}),
              ...(song ? { song } : {}),
              ...(recording ? { recording } : {}),
            }}
          />
        </Suspense>
      )}

      {(!featured || rest.length > 0 || sorted.length > 1) && (
        <SectionTitle
          className="mt-4 flex-wrap gap-y-0 border-t border-line pt-3 md:mt-6"
          action={
            sorted.length > 0 && (
              <div className="-mr-2 flex items-center">
                {!searching && (showAll || sorted.length > shown.length) && (
                  <SectionAction onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
                    {showAll ? 'Show less' : `Show all (${sorted.length})`}
                  </SectionAction>
                )}

                <button
                  type="button"
                  className={VIEW_BUTTON + ' ml-2'}
                  aria-label={list ? 'Grid view' : 'List view'}
                  title={list ? 'Grid view' : 'List view'}
                  onClick={toggleView}
                >
                  {list ? <LayoutGrid size={18} /> : <List size={20} />}
                </button>
              </div>
            )
          }
        >
          {term ? 'Results' : browsing ? 'All projects' : 'Recent'}
        </SectionTitle>
      )}
      {browsing && sorted.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          {searching ? (
            <label className="flex h-11 min-w-0 flex-[1_1_16rem] items-center gap-2 rounded-lg border border-line bg-surface px-3 focus-within:border-accent-line">
              <Search size={16} className="shrink-0 text-muted" aria-hidden />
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
                className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted"
              />
            </label>
          ) : null}
          <div
            className={
              searching
                ? 'flex flex-[1_0_auto] items-center justify-between gap-3 text-small text-muted sm:flex-none'
                : 'flex w-full items-center justify-between gap-3 text-small text-muted'
            }
          >
            <span role="status" className="tabular-nums">
              {shown.length} {shown.length === 1 ? 'project' : 'projects'}
            </span>
            <label className="flex min-h-11 items-center gap-1 rounded-md px-1 text-fg hover:bg-surface-2">
              <ArrowDownWideNarrow size={16} className="text-muted" aria-hidden />
              <select
                aria-label="Sort projects"
                value={order}
                onChange={(e) => setOrder(e.target.value)}
                className="min-h-11 cursor-pointer bg-transparent px-1 text-small font-medium"
              >
                <option value="updated">Last edited</option>
                <option value="title">Name A–Z</option>
                <option value="duration">Longest first</option>
              </select>
            </label>
          </div>
        </div>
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
      ) : projects.isError && !projects.data ? (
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
        <ul
          className={
            list ? 'divide-y divide-line' : featured ? GRID_BASE + ' lg:grid-cols-5' : GRID
          }
          data-testid="projects"
        >
          {shown.length === 0 && (
            <li className="col-span-full py-5 text-muted" role="status">
              No matching projects
            </li>
          )}
          {rest.map((p) => (
            <li key={p.id}>
              <ProjectCard project={p} list={list} />
            </li>
          ))}
        </ul>
      )}

      {!term && <Templates />}
    </AppFrame>
  )
}

/** A quiet nudge when there's nothing yet (the start buttons are right above). */
function EmptyProjects() {
  return (
    <div className="flex items-center gap-4 rounded-card bg-surface p-4 shadow-card">
      <div aria-hidden className="grid w-20 shrink-0 place-items-center">
        <ClipFrames className="w-20 shrink-0" />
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
