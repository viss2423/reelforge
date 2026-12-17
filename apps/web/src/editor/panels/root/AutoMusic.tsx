/**
 * Audio panel music tools: one-tap "Auto music", the royalty-free library browser (mood /
 * genre / BPM search, 10 s chorus previews streamed from the host, licence + credit shown)
 * and the template's "trending sound to add when posting" hint.
 */
import type { LibraryTrack, MusicMood, RankedTrack } from '@reelforge/core'
import { useQuery } from '@tanstack/react-query'
import { Copy, Pause, Play, Plus, RefreshCw, Search, TrendingUp } from 'lucide-react'
import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { api } from '@/api/index.ts'
import { Button } from '@/components/Button.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatDuration } from '@/lib/format.ts'
import { useAssetsMap, useProject } from '@/state/selectors.ts'
import { usePacksData } from '../hooks.ts'
import { describeError } from '../model/commands.ts'
import { MOOD_OPTIONS, autoMusic, detectSpeech, placeTrack, trendingHint } from '../model/music.ts'
import { Advanced, Chips, Hint, Section, Toggle } from '../ui.tsx'
import { TrackDownload } from './TrackDownload.tsx'

/* ------------------------------------------------------------------ preview player */

/** One shared <audio> so starting a preview stops the previous one. */
let player: HTMLAudioElement | undefined
const listeners = new Set<(id: string | undefined) => void>()
let playingId: string | undefined
const setPlaying = (id: string | undefined) => {
  playingId = id
  for (const l of listeners) l(id)
}

const togglePreview = (trackId: string) => {
  if (!player) {
    player = new Audio()
    player.addEventListener('ended', () => setPlaying(undefined))
    player.addEventListener('error', () => {
      if (!playingId) return
      setPlaying(undefined)
      toast.error("Couldn't play the preview", 'The host could not fetch this track')
    })
  }
  if (playingId === trackId) {
    player.pause()
    setPlaying(undefined)
    return
  }
  player.preload = 'auto'
  player.src = api.musicPreviewUrl(trackId)
  player.load()
  setPlaying(trackId)
  void player.play().catch((error: unknown) => {
    // Swapping sources interrupts the last play promise. Leave the new one alone.
    if (playingId !== trackId || (error instanceof DOMException && error.name === 'AbortError'))
      return
    setPlaying(undefined)
    toast.error("Couldn't play the preview", describeError(error))
  })
}

const usePreviewing = (trackId: string): string | undefined => {
  const [id, setId] = useState(playingId)
  useEffect(() => {
    listeners.add(setId)
    return () => {
      listeners.delete(setId)
      // Filtering a playing row out of the list must silence it too.
      if (playingId === trackId) stopMusicPreview()
    }
  }, [trackId])
  return id
}

/* ------------------------------------------------------------------ track row */

function LicenceBadge({ track }: { track: LibraryTrack }) {
  const { licence, attribution } = track
  const caption = licence.attributionRequired ? 'Credit required' : 'No credit needed'
  if (!attribution || !licence.attributionRequired)
    return (
      <span title={caption}>
        {licence.name}
        {licence.attributionRequired && ' · Credit required'}
      </span>
    )
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(attribution)
      toast.success('Credit copied', 'Paste it in your caption')
    } catch {
      toast.error("Couldn't copy credit", attribution)
    }
  }
  return (
    <button
      type="button"
      title={attribution}
      aria-label={`Copy credit for ${track.title}`}
      className="inline-flex min-h-8 items-center gap-1.5 text-xs text-muted hover:text-fg"
      onClick={() => void copy()}
    >
      {licence.name}
      <Copy size={12} aria-hidden />
      Credit
    </button>
  )
}

/** Out in the last two months. */
const isNew = (t: LibraryTrack): boolean =>
  !!t.releasedAt && Date.now() - Date.parse(t.releasedAt) < 62 * 86_400_000

export function TrackRow({
  track,
  onAdd,
  busy,
  disabled = false,
  addLabel = 'Add',
}: {
  track: LibraryTrack
  onAdd: () => void
  busy: boolean
  disabled?: boolean
  addLabel?: string
}) {
  const previewing = usePreviewing(track.id) === track.id
  const meta = [
    formatDuration(track.duration),
    track.bpm ? `${Math.round(track.bpm)} BPM` : '',
    track.key,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <li
      className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 border-b border-line py-2 last:border-b-0"
      data-testid="music-track"
      data-track-id={track.id}
    >
      <button
        type="button"
        aria-label={previewing ? `Stop preview of ${track.title}` : `Preview ${track.title}`}
        aria-pressed={previewing}
        onClick={() => togglePreview(track.id)}
        className={cn(
          'pressable grid size-11 place-items-center rounded-full transition-colors',
          previewing ? 'bg-accent text-accent-fg' : 'bg-surface-2 text-fg hover:bg-surface-3',
        )}
      >
        {previewing ? (
          <Pause size={16} fill="currentColor" />
        ) : (
          <Play size={16} fill="currentColor" className="ml-0.5" />
        )}
      </button>
      <div className="min-w-0">
        <p className="truncate text-small font-medium" title={track.title}>
          {track.title}
        </p>
        <p className="truncate text-xs text-muted" title={track.artist}>
          {track.artist || track.source}
        </p>
      </div>
      <div className="flex items-center gap-0.5">
        <TrackDownload track={track} disabled={busy} />
        <Button
          size="sm"
          className="min-h-10"
          variant="secondary"
          icon={addLabel === 'Add' ? <Plus size={14} /> : undefined}
          loading={busy}
          disabled={disabled}
          onClick={() => {
            stopMusicPreview()
            onAdd()
          }}
          aria-label={`${addLabel} ${track.title}`}
        >
          {addLabel}
        </Button>
      </div>
      <div className="col-span-3 flex min-h-7 flex-wrap items-center justify-between gap-x-2 text-xs text-muted">
        <span className="flex items-center gap-2 tabular-nums">
          {isNew(track) && <span className="font-medium text-fg">New</span>}
          {meta}
        </span>
        <LicenceBadge track={track} />
      </div>
    </li>
  )
}

