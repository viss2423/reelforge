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
  /** Show the ReelForge mark before the title (Home only). */
  logo?: boolean
  children: ReactNode
}

const GUTTER =
  'pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] md:px-6'

/**
 * Chrome for the non-editor screens: a calm header, a standard labelled tab bar on phones
 * and the same links as a slim top nav on wider screens. Content scrolls inside so the bars
 * never move, and is padded so nothing hides behind the tab bar.
 */
export function AppFrame({ title, actions, logo = false, children }: AppFrameProps) {
  return (
    <div className="relative flex h-full flex-col">
      <header className="shrink-0 bg-canvas pt-safe md:border-b md:border-line">
        <div className={cn('mx-auto flex h-14 max-w-6xl items-center gap-2.5 md:h-16', GUTTER)}>
          {logo && <Logo className="size-7 shrink-0 md:hidden" />}
          <Logo className="hidden size-7 shrink-0 md:block" />
          <h1 className="min-w-0 flex-1 truncate text-title">{title}</h1>
          <nav aria-label="Main" className="hidden items-center gap-0.5 md:flex">
            {NAV.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  cn(
                    'flex h-9 items-center gap-2 rounded-lg px-3 text-small font-medium transition-colors duration-150',
                    isActive
                      ? 'bg-surface-3 text-fg'
                      : 'text-muted hover:bg-surface-2 hover:text-fg',
                  )
                }
              >
                <Icon size={16} strokeWidth={1.75} aria-hidden />
                {label}
              </NavLink>
            ))}
          </nav>
          {actions && <div className="flex shrink-0 items-center gap-1 md:ml-2">{actions}</div>}
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className={cn('mx-auto max-w-6xl pb-8 md:pb-12', GUTTER)}>{children}</div>
      </main>
      <nav
        aria-label="Main"
        className="flex shrink-0 border-t border-line bg-surface pb-safe pl-safe pr-safe md:hidden"
      >
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              cn(
                'flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-label font-medium transition-colors duration-150',
                isActive ? 'text-fg' : 'text-muted hover:text-fg',
              )
            }
          >
            <Icon size={24} strokeWidth={1.75} aria-hidden className="shrink-0" />
            <span className="truncate">{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

/** Section heading used across screens: sentence case, 17/600. */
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
      className={cn(className ?? 'mt-7', 'mb-3 flex min-h-8 items-center justify-between gap-3')}
    >
      <h2 className="text-headline">{children}</h2>
      {action}
    </div>
  )
}
