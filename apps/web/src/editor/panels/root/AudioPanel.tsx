/**
 * Audio tool, in three tabs: Trending (the songs reels use today), Free songs (one-tap music
 * for this reel and the royalty-free library, newest first) and Mine (your uploads and a voiceover recorded on the
 * device). New audio lands at the playhead; a voiceover lands where recording started, so it
 * lines up with the picture that was playing while it was spoken.
 */
import {
  insertAudioClip,
  minClipDuration,
  isSoundKit,
  musicClips,
  OpError,
  reelLength,
  type Asset,
  type AudioClip,
  type Us,
} from '@reelforge/core'
import { Download, Mic, Music, Square, Upload, X } from 'lucide-react'
import { api } from '@/api/index.ts'
import { ReadyMusic } from './ReadyMusic.tsx'
import { Tabs } from '@/components/Tabs.tsx'
import { cn } from '@/lib/cn.ts'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/Button.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { toast } from '@/components/Toast.tsx'
import { formatDuration } from '@/lib/format.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useAssetsMap } from '@/state/selectors.ts'
import { isAssetPlaceable } from '../../actions.ts'
import { primeSound } from '../../soundPreview.ts'
import { describeError, edit } from '../model/commands.ts'
import { uploadAndWait } from '../upload.ts'
import { AutoMusicSection, MusicLibrarySection } from './AutoMusic.tsx'
import { TrendingSounds } from './TrendingSounds.tsx'
import { PanelBody, Section } from '../ui.tsx'
import { canRecord, startRecording, type ActiveRecording } from './recorder.ts'

/** Shorter than this is a sound to lay over the music, not another song. */
const SONG_MIN: Us = 8_000_000

/**
 * Inserts an audio asset at `at` with `role` and selects it. Returns the new clip id. A song
 * takes the place of the one that would play under it: two songs at once are never wanted.
 */
export const addAudio = (asset: Asset, at: Us, role: AudioClip['role']): string | undefined => {
  const clip = edit(role === 'voiceover' ? 'Add voiceover' : 'Add music', (d) => {
    const until = at + (asset.duration ?? 0)
    const old =
      role === 'music' && (asset.duration ?? 0) >= SONG_MIN
        ? musicClips(d).filter(
            (m) => m.duration >= SONG_MIN / 2 && m.start < until && m.start + m.duration > at,
          )
        : []
    if (d.tracks.some((t) => t.locked && t.clips.some((c) => old.some((o) => o.id === c.id))))
      throw new OpError('track_locked', 'The music is on a locked track: unlock it to change it')
    const [first] = old
    for (const t of d.tracks) t.clips = t.clips.filter((c) => !old.some((o) => o.id === c.id))
    const c = insertAudioClip(d, { asset, at: first?.start ?? at, role })
    if (first) {
      c.audio.volume = first.audio.volume
      c.duckUnderVoice = first.duckUnderVoice
      // The beat marks were the old song's.
      d.markers = d.markers.filter((m) => m.kind !== 'beat')
    }
    // A song longer than the picture would run on over black frames in the export: the
    // music ends with the last shot (drag its edge to change that).
    const end = reelLength(d)
    if (
      role === 'music' &&
      end - c.start >= minClipDuration(d.settings.fps) &&
      c.start + c.duration > end
    )
      c.duration = end - c.start
    return c
  })
  if (clip) editorStore.getState().select([clip.id])
  return clip?.id
}

const tileClass =
  'flex h-12 items-center justify-center gap-2 rounded-xl bg-surface-2 px-3 text-small font-medium transition-colors duration-100 hover:bg-surface-3'

type RecState =
  | { status: 'idle' }
  | { status: 'starting' }
  | { status: 'recording'; rec: ActiveRecording; at: Us }
  | { status: 'uploading' }

