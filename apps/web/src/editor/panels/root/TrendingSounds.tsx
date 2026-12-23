/**
 * Trending songs: what Instagram, TikTok and the charts play today, newest data first, with
 * - add an audio file, a similar free track, or match cuts for posting on Instagram,
 * - Preview with my reel — only when the host enables it (TRENDS_SOUND_PREVIEW=1): Deezer's
 *   official 30 s preview plays in sync with the edit, looping on longer reels; streamed
 *   for playback only, never stored or exported. Otherwise "Listen on Deezer" opens the
 *   sound's page (provider terms do not cover syncing previews with video by default).
 * Used by the Audio panel and the Export dialog (compact: copy + find similar).
 */
import { insertMusicClip } from '@reelforge/core'
import {
  Copy,
  ExternalLink,
  MoreHorizontal,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  TrendingUp,
} from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { TrackRow } from './AutoMusic.tsx'
import { useRef, useState } from 'react'
import { api } from '@/api/index.ts'
import { useRefreshTrends, useTrends } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatAgo } from '@/lib/format.ts'
import { sourceLabel } from '@/lib/trends.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useProject } from '@/state/selectors.ts'
import {
  PREVIEW_CLIP_US,
  primeSound,
  soundPreviewStore,
  useSoundPreview,
} from '../../soundPreview.ts'
import { uploadAndWait } from '../upload.ts'
import { edit, describeError } from '../model/commands.ts'
import { detectSpeech, musicLength, placeTrack } from '../model/music.ts'
import {
  findSimilarFreeTrack,
  freshness,
  matchCutsToSound,
  postingName,
  soundRef,
  type TrendSound,
} from '../model/trendSounds.ts'
import { Section } from '../ui.tsx'

const FIRST_SOUNDS = 10
const identity = (value: string) =>
  value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

const same = (a: { title: string; artist?: string | undefined } | undefined, b: TrendSound) =>
  !!a && a.title === b.title && (a.artist ?? '') === (b.artist ?? '')

export function TrendingSounds({
  compact = false,
  onAdded,
  onPending,
}: {
  compact?: boolean
  onAdded?: () => void
  onPending?: (pending: boolean) => void
}) {
  const trends = useTrends()
  const refresh = useRefreshTrends()
  const [pending, setPending] = useState(false)
  const [all, setAll] = useState(false)
  const every = trends.data?.sounds ?? []
  const sounds = every.slice(0, compact ? 3 : all ? every.length : FIRST_SOUNDS)
  const updatedAt = trends.data?.rerankedAt ?? trends.data?.generatedAt
  const updating = refresh.isPending || trends.data?.running === true
  const previewEnabled = trends.data?.soundPreview === true && typeof AudioContext !== 'undefined'
  if (trends.isPending) return null
  return (
    <Section title="Trending songs">
      {!compact && (
        <div className="-mt-1 flex items-center justify-between gap-2 text-xs text-muted">
          <span data-testid="trending-updated">
            {updating ? 'Updating…' : updatedAt ? `Updated ${formatAgo(updatedAt)}` : ''}
          </span>
          <IconButton
            size="sm"
            label="Update trending songs"
            icon={updating ? <Spinner size={16} /> : <RefreshCw size={16} />}
            disabled={updating}
            onClick={() =>
              refresh.mutate(undefined, {
                onError: (e) => toast.error("Couldn't update", describeError(e)),
              })
            }
          />
        </div>
      )}
      {sounds.length === 0 ? (
        <p className="text-sm text-muted">No chart sounds yet. They refresh daily.</p>
      ) : (
        <>
          <p className="text-xs text-muted">
            Add your file or open More to find a full recording. Adding a song replaces the current
            music.
          </p>
          <ul className="flex flex-col" aria-label="Trending sounds" data-testid="trending-sounds">
            {sounds.map((s) => (
              <SoundRow
                key={`${s.title}|${s.artist ?? ''}`}
                sound={s}
                onAdded={onAdded}
                pending={pending}
                onPending={(v) => {
                  setPending(v)
                  onPending?.(v)
                }}
                compact={compact}
                previewEnabled={previewEnabled}
              />
            ))}
          </ul>
        </>
      )}
      {!compact && !all && every.length > FIRST_SOUNDS && (
        <Button size="sm" variant="ghost" block onClick={() => setAll(true)}>
          Show all {every.length}
        </Button>
      )}
    </Section>
  )
}

