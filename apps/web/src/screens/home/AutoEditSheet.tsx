/**
 * A new reel in two steps: 1 pick clips → 2 who edits (AI or you, in Pro), length, style and
 * song → Go. ReelForge creates the project, uploads in the background and the editor starts
 * as soon as the clips have landed: the AI makes the whole edit, Pro gets every clip on the
 * song's beat to work on. Opened with `?autoedit=1&topic=…&vibe=…` from the trends screen,
 * which also hands over the song that was tapped.
 */
import type { Asset, MusicMood } from '@reelforge/core'
import {
  Check,
  ChevronDown,
  Clapperboard,
  Film,
  FolderOpen,
  ImagePlus,
  Music,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { api } from '@/api/index.ts'
import { useAssets, useCreateProject, usePacks } from '@/api/queries.ts'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { Button } from '@/components/Button.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { LengthPicker, MAX_SECONDS, MIN_SECONDS } from '@/components/LengthPicker.tsx'
import { toast } from '@/components/Toast.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { setEditorMode, type EditorMode } from '@/editor/mode.ts'
import { ReferencePicker } from '@/editor/panels/ai/autoedit/ReferencePicker.tsx'
import type { ReferenceTiming } from '@/editor/panels/ai/autoedit/reference.ts'
import { queueAutoEdit } from '@/editor/panels/ai/autoedit/session.ts'
import { songName, type ReelSong } from '@/editor/panels/ai/autoedit/song.ts'
import { VIBES, vibeById } from '@/editor/panels/ai/autoedit/style.ts'
import { MOOD_OPTIONS } from '@/editor/panels/model/music.ts'
import { listTemplates } from '@/lib/packs.ts'
import { cn } from '@/lib/cn.ts'
import { haptic } from '@/lib/haptics.ts'
import { enqueueUploads } from '@/state/uploads.ts'
import { LibraryPicker } from './LibraryPicker.tsx'
import { newProjectName } from './useImport.ts'

export interface AutoEditPrefill {
  templateRef?: string
  trendHook?: string
  /** Assets already picked or uploaded in the template browser. */
  clips?: Asset[]
  seconds?: number
  recording?: { id: string; title: string; artist: string }
  /** From the chart row, passed in memory without uploading twice. */
  audioFile?: File
  topic?: string
  vibe?: string
  /** The trending song to make it to. */
  song?: Omit<ReelSong, 'use'>
}

const EDITORS = [
  { value: 'ai', label: 'AI' },
  { value: 'pro', label: 'Pro' },
] as const

type Step = 1 | 2

export function AutoEditSheet({
  open,
  onClose,
  prefill,
}: {
  open: boolean
  onClose: () => void
  prefill?: AutoEditPrefill
}) {
  const create = useCreateProject()
  const navigate = useNavigate()
  const [reference, setReference] = useState<ReferenceTiming>()
  const [reading, setReading] = useState(false)
  const [step, setStep] = useState<Step>(prefill?.clips?.length ? 2 : 1)
  const [clips, setClips] = useState<Array<File | Asset>>(prefill?.clips ?? [])
  const [library, setLibrary] = useState(false)
  const [recording, setRecording] = useState(prefill?.recording)
  const [importing, setImporting] = useState(false)
  const [file, setFile] = useState<File | Asset | null>(prefill?.audioFile ?? null)
  const music = file ?? (recording ? { name: recording.title } : null)
  const setMusic = (f: File | Asset | null) => {
    setRecording(undefined)
    setFile(f)
  }
  const [target, setTarget] = useState(
    Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, prefill?.seconds ?? 15)),
  )
  const [trendHook, setTrendHook] = useState(prefill?.trendHook ?? '')
  const [vibe, setVibe] = useState<string>(vibeById(prefill?.vibe).id)
  const [topic, setTopic] = useState(prefill?.topic ?? '')
  const [extras, setExtras] = useState(false)
  const [mood, setMood] = useState<string>('')
  const [startFrom, setStartFrom] = useState<'drop' | 'start'>('drop')
  const [beatSync, setBeatSync] = useState(true)
  const [by, setBy] = useState<EditorMode>('ai')
  const [song, setSong] = useState(prefill?.song)
  const [songUse, setSongUse] = useState<ReelSong['use']>('similar')

  const footage = clips.some((c) =>
    c instanceof File ? c.type.startsWith('video/') : c.kind === 'video',
  )
  // A file picker cannot tell whether video contains speech. Avoid racing
  // the first visual scan with a multi-GB model load. Speech jobs load on
  // demand once the host has probed the clip.
  const needsModel = by === 'ai' && (Boolean(topic.trim()) || vibe !== 'natural')
  useEffect(() => {
    if (open && needsModel) void api.warmAi(footage)
  }, [open, needsModel, footage])

  const addClips = (files: Array<File | Asset>) => {
    setClips((c) => [...c, ...files])
    // Picking is the whole of step 1: move straight on to the look.
    setStep(2)
  }

  const start = async (): Promise<void> => {
    if (!clips.length || reading || importing || create.isPending) return
    setImporting(true)
    try {
      const audio = recording
        ? (await api.musicImport(recording.id, target * 1_000_000)).asset
        : file
      const project = await create.mutateAsync({ name: topic.trim() || newProjectName() })
      queueAutoEdit(project.id, {
        target,
        vibe,
        by,
        ...(by === 'ai' && reference ? { reference } : {}),
        ...(by === 'ai' && !reference && prefill?.templateRef
          ? { templateRef: prefill.templateRef }
          : {}),
        ...(by === 'ai' && trendHook.trim() ? { trendHook: trendHook.trim() } : {}),
        ...(song && !music ? { song: { ...song, use: songUse } } : {}),
        ...(topic.trim() ? { topic: topic.trim() } : {}),
        music: {
          ...(!music && MOOD_OPTIONS.some((m) => m.value === mood)
            ? { mood: mood as MusicMood }
            : {}),
          start: startFrom,
          beatSync,
        },
      })
      setEditorMode(by)
      if (song && !music && songUse === 'song')
        void navigator.clipboard?.writeText(songName(song)).catch(() => undefined)
      // Clips first (pick order = main track order), then the song onto the audio track.
      enqueueUploads(audio ? [...clips, audio] : clips, {
        projectId: project.id,
        addToTimeline: true,
        ...(audio ? { soundtrack: { length: target * 1_000_000, start: startFrom } } : {}),
      })
      onClose()
      void navigate(`/p/${project.id}`)
    } catch (err) {
      toast.error('Could not create the project', err instanceof Error ? err.message : undefined)
    } finally {
      setImporting(false)
    }
  }

  const n = clips.length
  return (
    <AdaptiveModal
      open={open}
      onClose={onClose}
      title="New reel"
      locked={importing || create.isPending}
      footer={
        <Button
          variant="primary"
          size="lg"
          block
          icon={n ? <Clapperboard size={18} strokeWidth={1.75} /> : undefined}
          disabled={!n || reading}
          loading={importing || create.isPending}
          onClick={() => void start()}
          data-testid="autoedit-start"
        >
          {n
            ? `${by === 'ai' ? 'Make my reel' : 'Open in Pro'} · ${n} clip${n === 1 ? '' : 's'}`
            : 'Pick clips first'}
        </Button>
      }
    >
      <div className="flex flex-col gap-5">
        {prefill?.templateRef && (!reference || by !== 'ai') && (
          <ChosenTemplate templateRef={prefill.templateRef} by={by} />
        )}
        {by === 'ai' && prefill?.trendHook && (
          <label className="flex flex-col gap-1 text-small font-medium">
            Opening line
            <input
              value={trendHook}
              data-testid="autoedit-hook"
              onChange={(e) => setTrendHook(e.target.value)}
              maxLength={100}
              placeholder="Let AI choose"
              className="h-11 min-w-0 rounded-lg border border-line bg-surface-2 px-3 text-body font-normal"
            />
          </label>
        )}
        {music && (
          <div
            className="flex items-center gap-3 rounded-xl bg-surface-2 px-3 py-2"
            data-testid={recording ? 'chosen-recording' : 'chosen-audio'}
          >
            <Music size={18} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-small font-semibold">{music.name}</p>
              <p className="truncate text-xs text-muted">
                {recording
                  ? `${recording.artist} · Full track`
                  : 'Your audio · Included in the reel'}
              </p>
            </div>
            <button
              type="button"
              aria-label={recording ? 'Remove chosen recording' : 'Remove selected audio'}
              className="grid size-11 place-items-center rounded-full hover:bg-surface-3"
              onClick={() => setMusic(null)}
            >
              <X size={16} />
            </button>
          </div>
        )}
        {song && !music && (
          <SongChoice
            song={song}
            use={songUse}
            onUse={setSongUse}
            onFile={setMusic}
            onRemove={() => setSong(undefined)}
          />
        )}
        <Steps step={step} clips={n} onStep={setStep} />

        {step === 1 ? (
          <div className="flex flex-col gap-3">
            <FileButton
              testId="autoedit-clips"
              accept="video/*,image/*"
              onFiles={addClips}
              className="pressable min-h-36 flex-col gap-2 rounded-2xl bg-surface-2 px-6 text-center hover:bg-surface-3"
            >
              <ImagePlus size={28} strokeWidth={1.75} className="text-muted" aria-hidden />
              <span className="font-semibold">
                {n ? 'Add more clips' : 'Pick videos and photos'}
              </span>
              <span className="text-small text-muted">In the order you want them</span>
            </FileButton>
            <Button
              size="lg"
              block
              icon={<FolderOpen size={18} strokeWidth={1.75} />}
              onClick={() => setLibrary(true)}
              data-testid="autoedit-library"
            >
              From your library
            </Button>
            <LibraryPicker
              open={library}
              onClose={() => setLibrary(false)}
              confirmLabel={(k) => `Add ${k} to Auto edit`}
              onPick={(assets) => {
                setLibrary(false)
                addClips(assets)
              }}
            />
            {n > 0 && (
              <ClipList
                clips={clips}
                onRemove={(i) => setClips((c) => c.filter((_, j) => j !== i))}
              />
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-overline text-muted">Who edits</legend>
              <SegmentedControl label="Who edits" options={EDITORS} value={by} onChange={setBy} />
              <p className="text-small text-muted">
                {by === 'ai'
                  ? 'The whole edit is made for you. Change it by chatting.'
                  : 'Every clip on the beat, then the timeline is yours.'}
              </p>
            </fieldset>
            {by === 'ai' && (
              <ReferencePicker value={reference} onChange={setReference} onBusy={setReading} />
            )}
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-overline text-muted">Length</legend>
              <LengthPicker value={target} onChange={setTarget} />
            </fieldset>
            {by === 'ai' && (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-2 text-overline text-muted">Style</legend>
                <TileGroup
                  label="Style"
                  className="grid-cols-2"
                  options={VIBES.map((v) => ({ value: v.id, label: v.label }))}
                  value={vibe}
                  onChange={setVibe}
                />
                <p className="text-small text-muted" data-testid="autoedit-style-blurb">
                  {vibeById(vibe).blurb}
                </p>
              </fieldset>
            )}

            <div className="rounded-xl bg-surface-2">
              <button
                type="button"
                aria-expanded={extras}
                onClick={() => setExtras((v) => !v)}
                className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-small"
              >
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">Song & topic</span>
                  <span className="text-muted">
                    {' · '}
                    {[music ? music.name : song ? song.title : 'Auto music', topic.trim() || null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <ChevronDown
                  size={18}
                  aria-hidden
                  className={cn('shrink-0 text-muted transition-transform', extras && 'rotate-180')}
                />
              </button>
              {extras && (
                <div className="flex flex-col gap-3 px-4 pb-4">
                  <div className="flex items-center gap-2">
                    <FileButton
                      testId="autoedit-music"
                      accept="audio/*"
                      multiple={false}
                      onFiles={(f) => setMusic(f[0] ?? null)}
                      className="pressable h-11 gap-2 rounded-xl bg-surface px-4 text-small font-medium shadow-card dark:bg-surface-3"
                    >
                      <Music size={16} aria-hidden />
                      {music ? 'Change song' : 'Add a song'}
                    </FileButton>
                    {music ? (
                      <button
                        type="button"
                        aria-label="Use auto music"
                        onClick={() => setMusic(null)}
                        className="grid size-11 place-items-center rounded-lg text-muted hover:bg-surface-2"
                      >
                        <X size={16} />
                      </button>
                    ) : (
                      <span className="min-w-0 flex-1 truncate text-xs text-muted">
                        Or we pick one for the vibe
                      </span>
                    )}
                  </div>
                  {!song && !music && <SavedAudio onPick={setMusic} />}
                  <label className="flex flex-col gap-1.5 text-small font-medium">
                    {by === 'ai' && vibe === 'natural' ? 'Opening title (optional)' : 'Topic'}
                    <input
                      value={topic}
                      maxLength={80}
                      placeholder="e.g. Lisbon weekend"
                      onChange={(e) => setTopic(e.target.value)}
                      className="h-11 rounded-xl border border-transparent bg-surface px-3 text-body font-normal outline-none focus:border-accent dark:bg-surface-3"
                    />
                  </label>
                  {!music && !song && (
                    <label className="flex flex-col gap-1.5 text-small font-medium">
                      Music mood
                      <select
                        data-testid="autoedit-music-mood"
                        value={mood}
                        onChange={(e) => setMood(e.target.value)}
                        className="h-11 rounded-md border border-line-strong bg-surface-2 px-3 text-body font-normal outline-none focus:border-accent"
                      >
                        <option value="">Match the style</option>
                        {MOOD_OPTIONS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="flex flex-col gap-1.5 text-small font-medium">
                    Song starts
                    <select
                      data-testid="autoedit-music-start"
                      value={startFrom}
                      onChange={(e) => setStartFrom(e.target.value === 'start' ? 'start' : 'drop')}
                      className="h-11 rounded-md border border-line-strong bg-surface-2 px-3 text-body font-normal outline-none focus:border-accent"
                    >
                      <option value="drop">At the drop / chorus</option>
                      <option value="start">From the beginning</option>
                    </select>
                  </label>
                  <label className="flex min-h-11 items-center gap-3 text-small font-medium">
                    <input
                      type="checkbox"
                      data-testid="autoedit-beat-sync"
                      checked={beatSync}
                      onChange={(e) => setBeatSync(e.target.checked)}
                      className="size-5 accent-accent"
                    />
                    Cut on the beat
                  </label>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </AdaptiveModal>
  )
}

function ChosenTemplate({ templateRef, by }: { templateRef: string; by: EditorMode }) {
  const packs = usePacks()
  const entry = listTemplates(packs.data).find((t) => t.ref === templateRef)
  return (
    <div
      data-testid="autoedit-template"
      className="flex items-center gap-3 rounded-xl bg-surface-2 p-3"
    >
      <Film size={18} aria-hidden className="shrink-0 text-muted" />
      <div className="min-w-0">
        <p className="truncate text-small font-semibold">
          {entry?.template.name ?? 'Selected template'}
        </p>
        <p className="text-small text-muted">
          {by === 'pro'
            ? 'Choose AI to use the template.'
            : !entry && !packs.isPending
              ? 'Template unavailable. AI will choose the timing.'
              : 'AI follows the template’s timing for visual cuts and preserves spoken lines.'}
        </p>
      </div>
    </div>
  )
}

const SONG_USES = [
  { value: 'similar', label: 'Library match' },
  { value: 'song', label: 'Add in Instagram' },
] as const

/**
 * The trending song the reel is for. Chart songs are licensed inside Instagram, so either a
 * free one like it plays in the reel, or the cuts follow the real one and it is added there.
 */
function SongChoice({
  song,
  use,
  onUse,
  onFile,
  onRemove,
}: {
  song: Omit<ReelSong, 'use'>
  use: ReelSong['use']
  onUse: (u: ReelSong['use']) => void
  onFile: (f: File | Asset | null) => void
  onRemove: () => void
}) {
  return (
    <section
      aria-label="Song"
      data-testid="autoedit-song"
      className="flex flex-col gap-3 rounded-2xl bg-surface-2 p-3"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="grid size-11 shrink-0 place-items-center rounded-xl bg-surface-3"
        >
          <Music size={18} strokeWidth={1.75} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{song.title}</span>
          <span className="block truncate text-small text-muted">
            {[song.artist, song.bpm && `${Math.round(song.bpm)} BPM`].filter(Boolean).join(' · ')}
          </span>
        </span>
        <button
          type="button"
          aria-label="No trending song"
          onClick={onRemove}
          className="grid size-11 shrink-0 place-items-center rounded-full text-muted hover:text-fg"
        >
          <X size={18} aria-hidden />
        </button>
      </div>
      <SegmentedControl
        label="How to use the song"
        options={SONG_USES}
        value={use}
        onChange={onUse}
        className="bg-surface-3"
      />
      <div className="flex items-center gap-3 text-small text-muted">
        <p className="min-w-0 flex-1">
          {use === 'similar'
            ? 'Use a licensed match when available, otherwise a similar track.'
            : 'Cuts only. Add the song when posting, or choose your audio file to include it here.'}
        </p>
        <FileButton
          testId="autoedit-song-file"
          accept="audio/*"
          multiple={false}
          onFiles={(f) => onFile(f[0] ?? null)}
          className="pressable h-11 shrink-0 rounded-full bg-surface-3 px-3 text-small font-medium text-fg"
        >
          Add audio file
        </FileButton>
      </div>
      <SavedAudio onPick={onFile} />
    </section>
  )
}

/** Fetch the asset list only if the creator asks to reuse a previous upload. */
function SavedAudio({ onPick }: { onPick: (asset: Asset) => void }) {
  const [show, setShow] = useState(false)
  if (!show)
    return (
      <button
        type="button"
        onClick={() => setShow(true)}
        className="pressable flex min-h-11 items-center gap-2 rounded-lg text-left text-small font-medium"
      >
        <FolderOpen size={16} aria-hidden />
        Use saved audio
      </button>
    )
  return <SavedAudioPicker onPick={onPick} />
}

function SavedAudioPicker({ onPick }: { onPick: (asset: Asset) => void }) {
  const assets = useAssets((list) =>
    list.filter((a) => a.kind === 'audio' && (a.duration ?? 0) > 0),
  )
  if (assets.isPending)
    return (
      <p role="status" className="text-small text-muted">
        Loading audio…
      </p>
    )
  if (assets.isError)
    return (
      <button
        type="button"
        onClick={() => void assets.refetch()}
        className="min-h-11 text-left text-small"
      >
        Couldn’t load saved audio. Retry
      </button>
    )
  if (!assets.data.length)
    return (
      <p role="status" className="text-small text-muted">
        No saved audio yet. Add an audio file to use it again later.
      </p>
    )
  return (
    <select
      aria-label="Saved audio"
      value=""
      className="h-11 w-full min-w-0 truncate rounded-lg bg-surface px-3 text-small"
      onChange={(e) => {
        const selected = assets.data.find((a) => a.id === e.target.value)
        if (selected) onPick(selected)
      }}
    >
      <option value="" disabled>
        Choose saved audio
      </option>
      {assets.data.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  )
}

/** "1 Clips — 2 Style" header; tapping a step goes there (step 2 needs clips). */
function Steps({ step, clips, onStep }: { step: Step; clips: number; onStep: (s: Step) => void }) {
  const items = [
    { n: 1 as const, label: clips ? `${clips} clip${clips === 1 ? '' : 's'}` : 'Clips' },
    { n: 2 as const, label: 'Style' },
  ]
  return (
    <ol className="flex items-center gap-2" aria-label="Steps">
      {items.map((it, i) => {
        const current = step === it.n
        const done = it.n === 1 && clips > 0 && step === 2
        return (
          <li key={it.n} className="flex flex-1 items-center gap-2">
            <button
              type="button"
              aria-current={current ? 'step' : undefined}
              disabled={it.n === 2 && clips === 0}
              onClick={() => onStep(it.n)}
              className={cn(
                'flex h-10 flex-1 items-center gap-2 rounded-lg pr-3 pl-1.5 text-small font-medium transition-colors duration-150 disabled:opacity-50',
                current ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg',
              )}
            >
              <span
                className={cn(
                  'grid size-6 place-items-center rounded-full text-xs font-semibold tabular-nums',
                  current || done ? 'bg-accent text-accent-fg' : 'bg-surface-3',
                )}
              >
                {done ? <Check size={14} aria-hidden /> : it.n}
              </span>
              <span className="truncate">{it.label}</span>
            </button>
            {i === 0 && <span aria-hidden className="h-px w-4 shrink-0 bg-line" />}
          </li>
        )
      })}
    </ol>
  )
}

function ClipList({
  clips,
  onRemove,
}: {
  clips: ReadonlyArray<File | Asset>
  onRemove: (i: number) => void
}) {
  return (
    <ul className="flex flex-col gap-1" aria-label="Chosen clips">
      {clips.map((f, i) => (
        <li
          key={`${f.name}-${i}`}
          className="flex min-h-11 items-center gap-3 rounded-lg bg-surface-2 pr-1 pl-3 text-small"
        >
          <span className="w-5 shrink-0 text-xs text-muted tabular-nums">{i + 1}</span>
          <Film size={16} aria-hidden className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate">{f.name}</span>
          <button
            type="button"
            aria-label={`Remove ${f.name}`}
            className="grid size-11 place-items-center rounded-lg text-muted hover:text-fg"
            onClick={() => onRemove(i)}
          >
            <X size={16} />
          </button>
        </li>
      ))}
    </ul>
  )
}

interface Tile {
  value: string
  /** Accessible name (exactly what tests and screen readers use). */
  label: string
}

/** Big tappable radio tiles. */
function TileGroup({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string
  options: readonly Tile[]
  value: string
  onChange: (v: string) => void
  className?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('grid gap-2', className)}>
      {options.map((o) => {
        const checked = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={o.label}
            onClick={() => {
              haptic(5)
              onChange(o.value)
            }}
            className={cn(
              'relative flex items-center gap-3 rounded-full px-5 text-left font-medium transition-[background-color,box-shadow] duration-150',
              'min-h-11',
              checked
                ? 'bg-accent text-accent-fg ring-1 ring-transparent'
                : 'bg-surface-2 text-fg ring-1 ring-transparent hover:bg-surface-3',
            )}
          >
            <span className="min-w-0 leading-tight">{o.label}</span>
          </button>
        )
      })}
    </div>
  )
}
