/**
 * Views for the pro AI tools inside the AI panel: Auto zoom, Translate captions (with the
 * stored languages to switch between) and Shorts from a long video.
 */
import { LANGUAGES, removeAutoZoom, removeCaptionTrack, showCaptionTrack } from '@reelforge/core'
import { ExternalLink, Languages, ScanSearch, Trash2, ZoomIn } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { deviceId } from '@/api/index.ts'
import { Button } from '@/components/Button.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { toast } from '@/components/Toast.tsx'
import { useEditor } from '@/state/selectors.ts'
import { usePacksData } from '../hooks.ts'
import { edit } from '../model/commands.ts'
import { Chips, Hint } from '../ui.tsx'
import { NeedsModel, useLlmInstalled } from './AiAssistant.tsx'
import {
  longestVideo,
  openShortAsProject,
  startAutoZoom,
  startShorts,
  startTranslate,
  useShortsResult,
  ZOOM_LEVELS,
  type ZoomLevel,
} from './protools.ts'
import { useAiTask } from './tasks.ts'

const fmt = (us: number) => `${Math.round(us / 1_000_000)} s`

export function ZoomTool() {
  const llm = useLlmInstalled()
  const packs = usePacksData()
  const [level, setLevel] = useState<ZoomLevel>('medium')
  const running = useAiTask('zoom')?.status === 'running'
  const zoomed = useEditor((s) =>
    (s.project?.tracks ?? []).some((t) =>
      t.clips.some((c) => (c.type === 'video' || c.type === 'image') && !!c.autoZoom),
    ),
  )
  const hasCaptions = useEditor((s) => (s.project?.captions?.words.length ?? 0) > 0)
  return (
    <>
      <SegmentedControl
        label="Zoom strength"
        options={ZOOM_LEVELS}
        value={level}
        onChange={setLevel}
      />
      <p className="text-xs text-muted">
        {hasCaptions
          ? 'Punch-ins land on the highlighted key words of your captions.'
          : 'The speech is transcribed first; without speech, zooms follow the music bars.'}
      </p>
      <Button
        variant="primary"
        size="lg"
        block
        icon={<ZoomIn size={18} />}
        loading={running}
        onClick={() =>
          startAutoZoom({
            intensity: ZOOM_LEVELS.find((z) => z.value === level)!.intensity,
            llm: llm === true,
            ...(packs ? { packs } : {}),
          })
        }
        data-testid="zoom-apply"
      >
        {zoomed ? 'Redo zooms' : 'Add zooms'}
      </Button>
      {zoomed && (
        <Button
          variant="ghost"
          icon={<Trash2 size={16} />}
          onClick={() => edit('Remove zooms', (d) => void removeAutoZoom(d))}
          data-testid="zoom-remove"
        >
          Remove zooms
        </Button>
      )}
    </>
  )
}

const LANGUAGE_OPTIONS = Object.entries(LANGUAGES).map(([value, label]) => ({ value, label }))