/* ------------------------------------------------------------------ auto music */

export function AutoMusicSection() {
  const project = useProject()
  const assets = useAssetsMap()
  const packs = usePacksData()
  const [mood, setMood] = useState<MusicMood>('upbeat')
  const [vibe, setVibe] = useState('')
  const detected = detectSpeech(project, assets)
  const [duck, setDuck] = useState<boolean | undefined>(undefined)
  const [status, setStatus] = useState<string | undefined>(undefined)
  const [result, setResult] = useState<
    { pick: RankedTrack; suggestions: RankedTrack[] } | undefined
  >()
  const abort = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => abort.current?.abort(), [])
  const ducking = duck ?? detected
  const hint = trendingHint(project, packs?.manifests)

  const run = async (next?: RankedTrack) => {
    stopMusicPreview()
    abort.current?.abort()
    const ac = new AbortController()
    abort.current = ac
    try {
      if (next && result) {
        setStatus(`Adding “${next.title}”…`)
        const { clipId } = await placeTrack(api, next, { duck: ducking, signal: ac.signal })
        if (!clipId) return
        setResult({ ...result, pick: next })
      } else {
        const r = await autoMusic(api, {
          mood,
          vibe,
          duck: ducking,
          signal: ac.signal,
          onStatus: setStatus,
        })
        if (!r.clipId) return
        setResult({ pick: r.pick, suggestions: r.suggestions })
        if (r.warnings.length)
          toast('Some music sources were skipped', { description: r.warnings[0]! })
      }
      toast.success('Music added', 'Starts at the chorus, trimmed to your reel')
    } catch (err) {
      if (!ac.signal.aborted) toast.error("Couldn't add music", describeError(err))
    } finally {
      if (abort.current === ac) setStatus(undefined)
    }
  }

  const nextPick = result
    ? result.suggestions[
        (result.suggestions.findIndex((t) => t.id === result.pick.id) + 1) %
          result.suggestions.length
      ]
    : undefined

  return (
    <section aria-label="Auto music" className="flex flex-col gap-3" data-testid="auto-music-card">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-headline">Match my reel</h3>
        <Button
          variant="primary"
          size="sm"
          className="min-h-10 shrink-0"
          loading={status !== undefined}
          onClick={() => void run()}
          data-testid="auto-music"
        >
          Add music
        </Button>
      </div>
      <Chips label="Vibe" options={MOOD_OPTIONS} value={mood} onChange={setMood} />
      {status && (
        <p
          className="truncate text-xs text-muted"
          aria-live="polite"
          data-testid="auto-music-status"
        >
          {status}
        </p>
      )}
      {result && (
        <div className="panels-enter flex flex-col gap-1" data-testid="auto-music-pick">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-small font-medium">{result.pick.title}</span>
              <span className="block truncate text-xs text-muted">
                {[
                  result.pick.artist,
                  result.pick.bpm && `${Math.round(result.pick.bpm)} BPM`,
                  ...result.pick.reasons.filter((r) => !r.includes('BPM')).slice(0, 1),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            <TrackDownload track={result.pick} disabled={status !== undefined} />
            {nextPick && nextPick.id !== result.pick.id && (
              <IconButton
                size="sm"
                label={`Try another: ${nextPick.title}`}
                icon={<RefreshCw size={16} />}
                disabled={status !== undefined}
                onClick={() => void run(nextPick)}
              />
            )}
          </div>
          <div className="text-xs text-muted">
            <LicenceBadge track={result.pick} />
          </div>
          {result.pick.attribution && (
            <p
              className="truncate text-xs text-muted"
              title={result.pick.attribution}
              data-testid="auto-music-credit"
            >
              {result.pick.attribution}
            </p>
          )}
        </div>
      )}
      <Advanced label="More options" id="auto-music">
        <input
          type="text"
          value={vibe}
          onChange={(e) => setVibe(e.target.value)}
          maxLength={200}
          placeholder="Summer road trip, late night drive…"
          aria-label="Describe the vibe"
          className="h-11 rounded-lg bg-surface-2 px-3 outline-none focus:ring-2 focus:ring-accent-line"
        />
        <Toggle
          label="Duck under speech"
          description={
            detected ? 'Prioritize instrumentals for this voice track' : 'Quieter while people talk'
          }
          checked={ducking}
          onChange={setDuck}
        />
      </Advanced>
      {hint && <TrendingHint hint={hint} />}
    </section>
  )
}

function TrendingHint({ hint }: { hint: { title: string; bpm?: number; url?: string } }) {
  const text = hint.bpm ? `${hint.title} · ${hint.bpm} BPM` : hint.title
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(hint.title)
      toast.success('Copied', 'Search for it in the sound picker when you post')
    } catch {
      toast.error("Couldn't copy", hint.title)
    }
  }
  return (
    <div
      className="flex items-center gap-2 rounded-lg bg-surface-2 py-1.5 pr-1.5 pl-3"
      data-testid="trending-hint"
    >
      <TrendingUp size={16} className="shrink-0 text-muted" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-xs text-muted">Template sound · add when posting</span>
        <span className="truncate text-small font-medium">{text}</span>
      </span>
      <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => void copy()}>
        Copy
      </Button>
    </div>
  )
}

