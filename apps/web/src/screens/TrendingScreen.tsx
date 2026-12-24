/**
 * Trending: a "Today" feed of what the host's trend engine found — the top five topics as
 * a ranked list (tap for a reel idea, or the arrow to make the reel straight away; thumbs
 * up/down to tune the feed), more topics as chips, trending sounds as a rail, copyable
 * hashtags and the templates generated today. Pull down (or tap refresh) to ask the host for
 * a fresh run.
 */
import {
  ArrowUpRight,
  ChevronDown,
  Copy,
  Eye,
  Hash,
  Lightbulb,
  Pause,
  Play,
  RefreshCw,
  Clapperboard,
  CloudOff,
  TriangleAlert,
  TrendingUp,
} from 'lucide-react'
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type TouchEvent,
} from 'react'
import { useNavigate } from 'react-router'
import { displayTitle, type LibraryTrack } from '@reelforge/core'
import { useQuery } from '@tanstack/react-query'
import { FileButton } from '@/components/FileButton.tsx'
import type { AutoEditPrefill } from './home/AutoEditSheet.tsx'
import { chartRecordings } from './trending/chartKey.ts'
import { api } from '@/api/index.ts'
import {
  usePacks,
  useRefreshTrends,
  useTrendFeedback,
  useTrendIdea,
  useTrends,
} from '@/api/queries.ts'
import type { ReelIdea, Trends, TrendVote } from '@/api/schemas.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { EmptyState } from '@/components/EmptyState.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'
import { ReadyMusic } from '@/editor/panels/root/ReadyMusic.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { toast } from '@/components/Toast.tsx'
import type { ReelSong } from '@/editor/panels/ai/autoedit/song.ts'
import { soundProfile, tempoKnown } from '@/editor/panels/model/trendSounds.ts'
import { cn } from '@/lib/cn.ts'
import { latestMatchingTemplate, listTemplates, type TemplateEntry } from '@/lib/packs.ts'
import { autoEditUrl, hiddenTopics, postText, sourceLabel, voteOf } from '@/lib/trends.ts'
import { AppFrame, SectionAction, SectionTitle } from './AppFrame.tsx'
import { TemplateRail, TemplateSheet } from './home/Templates.tsx'
import {
  LifecycleBadge,
  PlatformBadge,
  TrendCredits,
  TrendFilters,
  TrendFreshness,
  VoteButtons,
} from './trending/TrendBits.tsx'

const PULL_THRESHOLD = 70
const TOP = 5
const CHIPS_COLLAPSED = 8
const TAGS_COLLAPSED = 10