function SoundRow({
  sound,
  pending,
  onPending,
  onAdded,
  compact,
  previewEnabled,
}: {
  sound: TrendSound
  pending: boolean
  onPending: (pending: boolean) => void
  onAdded: (() => void) | undefined
  compact: boolean
  previewEnabled: boolean
}) {
  const project = useProject()
  const previewing = useSoundPreview((s) => same(s.sound, sound))
  const [busy, setAction] = useState<
    'match' | 'file' | 'use' | 'similar' | 'preview' | 'cuts' | undefined
  >()
  const setBusy = (action: typeof busy) => {
    setAction(action)
    onPending(action !== undefined)
  }
  const [noPreview, setNoPreview] = useState(false)
  const [open, setOpen] = useState(false)
  const abort = useRef<AbortController | undefined>(undefined)

  const [lookup, setLookup] = useState(false)
  const match = useQuery({
    queryKey: ['music', 'recording', sound.title, sound.artist],
    enabled: lookup && open && !!sound.artist,
    staleTime: 600000,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await api.musicSearch(
        { q: postingName(sound).slice(0, 200), limit: 50 },
        signal,
      )
      // A related track, remix or cover should never appear as the original.
      return {
        track: result.tracks.find(
          (t) =>
            identity(t.title) === identity(sound.title) &&
            identity(t.artist) === identity(sound.artist ?? ''),
        ),
        partial: result.warnings.length > 0,
      }
    },
  })
  const addMatch = async () => {
    const track = match.data?.track
    const current = editorStore.getState()
    if (!track || !project || current.project?.id !== project.id) return
    setBusy('match')
    try {
      const result = await placeTrack(api, track, { duck: detectSpeech(project, current.assets) })
      if (result.clipId) {
        onAdded?.()
        toast.success('Music added', track.title)
      }
    } catch (err) {
      toast.error("Couldn't add music", describeError(err))
    } finally {
      setBusy(undefined)
    }
  }

  const copy = async () => {
    const name = postingName(sound)
    try {
      await navigator.clipboard.writeText(name)
      toast.success('Copied', 'Search for it in the sound picker when you post')
    } catch {
      toast.error("Couldn't copy", name)
    }
  }

  const addFile = async (file: File) => {
    setBusy('file')
    try {
      const asset = await uploadAndWait(file)
      const current = editorStore.getState()
      if (!project || current.project?.id !== project.id) return
      const length = musicLength(current.project)
      const duck = detectSpeech(current.project, current.assets)
      const clip = edit('Add music', (d) =>
        insertMusicClip(d, { asset, length, duck, sourceStart: 0 }),
      )
      if (!clip) return
      current.select([clip.id])
      onAdded?.()
      toast.success(
        'Music added',
        clip.duration < length ? 'This file ends before the reel does.' : file.name,
      )
    } catch (err) {
      toast.error("Couldn't add music", describeError(err))
    } finally {
      setBusy(undefined)
    }
  }

  const similar = async () => {
    setBusy('similar')
    try {
      const { pick, clipId } = await findSimilarFreeTrack(api, sound)
      if (!clipId) return
      onAdded?.()
      toast.success(`Added “${pick.title}”`, `Free track similar to ${sound.title}`)
    } catch (err) {
      toast.error("Couldn't find a similar track", describeError(err))
    } finally {
      setBusy(undefined)
    }
  }

  const preview = async () => {
    if (previewing) {
      soundPreviewStore.getState().stop()
      return
    }
    primeSound()
    abort.current?.abort()
    const ac = new AbortController()
    abort.current = ac
    setBusy('preview')
    try {
      const info = await api.soundPreviewInfo(soundRef(sound), ac.signal)
      if (!info.available) {
        setNoPreview(true)
        return
      }
      const audio = await api.soundPreviewAudio(soundRef(sound), ac.signal)
      if (!project || editorStore.getState().project?.id !== project.id) return
      soundPreviewStore.getState().start(
        {
          title: sound.title,
          ...(sound.artist ? { artist: sound.artist } : {}),
          ...(sound.bpm ? { bpm: sound.bpm } : {}),
          source: info.source ?? 'deezer',
        },
        audio,
      )
      editorStore.getState().setPlayhead(0)
      editorStore.getState().setPlaying(true)
    } catch (err) {
      if (!ac.signal.aborted) toast.error("Couldn't play the preview", describeError(err))
    } finally {
      setBusy(undefined)
    }
  }

  const cuts = async () => {
    setBusy('cuts')
    try {
      const grid = await api.soundBeats({
        ...soundRef(sound),
        ...(sound.bpm ? { bpm: sound.bpm } : {}),
      })
      if (!project || editorStore.getState().project?.id !== project.id) return
      if (matchCutsToSound(grid))
        toast.success(
          'Cuts on the beat',
          grid.engine === 'grid' ? `${grid.bpm} BPM grid` : `${Math.round(grid.bpm)} BPM`,
        )
    } catch (err) {
      toast.error("Couldn't match the cuts", describeError(err))
    } finally {
      setBusy(undefined)
    }
  }

  /** Everything that makes the reel ready for this song. */
  const use = async () => {
    setBusy('use')
    const name = postingName(sound)
    soundPreviewStore.getState().pick(soundRef(sound))
    // Right in the tap: a later clipboard write is refused by iPhones.
    const copied = await navigator.clipboard?.writeText(name).then(
      () => true,
      () => false,
    )
    let cut = false
    try {
      const grid = await api.soundBeats({
        ...soundRef(sound),
        ...(sound.bpm ? { bpm: sound.bpm } : {}),
      })
      if (!project || editorStore.getState().project?.id !== project.id) return
      cut = matchCutsToSound(grid)
    } catch {
      // No beat for this song: the name and the export still help.
    } finally {
      setBusy(undefined)
    }
    toast.success(
      cut ? `Cut to “${sound.title}”` : 'No cuts changed',
      `${copied ? 'Name copied. ' : ''}Export, then search the song in Instagram.`,
    )
  }

  const sources = sound.sources.map(sourceLabel).join(', ')
  const longReel = musicLength(project) > PREVIEW_CLIP_US
  const matchCuts = (
    <Button
      size="sm"
      variant="ghost"
      icon={<Scissors size={14} />}
      loading={busy === 'cuts'}
      disabled={pending}
      onClick={() => void cuts()}
      data-testid="match-cuts"
    >
      Match cuts
    </Button>
  )
  const lead = 'grid size-10 shrink-0 place-items-center rounded-md transition-colors duration-100'
  return (
    <li
      className="flex flex-col border-b border-line py-1.5 last:border-b-0"
      data-testid="trending-sound"
    >
      <div className="flex items-center gap-2.5">
        {compact ? (
          <span className={cn(lead, 'bg-surface-2 text-muted')} aria-hidden>
            <TrendingUp size={18} />
          </span>
        ) : previewEnabled ? (
          <button
            type="button"
            aria-label={
              previewing ? `Stop preview of ${sound.title}` : `Preview ${sound.title} with my reel`
            }
            aria-pressed={previewing}
            disabled={pending}
            onClick={() => void preview()}
            data-testid="preview-sound"
            className={cn(
              lead,
              previewing ? 'bg-accent text-accent-fg' : 'bg-surface-2 text-fg hover:bg-surface-3',
            )}
          >
            {busy === 'preview' ? (
              <Spinner />
            ) : previewing ? (
              <Pause size={18} />
            ) : (
              <Play size={18} />
            )}
          </button>
        ) : (
          <a
            href={sound.link}
            target="_blank"
            rel="noreferrer noopener"
            aria-label={`Listen to ${sound.title} on Deezer`}
            className={cn(lead, 'bg-surface-2 text-fg hover:bg-surface-3')}
            data-testid="listen-sound"
          >
            <ExternalLink size={16} />
          </a>
        )}
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-small font-medium">
            <span className="truncate">{sound.title}</span>
            {sound.fresh && (
              <span className="shrink-0 rounded-sm bg-surface-3 px-1.5 text-label font-medium text-muted">
                {freshness(sound)}
              </span>
            )}
          </p>
          <p className="truncate text-xs text-muted" title={sources}>
            {[
              sound.artist,
              `${Math.round(sound.bpm)} BPM${sound.measured ? '' : ' (est.)'}`,
              !sound.fresh && freshness(sound),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <FileButton
          testId="add-sound-file"
          accept="audio/*"
          multiple={false}
          disabled={pending}
          label={`Add audio file for ${sound.title}`}
          className="h-10 shrink-0 rounded-lg bg-surface-3 px-3 text-small font-medium hover:bg-line"
          onFiles={([file]) => {
            if (file) void addFile(file)
          }}
        >
          {busy === 'file' ? <Spinner size={16} /> : 'Add file'}
        </FileButton>
        <IconButton
          size="sm"
          label={`More for ${sound.title}`}
          icon={<MoreHorizontal size={18} />}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        />
      </div>
      {open && (
        <div className="panels-enter flex flex-wrap gap-1 pt-1">
          {sound.artist && (
            <Button
              size="sm"
              variant="secondary"
              loading={match.isFetching}
              disabled={pending}
              onClick={() => {
                setLookup(true)
                if (lookup) void match.refetch()
              }}
            >
              Find full track
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus size={14} />}
            loading={busy === 'similar'}
            disabled={pending}
            onClick={() => void similar()}
            data-testid="find-similar"
            aria-label={`Add a free track similar to ${sound.title}`}
          >
            Similar free song
          </Button>
          <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => void copy()}>
            Copy name
          </Button>
          {!compact && (
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'use'}
              disabled={pending}
              onClick={() => void use()}
              data-testid="use-sound"
            >
              Cut for Instagram
            </Button>
          )}
          {!compact && !previewEnabled && matchCuts}
          {lookup && !match.isFetching && (
            <div
              className="w-full min-w-0 rounded-xl bg-surface-2 px-3 py-2 text-xs text-muted"
              role="status"
            >
              {match.data?.track ? (
                <>
                  <span>Same title and artist. Preview to check the version.</span>
                  <ul>
                    <TrackRow
                      track={match.data.track}
                      busy={busy === 'match'}
                      disabled={pending}
                      onAdd={() => void addMatch()}
                    />
                  </ul>
                </>
              ) : match.isError ? (
                'Couldn’t reach the music library. Try again.'
              ) : match.data?.partial ? (
                'Some sources are offline. No match found in the available catalogues.'
              ) : (
                'No matching download found. Add your own file or choose a similar free song.'
              )}
            </div>
          )}
        </div>
      )}
      {noPreview && (
        <p
          className="flex items-center gap-2 pl-[3.375rem] text-xs text-muted"
          data-testid="no-preview"
        >
          <Music2 size={14} className="shrink-0" />
          No official preview.
          <button
            type="button"
            className="min-h-8 font-medium text-accent underline"
            disabled={pending}
            onClick={() => void similar()}
          >
            Use the closest free match
          </button>
        </p>
      )}
      {previewing && (
        <div
          className="flex items-center gap-2 pl-[3.375rem] text-xs text-muted"
          data-testid="sound-previewing"
        >
          <span className="min-w-0 flex-1">
            Playing with your reel{longReel ? ' (loops every 30 s)' : ''}. Not saved or exported.
          </span>
          {matchCuts}
        </div>
      )}
    </li>
  )
}
