import type { ExportSettings, Job } from '@reelforge/core'
import { CircleAlert, Clapperboard, Cpu, X, Zap } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, ApiError } from '@/api/index.ts'
import { useCancelJob, useJobs, useStartExport, useSystem } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { ProgressRing } from '@/components/ProgressRing.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { toast } from '@/components/Toast.tsx'
import { setVideoSeen } from '@/exports/seen.ts'
import { watchExport } from '@/exports/watch.ts'
import { keepAwake, letSleep } from '@/lib/keepAwake.ts'
import { formatBytes, formatDuration, formatEta } from '@/lib/format.ts'
import { ProjectName } from '../ProjectName.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { useDuration, useEditor, useFps, useProjectId, useProjectName } from '@/state/selectors.ts'
import { mainMediaClips } from '../panels/model/draft.ts'
import { TrendingSounds } from '../panels/root/TrendingSounds.tsx'
import { Advanced, Toggle } from '../panels/ui.tsx'
import { flushProject } from '../session.ts'
import { useSoundPreview } from '../soundPreview.ts'
import { codecSupport, encodableSettings } from './codecs.ts'
import { estimateExportBytes, loadExportSettings, saveExportSettings } from './estimate.ts'
import { MusicCredits } from './MusicCredits.tsx'
import { useReelVideo } from './reelVideo.ts'
import { ShareStep } from './ShareStep.tsx'

type Fps = NonNullable<ExportSettings['fps']>
type Music = NonNullable<ExportSettings['music']>

/** Frame rates offered up front (the project's own rate is added when it differs). */
const QUICK_FPS: readonly Fps[] = [24, 30, 60]

export const RESOLUTION_LABEL: Record<ExportSettings['resolution'], string> = {
  '720p': '720p',
  '1080p': '1080p',
  '1440p': '2K',
  '2160p': '4K',
}

