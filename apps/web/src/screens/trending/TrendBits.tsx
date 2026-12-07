/**
 * Small Trending pieces driven by the trend engine's freshness data: the region switch and
 * niche filter, lifecycle badges (New / Rising / Peaking / Fading) with velocity, thumbs
 * up/down on topics and ideas, and the source credits some sources' terms require (kworb,
 * Last.fm, the GetSongBPM backlink).
 * Semantic colour tokens only, so the screen's restyle carries over.
 */
import { ArrowDownRight, ArrowUpRight, Flame, Star, ThumbsDown, ThumbsUp } from 'lucide-react'
import { displayTitle } from '@reelforge/core'
import type { Trends, TrendLifecycle, TrendVote } from '@/api/schemas.ts'
import { IconButton } from '@/components/IconButton.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { cn } from '@/lib/cn.ts'
import {
  freshness,
  nicheLabel,
  platformBadgeText,
  platformLabel,
  regionLabel,
} from '@/lib/trends.ts'

export function TrendFilters({
  trends,
  region,
  niche,
  onRegion,
  onNiche,
}: {
  trends: Trends
  region: string
  niche: string
  onRegion: (r: string) => void
  onNiche: (n: string) => void
}) {
  const regions = trends.regions ?? []
  const niches = trends.niches ?? []
  if (regions.length < 2 && niches.length === 0) return null
  return (
    <div className="mt-3 flex flex-col gap-2" data-testid="trend-filters">
      {regions.length > 1 && (
        <SegmentedControl
          label="Region"
          size="sm"
          className="self-start"
          value={region}
          onChange={onRegion}
          options={regions.map((r) => ({ value: r.code, label: regionLabel(r.code) }))}
        />
      )}
      {niches.length > 0 && (
        <ul
          aria-label="Niche"
          className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4 md:-mx-6 md:px-6"
        >
          {['', ...niches].map((n) => (
            <li key={n || 'all'}>
              <button
                type="button"
                aria-pressed={niche === n}
                onClick={() => onNiche(n)}
                className={cn(
                  'flex h-8 shrink-0 items-center gap-1 rounded-md border px-3 text-small font-medium whitespace-nowrap transition-colors duration-150',
                  niche === n
                    ? 'border-accent bg-accent-soft text-fg'
                    : 'border-line bg-surface-2 text-muted hover:text-fg',
                )}
              >
                {n ? nicheLabel(n) : 'All niches'}
                {n && trends.settings.niches?.includes(n) ? (
                  <Star size={12} aria-label="(my niche)" className="text-accent" />
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const LIFECYCLE: Partial<Record<TrendLifecycle, { label: string; cls: string }>> = {
  new: { label: 'New', cls: 'bg-accent-soft text-accent' },
  rising: { label: 'Rising', cls: 'bg-success/15 text-success' },
  peaking: { label: 'Peaking', cls: 'bg-warning/15 text-warning' },
  fading: { label: 'Fading', cls: 'bg-surface-3 text-muted' },
}

/** "+13%/day" from source growth, else "▲5" from rank change. */
export const velocityText = (x: {
  growth?: number | undefined
  rankDelta?: number | undefined
  climb?: number | undefined
}): string | undefined => {
  if (x.growth !== undefined && Math.abs(x.growth) >= 0.01)
    return `${x.growth > 0 ? '+' : '−'}${Math.round(Math.abs(x.growth) * 100)}%/day`
  const places = x.rankDelta ?? x.climb
  if (places) return `${places > 0 ? '▲' : '▼'}${Math.abs(places)}`
  return undefined
}

/** Lifecycle badge (nothing for steady items) with velocity when known. */
export function LifecycleBadge({
  item,
  className,
}: {
  item: {
    lifecycle?: TrendLifecycle | undefined
    growth?: number | undefined
    rankDelta?: number | undefined
    climb?: number | undefined
  }
  className?: string
}) {
  const l = item.lifecycle ? LIFECYCLE[item.lifecycle] : undefined
  if (!l) return null
  const v =
    item.lifecycle === 'rising' || item.lifecycle === 'fading' ? velocityText(item) : undefined
  const Icon =
    item.lifecycle === 'rising'
      ? ArrowUpRight
      : item.lifecycle === 'fading'
        ? ArrowDownRight
        : item.lifecycle === 'peaking'
          ? Flame
          : null
  return (
    <span
      data-testid="trend-lifecycle"
      data-lifecycle={item.lifecycle}
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-0.5 rounded-sm px-1.5 text-label font-medium tabular-nums',
        l.cls,
        className,
      )}
    >
      {Icon && <Icon size={11} aria-hidden />}
      {l.label}
      {v ? <span className="font-medium opacity-80"> {v}</span> : null}
    </span>
  )
}

/** Credits for the data shown (links open the source). */
export function TrendCredits({ trends }: { trends: Trends }) {
  const credits = trends.credits ?? []
  if (!credits.length) return null
  return (
    <p className="mt-8 text-small leading-relaxed text-subtle" data-testid="trend-credits">
      {credits.map((c, i) => (
        <span key={c.url}>
          {i > 0 && ' · '}
          <a href={c.url} target="_blank" rel="noreferrer noopener" className="underline">
            {c.label}
          </a>
        </span>
      ))}
    </p>
  )
}

/** "Trending on TikTok" / "Rising on Instagram" (first platform; the rest in the tooltip). */
export function PlatformBadge({
  item,
  className,
}: {
  item: { platforms?: readonly string[] | undefined; lifecycle?: string | undefined }
  className?: string
}) {
  const text = platformBadgeText(item.platforms, item.lifecycle)
  if (!text) return null
  const all = (item.platforms ?? []).map(platformLabel)
  return (
    <span
      data-testid="trend-platform"
      data-platform={item.platforms![0]}
      title={all.length > 1 ? `On ${all.join(', ')}` : undefined}
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-sm border border-line px-1.5 text-label font-medium whitespace-nowrap text-fg',
        className,
      )}
    >
      {text}
      {all.length > 1 && <span className="ml-1 text-muted">+{all.length - 1}</span>}
    </span>
  )
}

/** "Updated 4m ago · 12 sources": shows the engine is still reading its sources. */
export function TrendFreshness({ trends, now }: { trends: Trends; now?: number }) {
  const f = freshness(trends)
  if (!f) return null
  return (
    <p className="mt-3 text-small text-muted tabular-nums" data-testid="trends-freshness">
      Last updated <time dateTime={f.at}>{agoText(f.at, now)}</time> · {f.sources}{' '}
      {f.sources === 1 ? 'source' : 'sources'}
    </p>
  )
}

/** "just now" / "4m ago" / "3h ago" / "2d ago". */
export const agoText = (iso: string, now = Date.now()): string => {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (Number.isNaN(s)) return ''
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86_400)}d ago`
}

/**
 * Thumbs up/down on a topic or its reel idea. Toggles: pressing the active one again clears
 * it. Up favours the topic's niches in "For you"; down hides the topic (and its idea) until
 * undone.
 */
export function VoteButtons({
  topic,
  vote,
  onVote,
  className,
}: {
  topic: string
  vote: TrendVote | undefined
  onVote: (vote: TrendVote | 'clear') => void
  className?: string
}) {
  const name = displayTitle(topic)
  return (
    <div role="group" aria-label={`Feedback on ${name}`} className={cn('flex shrink-0', className)}>
      <IconButton
        size="sm"
        label={`More like ${name}`}
        pressed={vote === 'up'}
        className={vote === 'up' ? undefined : 'text-muted hover:text-fg'}
        icon={<ThumbsUp size={16} strokeWidth={1.75} aria-hidden />}
        onClick={() => onVote(vote === 'up' ? 'clear' : 'up')}
      />
      <IconButton
        size="sm"
        label={`Not interested in ${name}`}
        pressed={vote === 'down'}
        className={vote === 'down' ? undefined : 'text-muted hover:text-fg'}
        icon={<ThumbsDown size={16} strokeWidth={1.75} aria-hidden />}
        onClick={() => onVote(vote === 'down' ? 'clear' : 'down')}
      />
    </div>
  )
}
