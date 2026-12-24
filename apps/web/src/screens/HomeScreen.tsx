import { useMediaQuery } from '@/lib/useMediaQuery.ts'
import {
  CloudOff,
  Plus,
  Search,
  X,
  LayoutGrid,
  List,
  ArrowDownWideNarrow,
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
import { cn } from '@/lib/cn.ts'
import { AppFrame, SectionTitle } from './AppFrame.tsx'
import type { AutoEditPrefill } from './home/AutoEditSheet.tsx'
import { LibraryPicker } from './home/LibraryPicker.tsx'
import { ProjectCard } from './home/ProjectCard.tsx'
import { TemplateCarousel } from './home/Templates.tsx'
import { useStartProject } from './home/useImport.ts'

const Templates = memo(TemplateCarousel)

/** Projects shown before "Show all" (one row on wide screens). */
const PREVIEW = 6
/** The same on phones: the last one large, then two rows of two. */
const PHONE_PREVIEW = 5
/** One sheet of pictures: edge to edge on phones, a hair between them. */
const GRID = 'grid grid-cols-2 gap-0.5 max-md:-mx-5 min-[540px]:grid-cols-3 lg:grid-cols-5'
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
const QUICK: ReadonlyArray<{ tool: QuickToolId; label: string }> = [
  { tool: 'captions', label: 'Auto captions' },
  { tool: 'silence', label: 'Remove silences' },
  { tool: 'reframe', label: 'Reframe' },
  { tool: 'voice', label: 'Clean audio' },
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
  'pressable flex min-h-12 w-full items-center justify-start! border-b border-line text-left text-body font-medium text-fg hover:text-muted'
const VIEW_BUTTON =
  'pressable grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg'

/** Home: the last reel, large, then the others; one button makes a new one. */
export function HomeScreen() {
  const projects = useProjects()
  const phone = useMediaQuery('(max-width: 767px)')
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
      : (started.length ? started : sorted).slice(0, phone ? PHONE_PREVIEW : PREVIEW)
  const shown =
    !browsing || order === 'updated'
      ? matches
      : matches.toSorted((a, b) =>
          order === 'title' ? titles.compare(a.name, b.name) : b.duration - a.duration,
        )

  const featured = !browsing && !list ? started[0] : undefined
  const rest = featured ? shown.slice(1) : shown
  const newReel = (
    <section aria-label="New reel" className="flex w-full items-center gap-2 md:w-auto">
      <Button
        variant="primary"
        size="lg"
        data-testid="auto-edit"
        onClick={openAutoEdit}
        className="flex-1 text-[1.0625rem]! md:h-12! md:flex-none md:px-8"
      >
        New reel
      </Button>
      <Button
        variant="ghost"
        size="lg"
        aria-label="From scratch, new project"
        title="An empty reel with every control"
        disabled={pending}
        className="px-4! whitespace-nowrap md:h-12!"
        onClick={() => {
          setEditorMode('pro')
          void start()
        }}
      >
        From scratch
      </Button>
    </section>
  )
  const tools = (
    <section aria-label="Quick tools">
      <SectionTitle className="mt-10">Start from a clip</SectionTitle>
      <div className="grid grid-cols-2 gap-x-6 border-t border-line md:grid-cols-3">
        <FileButton
          testId="import-media"
          onFiles={(files) => void start(files)}
          disabled={pending}
          className={TOOL}
        >
          Import
        </FileButton>
        <button
          type="button"
          data-testid="home-library"
          disabled={pending}
          onClick={() => setLibrary(true)}
          className={TOOL}
        >
          From library
        </button>
        {QUICK.map(({ tool, label }) => (
          <FileButton
            key={tool}
            testId={`quick-${tool}`}
            label={label}
            onFiles={(files) => void start(files, tool)}
            disabled={pending}
            className={TOOL}
          >
            {label}
          </FileButton>
        ))}
      </div>
    </section>
  )
  const more = (!featured || rest.length > 0 || sorted.length > 1) && (
    <div
      className={
        featured
          ? 'mt-1 -mr-2 flex items-center justify-between gap-3'
          : '-mr-2 mb-3 flex min-h-11 items-center justify-between gap-3'
      }
    >
      {!featured && (
        <h2 className="text-title">{term ? 'Results' : browsing ? 'All reels' : 'Recent'}</h2>
      )}
      {sorted.length > 0 && (
        <>
          {!searching && (showAll || sorted.length > shown.length) ? (
            <button
              type="button"
              aria-expanded={showAll}
              onClick={() => setShowAll((v) => !v)}
              className={cn(
                'pressable min-h-11 text-small font-semibold hover:text-muted',
                !featured && 'ml-auto',
              )}
            >
              {showAll ? 'Show less' : `Show all (${sorted.length})`}
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            className={VIEW_BUTTON}
            aria-label={list ? 'Grid view' : 'List view'}
            title={list ? 'Grid view' : 'List view'}
            onClick={toggleView}
          >
            {list ? <LayoutGrid size={20} /> : <List size={20} />}
          </button>
        </>
      )}
    </div>
  )
  return (
    <AppFrame
      title="Reels"
      logo
      hero={featured && <ProjectCard key={featured.id} project={featured} featured />}
      dock={phone && newReel}
      actions={
        sorted.length > 0 && (
          <button
            type="button"
            className="pressable -mr-2.5 grid size-11 shrink-0 place-items-center text-fg"
            ref={searchButton}
            aria-label="Search projects"
            title={searching ? 'Close search' : 'Search projects'}
            aria-expanded={searching}
            onClick={() => {
              setSearching(!searching)
              setQuery('')
            }}
          >
            {searching ? <X size={22} /> : <Search size={22} />}
          </button>
        )
      }
    >
      {!phone && <div className="mb-6 -ml-0.5">{newReel}</div>}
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

      {!featured && more}
      {browsing && sorted.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          {searching ? (
            <label className="flex h-11 min-w-0 flex-[1_1_16rem] items-center gap-2 rounded-md bg-surface-2 px-3 focus-within:outline-2 focus-within:outline-fg">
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
              {shown.length} {shown.length === 1 ? 'reel' : 'reels'}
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
              <Skeleton className="aspect-[4/5] w-full rounded-none" />
            </li>
          ))}
        </ul>
      ) : projects.isError && !projects.data ? (
        <EmptyState
          tone="danger"
          icon={<CloudOff />}
          title="Couldn't load your reels"
          description={projects.error.message}
          action={<Button onClick={() => void projects.refetch()}>Try again</Button>}
        />
      ) : sorted.length === 0 ? (
        <EmptyProjects />
      ) : (
        <ul
          className={
            cn(list ? 'divide-y divide-line' : GRID, featured && 'max-md:mt-0.5')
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

      {featured && more}
      {!term && <Templates />}
      {tools}
    </AppFrame>
  )
}

/** The first visit: what to do, in one line. The buttons are below it. */
function EmptyProjects() {
  return (
    <div className="py-10">
      <p className="font-display text-display">No reels yet</p>
      <p className="mt-3 max-w-xs text-muted">Pick some photos or videos and get a reel back.</p>
    </div>
  )
}
