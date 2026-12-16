/**
 * The Settings screen's building blocks, shared by every group (Settings itself and the host
 * cards in HostAccess.tsx): a heading over each group, a grouped panel of 56 px rows
 * separated by hairlines, a row with a label, a muted one-line hint and a value
 * or control on the right, and the on/off switch.
 */
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn.ts'
import { haptic } from '@/lib/haptics.ts'

/** Keep the section heading distinct from row labels, including when scanning two columns. */
export function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mt-7 mb-2.5 flex min-h-8 flex-wrap items-center justify-between gap-x-3 first:mt-2">
      <h2 className="text-headline text-fg">{children}</h2>
      {action}
    </div>
  )
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-lg border border-line bg-surface [overflow-wrap:anywhere] [&>*+*]:hairline-t',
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
  const stackValue = typeof children === 'string' && children.length > 18
  return (
    <div
      className={cn(
        'flex min-h-14 items-center justify-between gap-3 px-3 py-3 sm:gap-4 sm:px-4',
        stackValue && 'max-[400px]:flex-col max-[400px]:items-start max-[400px]:gap-1',
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <div>{label}</div>
        {hint && <div className="mt-0.5 text-small text-muted">{hint}</div>}
      </div>
      {children !== undefined && (
        <div
          className={cn(
            'max-w-[55%] min-w-0 shrink-0 text-right text-small text-muted tabular-nums',
            stackValue && 'max-[400px]:max-w-full max-[400px]:text-left',
          )}
        >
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
        'relative block h-11 w-12 shrink-0 rounded-md before:absolute before:inset-x-0 before:inset-y-2 before:rounded-full before:transition-colors before:duration-150 disabled:opacity-40',
        checked ? 'before:bg-accent' : 'before:bg-surface-3',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'absolute top-2.5 left-0 size-6 rounded-full shadow transition-transform duration-150',
          checked ? 'translate-x-5.5 bg-accent-fg' : 'translate-x-0.5 bg-muted',
        )}
      />
    </button>
  )
}
