import type { Asset } from '@reelforge/core'
import { ChevronLeft, ChevronRight, Flame, ImagePlus, Music } from 'lucide-react'
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  type Ref,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useNavigate } from 'react-router'
import { api } from '@/api/index.ts'
import { useAssets, useCreateProject, usePacks, useTrends } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { ProgressRing } from '@/components/ProgressRing.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'
import { toast } from '@/components/Toast.tsx'
import { PackText } from '@/editor/panels/PackText.tsx'
import { cn } from '@/lib/cn.ts'
import { formatDuration } from '@/lib/format.ts'
import { listTemplates, type TemplateEntry } from '@/lib/packs.ts'
import { enqueueUploads, useUploads } from '@/state/uploads.ts'
import { SectionTitle } from '../AppFrame.tsx'
import type { AutoEditPrefill } from './AutoEditSheet.tsx'
import { templateLook } from './templateLook.ts'

/** Canvas px → card px for hook text (cards are ~150 px wide; the canvas is 1080). */
const CARD_SCALE = 0.17
const FALLBACK_HOOK = {
  color: '#fff',
  fontWeight: 800,
  fontSize: 14,
  lineHeight: 1.1,
  textAlign: 'center',
  textShadow: '0 1px 6px rgb(0 0 0 / 0.5)',
} as const

/** 9:16 preview of a template's own look: its hook in its style over its colours. */
export function TemplatePoster({
  entry,
  scale = CARD_SCALE,
  className,
  children,
}: {
  entry: TemplateEntry
  scale?: number
  className?: string
  children?: ReactNode
}) {
  const packs = usePacks()
  const { template } = entry
  const look = useMemo(
    () => templateLook(template, packs.data, entry.trend),
    [template, packs.data, entry.trend],
  )
  return (
    <div
      className={cn('relative aspect-[9/16] overflow-hidden rounded-xl', className)}
      style={{ backgroundImage: look.background }}
    >
      <div className="absolute inset-x-2 top-[40%] flex -translate-y-1/2 justify-center">
        <PackText
          textStyle={look.style}
          scale={scale}
          fallback={FALLBACK_HOOK}
          ariaHidden
          className="line-clamp-4 max-w-full"
        >
          {look.hook}
        </PackText>
      </div>
      {children}
    </div>
  )
}

/** A template tile: poster, "New today"/"Hot" pill, clip count and length as scrim chips. */
export function TemplateCard({ entry, onClick }: { entry: TemplateEntry; onClick: () => void }) {
  const { template } = entry
  return (
    <button
      type="button"
      onClick={onClick}
      className="pressable group block w-full rounded-xl text-left"
      aria-label={`Use template ${template.name}`}
    >
      <TemplatePoster entry={entry} className="shadow-card">
        {entry.fresh ? (
          <span className="scrim absolute top-1.5 left-1.5 rounded-md px-1.5 py-0.5 text-label font-medium">
            New today
          </span>
        ) : (
          template.trendScore >= 80 && (
            <span className="scrim absolute top-1.5 left-1.5 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-label font-medium">
              <Flame size={11} aria-hidden /> Hot
            </span>
          )
        )}
        <span className="scrim absolute right-1.5 bottom-1.5 rounded-md px-1.5 py-0.5 text-label font-medium tabular-nums">
          {template.slots.length} clips · {formatDuration(entry.duration)}
        </span>
      </TemplatePoster>
      <p className="mt-2 line-clamp-2 text-small font-medium">{template.name}</p>
      {entry.trend && <p className="truncate text-xs text-muted">from “{entry.trend}”</p>}
    </button>
  )
}

/** Horizontal rail of template cards (snap scrolling, bleeds to the screen edge). */
export function TemplateRail({
  entries,
  onPick,
  testId,
  railRef,
}: {
  railRef?: Ref<HTMLUListElement>
  entries: readonly TemplateEntry[]
  onPick: (entry: TemplateEntry) => void
  testId?: string
}) {
  return (
    <ul
      ref={railRef}
      className="no-scrollbar -mx-5 flex snap-x snap-mandatory scroll-px-5 gap-3 overflow-x-auto px-5 pt-1 pb-2 md:-mx-8 md:scroll-px-8 md:px-8"
      data-testid={testId}
    >
      {entries.map((t) => (
        <li key={t.ref} className="w-32 shrink-0 snap-start sm:w-36">
          <TemplateCard entry={t} onClick={() => onPick(t)} />
        </li>
      ))}
    </ul>
  )
}

