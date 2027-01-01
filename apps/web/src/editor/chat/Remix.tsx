import {
  ArrowLeftRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GalleryVerticalEnd,
  Music,
  Shuffle,
  SlidersHorizontal,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { api } from '@/api/index.ts'
import { ReferencePicker } from '../panels/ai/autoedit/ReferencePicker.tsx'
import type { ReferenceTiming } from '../panels/ai/autoedit/reference.ts'
import { shapeVariant, trendSource, withReference } from '../panels/ai/autoedit/creative.ts'
import { usePacks } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { cn } from '@/lib/cn.ts'
import { templateLook } from '@/screens/home/templateLook.ts'
import { useEditor } from '@/state/selectors.ts'
import { AUTO_EDIT_LABEL, type AutoEditResult } from '../panels/ai/autoedit/flow.ts'
import {
  nextCombination,
  remixWithSong,
  remixAutoEdit,
  swapSong,
  type AutoEditSession,
} from '../panels/ai/autoedit/session.ts'
import { MusicPreviewButton } from '../panels/MusicPreviewButton.tsx'
import { useThumbsIndex } from '../timeline/media.ts'
import { PackText } from '../panels/PackText.tsx'
import { useAiTask } from '../panels/ai/tasks.ts'

type Choices = NonNullable<AutoEditResult['creativeChoices']>

export function RemixButton({
  session,
  compact = false,
}: {
  session: AutoEditSession
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const choices = session.result.creativeChoices
  if (!choices) return null
  return (
    <>
      <Button
        size="sm"
        variant="tonal"
        aria-haspopup="dialog"
        icon={
          <SlidersHorizontal
            size={15}
            aria-hidden
            className={cn(compact && 'min-[430px]:max-md:hidden')}
          />
        }
        aria-label="Remix"
        className="shrink-0 max-[429px]:min-w-11"
        data-testid={compact ? 'autoedit-remix' : 'autoedit-remix-panel'}
        onClick={() => setOpen(true)}
      >
        <span className={cn(compact && 'max-[429px]:hidden')}>Remix</span>
      </Button>
      {open && <RemixSheet session={session} choices={choices} onClose={() => setOpen(false)} />}
    </>
  )
}

/** A template's type and its timing: the bars follow its actual slot lengths. */
function TemplateSwatch({ preset }: { preset?: Choices['templates'][number]['preset'] }) {
  const packs = usePacks().data
  const look = preset && templateLook(preset, packs)
  return (
    <div
      aria-hidden
      className="grid h-14 w-11 shrink-0 place-items-center overflow-hidden bg-black"
    >
      {preset && look ? (
        <div className="flex h-full w-full flex-col justify-end gap-2 p-1.5 text-white">
          <PackText
            textStyle={look.style}
            scale={14 / (look.style?.fontSize || 70)}
            className="self-center text-base font-semibold tracking-tight drop-shadow"
          >
            Aa
          </PackText>
          <span className="flex h-2 gap-px overflow-hidden">
            {preset.slots.map((slot, i) => (
              <span key={i} className="rounded-[1px] bg-white/80" style={{ flex: slot.duration }} />
            ))}
          </span>
        </div>
      ) : (
        <GalleryVerticalEnd size={18} className="text-muted" />
      )}
    </div>
  )
}

/** One camera recording can supply the whole cut. Crop its existing timeline
 * sprite at the chosen moment, without starting another video decoder. */
function ShotPreview({
  assetId,
  start,
  end,
  label,
}: {
  assetId: string
  start: number
  end: number
  label: string
}) {
  const ready = useEditor(
    (s) => s.assets[assetId]?.kind === 'video' && s.assets[assetId]?.thumbnails === 'ready',
  )
  const index = useThumbsIndex(assetId, ready)
  const [failed, setFailed] = useState(false)
  if (!index || !index.count || !index.interval || failed)
    return (
      <img
        loading="lazy"
        className="size-full object-cover"
        src={api.posterUrl(assetId)}
        alt={label}
      />
    )
  const { tileWidth: w, tileHeight: h, columns, rows, interval, count } = index
  const middle = Math.round((start + (end - start) / 2) / interval)
  const tile = Math.min(count - 1, Math.max(0, middle))
  const x = (tile % columns) * w
  const y = Math.floor(tile / columns) * h
  return (
    <svg
      role="img"
      aria-label={label}
      className="size-full overflow-hidden"
      viewBox={`${x} ${y} ${w} ${h}`}
      preserveAspectRatio="xMidYMid slice"
    >
      <image
        href={api.thumbsUrl(assetId)}
        width={w * columns}
        height={h * rows}
        onError={() => setFailed(true)}
      />
    </svg>
  )
}

function RemixSheet({
  session,
  choices,
  onClose,
}: {
  session: AutoEditSession
  choices: Choices
  onClose: () => void
}) {
  const [reference, setReference] = useState<ReferenceTiming>()
  const [reading, setReading] = useState(false)
  const catalog = useMemo(() => withReference(choices, reference), [choices, reference])
  const { music, musicChoices } = session.result
  const templates = [
    { ref: 'none', name: 'No template' },
    ...catalog.templates.filter((t) => t.ref !== 'none'),
  ]
  const initial = choices.templateRef ?? 'none'
  const [templateRef, setTemplate] = useState(initial)
  const [ideaId, setIdea] = useState(choices.ideaId)
  const [songId, setSong] = useState(music?.id)
  const [auditioned, setAuditioned] = useState(session.triedSongs ?? [])
  const changed = templateRef !== initial || ideaId !== choices.ideaId
  const song = musicChoices?.find((t) => t.id === songId && t.id !== music?.id)
  const selectedMusic = song ?? music
  const prior = session.previousCombination
  const selected = templates.findIndex((t) => t.ref === templateRef)
  const move = (by: number) =>
    setTemplate(templates[(selected + by + templates.length) % templates.length]!.ref)
  const preset = catalog.templates.find((t) => t.ref === templateRef)?.preset
  const source = catalog.templates.find((t) => t.ref === templateRef)?.from ?? trendSource(preset)
  const idea = choices.ideas.find((i) => i.id === ideaId)
  const preview = useMemo(() => {
    const v = session.result.variants[session.active]
    if (!v) return []
    const plan = shapeVariant(v, { ...catalog, ideaId, templateRef }, session.result.assets).plan
    const shots = [...plan.moments]
    if (plan.creative?.wrapOpening && shots.length) shots.push(shots[0]!)
    return shots
  }, [session, catalog, ideaId, templateRef])
  const running = useAiTask('autoedit')?.status === 'running'
  const edited = useEditor((s) => s.history.undoLabel !== AUTO_EDIT_LABEL || !!s.transaction)
  const locked = running || edited
  const next = reference
    ? undefined
    : nextCombination({ ...session, triedSongs: auditioned }, ideaId, songId)
  const apply = () => {
    if (song && changed) remixWithSong(song, { ...catalog, templateRef, ideaId })
    else if (song) swapSong(song)
    else if (changed && !remixAutoEdit({ templateRef, ideaId, reference })) return
    onClose()
  }
  return (
    <AdaptiveModal
      open
      title="Remix"
      onClose={onClose}
      footer={
        <div className="w-full">
          {locked && (
            <p className="mb-2 text-small text-muted" role="status">
              {running
                ? 'Finishing your edit…'
                : 'You have changed this cut by hand. Undo that to remix it.'}
            </p>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              className="flex-1"
              data-testid="remix-apply"
              onClick={apply}
              disabled={locked || reading || (!changed && !song)}
            >
              Apply remix
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-5" data-testid="remix-sheet">
        {next && (
          <button
            type="button"
            disabled={locked || reading}
            onClick={() => {
              setTemplate(next.templateRef)
              setIdea(next.ideaId)
              setSong(next.track.id)
              setAuditioned((seen) => [next.track.id, ...seen.filter((id) => id !== next.track.id)])
            }}
            className="pressable flex min-h-12 items-center gap-3 rounded-lg bg-surface-2 px-3 py-2 text-left disabled:opacity-50"
          >
            <Shuffle size={18} className="shrink-0" aria-hidden />
            <span className="flex min-w-0 flex-col">
              <span className="text-small font-semibold">Try a new cut and song</span>
              <span className="truncate text-small text-muted">
                {choices.ideas.find((i) => i.id === next.ideaId)?.name} · {next.track.title}
              </span>
            </span>
          </button>
        )}
        {prior && (
          <button
            type="button"
            disabled={locked}
            data-testid="remix-previous"
            onClick={() => {
              if (remixAutoEdit(prior)) onClose()
            }}
            className="pressable flex min-h-12 items-center gap-3 rounded-lg bg-accent-soft px-3 py-2 text-left disabled:opacity-50"
          >
            <ArrowLeftRight size={18} className="shrink-0" aria-hidden />
            <span className="flex min-w-0 flex-col">
              <span className="text-small font-semibold">Previous combination</span>
              <span className="line-clamp-2 text-small text-muted [overflow-wrap:anywhere]">
                {templates.find((t) => t.ref === prior.templateRef)?.name} ·{' '}
                {choices.ideas.find((i) => i.id === prior.ideaId)?.name}
              </span>
            </span>
          </button>
        )}
        <section>
          <h3 className="mb-2 text-small font-semibold">Template</h3>
          <div className="flex items-center gap-2 border-y border-line py-2">
            <TemplateSwatch preset={preset} />
            <label className="relative flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-md focus-within:ring-2 focus-within:ring-accent">
              <span className="min-w-0 flex-1 text-small font-medium [overflow-wrap:anywhere]">
                {templates[selected]?.name}
              </span>
              <ChevronDown size={15} aria-hidden className="shrink-0 text-muted" />
              <select
                aria-label="Template"
                data-testid="remix-template"
                value={templateRef}
                onChange={(e) => setTemplate(e.target.value)}
                className="absolute inset-0 size-full cursor-pointer opacity-0"
              >
                {templates.map((t) => (
                  <option key={t.ref} value={t.ref}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            {templates.length > 1 && (
              <div className="flex shrink-0">
                <IconButton
                  label="Previous template"
                  icon={<ChevronLeft size={17} />}
                  onClick={() => move(-1)}
                />
                <IconButton
                  label="Next template"
                  icon={<ChevronRight size={17} />}
                  onClick={() => move(1)}
                />
              </div>
            )}
          </div>
          {catalog.context && templateRef === catalog.templates[0]?.ref && (
            <p className="mt-2 text-small text-muted" data-testid="remix-context">
              {catalog.shots ? 'Matched to scenes' : 'Matched to your footage'} ·{' '}
              {catalog.context.label}
            </p>
          )}
          {source && (
            <p className="mt-2 text-small leading-5 text-muted" data-testid="remix-source">
              <span className="font-medium text-fg">{source}</span> {preset?.description}
            </p>
          )}
        </section>
        <section>
          <ReferencePicker
            value={reference}
            onBusy={setReading}
            onChange={(t) => {
              setReference(t)
              setTemplate(withReference(choices, t).templateRef)
              setIdea(t ? 'story' : choices.ideaId)
            }}
          />
          <h3 className="mb-2 mt-4 text-small font-semibold">Edit idea</h3>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Edit idea">
            {choices.ideas.map((i) => (
              <button
                type="button"
                key={i.id}
                aria-pressed={i.id === ideaId}
                onClick={() => setIdea(i.id)}
                data-testid="remix-idea"
                className={cn(
                  'pressable inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-lg px-3.5 text-small font-medium [overflow-wrap:anywhere]',
                  i.id === ideaId ? 'bg-accent text-accent-fg' : 'bg-surface-2 hover:bg-surface-3',
                )}
              >
                {i.name}
              </button>
            ))}
          </div>
          <div
            className="mt-3 flex gap-0.5 overflow-x-auto bg-surface-2"
            data-testid="remix-order"
            aria-label="Planned shot order"
            role="list"
          >
            {preview.map(({ assetId, start, end }, index) => (
              <div
                key={assetId + '-' + index}
                role="listitem"
                className="relative h-16 min-w-9 flex-1 overflow-hidden"
              >
                <ShotPreview
                  assetId={assetId}
                  start={start}
                  end={end}
                  label={session.result.assets[assetId]?.name ?? 'Shot ' + (index + 1)}
                />
                <span className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/70 to-transparent pt-2 pb-0.5 pl-1.5 text-label font-semibold text-white tabular-nums">
                  {index + 1}
                </span>
              </div>
            ))}
          </div>
          {idea && (
            <p aria-live="polite" className="mt-2 text-small text-muted">
              {idea.description}
            </p>
          )}
        </section>
        {music && (
          <section>
            <h3 className="mb-2 text-small font-semibold">Music</h3>
            <div className="flex min-h-11 items-center gap-2">
              {music.imported && selectedMusic?.id ? (
                <MusicPreviewButton track={{ id: selectedMusic.id, title: selectedMusic.title }} />
              ) : (
                <Music size={16} aria-hidden className="shrink-0 text-muted" />
              )}
              {music.imported && musicChoices && musicChoices.length > 1 ? (
                <select
                  aria-label="Swap song"
                  data-testid="remix-song"
                  value={songId ?? ''}
                  onChange={(e) => setSong(e.target.value)}
                  className="h-11 min-w-0 flex-1 truncate rounded-lg bg-surface-2 px-3 text-small"
                >
                  {musicChoices.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                      {t.artist ? ' · ' + t.artist : ''}
                      {t.bpm ? ` · ${Math.round(t.bpm)} BPM` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-small [overflow-wrap:anywhere]">{music.title}</span>
              )}
            </div>
            {(music.addWhenPosting || selectedMusic?.trendMatch || selectedMusic?.exactMatch) && (
              <p className="mt-1 text-small text-muted">
                {music.addWhenPosting
                  ? 'Add this song when posting to Instagram.'
                  : selectedMusic?.exactMatch
                    ? 'Title and artist match the requested song.'
                    : `Similar in style to ${selectedMusic?.trendMatch?.title}.`}
              </p>
            )}
          </section>
        )}
      </div>
    </AdaptiveModal>
  )
}
