import { Clapperboard, Film, Settings, TrendingUp } from 'lucide-react'
import type { ReactNode } from 'react'
import { NavLink } from 'react-router'
import { cn } from '@/lib/cn.ts'
import { Logo } from './Logo.tsx'

const NAV = [
  { to: '/', label: 'Projects', icon: Clapperboard, end: true },
  { to: '/trending', label: 'Trending', icon: TrendingUp, end: false },
  { to: '/exports', label: 'Exports', icon: Film, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
] as const

export interface AppFrameProps {
  title: string
  /** Right side of the header. */
  actions?: ReactNode
  /** Show the ReelForge mark before the title on phones (Home only). */
  logo?: boolean
  children: ReactNode
}

const GUTTER =
  'pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))] md:px-8'

/**
 * Chrome for the non-editor screens: one large title that scrolls away with the page, and a
 * black or white pill of links floating over the content (the current one spelled out). Wide
 * screens have the same links in the title row.
 */
export function AppFrame({ title, actions, logo = false, children }: AppFrameProps) {
  return (
    <div className="relative h-full">
      <main className="h-full overflow-y-auto overscroll-contain pt-safe">
        <div className={cn('mx-auto max-w-6xl pb-32 md:pb-16', GUTTER)}>
          <header className="flex min-h-20 items-center gap-3 pt-4 pb-2 md:pt-8 md:pb-6">
            <Logo className={cn('h-10 w-auto shrink-0', !logo && 'max-md:hidden')} />
            <h1 className="min-w-0 flex-1 truncate text-display">{title}</h1>
            <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
              {NAV.map(({ to, label, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    cn(
                      'pressable flex h-11 items-center rounded-full px-5 font-medium',
                      isActive ? 'bg-accent text-accent-fg' : 'text-muted hover:text-fg',
                    )
                  }
                >
                  {label}
                </NavLink>
              ))}
            </nav>
            {actions && (
              <div className="-mr-2 flex shrink-0 items-center gap-1 md:ml-2">{actions}</div>
            )}
          </header>
          {children}
        </div>
      </main>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center pb-safe md:hidden">
        <nav
          aria-label="Main"
          className="pointer-events-auto mb-4 flex gap-1 rounded-full bg-surface-2 p-1.5 shadow-pop"
        >
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              aria-label={label}
              className={({ isActive }) =>
                cn(
                  'pressable flex h-12 items-center justify-center gap-2 rounded-full font-semibold',
                  isActive ? 'bg-accent px-5 text-accent-fg' : 'w-14 text-muted hover:text-fg',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <Icon size={21} strokeWidth={2} aria-hidden className="shrink-0" />
                  {isActive && <span>{label}</span>}
                </>
              )}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  )
}

/** Section heading used across screens: sentence case, optional action on the right. */
export function SectionTitle({
  children,
  action,
  className,
}: {
  children: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(className ?? 'mt-10', 'mb-3 flex min-h-8 items-center justify-between gap-3')}
    >
      <h2 className="text-title">{children}</h2>
      {action}
    </div>
  )
}

/**
 * Quiet text button for a section's trailing action ("See all", "Copy all"): accent text,
 * hover, a 44 px hit area around a compact visual.
 */
export function SectionAction({
  children,
  onClick,
  tone = 'accent',
  ...rest
}: {
  children: ReactNode
  onClick: () => void
  tone?: 'accent' | 'muted'
  'aria-expanded'?: boolean
  'aria-controls'?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...rest}
      className={cn(
        'pressable relative -mr-2.5 flex h-8 items-center gap-1.5 rounded-full px-2.5 text-small font-medium hover:bg-surface-2',
        'before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[""]',
        tone === 'accent' ? 'text-accent' : 'text-muted hover:text-fg',
      )}
    >
      {children}
    </button>
  )
}

/**
 * A group of rows on the canvas: one rounded surface, rows separated by inset hairlines
 * instead of outlines (iOS / Android settings style).
 */
export function Group({
  children,
  className,
  as: Tag = 'div',
  ...rest
}: {
  children: ReactNode
  className?: string
  as?: 'div' | 'ul' | 'ol'
  'data-testid'?: string
}) {
  return (
    <Tag
      {...rest}
      className={cn(
        'flex flex-col overflow-hidden rounded-card bg-surface shadow-card',
        '[&>*+*]:hairline-t',
        className,
      )}
    >
      {children}
    </Tag>
  )
}