/** First frame of the reel: the poster of the first clip on the main track. */
function Poster() {
  const assetId = useEditor((s) => {
    const c = s.project ? mainMediaClips(s.project)[0] : undefined
    const a = c ? s.assets[c.assetId] : undefined
    return a && a.kind !== 'audio' && a.thumbnails === 'ready' ? a.id : undefined
  })
  const [failed, setFailed] = useState(false)
  return (
    <span className="relative block aspect-[9/16] w-14 shrink-0 overflow-hidden rounded-lg bg-surface-2">
      {assetId && !failed ? (
        <img
          src={api.posterUrl(assetId)}
          alt=""
          draggable={false}
          onError={() => setFailed(true)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <span className="absolute inset-0 grid place-items-center text-subtle">
          <Clapperboard size={20} strokeWidth={1.75} />
        </span>
      )}
    </span>
  )
}

/** Export settings → live progress (WebSocket-driven) → download / share. */
export function ExportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [chosen, setSettings] = useState<ExportSettings>(loadExportSettings)
  const [jobId, setJobId] = useState<string | null>(null)
  const [addingMusic, setAddingMusic] = useState(false)
  const [preparing, setPreparing] = useState(false)
  /** "New export": the settings, although there is a video. */
  const [anew, setAnew] = useState(false)
  // The video of the reel as it is, begun before the app was closed or on another device, is
  // shown like one started here.
  const { job: video, known } = useReelVideo()
  const listed = useJobs((l) => l.find((j) => j.id === jobId)).data
  const job = jobId
    ? (listed ?? (video?.id === jobId ? video : undefined))
    : anew
      ? undefined
      : video
  // It stays on screen when it finishes, whatever happens to the reel meanwhile.
  if (open && !jobId && known && job) setJobId(job.id)
  const start = useStartExport()
  const system = useSystem()
  const duration = useDuration()
  const projectFps = useFps()
  const projectName = useProjectName()
  const support = useMemo(() => codecSupport(system.data), [system.data])
  const cpuCan = support.cpu
  const encodable = support.any
  // A remembered codec this host can't encode (another host, a smaller FFmpeg build) → H.264.
  const settings = useMemo<ExportSettings>(
    () => encodableSettings(chosen, support),
    [chosen, support],
  )
  const fps = settings.fps ?? projectFps
  const gpu = system.data?.hwEncoders?.[settings.codec]
  const estimate = estimateExportBytes(settings, fps, duration)

  // Only an explicit Instagram choice should default to omitting timeline music.
  const hasMusic = useEditor(
    (s) =>
      s.project?.tracks.some(
        (t) =>
          !t.muted &&
          t.clips.some(
            (c) => c.type === 'audio' && c.role === 'music' && !c.audio.muted && c.audio.volume > 0,
          ),
      ) ?? false,
  )
  const unverified = useEditor((s) =>
    s.project?.tracks.some(
      (t) =>
        !t.muted &&
        t.clips.some(
          (c) =>
            c.type === 'audio' &&
            c.role === 'music' &&
            !c.audio.muted &&
            c.audio.volume > 0 &&
            !s.assets[c.assetId]?.music?.licence,
        ),
    ),
  )
  const soundPicked = useSoundPreview((s) => s.soundPicked)
  const [musicChoice, setMusicChoice] = useState<Music>()
  const music = musicChoice ?? (soundPicked ? 'none' : 'keep')

  const set = <K extends keyof ExportSettings>(k: K, v: ExportSettings[K]) =>
    setSettings((s) => ({ ...s, [k]: v }))
  const fpsOptions = QUICK_FPS.includes(projectFps)
    ? QUICK_FPS
    : [...QUICK_FPS, projectFps].toSorted((x, y) => x - y)

  // Remembered as you go, so the top bar's quality chip always shows the current choice.
  useEffect(() => saveExportSettings(settings), [settings])
  // While this dialog shows the job, the global "Export ready" toast stays quiet.
  const shownId = open ? job?.id : undefined
  const done = job?.status === 'done'
  useEffect(() => {
    if (!shownId) return
    if (done) setVideoSeen(shownId)
    return watchExport(shownId)
  }, [shownId, done])
  // Keep the screen on while the progress is being watched and moving.
  const watching = open && job?.status === 'running'
  const progress = job?.progress
  useEffect(() => {
    if (watching) keepAwake('export')
    else letSleep('export')
  }, [watching, progress])
  useEffect(() => () => letSleep('export'), [])

  const run = async () => {
    const projectId = editorStore.getState().project?.id
    if (!projectId) return
    setPreparing(true)
    try {
      // The host renders what it has stored: make sure it has every edit first.
      await flushProject()
      saveExportSettings(settings)
      const shown = await start.mutateAsync({ projectId, settings: { ...settings, music } })
      setJobId(shown.id)
    } catch (err) {
      const away = err instanceof ApiError && err.status === 0
      toast.error(
        'Could not start the export',
        away ? "Can't reach your computer" : err instanceof Error ? err.message : undefined,
      )
    } finally {
      setPreparing(false)
    }
  }

  const close = () => {
    onClose()
    // Opened again it shows the video of the reel as it is then, or the settings.
    setJobId(null)
    setAnew(false)
  }

  const showSettings = !job || job.status === 'cancelled'

  return (
    <AdaptiveModal
      open={open}
      onClose={close}
      title="Export"
      locked={preparing}
      footer={
        showSettings ? (
          <Button
            block
            size="lg"
            variant="primary"
            loading={preparing}
            disabled={duration === 0 || addingMusic}
            onClick={() => void run()}
            data-testid="export-start"
          >
            <span>
              Export{' '}
              <span className="font-medium tabular-nums">
                · {RESOLUTION_LABEL[settings.resolution]} · ~{formatBytes(estimate)}
              </span>
            </span>
          </Button>
        ) : job.status === 'done' || job.status === 'failed' ? (
          <div className="flex w-full gap-2">
            <Button
              className="flex-1"
              onClick={() => {
                setJobId(null)
                setAnew(true)
              }}
            >
              New export
            </Button>
            <Button className="flex-1" onClick={close} data-testid="export-back-to-edit">
              Back to edit
            </Button>
          </div>
        ) : undefined
      }
    >
      {showSettings ? (
        <div className="flex flex-col gap-5">
          <div className="flex items-center gap-3">
            <Poster />
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="truncate text-headline max-sm:hidden">{projectName || 'Your reel'}</p>
              {/* Phones have no room for the name in the top bar: it is edited here. */}
              <span className="-ml-2 sm:hidden">
                <ProjectName />
              </span>
              <p className="text-small text-muted tabular-nums">
                {formatDuration(duration)} · {RESOLUTION_LABEL[settings.resolution]} · {fps} fps · ~
                {formatBytes(estimate)}
              </p>
            </div>
          </div>

          <Field label="Resolution">
            <SegmentedControl<ExportSettings['resolution']>
              label="Resolution"
              value={settings.resolution}
              onChange={(v) => set('resolution', v)}
              options={[
                { value: '720p', label: '720p' },
                { value: '1080p', label: '1080p' },
                { value: '1440p', label: '2K' },
                { value: '2160p', label: '4K' },
              ]}
            />
          </Field>
          <Field label="Frame rate">
            <SegmentedControl<Fps>
              label="Frame rate"
              value={fps}
              onChange={(v) => set('fps', v === projectFps ? undefined : v)}
              options={fpsOptions.map((f) => ({ value: f, label: String(f) }))}
            />
          </Field>

          <div className="-my-1 flex flex-col gap-1">
            <Toggle
              label="Include music"
              checked={music === 'keep'}
              onChange={(on) => setMusicChoice(on ? 'keep' : 'none')}
            />
            <p className="text-small text-muted" data-testid="export-music-hint">
              {music === 'none'
                ? 'Voice and effects stay. Add the sound in Instagram when you post.'
                : 'The song in this reel goes with it.'}
            </p>
          </div>
          {music === 'keep' && unverified && (
            <div className="space-y-2 text-small" data-testid="music-rights">
              <p>
                This song has no licence information. Crediting it is not permission to post it.
              </p>
              <Button size="sm" variant="secondary" onClick={() => setMusicChoice('none')}>
                Add music in Instagram instead
              </Button>
            </div>
          )}
          {music === 'none' && (
            <TrendingSounds
              compact
              onPending={setAddingMusic}
              onAdded={() => setMusicChoice('keep')}
            />
          )}

          <MusicCredits omitMusic={music === 'none'} />

          <Advanced id="export">
            <Field label="Bitrate">
              <SegmentedControl<ExportSettings['quality']>
                label="Bitrate"
                size="sm"
                value={settings.quality}
                onChange={(v) => set('quality', v)}
                options={[
                  { value: 'draft', label: 'Draft' },
                  { value: 'standard', label: 'Good' },
                  { value: 'high', label: 'High' },
                  { value: 'max', label: 'Max' },
                ]}
              />
            </Field>
            <Field label="Codec">
              <SegmentedControl<ExportSettings['codec']>
                label="Codec"
                size="sm"
                value={settings.codec}
                onChange={(v) => set('codec', v)}
                options={[
                  { value: 'h264', label: 'H.264', disabled: !encodable('h264') },
                  { value: 'hevc', label: 'HEVC', disabled: !encodable('hevc') },
                  { value: 'av1', label: 'AV1', disabled: !encodable('av1') },
                ]}
              />
            </Field>
            <Field label="Encoder">
              <SegmentedControl<ExportSettings['encoder']>
                label="Encoder"
                size="sm"
                value={settings.encoder}
                onChange={(v) => set('encoder', v)}
                options={[
                  { value: 'auto', label: 'Auto' },
                  { value: 'gpu', label: 'GPU', disabled: system.isSuccess && !gpu },
                  { value: 'cpu', label: 'CPU', disabled: !cpuCan(settings.codec) },
                ]}
              />
              <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted">
                {gpu ? <Zap size={14} className="text-warning" /> : <Cpu size={14} />}
                {!encodable(settings.codec)
                  ? "This host's FFmpeg can't encode this codec"
                  : gpu
                    ? `GPU encoding available (${gpu})`
                    : 'This codec encodes on the CPU (slower)'}
              </p>
            </Field>
            <label className="flex min-h-11 items-center justify-between gap-3">
              <span>
                <span className="block">Normalize loudness</span>
                <span className="block text-xs text-muted">
                  {settings.loudnessTarget} LUFS, like Reels and TikTok
                </span>
              </span>
              <input
                type="checkbox"
                className="size-5 accent-[var(--rf-accent)]"
                checked={settings.normalizeLoudness}
                onChange={(e) => set('normalizeLoudness', e.target.checked)}
              />
            </label>
          </Advanced>
        </div>
      ) : job.status === 'done' ? (
        <ShareStep
          musicIncluded={music === 'keep' && hasMusic}
          job={job}
          projectName={projectName}
          onClose={close}
        />
      ) : job.status === 'failed' ? (
        <p
          className="flex gap-2 rounded-xl bg-danger/10 p-3 text-danger"
          data-testid="export-failed"
        >
          <CircleAlert size={18} className="mt-0.5 shrink-0" />
          {job.error ?? 'Export failed'}
        </p>
      ) : (
        <Progress job={job} />
      )}
    </AdaptiveModal>
  )
}

