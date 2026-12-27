import { isMade, withoutDoubles, type Asset } from '@reelforge/core'
import {
  CircleAlert,
  CircleCheck,
  Image as ImageIcon,
  Music,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react'
import { useMemo, useState, type DragEvent } from 'react'
import { api } from '@/api/index.ts'
import { useAssets } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { ProgressRing } from '@/components/ProgressRing.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatDuration } from '@/lib/format.ts'
import { haptic } from '@/lib/haptics.ts'
import { useMore } from '@/lib/useMore.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useEditorShallow, useProjectId } from '@/state/selectors.ts'
import {
  cancelUpload,
  dismissUpload,
  enqueueUploads,
  retryUpload,
  useUploads,
  type UploadTask,
} from '@/state/uploads.ts'
import { settleLostClips } from '@/state/imports.ts'
import { addAssetToTimeline, addAssetsToTimeline, isAssetPlaceable } from '../actions.ts'

/** MIME type carried by library drags; the timeline reads the asset id from it on drop. */
export const ASSET_DRAG_MIME = 'application/x-reelforge-asset'

type Filter = 'all' | 'video' | 'image' | 'audio'

const sortNewest = (list: Asset[]): Asset[] =>
  list.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))

/**
 * The project's media bin: every asset on the host, upload button, live upload/proxy
 * status. Tap (or drag on desktop) to put an asset on the timeline.
 */
