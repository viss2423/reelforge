import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { cn } from '@/lib/cn.ts'
import { Spinner } from './Spinner.tsx'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md' | 'lg'

const VARIANTS: Record<ButtonVariant, string> = {
  // Disabled primary = surface-3 with muted text, so it never looks tappable.
  primary:
    'bg-accent text-accent-fg font-semibold hover:bg-accent-hover active:bg-accent-hover disabled:bg-surface-3 disabled:text-muted',
  secondary:
    'bg-surface-2 text-fg font-medium hover:bg-surface-3 border border-line disabled:opacity-50',
  ghost: 'bg-transparent text-fg font-medium hover:bg-surface-2 disabled:opacity-50',
  danger: 'bg-danger-fill text-white font-semibold hover:brightness-110 disabled:opacity-50',
}

// md/lg keep the 44 px minimum touch target; sm is for dense desktop toolbars.
const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-small gap-1.5 rounded-md',
  md: 'h-11 px-4 text-body gap-2 rounded-xl',
  lg: 'h-12 px-5 text-body gap-2 rounded-xl',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  icon?: ReactNode
  block?: boolean
  ref?: Ref<HTMLButtonElement>
}

/** Primary action primitive. `loading` keeps the width stable (no layout shift). */
export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  block = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'relative inline-flex select-none items-center justify-center transition-[background-color,color,filter,opacity] duration-100',
        VARIANTS[variant],
        SIZES[size],
        block && 'w-full',
        className,
      )}
      {...rest}
    >
      <span className={cn('inline-flex items-center gap-[inherit]', loading && 'invisible')}>
        {icon}
        {children}
      </span>
      {loading && (
        <span className="absolute inset-0 grid place-items-center">
          <Spinner size={18} />
        </span>
      )}
    </button>
  )
}
