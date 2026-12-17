import type { LibraryTrack } from '@reelforge/core'
import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/api/index.ts'
import { Button } from '@/components/Button.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { toast } from '@/components/Toast.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { describeError } from '../model/commands.ts'
import { detectSpeech, placeTrack } from '../model/music.ts'
import { TrackRow } from './AutoMusic.tsx'

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Full recordings stored on the paired host. Filtering stays local as you type. */
export function ReadyMusic({ make }: { make?: (track: LibraryTrack) => void }) {
  const [term, setTerm] = useState('')
  const [count, setCount] = useState(8)
  const [adding, setAdding] = useState<string>()
  const library = useQuery({
    queryKey: ['music', 'available'],
    queryFn: ({ signal }) => api.musicAvailable(signal),
    staleTime: 15000,
  })
  const add = async (track: LibraryTrack) => {
    if (make) {
      make(track)
      return
    }
    const { project, assets } = editorStore.getState()
    if (!project) return
    setAdding(track.id)
    try {
      const result = await placeTrack(api, track, { duck: detectSpeech(project, assets) })
      if (result.clipId) toast.success('Music added', track.title)
    } catch (e) {
      toast.error("Couldn't add music", describeError(e))
    } finally {
      setAdding(undefined)
    }
  }
  if (library.isPending)
    return (
      <div role="status" className="flex items-center gap-2 py-4 text-small text-muted">
        <Spinner size={16} />
        Loading tracks…
      </div>
    )
  if (library.isError)
    return (
      <div className="flex items-center justify-between gap-2 py-3 text-small">
        Couldn’t load your downloads.
        <Button size="sm" onClick={() => void library.refetch()}>
          Retry
        </Button>
      </div>
    )
  const words = fold(term).trim().split(/\s+/)
  const tracks = library.data.filter((t) => {
    const hay = fold(
      [t.title, t.artist, ...t.tags, ...t.genres, t.bpm && Math.round(t.bpm)].join(' '),
    )
    return words.every((w) => hay.includes(w))
  })
  if (!library.data.length)
    return (
      <p className="py-4 text-small text-muted">
        No tracks saved yet. Choose a track in Free songs in the editor to get started.
      </p>
    )
  return (
    <div className="min-w-0 space-y-3 pt-3" data-testid="ready-music">
      <label className="flex h-11 items-center gap-2 rounded-xl bg-surface-2 px-3 focus-within:ring-2 focus-within:ring-accent-line">
        <Search className="shrink-0 text-muted" size={16} />
        <input
          type="search"
          className="min-w-0 flex-1 bg-transparent text-small outline-none"
          placeholder="Title, artist, genre or BPM"
          aria-label="Search downloaded music"
          value={term}
          onChange={(e) => {
            setTerm(e.target.value)
            setCount(8)
          }}
        />
        <span aria-live="polite" className="text-xs text-muted tabular-nums">
          {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
        </span>
      </label>
      <p className="text-xs text-muted">
        Full recordings on your computer.{' '}
        {make
          ? 'Start a reel with the track you choose.'
          : 'Adding a track replaces the current music.'}
      </p>
      {!tracks.length && (
        <p className="py-2 text-small">No matches. Try another title or artist.</p>
      )}
      <ul className={make ? 'grid grid-cols-1 gap-x-10 lg:grid-cols-2' : ''}>
        {tracks.slice(0, count).map((track) => (
          <TrackRow
            key={track.id}
            track={track}
            busy={adding === track.id}
            disabled={!!adding}
            onAdd={() => void add(track)}
            addLabel={make ? 'Make reel' : 'Add'}
          />
        ))}
      </ul>
      {tracks.length > count && (
        <Button variant="ghost" block onClick={() => setCount((n) => n + 16)}>
          Show more tracks
        </Button>
      )}
    </div>
  )
}
