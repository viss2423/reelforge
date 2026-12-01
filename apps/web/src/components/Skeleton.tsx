import { cn } from '@/lib/cn.ts'

/**
 * Loading placeholder. Give it the exact size of the content it stands in for so nothing
 * shifts when the data arrives. The shimmer is a transformed highlight (compositor-only):
 * animating background-position would repaint on the main thread every frame, exactly while
 * a slow phone is busy loading.
 */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        'relative overflow-hidden rounded-xl bg-surface-2',
        "after:absolute after:inset-0 after:animate-shimmer after:bg-[linear-gradient(90deg,transparent,var(--rf-surface-3),transparent)] after:content-['']",
        className,
      )}
    />
  )
}
