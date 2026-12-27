import { isMade, type Asset, withoutDoubles } from '@reelforge/core'
import { ChevronLeft, ChevronRight, ImagePlus, Music } from 'lucide-react'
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
import { useAssets, useCreateProject, usePacks, useProjects, useTrends } from '@/api/queries.ts'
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

/** Most pictures the posters go through (each is fetched once, and Home shows them anyway). */
const POSTER_PICTURES = 6

/** One of the person's own pictures for a template, always the same one. */
const usePosterPicture = (ref: string): string | undefined => {
  const ids = useProjects().data?.flatMap((p) => p.thumbAssetId ?? []) ?? []
  const own = [...new Set(ids)].slice(0, POSTER_PICTURES)
  if (!own.length) return undefined
  let h = 0
  for (let i = 0; i < ref.length; i++) h = (h * 31 + ref.charCodeAt(i)) >>> 0
  return api.posterUrl(own[h % own.length]!)
}

/** 9:16 preview of a template: its opening words in its own style, over one of your pictures. */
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
  const picture = usePosterPicture(entry.ref)
  const look = useMemo(() => templateLook(template, packs.data), [template, packs.data])
  return (
    <div
      data-theme="dark"
      className={cn('relative aspect-[9/16] overflow-hidden bg-surface-2 text-fg', className)}
    >
      {picture && (
        <img
          src={picture}
          alt=""
          loading="lazy"
          decoding="async"
          onError={(e) => {
            e.currentTarget.hidden = true
          }}
          className="absolute inset-0 size-full object-cover brightness-[0.72]"
        />
      )}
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

/** A template tile: poster, clip count and length, then its name and whether it is new. */
export function TemplateCard({ entry, onClick }: { entry: TemplateEntry; onClick: () => void }) {
  const { template } = entry
  return (
    <button
      type="button"
      onClick={onClick}
      className="pressable block w-full text-left"
      aria-label={`Use template ${template.name}`}
    >
      <TemplatePoster entry={entry}>
        <span className="absolute inset-x-2.5 bottom-2 text-label font-medium text-white tabular-nums">
          {template.slots.length} clips · {formatDuration(entry.duration)}
        </span>
      </TemplatePoster>
      <p className="mt-2 line-clamp-2 text-small font-medium">{template.name}</p>
      {(entry.fresh || entry.trend) && (
        <p className="truncate text-label text-muted">
          {[entry.fresh && 'New today', entry.trend && `from “${entry.trend}”`]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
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
      className="no-scrollbar -mx-5 flex snap-x snap-mandatory scroll-px-5 gap-2 overflow-x-auto px-5 pt-1 pb-2 md:-mx-8 md:scroll-px-8 md:px-8"
      data-testid={testId}
    >
      {entries.map((t) => (
        <li key={t.ref} className="w-36 shrink-0 snap-start sm:w-40">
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
        <div className="flex gap-2 overflow-hidden">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="aspect-[9/16] w-36 shrink-0 rounded-none" />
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

const isVisual = (a: Asset) => (a.kind === 'video' || a.kind === 'image') && !isMade(a)

/**
 * Pick once for either Auto edit or manual placement. The selected assets stay here
 * while the creator reviews AI options, so backing out keeps their selection.
 */
export function TemplateSheet({ entry, onClose }: { entry: TemplateEntry; onClose: () => void }) {
  const { template } = entry
  const slots = template.slots.length
  const assets = useAssets((l) => withoutDoubles(l.filter(isVisual)))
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
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-small text-muted">
              <span className="tabular-nums">
                {slots} clips · {formatDuration(entry.duration)}
              </span>
              {template.musicHint && (
                <span className="flex min-w-0 items-center gap-1">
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
          Pick photos and videos in order{' '}
          <span className="font-normal text-muted">· all are used</span>
        </p>
        <ul className="grid grid-cols-3 gap-0.5 sm:grid-cols-4">
          <li>
            <FileButton
              testId="template-clips"
              accept="video/*,image/*"
              onFiles={(files) => setUploadIds((ids) => [...ids, ...enqueueUploads(files)])}
              className="aspect-[9/16] w-full flex-col gap-1 rounded-none bg-surface-2 text-small text-muted"
            >
              <ImagePlus size={24} />
              From device
            </FileButton>
          </li>
          {uploading.map((t) => (
            <li key={t.id} className="grid aspect-[9/16] place-items-center bg-surface-2">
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
                    'relative block aspect-[9/16] w-full overflow-hidden bg-surface-2',
                    n !== -1 && 'outline-3 -outline-offset-3 outline-fg',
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