/** Trend-sorted template rail for Home. Hidden when no pack has templates. */
export function TemplateCarousel() {
  const packs = usePacks()
  const trends = useTrends()
  const templates = useMemo(() => listTemplates(packs.data, trends.data), [packs.data, trends.data])
  const [chosen, setChosen] = useState<TemplateEntry | null>(null)

  const rail = useRef<HTMLUListElement>(null)
  const [edges, setEdges] = useState({ start: true, end: false })
  useEffect(() => {
    const el = rail.current
    if (!el || packs.isPending || !templates.length) return undefined
    const update = () => {
      const start = el.scrollLeft <= 1
      const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
      setEdges((old) => (old.start === start && old.end === end ? old : { start, end }))
    }
    const resize = new ResizeObserver(update)
    resize.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      resize.disconnect()
      el.removeEventListener('scroll', update)
    }
  }, [templates.length, packs.isPending])
  const step = (direction: number) => {
    const el = rail.current
    if (el) el.scrollBy({ left: direction * el.clientWidth * 0.82 })
  }

  if (packs.isPending) {
    return (
      <>
        <SectionTitle>Trending templates</SectionTitle>
        <div className="flex gap-3 overflow-hidden">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="aspect-[9/16] w-32 shrink-0 rounded-xl" />
          ))}
        </div>
      </>
    )
  }
  if (templates.length === 0) return null

  return (
    <>
      <SectionTitle
        action={
          <div className="-mr-2 flex">
            <button
              className="pressable grid size-11 place-items-center rounded-md hover:bg-surface-2 disabled:opacity-30"
              aria-label="Previous templates"
              type="button"
              disabled={edges.start}
              onClick={() => step(-1)}
            >
              <ChevronLeft size={19} />
            </button>
            <button
              className="pressable grid size-11 place-items-center rounded-md hover:bg-surface-2 disabled:opacity-30"
              aria-label="Next templates"
              type="button"
              disabled={edges.end}
              onClick={() => step(1)}
            >
              <ChevronRight size={19} />
            </button>
          </div>
        }
      >
        Trending templates
      </SectionTitle>
      <TemplateRail
        railRef={rail}
        entries={templates}
        onPick={setChosen}
        testId="template-carousel"
      />
      {chosen && <TemplateSheet entry={chosen} onClose={() => setChosen(null)} />}
    </>
  )
}

const AutoEditSheet = lazy(async () => ({
  default: (await import('./AutoEditSheet.tsx')).AutoEditSheet,
}))

const isVisual = (a: Asset) => a.kind === 'video' || a.kind === 'image'

/**
 * Pick once for either Auto edit or manual placement. The selected assets stay here
 * while the creator reviews AI options, so backing out keeps their selection.
 */
