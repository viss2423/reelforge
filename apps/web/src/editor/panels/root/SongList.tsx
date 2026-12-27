/**
 * The songs the host can fetch by itself: search, one row of kinds, and a list where every song
 * plays and lands in the reel with one tap. Used in the Audio panel (puts the song in the reel)
 * and wherever a song is chosen for a new reel (`onPick`).
 */
import type { LibraryTrack, MusicMood, MusicSearchQuery } from '@reelforge/core'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Check, Plus, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '@/api/index.ts'
import { Button } from '@/components/Button.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatDuration } from '@/lib/format.ts'
import { useAssetsMap, useProject } from '@/state/selectors.ts'
import { MusicPreviewButton, stopMusicPreview } from '../MusicPreviewButton.tsx'
import { describeError } from '../model/commands.ts'
import { detectSpeech, musicLength, placeTrack, songInReel } from '../model/music.ts'
import { Chips } from '../ui.tsx'

type Kind = { value: string; label: string; mood?: MusicMood; genre?: string }

/** What people look for, by feeling first, then by what the music is. */
export const KINDS: readonly Kind[] = [
  { value: 'new', label: 'New' },
  { value: 'happy', label: 'Happy', mood: 'upbeat' },
  { value: 'party', label: 'Party', genre: 'party' },
  { value: 'energetic', label: 'Energetic', mood: 'energetic' },
  { value: 'chill', label: 'Chill', mood: 'chill' },
  { value: 'sad', label: 'Sad', mood: 'emotional' },
  { value: 'romantic', label: 'Romantic', mood: 'romantic' },
  { value: 'cinematic', label: 'Cinematic', mood: 'cinematic' },
  { value: 'indian', label: 'Indian', genre: 'indian' },
  { value: 'lofi', label: 'Lo-fi', mood: 'lofi' },
  { value: 'hiphop', label: 'Hip hop', genre: 'hip hop' },
  { value: 'dance', label: 'Dance', genre: 'house' },
  { value: 'inspiring', label: 'Inspiring', mood: 'inspiring' },
  { value: 'latin', label: 'Latin', genre: 'latin' },
  { value: 'rock', label: 'Rock', genre: 'rock' },
  { value: 'acoustic', label: 'Acoustic', genre: 'acoustic' },
  { value: 'jazz', label: 'Jazz', genre: 'jazz' },
  { value: 'funny', label: 'Funny', mood: 'funny' },
  { value: 'dark', label: 'Dark', mood: 'dark' },
]

const TEMPOS = [
  { value: 'any', label: 'Any tempo' },
  { value: 'slow', label: 'Slow' },
  { value: 'mid', label: 'Medium' },
  { value: 'fast', label: 'Fast' },
] as const
type Tempo = (typeof TEMPOS)[number]['value']
const BPM: Record<Tempo, { bpmMin?: number; bpmMax?: number }> = {
  any: {},
  slow: { bpmMax: 95 },
  mid: { bpmMin: 95, bpmMax: 125 },
  fast: { bpmMin: 125 },
}

const FIRST = 25
const MOST = 100

/** Out in the last two months. */
const isNew = (t: LibraryTrack): boolean =>
  !!t.releasedAt && Date.now() - Date.parse(t.releasedAt) < 62 * 86_400_000

export function SongRow({
  track,
  onAdd,
  busy,
  added = false,
  disabled = false,
  action = 'Add',
}: {
  track: LibraryTrack
  onAdd: () => void
  busy: boolean
  added?: boolean
  disabled?: boolean
  action?: string
}) {
  const about = busy
    ? track.analyzed
      ? 'Adding…'
      : 'Fetching the song…'
    : [
        track.artist || track.source,
        formatDuration(track.duration),
        track.bpm && `${Math.round(track.bpm)} BPM`,
      ]
        .filter(Boolean)
        .join(' · ')
  return (
    <li
      className="flex min-w-0 items-center gap-3 border-b border-line py-2 last:border-b-0"
      data-testid="music-track"
      data-track-id={track.id}
    >
      <MusicPreviewButton track={track} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-small font-medium">
          <span className="truncate">{track.title}</span>
          {isNew(track) && <span className="shrink-0 text-label font-medium text-muted">New</span>}
        </p>
        <p className="truncate text-xs text-muted tabular-nums" aria-live="polite">
          {about}
        </p>
        {track.mayClaim && (
          <p className="text-xs text-muted">May get a copyright claim on Instagram</p>
        )}
      </div>
      <Button
        size="sm"
        className="min-h-11 shrink-0"
        variant="secondary"
        icon={added ? <Check size={14} /> : action === 'Add' ? <Plus size={14} /> : undefined}
        loading={busy}
        disabled={disabled}
        onClick={() => {
          stopMusicPreview()
          onAdd()
        }}
        aria-label={`${added ? 'Add again:' : action} ${track.title}`}
      >
        {added ? 'Added' : action}
      </Button>
    </li>
  )
}

