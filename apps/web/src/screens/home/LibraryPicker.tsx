/**
 * "From your library": pick photos and videos already on the host for a new reel or Auto
 * edit, so the same media never has to be uploaded twice. Recent first, grouped by day or by
 * the project that uses them, multi-select with order numbers (the pick order is the reel
 * order), filter by type and search by file name.
 */
import { isMade, type Asset } from '@reelforge/core'
import { ChevronLeft, ChevronRight, X, Check, Image as ImageIcon, Search } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/api/index.ts'
import { useAssetUsage, useAssets } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'
import { isAssetPlaceable } from '@/editor/placeable.ts'
import { cn } from '@/lib/cn.ts'
import { formatDuration } from '@/lib/format.ts'
import { haptic } from '@/lib/haptics.ts'

type Kind = 'all' | 'video' | 'image'
type Group = 'date' | 'project'

const dateFormats = new Map<boolean, Intl.DateTimeFormat>()
const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
const dayLabel = (d: Date, now: Date): string => {
  const diff = Math.round((day(now) - day(d)) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  const withYear = d.getFullYear() !== now.getFullYear()
  let formatter = dateFormats.get(withYear)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(undefined, {
      day: 'numeric',
      month: 'short',
      ...(withYear ? { year: 'numeric' } : {}),
    })
    dateFormats.set(withYear, formatter)
  }
  return formatter.format(d)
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
  const labels = new Map<number, string>()
  const now = new Date()
  const add = (key: string, label: string, a: Asset) => {
    const g = groups.get(key)
    if (g) g.assets.push(a)
    else groups.set(key, { key, label, assets: [a] })
  }
  for (const a of list) {
    if (o.group === 'date') {
      const d = new Date(a.createdAt)
      const key = d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate()
      let label = labels.get(key)
      if (!label) {
        label = dayLabel(d, now)
        labels.set(key, label)
      }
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

const PAGE = 60
interface LibraryProps {
  open: boolean
  onClose: () => void
  onPick: (assets: Asset[]) => void
  confirmLabel?: (n: number) => string
}

export function LibraryPicker(props: LibraryProps) {
  return props.open ? <OpenLibrary {...props} /> : null
}
const choosable = (all: Asset[]): Asset[] => all.filter((a) => !isMade(a))

function OpenLibrary({
  open,
  onClose,
  onPick,
  confirmLabel = (n: number) => `Use ${n} item${n === 1 ? '' : 's'}`,
}: LibraryProps) {
  const assets = useAssets(choosable)
  const usage = useAssetUsage(open)
  const [kind, setKind] = useState<Kind>('all')
  const [group, setGroup] = useState<Group>('date')
  const [query, setQuery] = useState('')
  const [focused, setFocused] = useState<string>()
  const [picked, setPicked] = useState<string[]>([])

  const [limit, setLimit] = useState(PAGE)
  const groups = useMemo(
    () => groupLibrary(assets.data ?? [], usage.data ?? {}, { kind, query, group }),
    [assets.data, usage.data, kind, query, group],
  )
  const byId = useMemo(() => new Map((assets.data ?? []).map((a) => [a.id, a])), [assets.data])
  const orders = useMemo(() => new Map(picked.map((id, i) => [id, i + 1])), [picked])
  const visible = useMemo(() => {
    let remaining = limit
    const result: LibraryGroup[] = []
    for (const group of groups) {
      if (remaining <= 0) break
      result.push({ ...group, assets: group.assets.slice(0, remaining) })
      remaining -= group.assets.length
    }
    return result
  }, [groups, limit])
  const total = groups.reduce((sum, g) => sum + g.assets.length, 0)
  const more = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = more.current
    if (limit >= total || !node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect()
          setLimit((v) => v + PAGE)
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [limit, total])
  const toggle = useCallback((id: string) => {
    haptic(5)
    setFocused(undefined)
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  }, [])
  const selection = picked.flatMap((id) => byId.get(id) ?? [])
  const confirm = () => {
    if (!selection.length) return
    onPick(selection)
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
        <div className="grid min-w-0 w-full grid-cols-1 gap-2">
          {selection.length > 0 && (
            <SelectionStrip
              focused={focused}
              setFocused={setFocused}
              items={selection}
              onRemove={toggle}
              onOrder={setPicked}
            />
          )}
          <Button
            variant="primary"
            size="lg"
            block
            disabled={!selection.length}
            onClick={confirm}
            data-testid="library-confirm"
          >
            {selection.length ? confirmLabel(selection.length) : 'Pick photos and videos'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3" data-testid="library-picker">
        <label className="flex h-11 items-center gap-2 rounded-xl border border-transparent bg-surface-2 px-3 focus-within:border-accent">
          <Search size={16} aria-hidden className="shrink-0 text-muted" />
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setLimit(PAGE)
            }}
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
            onChange={(v) => {
              setKind(v)
              setLimit(PAGE)
            }}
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
            onChange={(v) => {
              setGroup(v)
              setLimit(PAGE)
            }}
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
          visible.map((g) => (
            <section key={g.key} aria-label={g.label} className="flex flex-col gap-1.5">
              <h3 className="text-overline text-muted">{g.label}</h3>
              <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {g.assets.map((a) => (
                  <PickTile
                    key={`${g.key}-${a.id}`}
                    asset={a}
                    order={orders.get(a.id) ?? 0}
                    reels={usage.data?.[a.id]?.length ?? 0}
                    onToggle={toggle}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
        {total > limit && (
          <div ref={more}>
            <Button block variant="secondary" onClick={() => setLimit((v) => v + PAGE)}>
              Show more · {total - limit} remaining
            </Button>
          </div>
        )}
      </div>
    </AdaptiveModal>
  )
}

function SelectionStrip({
  focused,
  setFocused,
  items,
  onRemove,
  onOrder,
}: {
  focused: string | undefined
  setFocused: (id: string) => void
  items: Asset[]
  onRemove: (id: string) => void
  onOrder: (ids: string[]) => void
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  const found = items.findIndex((a) => a.id === focused)
  const index = found < 0 ? items.length - 1 : found
  const item = items[index]!
  useEffect(() => {
    const row = rowRef.current
    const el = row?.children.item(index)
    if (el instanceof HTMLElement && row)
      row.scrollLeft = el.offsetLeft - (row.clientWidth - el.clientWidth) / 2
  }, [index])
  const move = (step: number) => {
    const ids = items.map((a) => a.id)
    ids.splice(index, 1)
    ids.splice(index + step, 0, item.id)
    setFocused(item.id)
    onOrder(ids)
  }
  const action =
    'grid size-10 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface-2 disabled:opacity-30'
  return (
    <div role="group" aria-label="Reel order" className="flex min-w-0 items-center gap-1">
      <div ref={rowRef} className="relative flex min-w-0 flex-1 gap-1 overflow-x-auto py-1">
        {items.map((a, i) => (
          <button
            key={a.id}
            type="button"
            onClick={() => setFocused(a.id)}
            aria-label={`Position ${i + 1}, ${a.name}`}
            aria-pressed={i === index}
            title={a.name}
            className={cn(
              'relative grid h-11 w-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-surface-2',
              i === index && 'outline-2 -outline-offset-2 outline-accent',
            )}
          >
            <span className="max-w-full truncate px-1 text-xs text-muted">{a.name}</span>
            {a.thumbnails === 'ready' && (
              <img
                src={api.posterUrl(a.id)}
                loading="lazy"
                alt=""
                onError={(e) => {
                  e.currentTarget.hidden = true
                }}
                className="absolute inset-0 size-full object-cover"
              />
            )}
            <span className="absolute left-1 bottom-1 rounded bg-black/70 px-1 text-xs text-white">
              {i + 1}
            </span>
          </button>
        ))}
      </div>
      <button
        type="button"
        className={action}
        aria-label="Move earlier"
        title="Move earlier"
        disabled={index === 0}
        onClick={() => move(-1)}
      >
        <ChevronLeft size={18} />
      </button>
      <button
        type="button"
        className={action}
        aria-label="Move later"
        title="Move later"
        disabled={index === items.length - 1}
        onClick={() => move(1)}
      >
        <ChevronRight size={18} />
      </button>
      <button
        type="button"
        className={action}
        aria-label={`Remove ${item.name}`}
        title="Remove from selection"
        onClick={() => onRemove(item.id)}
      >
        <X size={16} />
      </button>
    </div>
  )
}

const PickTile = memo(function PickTile({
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
          <span className="absolute right-1 bottom-1 rounded-sm bg-black/70 px-1 text-xs font-medium text-white tabular-nums">
            {formatDuration(asset.duration)}
          </span>
        )}
        {reels > 0 && (
          <span
            className="absolute bottom-1 left-1 flex items-center gap-0.5 rounded-sm bg-black/70 px-1 text-xs font-medium text-white"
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
})