export function TranslateTool() {
  const llm = useLlmInstalled()
  const shown = useEditor((s) => s.project?.captions?.language ?? 'auto')
  const hasCaptions = useEditor((s) => (s.project?.captions?.words.length ?? 0) > 0)
  const stored = useEditor((s) => s.project?.captionTracks)
  const running = useAiTask('translate')?.status === 'running'
  const [to, setTo] = useState<string>(shown === 'es' ? 'en' : 'es')
  return (
    <>
      {llm === false && <NeedsModel />}
      {!hasCaptions && <Hint>Generate captions first.</Hint>}
      <Chips label="Translate to" options={LANGUAGE_OPTIONS} value={to} onChange={setTo} />
      <Button
        variant="primary"
        size="lg"
        block
        icon={<Languages size={18} />}
        loading={running}
        disabled={llm !== true || !hasCaptions || to === shown}
        onClick={() => startTranslate(to)}
        data-testid="translate-apply"
      >
        {`Translate to ${LANGUAGES[to]}`}
      </Button>
      {stored && stored.length > 0 && (
        <div className="flex flex-col gap-1.5" data-testid="caption-languages">
          <span className="text-sm font-semibold text-muted">
            {`Showing ${LANGUAGES[shown] ?? 'original'} · other languages`}
          </span>
          {stored.map((t) => (
            <div
              key={t.id}
              className="flex items-center gap-2 rounded-xl bg-surface-2 py-1 pr-1 pl-3"
            >
              <span className="min-w-0 flex-1 text-sm text-fg">
                {LANGUAGES[t.language] ?? (t.language === 'auto' ? 'Original' : t.language)}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => edit('Switch caption language', (d) => showCaptionTrack(d, t.id))}
              >
                Show
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label="Delete this language"
                icon={<Trash2 size={16} />}
                onClick={() => edit('Delete caption language', (d) => removeCaptionTrack(d, t.id))}
              />
            </div>
          ))}
        </div>
      )}
    </>
  )
}

const SHORT_LENGTHS = [
  { value: '15', label: '15 s' },
  { value: '30', label: '30 s' },
  { value: '60', label: '60 s' },
] as const

export function ShortsTool() {
  const projectId = useEditor((s) => s.project?.id)
  const asset = useEditor((s) => (s.project ? longestVideo(s.project, s.assets) : undefined))
  const result = useShortsResult(projectId)
  const running = useAiTask('shorts')?.status === 'running'
  const packs = usePacksData()
  const navigate = useNavigate()
  const projectName = useEditor((s) => s.project?.name ?? 'Reel')
  const [length, setLength] = useState<(typeof SHORT_LENGTHS)[number]['value']>('30')
  const [opening, setOpening] = useState<number | null>(null)
  const sourceAsset = useEditor((s) => (result ? s.assets[result.assetId] : undefined))
  if (!asset) return <Hint>Add a long video (a talk, podcast or vlog) to the timeline first.</Hint>
  return (
    <>
      <SegmentedControl
        label="Short length"
        options={SHORT_LENGTHS}
        value={length}
        onChange={setLength}
      />
      <Button
        variant="primary"
        size="lg"
        block
        icon={<ScanSearch size={18} />}
        loading={running}
        onClick={() => startShorts({ targetSeconds: Number(length), count: 4 })}
        data-testid="shorts-find"
      >
        Find shorts
      </Button>
      {result && sourceAsset && (
        <ol className="flex flex-col gap-2" data-testid="shorts-list">
          {result.shorts.map((s, i) => (
            <li
              key={`${s.start}-${s.end}`}
              className="flex items-center gap-3 rounded-xl bg-surface-2 p-3"
              data-testid="short-card"
            >
              <span
                className="grid size-11 shrink-0 place-items-center rounded-lg bg-surface-3 text-base font-semibold text-fg tabular-nums"
                aria-label={`Score ${s.score} out of 100`}
              >
                {s.score}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-semibold text-fg">{s.title}</span>
                <span className="truncate text-xs text-muted">
                  {`${fmt(s.start)}–${fmt(s.end)} · ${s.reason}`}
                </span>
              </span>
              <Button
                size="sm"
                icon={<ExternalLink size={16} />}
                loading={opening === i}
                onClick={() => {
                  setOpening(i)
                  openShortAsProject(sourceAsset, s, {
                    name: `${projectName} · ${s.title}`,
                    deviceId: deviceId(),
                    ...(packs ? { packs } : {}),
                  })
                    .then((id) => {
                      toast.success('Short created')
                      void navigate(`/p/${id}`)
                    })
                    .catch((err: unknown) =>
                      toast.error(
                        'Could not create the short',
                        err instanceof Error ? err.message : undefined,
                      ),
                    )
                    .finally(() => setOpening(null))
                }}
                data-testid="short-open"
              >
                Open
              </Button>
            </li>
          ))}
        </ol>
      )}
    </>
  )
}
