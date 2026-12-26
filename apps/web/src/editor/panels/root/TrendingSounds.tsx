/**
 * Trending songs: what Instagram, TikTok and the charts play today, newest data first. Chart
 * songs are licensed inside Instagram and cannot be put in a file, so each row offers
 * - Use: the cuts land on the song's beat and its name is copied, to add it in Instagram,
 * - a free song like it that plays in the reel itself,
 * - and under "…" another free song, the name, and a file of one's own.
 * Preview with my reel only when the host enables it (TRENDS_SOUND_PREVIEW=1): Deezer's
 * official 30 s preview plays in sync with the edit, looping on longer reels; streamed for
 * playback only, never stored or exported. Otherwise the sound's page opens (provider terms do
 * not cover syncing previews with video by default).
 * Used by the Audio panel and the Export dialog (compact).
 */
import { insertMusicClip, type LibraryTrack } from '@reelforge/core'
import {
  Copy,
  ExternalLink,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  TrendingUp,
  Upload,
} from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useRef, useId, useState } from 'react'
import { api } from '@/api/index.ts'
import { useRefreshTrends, useTrends } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatAgo } from '@/lib/format.ts'
import { chartRecordings } from '@/screens/trending/chartKey.ts'
import { sourceLabel } from '@/lib/trends.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useProject } from '@/state/selectors.ts'
import {
  PREVIEW_CLIP_US,
  primeSound,
  soundPreviewStore,
  useSoundPreview,
} from '../../soundPreview.ts'
import { usePacksData } from '../hooks.ts'
import { MusicPreviewButton, stopMusicPreview } from '../MusicPreviewButton.tsx'
import { uploadAndWait } from '../upload.ts'
import { edit, describeError } from '../model/commands.ts'
import { detectSpeech, musicLength, placeTrack, trendingHint } from '../model/music.ts'
import {
  findSimilarFreeTrack,
  freshness,
  matchCutsToSound,
  postingName,
  soundRef,
  tempoKnown,
  type TrendSound,
} from '../model/trendSounds.ts'
import { Section } from '../ui.tsx'

const FIRST_SOUNDS = 10