/* ------------------------------------------------------------------ library browser */

const BPM_OPTIONS = [
  { value: 'any', label: 'Any tempo' },
  { value: 'slow', label: '< 95 BPM' },
  { value: 'mid', label: '95–125' },
  { value: 'fast', label: '125+' },
] as const
type BpmFilter = (typeof BPM_OPTIONS)[number]['value']
const BPM_RANGE: Record<BpmFilter, { bpmMin?: number; bpmMax?: number }> = {
  any: {},
  slow: { bpmMax: 95 },
  mid: { bpmMin: 95, bpmMax: 125 },
  fast: { bpmMin: 125 },
}

export function MusicLibrarySection() {
  const project = useProject()
  const assets = useAssetsMap()
  const [q, setQ] = useState('')
  const [mood, setMood] = useState<MusicMood | undefined>(undefined)
  const [bpm, setBpm] = useState<BpmFilter>('any')
  const [adding, setAdding] = useState<string | undefined>(undefined)
  const query = useDeferredValue(q.trim())
  const search = useQuery({
    queryKey: ['music', 'search', query, mood, bpm],
    queryFn: ({ signal }) =>
      api.musicSearch(
        {
          ...(query.length >= 2 ? { q: query } : {}),
          ...(mood ? { mood } : {}),
          ...BPM_RANGE[bpm],
          limit: 30,
        },
        signal,
      ),
    staleTime: 10 * 60_000,
  })

  const add = async (track: LibraryTrack) => {
    setAdding(track.id)
    try {
      const { clipId } = await placeTrack(api, track, { duck: detectSpeech(project, assets) })
      if (!clipId) return
      toast.success('Music added', track.title)
    } catch (err) {
      toast.error("Couldn't add music", describeError(err))
    } finally {
      setAdding(undefined)
    }
  }

  return (
    <Section title="New and popular">
      <p className="text-xs text-muted">
        Download the full song or add it to replace the current music.
      </p>
      <div className="flex h-12 items-center gap-2 rounded-lg bg-surface-2 pr-1 pl-3 focus-within:ring-2 focus-within:ring-accent-line">
        <Search size={16} className="shrink-0 text-muted" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          maxLength={200}
          placeholder="Search songs…"
          aria-label="Search music"
          className="h-full min-w-0 flex-1 bg-transparent outline-none"
        />
        <select
          aria-label="Tempo"
          value={bpm}
          onChange={(e) =>
            setBpm(BPM_OPTIONS.find((o) => o.value === e.target.value)?.value ?? 'any')
          }
          className="h-9 shrink-0 rounded-md bg-surface-3 px-2 text-xs font-medium"
        >
          {BPM_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <Chips
        label="Mood"
        options={MOOD_OPTIONS}
        value={mood}
        onChange={(m) => setMood(m === mood ? undefined : m)}
      />
      {search.isPending ? (
        <div className="flex justify-center py-4">
          <Spinner />
        </div>
      ) : search.isError ? (
        <div className="flex flex-col gap-2">
          <Hint>Music could not load. {describeError(search.error)}</Hint>
          <Button onClick={() => void search.refetch()} loading={search.isFetching}>
            Try again
          </Button>
        </div>
      ) : search.data.tracks.length === 0 ? (
        <Hint>
          No tracks found.
          {search.data.warnings[0] ? ` ${search.data.warnings[0]}` : ' Try another search.'}
        </Hint>
      ) : (
        <ul className="flex min-w-0 flex-col" aria-label="Music library results">
          {search.data.tracks.map((t) => (
            <TrackRow
              key={t.id}
              track={t}
              busy={adding === t.id}
              disabled={adding !== undefined}
              onAdd={() => void add(t)}
            />
          ))}
        </ul>
      )}
      <p className="text-small text-muted">
        For CC BY songs, copy the artist credit into your caption.
      </p>
    </Section>
  )
}

/** Exposed for tests: stop any preview. */
export const stopMusicPreview = () => {
  player?.pause()
  setPlaying(undefined)
}