export function TemplateSheet({ entry, onClose }: { entry: TemplateEntry; onClose: () => void }) {
  const { template } = entry
  const slots = template.slots.length
  const assets = useAssets((l) => l.filter(isVisual))
  const create = useCreateProject()
  const navigate = useNavigate()
  const [automatic, setAutomatic] = useState<AutoEditPrefill>()
  const [picked, setPicked] = useState<readonly string[]>([])
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set())
  const [uploadIds, setUploadIds] = useState<readonly string[]>([])
  const uploads = useUploads((s) => s.tasks).filter((t) => uploadIds.includes(t.id))

  // Fresh uploads join the end of the selection as they complete (unless deselected).
  const uploadedAssetIds = uploads.flatMap((t) =>
    t.status === 'done' && t.asset ? [t.asset.id] : [],
  )
  const selection = [
    ...picked,
    ...uploadedAssetIds.filter((id) => !picked.includes(id) && !excluded.has(id)),
  ]
  const uploading = uploads.filter((t) => t.status === 'queued' || t.status === 'uploading')

  const toggle = (id: string) => {
    if (selection.includes(id)) {
      setPicked(selection.filter((x) => x !== id))
      setExcluded((s) => new Set(s).add(id))
    } else {
      setPicked([...selection, id])
    }
  }

  const editWithAI = () => {
    const ready = new Map((assets.data ?? []).map((a) => [a.id, a]))
    for (const task of uploads)
      if (task.status === 'done' && task.asset) ready.set(task.asset.id, task.asset)
    const clips = selection.flatMap((id) => ready.get(id) ?? [])
    if (clips.length !== selection.length) {
      toast.error('A selected clip is unavailable', 'Please choose your clips again.')
      return
    }
    const trendHook = template.slots.find((s) => s.text?.text.trim())?.text?.text
    setAutomatic({
      templateRef: entry.ref,
      topic: entry.trend,
      clips,
      trendHook,
      seconds: Math.round(entry.duration / 100_000) / 10,
    })
  }
  if (automatic)
    return (
      <Suspense
        fallback={
          <AdaptiveModal open title="Auto edit" onClose={() => setAutomatic(undefined)}>
            <p role="status">Opening Auto edit…</p>
          </AdaptiveModal>
        }
      >
        <AutoEditSheet open prefill={automatic} onClose={() => setAutomatic(undefined)} />
      </Suspense>
    )

  const submit = () =>
    create.mutate(
      { name: template.name, templateRef: entry.ref, assetIds: selection },
      {
        onSuccess: (p) => void navigate(`/p/${p.id}`),
        onError: (e) => toast.error('Could not apply the template', e.message),
      },
    )

  return (
    <AdaptiveModal
      open
      onClose={onClose}
      title={template.name}
      locked={create.isPending}
      footer={
        <div className="flex w-full flex-wrap gap-2">
          <Button
            variant="secondary"
            loading={create.isPending}
            className="flex-1 whitespace-nowrap px-2!"
            disabled={!selection.length || uploading.length > 0}
            onClick={submit}
            data-testid="template-manual"
          >
            Use template
          </Button>
          <Button
            variant="primary"
            className="flex-1 whitespace-nowrap px-2!"
            disabled={create.isPending || uploading.length > 0}
            onClick={editWithAI}
            data-testid="template-autoedit"
          >
            {uploading.length
              ? 'Uploading…'
              : `Auto edit${selection.length ? ' · ' + selection.length : ''}`}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <TemplatePoster entry={entry} scale={0.09} className="w-20 shrink-0" />
          <div className="flex min-w-0 flex-col gap-2">
            {template.description && (
              <p className="line-clamp-2 text-small text-muted">{template.description}</p>
            )}
            <div className="flex flex-wrap gap-1.5 text-xs font-medium text-muted">
              <span className="rounded-md bg-surface-2 px-2 py-1 tabular-nums">
                {slots} clips · {formatDuration(entry.duration)}
              </span>
              {template.musicHint && (
                <span className="flex min-w-0 items-center gap-1 rounded-md bg-surface-2 px-2 py-1">
                  <Music size={12} aria-hidden />
                  <span className="truncate">
                    {template.musicHint.title}
                    {template.musicHint.bpm ? ` · ${template.musicHint.bpm} BPM` : ''}
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>
        <p className="text-small font-medium">
          Pick your photos and videos, in order{' '}
          <span className="font-normal text-muted">· all of them are used</span>
        </p>
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          <li>
            <FileButton
              testId="template-clips"
              accept="video/*,image/*"
              onFiles={(files) => setUploadIds((ids) => [...ids, ...enqueueUploads(files)])}
              className="aspect-[9/16] w-full flex-col gap-1 rounded-xl border border-dashed border-line-strong text-small text-muted"
            >
              <ImagePlus size={24} />
              From device
            </FileButton>
          </li>
          {uploading.map((t) => (
            <li
              key={t.id}
              className="grid aspect-[9/16] place-items-center rounded-xl bg-surface-2"
            >
              <ProgressRing
                value={t.size ? t.loaded / t.size : undefined}
                label={`Uploading ${t.name}`}
                showLabel
              />
            </li>
          ))}
          {(assets.data ?? []).map((a) => {
            const n = selection.indexOf(a.id)
            return (
              <li key={a.id}>
                <button
                  type="button"
                  aria-pressed={n !== -1}
                  aria-label={`${n !== -1 ? 'Deselect' : 'Select'} ${a.name}`}
                  onClick={() => toggle(a.id)}
                  className={cn(
                    'relative block aspect-[9/16] w-full overflow-hidden rounded-xl bg-surface-2',
                    n !== -1 && 'ring-3 ring-accent',
                  )}
                >
                  <img
                    src={api.posterUrl(a.id)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="absolute inset-0 size-full object-cover"
                  />
                  {n !== -1 && (
                    <span className="absolute top-1.5 right-1.5 grid size-6 place-items-center rounded-full bg-accent text-xs font-semibold text-accent-fg">
                      {n + 1}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </AdaptiveModal>
  )
}
