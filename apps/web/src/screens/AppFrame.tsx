import { Clapperboard, Film, Settings, TrendingUp } from 'lucide-react'
import { useState, type ReactNode } from 'react'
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
 * Chrome for the non-editor screens: a large, quiet title bar (a hairline appears only once
 * content scrolls under it), a native-style bottom tab bar on phones with a pill behind the
 * current tab, and the same links as a slim top nav on wider screens. Content scrolls inside
 * so the bars never move, and is padded so nothing hides behind the tab bar.
 */
export function AppFrame({ title, actions, logo = false, children }: AppFrameProps) {
  const [scrolled, setScrolled] = useState(false)
  return (
    <div className="relative flex h-full flex-col">
      <header
        className={cn(
          'relative z-10 shrink-0 bg-canvas pt-safe transition-shadow duration-150',
          scrolled ? 'hairline-b' : 'md:hairline-b',
        )}
      >
        <div className={cn('mx-auto flex h-16 max-w-6xl items-center gap-3', GUTTER)}>
          {logo && <Logo className="size-8 shrink-0 md:hidden" />}
          <Logo className="hidden size-8 shrink-0 md:block" />
          <h1 className="min-w-0 flex-1 truncate text-display md:text-title">{title}</h1>
          <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
            {NAV.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  cn(
                    'pressable flex h-10 items-center gap-2 rounded-full px-4 text-small font-medium',
                    isActive
                      ? 'bg-surface text-fg shadow-card dark:bg-surface-2'
                      : 'text-muted hover:text-fg',
                  )
                }
              >
                <Icon size={16} strokeWidth={1.9} aria-hidden />
                {label}
              </NavLink>
            ))}
          </nav>
          {actions && (
            <div className="-mr-2 flex shrink-0 items-center gap-1 md:ml-2">{actions}</div>
          )}
        </div>
      </header>
      <main
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={(e) => {
          const s = e.currentTarget.scrollTop > 2
          if (s !== scrolled) setScrolled(s)
        }}
      >
        <div className={cn('mx-auto max-w-6xl pb-10 md:pt-4 md:pb-16', GUTTER)}>{children}</div>
      </main>
      <nav
        aria-label="Main"
        className="hairline-t flex shrink-0 bg-surface pb-safe pl-safe pr-safe md:hidden"
      >
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              cn(
                'group flex h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-label transition-colors duration-150',
                isActive ? 'font-semibold text-fg' : 'font-medium text-muted hover:text-fg',
              )
            }
          >
            {({ isActive }) => (
              <>
                <span
                  aria-hidden
                  className={cn(
                    'grid h-8 w-14 place-items-center rounded-full transition-[background-color,transform] duration-200 group-active:scale-95 motion-reduce:group-active:scale-100',
                    isActive && 'bg-accent-soft',
                  )}
                >
                  <Icon size={22} strokeWidth={isActive ? 2.1 : 1.75} className="shrink-0" />
                </span>
                <span className="truncate">{label}</span>
              </>
            )}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

/** Section heading used across screens: sentence case, 17/600, optional action on the right. */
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
      className={cn(className ?? 'mt-8', 'mb-3 flex min-h-8 items-center justify-between gap-3')}
    >
      <h2 className="text-headline">{children}</h2>
      {action}
    </div>
  )
}

/**
 * Quiet text button for a section's trailing action ("See all", "Copy all"): accent text,
 * pill hover, a 44 px hit area around a compact visual.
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