export function MediaLibrary({
  onAdded,
  intoReel = false,
  className,
}: {
  onAdded?: () => void
  /** New files go straight into the reel (AI mode), in the order they were picked. */
  intoReel?: boolean
  className?: string
}) {
  const projectId = useProjectId()
  const assets = useAssets(sortNewest)
  const [filter, setFilter] = useState<Filter>('all')
  const active = useUploads((s) => s.tasks).filter((t) => t.status !== 'done')
  // Assets already used in this project get a check mark.
  const used = useEditorShallow((s) =>
    (s.project?.tracks ?? []).flatMap((t) =>
      t.clips.flatMap((c) => ('assetId' in c && c.assetId ? [c.assetId] : [])),
    ),
  )
  const usedSet = useMemo(() => {
    const ids = new Set(used)
    // One photo that is there twice is one photo, whichever of the two is in the reel.
    const pictures = new Set(assets.data?.flatMap((a) => (ids.has(a.id) && a.picture) || []))
    for (const a of assets.data ?? []) if (a.picture && pictures.has(a.picture)) ids.add(a.id)
    return ids
  }, [used, assets.data])
  const shown = withoutDoubles(
    (assets.data ?? []).filter((a) => !isMade(a) && (filter === 'all' || a.kind === filter)),
  )

  const { limit, ref: more, showMore, reset } = useMore(shown.length)

  /** Ids picked to be added together, in the order they were tapped; null: a tap adds. */
  const [picked, setPicked] = useState<string[] | null>(null)
  const add = (list: Asset[]) => {
    const r =
      list.length === 1
        ? addAssetToTimeline(editorStore, list[0]!)
        : addAssetsToTimeline(editorStore, list)
    if (r.ok) {
      haptic(8)
      setPicked(null)
      onAdded?.()
    } else toast(r.reason)
  }
  const tap = (asset: Asset) => {
    if (!picked) add([asset])
    else if (picked.includes(asset.id)) setPicked(picked.filter((id) => id !== asset.id))
    else if (isAssetPlaceable(asset)) setPicked([...picked, asset.id])
    else toast(`${asset.name} is still being processed`)
  }
  const pickedAssets = (picked ?? []).flatMap((id) => assets.data?.find((a) => a.id === id) ?? [])

  return (
    <section aria-label="Media" className={cn('flex min-h-0 flex-col', className)}>
      <div className="flex items-center gap-2 px-3 pt-3">
        <SegmentedControl<Filter>
          className="min-w-0 flex-1"
          size="sm"
          label="Media type"
          value={filter}
          onChange={(f) => {
            setFilter(f)
            reset()
          }}
          options={[
            { value: 'all', label: 'All' },
            { value: 'video', label: 'Video' },
            { value: 'image', label: 'Photo' },
            { value: 'audio', label: 'Audio' },
          ]}
        />
        {(picked || shown.length > 1) && (
          <Button
            size="sm"
            variant="ghost"
            className="max-md:min-h-11"
            data-testid="library-select"
            onClick={() => setPicked(picked ? null : [])}
          >
            {picked ? 'Cancel' : 'Select'}
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {active.length > 0 && (
          <ul className="mb-3 flex flex-col gap-1.5" aria-label="Uploads">
            {active.map((t) => (
              <UploadRow key={t.id} task={t} />
            ))}
          </ul>
        )}
        {assets.isPending ? (
          <div className="grid grid-cols-3 gap-2">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="aspect-square" />
            ))}
          </div>
        ) : (
          <>
            <ul className="grid grid-cols-3 gap-2" data-testid="media-grid">
              <li>
                <FileButton
                  label="Upload media"
                  testId="library-upload"
                  onFiles={(files) => {
                    enqueueUploads(files, projectId ? { projectId, addToTimeline: intoReel } : {})
                    if (!intoReel) return
                    if (projectId) settleLostClips(projectId)
                    onAdded?.()
                  }}
                  className="aspect-square w-full flex-col gap-1.5 rounded-md border border-dashed border-line-strong focus-within:border-accent focus-within:bg-surface-2 text-small font-medium text-fg transition-colors duration-100 hover:bg-surface-2"
                >
                  <Plus size={24} strokeWidth={1.75} className="text-muted" aria-hidden />
                  Add clips
                </FileButton>
              </li>
              {shown.slice(0, limit).map((a) => (
                <AssetTile
                  key={a.id}
                  asset={a}
                  used={usedSet.has(a.id)}
                  picked={picked ? picked.indexOf(a.id) + 1 : undefined}
                  onAdd={tap}
                />
              ))}
            </ul>
            {shown.length > limit && (
              <div ref={more} className="pt-2">
                <Button block variant="secondary" onClick={showMore}>
                  Show more · {shown.length - limit} remaining
                </Button>
              </div>
            )}
            {shown.length === 0 && active.length === 0 && (
              <p className="mt-4 text-center text-small text-muted">
                {filter === 'all'
                  ? 'Your videos, photos and music show up here.'
                  : 'Nothing of this type yet.'}
              </p>
            )}
          </>
        )}
      </div>
      {/* Outside the list: in a phone's sheet the sheet scrolls, and this stays in view. */}
      {pickedAssets.length > 0 && (
        <div className="sticky bottom-0 bg-surface px-3 pt-2 pb-[max(0.75rem,var(--rf-bar-bottom))]">
          <Button
            block
            variant="primary"
            onClick={() => add(pickedAssets)}
            data-testid="library-add-picked"
          >
            Add {pickedAssets.length}
          </Button>
        </div>
      )}
    </section>
  )
}

