import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '@/lib/cn.ts'
import { haptic } from '@/lib/haptics.ts'
import { nextIndex } from './Tabs.tsx'

export interface SegmentOption<T extends string | number> {
  value: T
  label: ReactNode
  disabled?: boolean
}

export interface SegmentedControlProps<T extends string | number> {
  options: readonly SegmentOption<T>[]
  value: T
  onChange: (value: T) => void
  label: string
  size?: 'sm' | 'md'
  className?: string
  /** Words only, the choice in full strength (the editor's mode switch). */
  plain?: boolean
}

/** Radio group in one bar, the choice filled black or white. Arrow keys move it. */
export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  label,
  size = 'md',
  className,
  plain = false,
}: SegmentedControlProps<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const select = (v: T) => {
    if (v === value) return
    haptic(5)
    onChange(v)
  }
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    let n = nextIndex(e.key, i, options.length)
    if (n === null) return
    e.preventDefault()
    // Skip disabled options in the direction of travel.
    for (let k = 0; k < options.length && options[n]?.disabled; k++) {
      n =
        nextIndex(
          e.key === 'Home' ? 'ArrowRight' : e.key === 'End' ? 'ArrowLeft' : e.key,
          n,
          options.length,
        ) ?? n
    }
    const opt = options[n]
    if (!opt || opt.disabled) return
    select(opt.value)
    refs.current[n]?.focus()
  }
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn('flex', !plain && 'rounded-md bg-surface-2', className)}
    >
      {options.map((o, i) => {
        const checked = o.value === value
        return (
          <button
            key={String(o.value)}
            ref={(el) => {
              refs.current[i] = el
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            disabled={o.disabled}
            tabIndex={checked ? 0 : -1}
            onClick={() => select(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              'relative flex-1 rounded-md px-2 before:absolute before:inset-x-0 before:content-[""] font-medium whitespace-nowrap tabular-nums transition-[background-color,color,box-shadow] duration-150 disabled:opacity-40',
              // The hit area reaches 44 px.
              size === 'md' ? 'min-h-11 text-small' : 'min-h-9 text-small before:-inset-y-1',
              plain && 'min-w-11',
              !checked
                ? 'text-muted hover:text-fg'
                : plain
                  ? 'font-semibold text-fg'
                  : 'bg-accent text-accent-fg',
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