export function SongList({
  onPick,
  action = 'Add',
  wide = false,
  onOwn,
}: {
  /** Takes the song instead of putting it in the open reel. */
  onPick?: (track: LibraryTrack) => void
  action?: string
  /** Two columns where there is room. */
  wide?: boolean
  /** Goes to where a file of one's own is added. */
  onOwn?: () => void
}) {
  const project = useProject()
  const assets = useAssetsMap()
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('new')
  const [tempo, setTempo] = useState<Tempo>('any')
  const [count, setCount] = useState(FIRST)
  const [adding, setAdding] = useState<string>()
  // Asked for once the typing pauses.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim())
      setCount(FIRST)
    }, 250)
    return () => clearTimeout(t)
  }, [q])
  const speech = !onPick && detectSpeech(project, assets)
  const { mood, genre } = KINDS.find((k) => k.value === kind) ?? KINDS[0]!
  const ask: Partial<MusicSearchQuery> = {
    ...(query.length >= 2 ? { q: query } : {}),
    ...(mood ? { mood } : {}),
    ...(genre ? { genre } : {}),
    ...BPM[tempo],
    ...(speech ? { speech: '1' } : {}),
    ...(onPick ? {} : { length: Math.round(Math.max(1_000_000, musicLength(project))) }),
    limit: count,
  }
  const songs = useQuery({
    queryKey: ['music', 'search', ask],
    queryFn: ({ signal }) => api.musicSearch(ask, signal),
    placeholderData: keepPreviousData,
    // Songs become ready by themselves meanwhile.
    staleTime: 60_000,
  })
  // Without a connection the last answer says nothing about what is asked for now.
  const waits = songs.fetchStatus === 'paused' && (songs.isPending || songs.isPlaceholderData)
  const inReel = onPick ? undefined : songInReel(project, assets)

  const add = async (track: LibraryTrack) => {
    if (onPick) {
      onPick(track)
      return
    }
    setAdding(track.id)
    try {
      const { clipId } = await placeTrack(api, track, { duck: speech })
      if (clipId) toast.success('Music added', track.title)
    } catch (err) {
      toast.error("Couldn't add music", describeError(err))
    } finally {
      setAdding(undefined)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="song-list">
      <div className="flex h-12 items-center gap-2 rounded-lg bg-surface-2 pr-1 pl-3 focus-within:ring-2 focus-within:ring-accent-line focus-within:ring-inset">
        <Search size={16} className="shrink-0 text-muted" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          maxLength={200}
          placeholder="Song, artist or style"
          aria-label="Search music"
          className="h-full min-w-0 flex-1 bg-transparent outline-none"
        />
        <select
          aria-label="Tempo"
          value={tempo}
          onChange={(e) => setTempo(TEMPOS.find((o) => o.value === e.target.value)?.value ?? 'any')}
          className="h-10 shrink-0 rounded-md bg-surface-3 px-2 text-xs font-medium"
        >
          {TEMPOS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <Chips
        label="Kind of music"
        options={KINDS}
        // "New" is the list before anything is asked for; words are looked for in all songs.
        value={kind === 'new' && q.trim().length >= 2 ? undefined : kind}
        onChange={(k) => {
          if (k === 'new') {
            setQ('')
            setQuery('')
          }
          setKind(k)
          setCount(FIRST)
        }}
      />
      {waits ? (
        <p className="py-3 text-small text-muted" role="status">
          No connection
        </p>
      ) : songs.isPending || (songs.isPlaceholderData && !songs.data.tracks.length) ? (
        <div className="flex justify-center py-6" role="status" aria-label="Loading songs">
          <Spinner />
        </div>
      ) : songs.isError ? (
        <div className="flex items-center justify-between gap-3 py-2 text-small">
          <span className="min-w-0">Songs could not load. {describeError(songs.error)}</span>
          <Button size="sm" onClick={() => void songs.refetch()} loading={songs.isFetching}>
            Try again
          </Button>
        </div>
      ) : songs.data.tracks.length === 0 ? (
        <p className="pt-3 text-small font-medium">
          {query.length >= 2 ? `No free song for “${query}”` : 'No songs at this tempo'}
        </p>
      ) : (
        <>
          <ul
            className={cn(
              'flex min-w-0 flex-col transition-opacity duration-150',
              wide && 'lg:grid lg:grid-cols-2 lg:gap-x-10',
              songs.isPlaceholderData && 'opacity-50',
            )}
            aria-label="Songs"
            aria-busy={songs.isPlaceholderData}
          >
            {songs.data.tracks.map((t) => (
              <SongRow
                key={t.id}
                track={t}
                busy={adding === t.id}
                added={inReel === t.id && !adding}
                disabled={adding !== undefined}
                action={action}
                onAdd={() => void add(t)}
              />
            ))}
          </ul>
          {songs.data.tracks.length >= count && count < MOST && (
            <Button
              variant="ghost"
              block
              onClick={() => setCount((n) => Math.min(MOST, n + FIRST))}
              loading={songs.isPlaceholderData}
            >
              Show more
            </Button>
          )}
        </>
      )}
      {query.length >= 2 && songs.isSuccess && !songs.isPlaceholderData && !waits && (
        <div className="flex items-center gap-3 text-small text-muted">
          <p className="min-w-0 flex-1">
            Chart songs are not free to download. You can add your own file.
          </p>
          {onOwn && (
            <Button size="sm" className="min-h-11 shrink-0" onClick={onOwn}>
              My file
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
