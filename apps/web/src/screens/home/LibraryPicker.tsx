/**
 * "From your library": pick photos and videos already on the host for a new reel or Auto
 * edit, so the same media never has to be uploaded twice. Recent first, grouped by day or by
 * the project that uses them, multi-select with order numbers (the pick order is the reel
 * order), filter by type and search by file name.
 */
import type { Asset } from '@reelforge/core'
import { Check, Image as ImageIcon, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { api } from '@/api/index.ts'
import { useAssetUsage, useAssets } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'
import { isAssetPlaceable } from '@/editor/actions.ts'
import { cn } from '@/lib/cn.ts'
import { formatDuration } from '@/lib/format.ts'
import { haptic } from '@/lib/haptics.ts'

type Kind = 'all' | 'video' | 'image'
type Group = 'date' | 'project'

const dayLabel = (iso: string, now = new Date()): string => {
  const d = new Date(iso)
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
}

export interface LibraryGroup {
  key: string
  label: string
  assets: Asset[]
}

/**
 * Visual library assets filtered and grouped (pure; exported for tests). By project, an
 * asset used by several reels appears under each; unused media is listed last.
 */
export const groupLibrary = (
  assets: readonly Asset[],
  usage: Readonly<Record<string, ReadonlyArray<{ id: string; name: string }>>>,
  o: { kind: Kind; query: string; group: Group },
): LibraryGroup[] => {
  const q = o.query.trim().toLowerCase()
  const list = assets
    .filter((a) => a.kind === 'video' || a.kind === 'image')
    .filter((a) => o.kind === 'all' || a.kind === o.kind)
    .filter((a) => !q || a.name.toLowerCase().includes(q))
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
  const groups = new Map<string, LibraryGroup>()
  const add = (key: string, label: string, a: Asset) => {
    const g = groups.get(key)
    if (g) g.assets.push(a)
    else groups.set(key, { key, label, assets: [a] })
  }
  for (const a of list) {
    if (o.group === 'date') {
      const label = dayLabel(a.createdAt)
      add(label, label, a)
      continue
    }
    const users = usage[a.id] ?? []
    if (!users.length) add('~unused', 'Not in a reel yet', a)
    for (const u of users) add(u.id, u.name, a)
  }
  const out = [...groups.values()]
  return o.group === 'project'
    ? [...out.filter((g) => g.key !== '~unused'), ...out.filter((g) => g.key === '~unused')]
    : out
}

export function LibraryPicker({
  open,
  onClose,
  onPick,
  confirmLabel = (n: number) => `Use ${n} item${n === 1 ? '' : 's'}`,
}: {
  open: boolean
  onClose: () => void
  onPick: (assets: Asset[]) => void
  confirmLabel?: (n: number) => string
}) {
  const assets = useAssets()
  const usage = useAssetUsage(open)
  const [kind, setKind] = useState<Kind>('all')
  const [group, setGroup] = useState<Group>('date')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])

  const groups = useMemo(
    () => groupLibrary(assets.data ?? [], usage.data ?? {}, { kind, query, group }),
    [assets.data, usage.data, kind, query, group],
  )
  const byId = useMemo(() => new Map((assets.data ?? []).map((a) => [a.id, a])), [assets.data])
  const toggle = (id: string) => {
    haptic(5)
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  }
  const confirm = () => {
    const list = picked.flatMap((id) => {
      const a = byId.get(id)
      return a ? [a] : []
    })
    if (!list.length) return
    onPick(list)
    setPicked([])
  }

  return (
    <AdaptiveModal
      open={open}
      onClose={onClose}
      title="From your library"
      snapPoints={[0.92]}
      fit={false}
      footer={
        <Button
          variant="primary"
          size="lg"
          block
          disabled={!picked.length}
          onClick={confirm}
          data-testid="library-confirm"
        >
          {picked.length ? confirmLabel(picked.length) : 'Pick photos and videos'}
        </Button>
      }
    >
      <div className="flex flex-col gap-3" data-testid="library-picker">
        <label className="flex h-11 items-center gap-2 rounded-xl border border-transparent bg-surface-2 px-3 focus-within:border-accent">
          <Search size={16} aria-hidden className="shrink-0 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by file name"
            aria-label="Search by file name"
            data-testid="library-search"
            className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-subtle"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <SegmentedControl<Kind>
            size="sm"
            label="Media type"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'all', label: 'All' },
              { value: 'video', label: 'Videos' },
              { value: 'image', label: 'Photos' },
            ]}
          />
          <SegmentedControl<Group>
            size="sm"
            label="Group by"
            value={group}
            onChange={setGroup}
            options={[
              { value: 'date', label: 'Recent' },
              { value: 'project', label: 'By reel' },
            ]}
          />
        </div>
        {assets.isPending ? (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="aspect-square" />
            ))}
          </div>
        ) : groups.length === 0 ? (
          <p className="py-6 text-center text-small text-muted">
            {query ? 'No file names match.' : 'Nothing in your library yet.'}
          </p>
        ) : (
          groups.map((g) => (
            <section key={g.key} aria-label={g.label} className="flex flex-col gap-1.5">
              <h3 className="text-overline text-muted">{g.label}</h3>
              <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {g.assets.map((a) => (
                  <PickTile
                    key={`${g.key}-${a.id}`}
                    asset={a}
                    order={picked.indexOf(a.id) + 1}
                    reels={usage.data?.[a.id]?.length ?? 0}
                    onToggle={toggle}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </AdaptiveModal>
  )
}

function PickTile({
  asset,
  order,
  reels,
  onToggle,
}: {
  asset: Asset
  order: number
  reels: number
  onToggle: (id: string) => void
}) {
  const [failed, setFailed] = useState(false)
  const ready = isAssetPlaceable(asset)
  const selected = order > 0
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`${selected ? `${order}. ` : ''}${asset.name}`}
        disabled={!ready}
        onClick={() => onToggle(asset.id)}
        data-testid="library-item"
        data-asset-id={asset.id}
        className={cn(
          'relative block aspect-square w-full overflow-hidden rounded-md bg-surface-2 ring-offset-2 ring-offset-surface transition-shadow duration-100 disabled:opacity-50',
          selected && 'ring-2 ring-accent',
        )}
      >
        {asset.thumbnails === 'ready' && !failed ? (
          <img
            src={api.posterUrl(asset.id)}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <span className="absolute inset-0 grid place-items-center text-subtle">
            <ImageIcon size={22} />
          </span>
        )}
        <span
          className={cn(
            'absolute top-1 right-1 grid size-6 place-items-center rounded-full text-xs font-semibold tabular-nums',
            selected ? 'bg-accent text-accent-fg' : 'border border-white/80 bg-black/30',
          )}
          aria-hidden
        >
          {selected ? order : null}
        </span>
        {asset.kind === 'video' && asset.duration !== undefined && (
          <span className="absolute right-1 bottom-1 rounded-sm bg-black/70 px-1 text-[11px] font-medium text-white tabular-nums">
            {formatDuration(asset.duration)}
          </span>
        )}
        {reels > 0 && (
          <span
            className="absolute bottom-1 left-1 flex items-center gap-0.5 rounded-sm bg-black/70 px-1 text-[10px] font-medium text-white"
            title={`Used in ${reels} reel${reels === 1 ? '' : 's'}`}
          >
            <Check size={10} aria-hidden />
            {reels}
          </span>
        )}
      </button>
      <p className="mt-1 truncate text-xs text-muted">{asset.name}</p>
    </li>
  )
}
