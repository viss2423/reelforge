import type { ReactNode } from 'react'
import { cn } from '@/lib/cn.ts'

export interface EmptyStateProps {
  icon?: ReactNode
  title: string
  description?: ReactNode
  action?: ReactNode
  className?: string
  /** `danger` tints the icon for error states (couldn't load, something went wrong). */
  tone?: 'neutral' | 'danger'
}

/** Friendly placeholder for empty lists, errors and unavailable features. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  tone = 'neutral',
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'animate-rise flex flex-col items-center justify-center gap-4 px-6 py-12 text-center',
        className,
      )}
    >
      {icon && (
        <div
          aria-hidden
          className={cn(
            'grid size-14 place-items-center rounded-full bg-surface-2 [&_svg]:size-6',
            tone === 'danger' ? 'text-danger' : 'text-muted',
          )}
        >
          {icon}
        </div>
      )}
      <div className="flex max-w-xs flex-col gap-1.5">
        <p className="text-headline">{title}</p>
        {description && <div className="text-small text-muted">{description}</div>}
      </div>
      {action && <div className="mt-1">{action}</div>}
    </div>
  )
}
