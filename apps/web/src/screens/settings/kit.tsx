/**
 * The Settings screen's building blocks, shared by every group (Settings itself and the host
 * cards in HostAccess.tsx): a small muted label over each group, a grouped card of 56 px rows
 * separated by hairlines (no outlines), a row with a label, a muted one-line hint and a value
 * or control on the right, and the on/off switch.
 */
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn.ts'
import { haptic } from '@/lib/haptics.ts'

/** Group label above a Card: small and muted, so the rows carry the weight. */
export function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mt-8 mb-2 flex min-h-8 items-center justify-between gap-3 px-1 first:mt-2">
      <h2 className="text-small font-semibold text-muted">{children}</h2>
      {action}
    </div>
  )
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-card bg-surface shadow-card [&>*+*]:hairline-t',
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Label (plus a muted one-liner) on the left, value or control on the right. */
export function Row({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode
  hint?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex min-h-14 items-center justify-between gap-4 px-4 py-3', className)}>
      <div className="min-w-0 flex-1">
        <div>{label}</div>
        {hint && <div className="mt-0.5 text-small text-muted">{hint}</div>}
      </div>
      {children !== undefined && (
        <div className="max-w-[55%] min-w-0 shrink-0 text-right text-small break-words text-muted tabular-nums">
          {children}
        </div>
      )}
    </div>
  )
}

/** The on/off switch used in Settings rows (same look as the panels' Toggle). */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (on: boolean) => void
  label: string
  disabled?: boolean | undefined
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => {
        haptic(5)
        onChange(!checked)
      }}
      className={cn(
        'relative block h-7 w-12 shrink-0 rounded-full transition-colors duration-150 disabled:opacity-40',
        checked ? 'bg-accent' : 'bg-surface-3',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'absolute top-0.5 left-0 size-6 rounded-full bg-white shadow transition-transform duration-150',
          checked ? 'translate-x-5.5' : 'translate-x-0.5',
        )}
      />
    </button>
  )
}