const NONE: readonly TrendSound[] = []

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
  const every = trends.data?.sounds ?? NONE
  const sounds = every.slice(0, compact ? 3 : all ? every.length : FIRST_SOUNDS)
  // Free songs like them, from what the host has ready: no request per row.
  const ready = useQuery({
    queryKey: ['music', 'available'],
    queryFn: ({ signal }) => api.musicAvailable(signal),
    staleTime: 60_000,
    retry: false,
    enabled: every.length > 0,
  })
  const free = useMemo(() => chartRecordings(every, ready.data ?? []), [every, ready.data])
  const updatedAt = trends.data?.rerankedAt ?? trends.data?.generatedAt
  const updating = refresh.isPending || trends.data?.running === true
  const previewEnabled = trends.data?.soundPreview === true && typeof AudioContext !== 'undefined'
  if (trends.isPending) return null
  return (
    <Section
      title="Trending songs"
      action={
        !compact && (
          <div className="flex items-center gap-1 text-xs text-muted">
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
        )
      }
    >
      {sounds.length === 0 ? (
        <p className="text-sm text-muted">No chart sounds yet. They refresh daily.</p>
      ) : (
        <>
          {!compact && <TemplateSong />}
          <ul className="flex flex-col" aria-label="Trending sounds" data-testid="trending-sounds">
            {sounds.map((s, i) => (
              <SoundRow
                key={`${s.title}|${s.artist ?? ''}`}
                sound={s}
                free={free[i]?.match ?? free[i]?.similar}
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

/** The song the chosen template was made with. */
function TemplateSong() {
  const project = useProject()
  const packs = usePacksData()
  const hint = trendingHint(project, packs?.manifests)
  if (!hint) return null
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
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-xs text-muted">Your template&rsquo;s song</span>
        <span className="truncate text-small font-medium">
          {hint.bpm ? `${hint.title} · ${hint.bpm} BPM` : hint.title}
        </span>
      </span>
      <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => void copy()}>
        Copy
      </Button>
    </div>
  )
}

function SoundRow({
  sound,
  free,
  pending,
  onPending,
  onAdded,
  compact,
  previewEnabled,
}: {
  sound: TrendSound
  /** A free song like it that the host has ready. */
  free: LibraryTrack | undefined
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
  const about = useId()
  const abort = useRef<AbortController | undefined>(undefined)

  const addFree = async (track: LibraryTrack) => {
    const current = editorStore.getState()
    if (!project || current.project?.id !== project.id) return
    stopMusicPreview()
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
      const { pick, clipId } = await findSimilarFreeTrack(api, sound, {
        exclude: free ? [free.id] : [],
      })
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
  const lead = 'grid size-11 shrink-0 place-items-center rounded-md transition-colors duration-100'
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
            className={cn(lead, 'text-muted hover:bg-surface-2 hover:text-fg')}
            data-testid="listen-sound"
          >
            <ExternalLink size={16} />
          </a>
        )}
        {/* The rarely needed rest is behind the name: one more button in every row was too many. */}
        <button
          type="button"
          className="min-h-11 min-w-0 flex-1 text-left"
          aria-label={`More for ${sound.title}`}
          aria-describedby={about}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="flex items-center gap-1.5 text-small font-medium">
            <span className="truncate">{sound.title}</span>
            {sound.fresh && (
              <span className="shrink-0 text-label font-medium text-muted">{freshness(sound)}</span>
            )}
          </span>
          <span id={about} className="block truncate text-xs text-muted" title={sources}>
            {[
              sound.artist,
              tempoKnown(sound) && `${Math.round(sound.bpm)} BPM${sound.measured ? '' : ' (est.)'}`,
              !sound.fresh && freshness(sound),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </button>
        <FileButton
          testId="add-sound-file"
          accept="audio/*"
          multiple={false}
          disabled={pending}
          label={`Add audio file for ${sound.title}`}
          className="grid size-11 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg"
          onFiles={([file]) => {
            if (file) void addFile(file)
          }}
        >
          {busy === 'file' ? <Spinner size={16} /> : <Upload size={18} strokeWidth={1.75} />}
        </FileButton>
        {compact ? (
          <Button
            size="sm"
            className="min-h-11 shrink-0"
            variant="ghost"
            onClick={() => void copy()}
            aria-label={`Copy the name of ${sound.title}`}
          >
            Copy name
          </Button>
        ) : (
          <Button
            size="sm"
            className="min-h-11 shrink-0"
            variant="ghost"
            loading={busy === 'use'}
            disabled={pending}
            onClick={() => void use()}
            data-testid="use-sound"
            aria-label={`Use ${sound.title}`}
          >
            Use
          </Button>
        )}
      </div>
      {free && (
        <div className="mt-1 flex items-center gap-2.5" data-testid="free-like-it">
          <MusicPreviewButton track={free} />
          <p className="min-w-0 flex-1 truncate text-small">
            <span className="text-muted">Similar · </span>
            {free.title}
            <span className="text-muted"> · {free.artist}</span>
          </p>
          <Button
            size="sm"
            className="min-h-11 shrink-0"
            variant="ghost"
            icon={<Plus size={14} />}
            loading={busy === 'match'}
            disabled={pending}
            onClick={() => void addFree(free)}
            aria-label={`Add ${free.title}`}
          >
            Add
          </Button>
        </div>
      )}
      {open && (
        <div className="panels-enter flex flex-wrap gap-1 pt-1">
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
            {free ? 'Another free song' : 'Free song like it'}
          </Button>
          {!compact && (
            <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => void copy()}>
              Copy name
            </Button>
          )}
          {!compact && !previewEnabled && matchCuts}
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