/** A big ring with the percentage, the time left and Cancel. */
function Progress({ job }: { job: Job }) {
  const cancel = useCancelJob()
  const queued = job.status === 'queued'
  const pct = Math.round(job.progress * 100)
  const eta = formatEta(job.eta)
  const late = job.message === 'Taking longer than usual'
  return (
    <div className="flex flex-col items-center gap-3 py-4 text-center">
      <span className="relative grid place-items-center">
        <ProgressRing
          value={queued ? undefined : job.progress}
          size={120}
          stroke={6}
          label="Export progress"
          className="text-accent"
        />
        {!queued && (
          <span className="absolute text-3xl font-semibold tabular-nums" aria-hidden>
            {pct}%
          </span>
        )}
      </span>
      <div className="flex flex-col gap-0.5">
        <p className="text-headline">{queued ? 'Waiting to start…' : 'Exporting…'}</p>
        <p className="min-h-5 text-small text-muted tabular-nums">
          {(late && eta ? `${job.message}. ${eta}` : eta) || job.message || ' '}
        </p>
      </div>
      <Button
        variant="ghost"
        icon={<X size={16} />}
        loading={cancel.isPending}
        onClick={() => cancel.mutate(job.id)}
      >
        Cancel
      </Button>
      <p className="text-small text-muted">You can leave. It will be in Exports.</p>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-overline text-muted">{label}</p>
      {children}
    </div>
  )
}