function UploadRow({ task }: { task: UploadTask }) {
  const failed = task.status === 'error'
  const cancelled = task.status === 'cancelled'
  return (
    <li className="flex items-center gap-2 rounded-xl bg-surface-2 px-2 py-1.5">
      {failed || cancelled ? (
        <CircleAlert size={20} className={cn('shrink-0', failed ? 'text-danger' : 'text-muted')} />
      ) : (
        <ProgressRing
          value={task.status === 'queued' || !task.size ? undefined : task.loaded / task.size}
          size={28}
          stroke={3}
          label={`Uploading ${task.name}`}
          className="text-fg"
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{task.name}</span>
        {failed && <span className="block truncate text-xs text-danger">{task.error}</span>}
      </span>
      {(failed || cancelled) && (
        <IconButton
          size="sm"
          label={`Retry ${task.name}`}
          icon={<RotateCcw size={16} />}
          onClick={() => retryUpload(task.id)}
        />
      )}
      <IconButton
        size="sm"
        label={failed || cancelled ? `Dismiss ${task.name}` : `Cancel ${task.name}`}
        icon={<X size={16} />}
        onClick={() => (failed || cancelled ? dismissUpload(task.id) : cancelUpload(task.id))}
      />
    </li>
  )
}

/** One library tile: poster (once the host has made it), duration, proxy state. */
export function AssetTile({
  asset,
  used,
  picked,
  onAdd,
}: {
  asset: Asset
  used: boolean
  /** Choosing several: this one's place in the order, 0 while it is not chosen. */
  picked?: number
  onAdd: (a: Asset) => void
}) {
  const [posterFailed, setPosterFailed] = useState(false)
  const ready = isAssetPlaceable(asset)
  const proxyBusy =
    asset.kind === 'video' && (asset.proxy === 'pending' || asset.proxy === 'processing')
  const onDragStart = (e: DragEvent) => {
    e.dataTransfer.setData(ASSET_DRAG_MIME, asset.id)
    e.dataTransfer.setData('text/plain', asset.name)
    e.dataTransfer.effectAllowed = 'copy'
  }
  return (
    <li className="[content-visibility:auto] [contain-intrinsic-size:auto_120px]">
      <button
        type="button"
        draggable={ready}
        onDragStart={onDragStart}
        onClick={() => onAdd(asset)}
        aria-label={picked === undefined ? `Add ${asset.name} to timeline` : `Choose ${asset.name}`}
        aria-pressed={picked === undefined ? undefined : picked > 0}
        data-testid="media-item"
        data-asset-id={asset.id}
        data-proxy={asset.proxy}
        data-ready={ready}
        className="relative block aspect-square w-full overflow-hidden rounded-md bg-surface-2 active:opacity-80"
      >
        {asset.kind === 'audio' ? (
          <span className="absolute inset-0 grid place-items-center bg-track-audio text-fg">
            <Music size={24} strokeWidth={1.75} />
          </span>
        ) : asset.thumbnails !== 'ready' || posterFailed ? (
          // The poster only exists once the host's thumbnails job is done; asking earlier
          // would 404 and leave the tile on the placeholder for good.
          <span className="absolute inset-0 grid place-items-center text-subtle">
            <ImageIcon size={24} />
          </span>
        ) : (
          <img
            src={api.posterUrl(asset.id)}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setPosterFailed(true)}
            className="absolute inset-0 size-full object-cover"
          />
        )}
        {asset.duration !== undefined && asset.kind !== 'image' && (
          <span className="absolute right-1 bottom-1 rounded-sm bg-black/70 px-1 text-xs font-medium text-white tabular-nums">
            {formatDuration(asset.duration)}
          </span>
        )}
        {picked !== undefined && (
          <span
            aria-hidden
            className={cn(
              'absolute top-1 right-1 grid size-6 place-items-center rounded-full border-2 border-white text-xs font-semibold tabular-nums',
              picked ? 'bg-accent text-accent-fg' : 'bg-black/40',
            )}
          >
            {picked || ''}
          </span>
        )}
        {used && picked === undefined && (
          <CircleCheck
            size={18}
            className="absolute top-1 right-1 rounded-full bg-black/40 text-white"
            aria-label="In project"
          />
        )}
        {(proxyBusy || !ready) && asset.proxy !== 'failed' && (
          <span className="absolute top-1 left-1 flex items-center gap-1 rounded-sm bg-black/70 px-1 py-0.5 text-xs font-medium text-white">
            <Spinner size={10} /> {ready ? 'Optimizing' : 'Processing'}
          </span>
        )}
        {asset.proxy === 'failed' && (
          <span className="absolute top-1 left-1 flex items-center gap-1 rounded-sm bg-danger-fill px-1 py-0.5 text-xs font-medium text-white">
            <CircleAlert size={10} /> Failed
          </span>
        )}
        <span className="sr-only">{asset.name}</span>
      </button>
    </li>
  )
}
