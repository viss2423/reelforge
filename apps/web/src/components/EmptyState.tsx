import type { ReactNode } from 'react'
import { cn } from '@/lib/cn.ts'

export interface EmptyStateProps {
  icon?: ReactNode
  title: string
  description?: ReactNode
  action?: ReactNode
  className?: string
  /** `danger` shows the icon: something went wrong. An empty list needs only its words. */
  tone?: 'neutral' | 'danger'
}

/** Placeholder for empty lists, errors and unavailable features. */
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
      {icon && tone === 'danger' && (
        <div aria-hidden className="text-danger [&_svg]:size-6">
          {icon}
        </div>
      )}
      <div className="flex max-w-xs flex-col gap-1.5">
        <p className="font-display text-title">{title}</p>
        {description && <div className="text-small text-muted">{description}</div>}
      </div>
      {action && <div className="mt-1">{action}</div>}
    </div>
  )
}