/** "10h ago"-style age for the freshness chip. */
export const shortAgo = (iso: string, now = Date.now()): string => {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (Number.isNaN(s)) return ''
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86_400)}d ago`
}

/** Pull-to-refresh on the screen's scroll container (touch only; desktop uses the button). */
function usePullToRefresh(onRefresh: () => void) {
  const start = useRef<number | null>(null)
  const [pull, setPull] = useState(0)
  const scroller = (el: EventTarget) => (el as HTMLElement).closest('main')
  return {
    pull,
    handlers: {
      onTouchStart: (e: TouchEvent) => {
        start.current =
          (scroller(e.target)?.scrollTop ?? 0) <= 0 ? (e.touches[0]?.clientY ?? null) : null
      },
      onTouchMove: (e: TouchEvent) => {
        if (start.current === null) return
        setPull(Math.max(0, Math.min(120, (e.touches[0]?.clientY ?? 0) - start.current)))
      },
      onTouchEnd: () => {
        if (pull >= PULL_THRESHOLD) onRefresh()
        start.current = null
        setPull(0)
      },
    },
  }
}

type OnVote = (topic: string, vote: TrendVote | 'clear') => void

/**
 * Thumbs up/down with optimistic UI: the cached feed changes at once (a thumbs-down hides the
 * topic, with an Undo that puts back the vote it replaced) and goes back with an error toast if
 * the host refuses.
 */
function useVote(trends: Trends | undefined): OnVote {
  const { mutate } = useTrendFeedback()
  return (topic, vote) => {
    const name = displayTitle(topic)
    const before = voteOf(trends, topic)
    mutate(
      { topic, vote },
      {
        onError: (e) => toast.error('Couldn’t save your feedback', e.message),
      },
    )
    if (vote === 'down')
      toast(`Hidden “${name}”`, {
        description: 'You’ll see fewer topics like it.',
        action: { label: 'Undo', onClick: () => mutate({ topic, vote: before ?? 'clear' }) },
      })
  }
}

const copy = async (text: string, what: string) => {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`${what} copied`)
  } catch {
    toast.error('Copy is not available here')
  }
}

/** Auto Edit link for a topic: its cached idea when there is one, else topic + vibe. */
const makeUrlFor = (text: string, trends: Trends): string | undefined => {
  const idea = trends.ideas.find((i) => i.topic.toLowerCase() === text.toLowerCase())
  if (idea) return autoEditUrl(idea, idea.template || undefined)
  return autoEditUrl(
    { topic: text, title: text, hooks: [], shots: [], caption: '', hashtags: [], template: '' },
    undefined,
  )
}

type Sound = Trends['sounds'][number]

/** Auto Edit vibe that fits a chart sound (its mood words, else its energy and tempo). */
export const vibeForSound = (s: Pick<Sound, 'mood' | 'genre' | 'energy' | 'bpm'>): string => {
  const words = `${s.mood ?? ''} ${s.genre ?? ''}`.toLowerCase()
  if (/chill|calm|soft|sad|acoustic|lofi|lo-fi|indie|folk|r&b|soul/.test(words)) return 'aesthetic'
  if (/dark|epic|cinematic|ambient|score|classical|orchestral/.test(words)) return 'cinematic'
  if (/happy|fun|party|dance|disco|pop/.test(words)) return 'fun'
  if ((s.energy ?? 0) >= 0.7 || s.bpm >= 120) return 'energetic'
  return 'energetic'
}

export function TrendingScreen() {
  const [region, setRegion] = useState('ALL')
  const [niche, setNiche] = useState('')
  const trends = useTrends({ region, niche })
  const refresh = useRefreshTrends()
  const [topic, setTopic] = useState<string | null>(null)
  const [legend, setLegend] = useState(false)
  const onVote = useVote(trends.data)

  const doRefresh = () =>
    refresh.mutate(undefined, {
      onSuccess: () => toast.success('Refreshing trends…'),
      onError: (e) => toast.error('Could not refresh trends', e.message),
    })
  const { pull, handlers } = usePullToRefresh(doRefresh)
  const t = trends.data
  const updatedAt = t?.rerankedAt ?? t?.generatedAt
  const busy = refresh.isPending || t?.running === true

  return (
    <AppFrame
      title="Trending"
      actions={
        <IconButton
          label="Refresh trends"
          onClick={doRefresh}
          disabled={busy}

          icon={busy ? <Spinner size={18} /> : <RefreshCw size={20} strokeWidth={1.75} />}
        />
      }
    >
      <div {...handlers} data-testid="trending">
        <div
          aria-hidden
          className="flex items-end justify-center overflow-hidden text-small text-muted transition-[height]"
          style={{ height: pull }}
        >
          {pull >= PULL_THRESHOLD ? 'Release to refresh' : pull > 0 ? 'Pull to refresh' : ''}
        </div>
        {trends.isPending ? (
          <div className="mt-6 flex flex-col gap-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-16 w-full rounded-xl" />
            ))}
          </div>
        ) : trends.isError ? (
          <EmptyState
            tone="danger"
            icon={<CloudOff />}
            title="Couldn't load trends"
            description={trends.error.message}
            action={<Button onClick={() => void trends.refetch()}>Try again</Button>}
          />
        ) : !t || !updatedAt ? (
          <EmptyState
            icon={<TrendingUp size={28} />}
            title={busy ? 'Finding today’s trends…' : 'No trends yet'}
            description={t?.lastError ? `Last try failed: ${t.lastError}` : 'Checked once a day.'}
            action={
              <Button variant="primary" loading={busy} onClick={doRefresh}>
                Check now
              </Button>
            }
          />
        ) : (
          <>
            {/* One quiet status line under the title; tapping it lists the sources. */}
            <button
              type="button"
              data-testid="trends-updated"
              aria-expanded={legend}
              aria-controls="trend-sources-legend"
              onClick={() => setLegend((v) => !v)}
              className={cn(
                'pressable -ml-2 flex min-h-11 max-w-full items-center gap-1.5 rounded-md px-2 text-left text-small text-muted tabular-nums hover:bg-surface-2 hover:text-fg',
                t.stale && !busy && 'text-warning',
              )}
            >
              {t.stale && !busy && <TriangleAlert size={14} aria-hidden />}
              {busy ? 'Refreshing…' : <TrendFreshness trends={t} />}
              <ChevronDown
                size={15}
                aria-hidden
                className={cn('shrink-0 transition-transform', legend && 'rotate-180')}
              />
              {t.stale && !busy ? <span className="sr-only"> (out of date)</span> : null}
            </button>
            {legend && <SourcesLegend trends={t} />}
            <TrendFilters
              trends={t}
              region={t.region ?? region}
              niche={niche}
              onRegion={setRegion}
              onNiche={setNiche}
            />
            <TrendingContent trends={t} onTopic={setTopic} onVote={onVote} />
            <TrendCredits trends={t} />
          </>
        )}
      </div>
      {topic && (
        <IdeaSheet topic={topic} trends={t} onVote={onVote} onClose={() => setTopic(null)} />
      )}
    </AppFrame>
  )
}

/** Which colour is which source (opened from the "Updated" chip). */
function SourcesLegend({ trends }: { trends: Trends }) {
  return (
    <ul
      id="trend-sources-legend"
      data-testid="trend-sources-legend"
      aria-label="Sources"
      className="animate-rise mt-3 flex flex-wrap gap-x-4 gap-y-2 rounded-lg border border-line bg-surface px-4 py-3 text-small text-muted"
    >
      {trends.sources
        .filter((s) => s.state === 'ok')
        .map((s) => (
          <li key={s.id} className="flex items-center gap-1.5">
            <span className="text-fg">{sourceLabel(s.id)}</span>
            <span className="tabular-nums">{s.items}</span>
          </li>
        ))}
    </ul>
  )
}

/** Where a topic was seen, in words ("Google Trends · Reddit +1"), never unexplained dots. */
function SourceDots({ ids, className }: { ids: readonly string[]; className?: string }) {
  if (ids.length === 0) return null
  const names = ids.map(sourceLabel)
  return (
    <span
      className={cn('truncate text-small font-normal text-muted', className)}
      title={names.join(', ')}
    >
      {names.slice(0, 2).join(' · ')}
      {names.length > 2 && ` +${names.length - 2}`}
    </span>
  )
}

function TrendingContent({
  trends,
  onTopic,
  onVote,
}: {
  trends: Trends
  onTopic: (topic: string) => void
  onVote: OnVote
}) {
  const packs = usePacks()
  const navigate = useNavigate()
  const [chosen, setChosen] = useState<TemplateEntry | null>(null)
  const [allChips, setAllChips] = useState(false)
  const [allTags, setAllTags] = useState(false)
  const [showHidden, setShowHidden] = useState(false)
  const hidden = hiddenTopics(trends)
  const generated = useMemo(
    () => listTemplates(packs.data, trends).filter((e) => e.packId === 'trending-live'),
    [packs.data, trends],
  )
  const top = trends.topics.slice(0, TOP)
  const chips = [
    ...trends.topics.slice(TOP).map((s) => ({ ...s, format: false })),
    ...trends.formats.map((s) => ({ ...s, format: true })),
  ]
  const shownChips = allChips ? chips : chips.slice(0, CHIPS_COLLAPSED)

  const make = (text: string) => {
    const url = makeUrlFor(text, trends)
    if (url) void navigate(url)
    else onTopic(text)
  }

  // Phones read top to bottom; wide screens put the ranked list beside the chips.
  return (
    <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
      <section className="min-w-0 lg:order-0 lg:col-span-2">
        <Songs sounds={trends.sounds} previews={trends.soundPreview === true} />
      </section>
      <section className="min-w-0 lg:order-1 lg:row-span-2">
        <SectionTitle className="mt-8 lg:mt-6">Top topics</SectionTitle>
        <ol
          className="flex flex-col overflow-hidden rounded-lg border border-line bg-surface [&>*+*]:hairline-t"
          data-testid="trend-topics"
        >
          {top.map((s, i) => (
            <li
              key={s.text}
              className="flex flex-wrap items-center justify-end gap-x-1 px-3 transition-colors duration-100 hover:bg-surface-2 max-[480px]:pb-2"
            >
              <button
                type="button"
                aria-label={`Reel idea for ${s.text}`}
                onClick={() => onTopic(s.text)}
                className="flex min-h-16 min-w-0 flex-1 items-center gap-2 py-2.5 text-left max-[480px]:basis-full"
              >
                <span aria-hidden className="w-5 shrink-0 text-headline text-muted tabular-nums">
                  {i + 1}
                </span>
                {/* The name gets its own line: with the vote and Make buttons a phone-width
                    row had no room left for it beside the lifecycle badge. */}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="line-clamp-2 font-semibold [overflow-wrap:anywhere]">
                    {displayTitle(s.text)}
                  </span>
                  <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 empty:hidden">
                    <LifecycleBadge item={s} withPlatform={!!s.platforms?.length} />
                    <PlatformBadge item={s} />
                    <SourceDots ids={s.sources} className="hidden sm:inline" />
                  </span>
                </span>
              </button>
              <VoteButtons
                topic={s.text}
                vote={s.vote ?? voteOf(trends, s.text)}
                onVote={(v) => onVote(s.text, v)}
              />
              <button
                type="button"
                aria-label={`Make a reel about ${s.text}`}
                title="Make this reel"
                onClick={() => make(s.text)}
                className="pressable ml-1 flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-md bg-surface-2 px-3 text-small font-medium text-fg hover:bg-surface-3"
              >
                <span>Make</span>
                <ArrowUpRight size={16} strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      </section>

      {chips.length > 0 && (
        <section className="min-w-0 lg:order-2">
          <SectionTitle
            action={
              chips.length > CHIPS_COLLAPSED && (
                <button
                  type="button"
                  aria-expanded={allChips}
                  onClick={() => setAllChips((v) => !v)}
                  className="pressable -mr-2.5 flex min-h-11 items-center gap-1.5 rounded-md px-2.5 text-small font-medium text-accent hover:bg-surface-2"
                >
                  {allChips ? 'Show less' : `Show all (${chips.length})`}
                </button>
              )
            }
            className="mt-8 lg:mt-6"
          >
            More topics
          </SectionTitle>
          <ul className="flex flex-wrap gap-2" data-testid="trend-more-topics">
            {shownChips.map((s) => (
              <li className="max-w-full" key={`${s.format ? 'f' : 't'}:${s.text}`}>
                <button
                  type="button"
                  aria-label={`Reel idea for ${s.text}`}
                  onClick={() => onTopic(s.text)}
                  className="pressable flex min-h-11 max-w-full items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-left text-small font-medium hover:bg-surface-2"
                >
                  {s.format && (
                    <Clapperboard size={14} aria-hidden className="shrink-0 text-muted" />
                  )}
                  <span className="truncate">{displayTitle(s.text)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {trends.hashtags.length > 0 && (
        <section className="min-w-0 lg:order-3">
          <SectionTitle
            action={
              <div className="flex items-center">
                {trends.hashtags.length > TAGS_COLLAPSED && (
                  <button
                    type="button"
                    aria-expanded={allTags}
                    onClick={() => setAllTags((v) => !v)}
                    className="pressable flex min-h-11 items-center gap-1.5 rounded-md px-2.5 text-small font-medium text-muted hover:bg-surface-2 hover:text-fg"
                  >
                    {allTags ? 'Less' : `All ${trends.hashtags.length}`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void copy(trends.hashtags.map((h) => `#${h}`).join(' '), 'Hashtags')
                  }
                  className="pressable -mr-2.5 flex min-h-11 items-center gap-1.5 rounded-md px-2.5 text-small font-medium text-accent hover:bg-surface-2"
                >
                  <Copy size={14} aria-hidden /> Copy all
                </button>
              </div>
            }
          >
            Hashtags
          </SectionTitle>
          <ul className="flex flex-wrap gap-2" aria-label="Hashtags (tap to copy)">
            {(allTags ? trends.hashtags : trends.hashtags.slice(0, TAGS_COLLAPSED)).map((h) => (
              <li key={h} className="max-w-full">
                <button
                  type="button"
                  aria-label={`Copy #${h}`}
                  className="pressable flex min-h-11 max-w-full items-center gap-0.5 rounded-md bg-surface-2 px-3 text-left text-small font-medium text-fg hover:bg-surface-3"
                  onClick={() => void copy(`#${h}`, `#${h}`)}
                >
                  <Hash size={13} aria-hidden className="shrink-0 text-muted" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{h}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {generated.length > 0 && (
        <section className="min-w-0 lg:order-5 lg:col-span-2">
          <SectionTitle>New today</SectionTitle>
          <TemplateRail entries={generated} onPick={setChosen} testId="trend-templates" />
        </section>
      )}
      {hidden.length > 0 && (
        <section className="min-w-0 lg:order-6 lg:col-span-2">
          <SectionTitle
            action={
              <button
                type="button"
                aria-expanded={showHidden}
                aria-controls="trend-hidden-topics"
                onClick={() => setShowHidden((v) => !v)}
                className="pressable -mr-2.5 flex min-h-11 items-center gap-1.5 rounded-md px-2.5 text-small font-medium text-muted hover:bg-surface-2 hover:text-fg"
              >
                {showHidden ? 'Less' : `Show (${hidden.length})`}
              </button>
            }
          >
            Hidden topics
          </SectionTitle>
          {showHidden && (
            <ul
              id="trend-hidden-topics"
              className="flex flex-wrap gap-2"
              data-testid="trend-hidden-topics"
            >
              {hidden.map((h) => (
                <li key={h} className="max-w-full">
                  <button
                    type="button"
                    aria-label={`Show ${displayTitle(h)} again`}
                    onClick={() => onVote(h, 'clear')}
                    className="pressable flex min-h-11 max-w-full items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-left text-small font-medium hover:bg-surface-2 text-muted hover:text-fg"
                  >
                    <Eye size={14} aria-hidden className="shrink-0" />
                    <span className="truncate">{displayTitle(h)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {chosen && <TemplateSheet entry={chosen} onClose={() => setChosen(null)} />}
    </div>
  )
}

/** Plays a sound's official preview through the host, one at a time. */
function usePreviewPlayer() {
  const audio = useRef<HTMLAudioElement | null>(null)
  const url = useRef<string | null>(null)
  const ac = useRef<AbortController | null>(null)
  const [state, setState] = useState<{ key: string; loading: boolean } | null>(null)
  const [failed, setFailed] = useState<string>()

  const stop = () => {
    ac.current?.abort()
    audio.current?.pause()
    audio.current = null
    if (url.current) URL.revokeObjectURL(url.current)
    url.current = null
    setState(null)
  }
  useEffect(() => {
    // Leaving the app stops the sample, as it does the editor's preview.
    const hide = () => {
      if (document.hidden) stop()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      ac.current?.abort()
      audio.current?.pause()
      if (url.current) URL.revokeObjectURL(url.current)
    }
  }, [])

  const toggle = async (key: string, sound: Sound, localId?: string) => {
    const same = state?.key === key
    stop()
    if (same) return
    // Made and loaded in the tap: iOS refuses play() on an element first touched after a fetch.
    const el = new Audio()
    el.load()
    const ctrl = new AbortController()
    ac.current = ctrl
    setState({ key, loading: true })
    setFailed(undefined)
    const fail = () => {
      if (ctrl.signal.aborted) return
      stop()
      setFailed(key)
    }
    try {
      let source: string
      if (localId) {
        source = api.musicPreviewUrl(localId)
      } else {
        const ref = { title: sound.title, ...(sound.artist ? { artist: sound.artist } : {}) }
        const info = await api.soundPreviewInfo(ref, ctrl.signal)
        if (ctrl.signal.aborted) return
        if (!info.available) return fail()
        const buf = await api.soundPreviewAudio(ref, ctrl.signal)
        if (ctrl.signal.aborted) return
        source = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }))
        url.current = source
      }
      el.src = source
      audio.current = el
      el.addEventListener(
        'ended',
        () => {
          if (!ctrl.signal.aborted) stop()
        },
        { once: true },
      )
      el.addEventListener('error', fail, { once: true })
      await el.play()
      if (!ctrl.signal.aborted) setState({ key, loading: false })
    } catch {
      fail()
    }
  }
  return { state, toggle, stop, failed }
}

const AutoEditSheet = lazy(async () => ({
  default: (await import('./home/AutoEditSheet.tsx')).AutoEditSheet,
}))

/** Songs shown before "Show all". */
const SONGS = 5

/** Today's songs, best first. One tap makes a reel to one, by the AI or in Pro. */
function Songs({ sounds, previews }: { sounds: readonly Sound[]; previews: boolean }) {
  const navigate = useNavigate()
  const player = usePreviewPlayer()
  const [downloads, setDownloads] = useState(!sounds.length)
  const [all, setAll] = useState(false)
  // Share the Downloads query. Never make one provider request per chart row.
  const library = useQuery({
    queryKey: ['music', 'available'],
    queryFn: ({ signal }) => api.musicAvailable(signal),
    staleTime: 15000,
    enabled: sounds.length > 0,
    retry: false,
  })
  const available = useMemo(
    () => chartRecordings(sounds, library.data ?? []),
    [sounds, library.data],
  )
  // Keep a chosen File in memory, out of browser history and the URL.
  const [custom, setCustom] = useState<AutoEditPrefill>()
  const make = (s: Sound, track?: LibraryTrack) => {
    player.stop()
    const song: Omit<ReelSong, 'use'> = soundProfile(s)
    const recording = track ? { id: track.id, title: track.title, artist: track.artist } : undefined
    void navigate(`/?autoedit=1&vibe=${vibeForSound(s)}`, { state: { song, recording } })
  }
  return (
    <>
      <SectionTitle
        className="mt-6"
        action={
          !downloads &&
          sounds.length > SONGS && (
            <SectionAction onClick={() => setAll((v) => !v)} aria-expanded={all}>
              {all ? 'Show less' : `Show all (${sounds.length})`}
            </SectionAction>
          )
        }
      >
        Songs
      </SectionTitle>
      <div className="flex flex-wrap items-center gap-3">
        <div
          role="group"
          aria-label="Song source"
          className="inline-flex rounded-xl bg-surface-2 p-1"
        >
          {[false, true].map((local) => (
            <button
              type="button"
              key={String(local)}
              disabled={!local && !sounds.length}
              aria-pressed={local === downloads}
              onClick={() => {
                player.stop()
                setDownloads(local)
              }}
              className="min-h-10 max-lg:min-h-11 rounded-lg px-4 text-small font-medium text-muted aria-pressed:bg-surface aria-pressed:text-fg aria-pressed:shadow-sm disabled:opacity-50"
            >
              {local ? 'Downloads' : 'Charts'}
            </button>
          ))}
        </div>
        {!downloads && (
          <p className="text-xs text-muted">
            Full tracks play in your edit. For other songs, add your file or choose a similar track.
          </p>
        )}
      </div>
      {downloads ? (
        <ReadyMusic
          make={({ id, title, artist }) =>
            void navigate('/?autoedit=1', { state: { recording: { id, title, artist } } })
          }
        />
      ) : (
        <ol className="grid grid-cols-1 lg:grid-cols-2 lg:gap-x-10" data-testid="trend-sounds">
          {(all ? sounds : sounds.slice(0, SONGS)).map((s, i) => {
            const key = `${s.title}|${s.artist ?? ''}`
            const { match: local, similar } = available[i] ?? {}
            const altKey = similar && key + '|' + similar.id
            const altPlaying = player.state?.key === altKey
            const playing = player.state?.key === key
            return (
              <li key={key} className="min-w-0 border-b border-line py-2">
                <div className="flex min-h-12 min-w-0 items-center gap-1.5 sm:gap-3">
                  {previews || local ? (
                    <button
                      type="button"
                      aria-label={playing ? `Stop ${s.title}` : `Play ${s.title}`}
                      aria-pressed={playing}
                      onClick={() => void player.toggle(key, s, local?.id)}
                      className="pressable grid size-11 shrink-0 place-items-center rounded-md bg-surface-2 hover:bg-surface-3 aria-pressed:bg-accent aria-pressed:text-accent-fg"
                    >
                      {playing && player.state?.loading ? (
                        <Spinner size={16} />
                      ) : playing ? (
                        <Pause size={18} />
                      ) : (
                        <Play size={18} />
                      )}
                    </button>
                  ) : (
                    <a
                      href={s.link}
                      target="_blank"
                      rel="noreferrer noopener"
                      aria-label={`Listen to ${s.title}`}
                      title="Listen"
                      className="pressable grid size-11 shrink-0 place-items-center rounded-md bg-surface-2 font-display text-headline tabular-nums hover:bg-surface-3"
                    >
                      {i + 1}
                    </a>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{s.title}</p>
                    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-small text-muted">
                      <span className="truncate">{s.artist}</span>
                      {tempoKnown(s) && (
                        <span
                          className="shrink-0 tabular-nums"
                          title={s.measured ? undefined : 'Estimated tempo'}
                        >
                          {s.measured ? '' : '~'}
                          {Math.round(s.bpm)} BPM
                        </span>
                      )}
                      <LifecycleBadge item={s} />
                      {s.platforms?.length ? (
                        <PlatformBadge item={s} className="shrink-0 max-sm:sr-only" />
                      ) : null}
                    </p>
                  </div>
                  {local ? (
                    <span className="shrink-0 rounded-md bg-accent-soft px-2 py-1 text-xs font-medium">
                      Full track
                    </span>
                  ) : (
                    <FileButton
                      accept="audio/*"
                      multiple={false}
                      label={`Use my audio file for ${s.title}`}
                      testId="chart-audio-file"
                      className="h-11 shrink-0 rounded-lg px-1.5 text-small font-medium text-muted hover:bg-surface-2"
                      onFiles={([audioFile]) => {
                        if (!audioFile) return
                        player.stop()
                        setCustom({ song: soundProfile(s), audioFile, vibe: vibeForSound(s) })
                      }}
                    >
                      My file
                    </FileButton>
                  )}
                  <Button
                    className="shrink-0 px-3!"
                    onClick={() => make(s, local)}
                    aria-label={`Make a reel to ${s.title}`}
                  >
                    <span className="sm:hidden">Create</span>
                    <span className="hidden sm:inline">Make a reel</span>
                  </Button>
                </div>
                {similar && altKey && (
                  <div
                    data-testid="chart-similar"
                    className="mt-1 flex items-center gap-1 rounded-lg bg-surface-2 pr-1"
                  >
                    <button
                      type="button"
                      aria-label={`${altPlaying ? 'Stop' : 'Play'} ${similar.title} by ${similar.artist}`}
                      aria-pressed={altPlaying}
                      onClick={() => void player.toggle(altKey, s, similar.id)}
                      className="pressable flex min-h-11 min-w-0 flex-1 items-center text-left text-small"
                    >
                      <span className="grid size-11 shrink-0 place-items-center">
                        {altPlaying && player.state?.loading ? (
                          <Spinner size={14} />
                        ) : altPlaying ? (
                          <Pause size={15} />
                        ) : (
                          <Play size={15} />
                        )}
                      </span>
                      <span className="truncate">
                        <span className="text-muted">Similar · </span>
                        <b className="font-semibold">{similar.title}</b> · {similar.artist}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => make(s, similar)}
                      aria-label={`Use ${similar.title} by ${similar.artist}`}
                      className="pressable min-h-11 shrink-0 rounded-lg px-3 text-small font-semibold hover:bg-surface-3"
                    >
                      Use
                    </button>
                  </div>
                )}
                {altKey && player.failed === altKey && (
                  <p role="status" className="pt-1 text-small text-muted">
                    Couldn’t play this track. Try another download or add your file.
                  </p>
                )}
                {player.failed === key && (
                  <p role="status" className="pl-12 text-small text-muted">
                    Preview unavailable.{' '}
                    {s.link && (
                      <a
                        href={s.link}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="font-medium text-fg underline"
                      >
                        Listen externally
                      </a>
                    )}
                  </p>
                )}
              </li>
            )
          })}
        </ol>
      )}
      {custom && (
        <Suspense fallback={<p role="status">Opening Auto edit…</p>}>
          <AutoEditSheet open prefill={custom} onClose={() => setCustom(undefined)} />
        </Suspense>
      )}
    </>
  )
}

/** Reel idea for a topic: cached ideas from the daily run, else asked from the host. */
function IdeaSheet({
  topic,
  trends,
  onVote,
  onClose,
}: {
  topic: string
  trends: Trends | undefined
  onVote: OnVote
  onClose: () => void
}) {
  const cached = trends?.ideas.find((i) => i.topic.toLowerCase() === topic.toLowerCase())
  const ask = useTrendIdea()
  const { mutate } = ask
  useEffect(() => {
    if (!cached) mutate(topic)
  }, [cached, mutate, topic])
  const idea = cached ?? ask.data
  return (
    <AdaptiveModal open onClose={onClose} title={idea?.title || topic}>
      {idea ? (
        <IdeaBody
          idea={idea}
          vote={voteOf(trends, topic)}
          onVote={(v) => {
            // A thumbs-down hides the topic and its idea: close first, so the sheet does not
            // ask the host for the idea again.
            if (v === 'down') onClose()
            onVote(topic, v)
          }}
          onDone={onClose}
        />
      ) : ask.isError ? (
        <p className="text-small text-danger">{ask.error.message}</p>
      ) : (
        <div className="flex items-center gap-2 py-6 text-small text-muted">
          <Spinner size={18} /> Writing an idea…
        </div>
      )}
    </AdaptiveModal>
  )
}

function IdeaSection({
  title,
  children,
  action,
}: {
  title: ReactNode
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex min-h-8 items-center justify-between text-overline text-muted">
        {title}
        {action}
      </h3>
      {children}
    </section>
  )
}

function IdeaBody({
  idea,
  vote,
  onVote,
  onDone,
}: {
  idea: ReelIdea
  vote: TrendVote | undefined
  onVote: (vote: TrendVote | 'clear') => void
  onDone: () => void
}) {
  const packs = usePacks()
  const trends = useTrends()
  const navigate = useNavigate()
  const [sheet, setSheet] = useState<TemplateEntry | null>(null)
  const templates = useMemo(() => listTemplates(packs.data, trends.data), [packs.data, trends.data])
  const template =
    templates.find((t) => t.ref === idea.template) ?? latestMatchingTemplate(templates, idea.topic)
  // Where the topic was seen (the list rows show this only on wider screens).
  const seenOn = trends.data?.topics
    .find((x) => x.text.toLowerCase() === idea.topic.toLowerCase())
    ?.sources.map(sourceLabel)
  const make = () => {
    const url = autoEditUrl(idea, template?.ref)
    if (url) {
      onDone()
      void navigate(url)
    } else if (template) setSheet(template)
    else toast('No templates yet', { description: 'Check for updates in Settings.' })
  }
  return (
    <div className="flex flex-col gap-5 pb-2" data-testid="reel-idea">
      <IdeaSection
        title={
          <span className="flex items-center gap-1.5">
            <Lightbulb size={14} aria-hidden /> Hooks
          </span>
        }
      >
        <ul className="flex flex-col gap-1.5">
          {idea.hooks.map((h) => (
            <li key={h} className="rounded-xl bg-surface-2 px-3.5 py-3 font-medium">
              {h}
            </li>
          ))}
        </ul>
      </IdeaSection>
      <IdeaSection title="Shots">
        <ol className="flex flex-col gap-1.5">
          {idea.shots.map((s, i) => (
            <li key={s} className="flex gap-3">
              <span className="w-4 shrink-0 text-right text-muted tabular-nums">{i + 1}</span>
              {s}
            </li>
          ))}
        </ol>
      </IdeaSection>
      <IdeaSection
        title="Caption"
        action={
          <button
            type="button"
            onClick={() => void copy(postText(idea), 'Caption')}
            className="pressable -mr-2.5 flex min-h-11 items-center gap-1.5 rounded-md px-2.5 text-small font-medium text-accent hover:bg-surface-2"
          >
            <Copy size={14} aria-hidden /> Copy
          </button>
        }
      >
        <p className="whitespace-pre-line">{postText(idea)}</p>
      </IdeaSection>
      {template && (
        <p className="text-small text-muted">
          Template: <b className="font-medium text-fg">{template.template.name}</b>
          {template.template.musicHint ? ` · Sound: ${template.template.musicHint.title}` : ''}
        </p>
      )}
      {seenOn?.length ? <p className="text-small text-muted">Seen on {seenOn.join(', ')}</p> : null}
      <div className="flex items-center justify-between gap-3 text-small text-muted">
        <span>{vote === 'up' ? 'Thanks — more like this' : 'Good idea?'}</span>
        <VoteButtons topic={idea.topic} vote={vote} onVote={onVote} />
      </div>
      <Button variant="primary" size="lg" block onClick={make}>
        Make this reel
      </Button>
      {sheet && <TemplateSheet entry={sheet} onClose={() => setSheet(null)} />}
    </div>
  )
}