/** "Mine": upload your own track or record a voiceover, then your uploaded tracks. */
function MineTab() {
  const assets = useAssetsMap()
  const [uploading, setUploading] = useState(false)
  const [state, setState] = useState<RecState>({ status: 'idle' })
  const [elapsed, setElapsed] = useState(0)
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])

  // Leaving the panel mid-recording throws the take away and releases the microphone.
  useEffect(
    () => () => {
      const s = stateRef.current
      if (s.status === 'recording') {
        s.rec.discard()
        editorStore.getState().setPlaying(false)
      }
    },
    [],
  )

  useEffect(() => {
    if (state.status !== 'recording') return
    const started = state.rec.startedAt
    const id = setInterval(() => setElapsed(performance.now() - started), 250)
    return () => clearInterval(id)
  }, [state])

  const music = Object.values(assets)
    .filter((a) => a.kind === 'audio' && !isSoundKit(a) && isAssetPlaceable(a))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const upload = async (files: File[]) => {
    const file = files[0]
    if (!file) return
    setUploading(true)
    const at = editorStore.getState().playhead
    try {
      addAudio(await uploadAndWait(file), at, 'music')
    } catch (err) {
      toast.error("Couldn't add music", describeError(err))
    } finally {
      setUploading(false)
    }
  }

  const start = async () => {
    primeSound() // the reel plays along once the microphone is on
    setState({ status: 'starting' })
    try {
      const rec = await startRecording()
      const s = editorStore.getState()
      setElapsed(0)
      setState({ status: 'recording', rec, at: s.playhead })
      // Play the edit while recording so the voice can follow the picture.
      s.setPlaying(true)
    } catch (err) {
      setState({ status: 'idle' })
      toast.error("Couldn't start recording", describeError(err))
    }
  }

  const stop = async () => {
    if (state.status !== 'recording') return
    const { rec, at } = state
    editorStore.getState().setPlaying(false)
    setState({ status: 'uploading' })
    try {
      const { file } = await rec.stop()
      addAudio(await uploadAndWait(file), at, 'voiceover')
      toast.success('Voiceover added')
    } catch (err) {
      toast.error("Couldn't add the voiceover", describeError(err))
    } finally {
      setState({ status: 'idle' })
    }
  }

  const cancel = () => {
    if (state.status !== 'recording') return
    state.rec.discard()
    editorStore.getState().setPlaying(false)
    setState({ status: 'idle' })
  }

  const recordable = canRecord()
  return (
    <>
      {state.status === 'recording' ? (
        <section
          aria-label="Voiceover"
          className="panels-enter flex items-center gap-3 rounded-xl bg-danger/10 py-2 pr-2 pl-4"
        >
          <span className="size-2.5 rounded-full bg-danger" aria-hidden />
          <span className="flex-1 text-headline tabular-nums" aria-live="off">
            {formatDuration(elapsed * 1000)}
          </span>
          <Button variant="ghost" icon={<X size={16} />} onClick={cancel}>
            Discard
          </Button>
          <Button variant="danger" icon={<Square size={16} />} onClick={() => void stop()}>
            Stop
          </Button>
        </section>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <FileButton
            onFiles={(f) => void upload(f)}
            accept="audio/*"
            multiple={false}
            disabled={uploading}
            testId="upload-music"
            label="Upload music"
            className={tileClass}
          >
            {uploading ? (
              <Spinner />
            ) : (
              <Upload size={20} strokeWidth={1.75} className="text-muted" />
            )}
            Upload
          </FileButton>
          <button
            type="button"
            disabled={!recordable || state.status !== 'idle'}
            onClick={() => void start()}
            className={cn(tileClass, 'disabled:opacity-50')}
            aria-label="Record voiceover"
          >
            {state.status === 'idle' ? (
              <Mic size={20} strokeWidth={1.75} className="text-muted" />
            ) : (
              <Spinner />
            )}
            Voiceover
          </button>
        </div>
      )}
      <p className="-mt-2 text-small text-muted">
        {recordable
          ? 'Recording starts at the playhead and plays your edit.'
          : 'Recording needs ReelForge opened over HTTPS on your phone.'}
      </p>
      {music.length > 0 && (
        <Section title="Your music">
          <ul className="flex flex-col gap-1" aria-label="Audio library">
            {music.map((a) => (
              <li key={a.id} className="flex items-center">
                <button
                  type="button"
                  onClick={() => addAudio(a, editorStore.getState().playhead, 'music')}
                  className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 text-left hover:bg-surface-2"
                >
                  <span className="grid size-10 place-items-center rounded-md bg-surface-2 text-muted">
                    <Music size={18} strokeWidth={1.75} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-small font-medium">{a.name}</span>
                  {a.duration !== undefined && (
                    <span className="text-small text-muted tabular-nums">
                      {formatDuration(a.duration)}
                    </span>
                  )}
                </button>
                <a
                  download={a.name}
                  href={api.mediaUrl(a.id, 'original')}
                  aria-label={`Download ${a.name}`}
                  className="grid size-11 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg"
                >
                  <Download size={17} />
                </a>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  )
}

type AudioTab = 'trending' | 'library' | 'mine' | 'ready'
const AUDIO_TABS = [
  { id: 'trending', label: 'Trending' },
  { id: 'ready', label: 'Downloads' },
  { id: 'library', label: 'Free songs' },
  { id: 'mine', label: 'Mine' },
] as const

/** The tab last used in this session (reopening the sheet returns to it). */
let lastTab: AudioTab = 'trending'

export function AudioPanel() {
  const [tab, setTab] = useState<AudioTab>(lastTab)
  return (
    <PanelBody>
      <Tabs
        label="Audio"
        items={AUDIO_TABS}
        value={tab}
        onChange={(t) => {
          lastTab = t
          setTab(t)
        }}
        className="-mt-2"
      />
      {tab === 'trending' ? (
        <TrendingSounds />
      ) : tab === 'ready' ? (
        <ReadyMusic />
      ) : tab === 'library' ? (
        <>
          <AutoMusicSection />
          <MusicLibrarySection />
        </>
      ) : (
        <MineTab />
      )}
    </PanelBody>
  )
}
