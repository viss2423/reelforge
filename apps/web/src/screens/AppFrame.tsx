import { CircleAlert, Clapperboard, Film, Settings, TrendingUp, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { NavLink } from 'react-router'
import { setNotice, useNotice } from '@/app/notice.ts'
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
  /** The screen's main actions, always in thumb reach above the tab bar (phones). */
  dock?: ReactNode
  children: ReactNode
}

const GUTTER =
  'pr-[max(1.25rem,var(--rf-safe-right))] pl-[max(1.25rem,var(--rf-safe-left))] md:pr-[max(2rem,var(--rf-safe-right))] md:pl-[max(2rem,var(--rf-safe-left))]'

/** The standing notice, in a row of its own. */
function NoticeRow() {
  const notice = useNotice()
  if (!notice) return null
  return (
    <div
      role="status"
      data-testid="notice"
      className="mb-4 flex items-center gap-3 rounded-xl bg-surface py-1.5 pr-1 pl-3"
    >
      <CircleAlert size={18} className="shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1 py-1.5">
        <p className="text-small font-medium">{notice.title}</p>
        <p className="text-xs text-muted">{notice.description}</p>
      </div>
      <button
        type="button"
        className="min-h-11 shrink-0 rounded-lg px-3 text-small font-semibold hover:bg-surface-2"
        onClick={() => {
          setNotice(null)
          notice.action.onClick()
        }}
      >
        {notice.action.label}
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        className="grid size-11 shrink-0 place-items-center rounded-lg text-muted hover:text-fg"
        onClick={() => setNotice(null)}
      >
        <X size={16} />
      </button>
    </div>
  )
}

/** Keep navigation outside the scroll area so no project or action is obscured. */
export function AppFrame({ title, actions, logo = false, dock, children }: AppFrameProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="hidden border-b border-line pt-safe md:block">
        <div className={cn('mx-auto flex max-w-6xl items-center justify-between gap-6', GUTTER)}>
          <div className="flex items-center gap-2 font-display text-headline font-bold">
            <Logo className="h-8 w-auto" />
            ReelForge
          </div>
          <nav aria-label="Main" className="flex gap-6">
            {NAV.map(({ to, label, end, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  cn(
                    'pressable flex h-16 items-center gap-2 border-b-2 text-small font-medium',
                    isActive
                      ? 'border-accent-line text-fg'
                      : 'border-transparent text-muted hover:text-fg',
                  )
                }
              >
                <Icon size={17} strokeWidth={1.75} aria-hidden />
                {label}
              </NavLink>
            ))}
          </nav>
        </div>
      </div>
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-safe md:pt-0">
        <div className={cn('mx-auto max-w-6xl pb-8 md:pb-16', GUTTER)}>
          <header className="flex flex-wrap items-center gap-x-3 gap-y-3 pt-2 pb-4 md:pt-9 md:pb-6 short-wide:pt-3 short-wide:pb-3">
            {logo && <Logo className="h-8 w-auto md:hidden" />}
            <h1 className="min-w-0 flex-1 text-display" aria-label={logo ? title : undefined}>
              {logo ? (
                <>
                  <span className="font-display text-[1.625rem] font-bold tracking-[-.045em] md:hidden">
                    ReelForge
                  </span>
                  <span className="hidden md:inline">{title}</span>
                </>
              ) : (
                title
              )}
            </h1>
            {actions}
          </header>
          <NoticeRow />
          {children}
        </div>
      </main>
      {dock && (
        <div className={cn('shrink-0 border-t border-line bg-canvas py-2 md:hidden', GUTTER)}>
          {dock}
        </div>
      )}
      <nav
        aria-label="Main"
        className={cn(
          'grid shrink-0 grid-cols-4 bg-canvas pr-[var(--rf-safe-right)] pb-safe pl-[var(--rf-safe-left)] md:hidden',
          !dock && 'border-t border-line',
        )}
      >
        {NAV.map(({ to, label, end, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            aria-label={label}
            className={({ isActive }) =>
              cn(
                'pressable flex min-h-13 flex-col items-center justify-center gap-0.5 text-label font-medium',
                isActive ? 'text-accent' : 'text-muted hover:text-fg',
              )
            }
          >
            <span className="grid h-7 w-12 place-items-center rounded-full [a[aria-current=page]_&]:bg-accent-soft">
              <Icon size={20} strokeWidth={1.8} aria-hidden />
            </span>
            {label}
          </NavLink>
        ))}
      </nav>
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
      className={cn(className ?? 'mt-8', 'mb-3 flex min-h-8 items-center justify-between gap-3')}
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
