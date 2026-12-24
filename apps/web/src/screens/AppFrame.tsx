import { CircleAlert, X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { NavLink } from 'react-router'
import { setNotice, useNotice } from '@/app/notice.ts'
import { cn } from '@/lib/cn.ts'
import { Logo } from './Logo.tsx'

const NAV = [
  { to: '/', label: 'Reels', end: true },
  { to: '/trending', label: 'Trending', end: false },
  { to: '/exports', label: 'Exports', end: false },
  { to: '/settings', label: 'Settings', end: false },
] as const

export interface AppFrameProps {
  title: string
  /** Right side of the header. */
  actions?: ReactNode
  /** Show the ReelForge mark before the title on phones (Home only). */
  logo?: boolean
  /** A picture that starts the page: it runs to the top edge, under the clock (phones). */
  hero?: ReactNode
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
      className="mb-4 flex items-center gap-3 bg-surface-2 py-1.5 pr-1 pl-3"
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

/** The dark strip behind the clock (styles.css) steps aside while the hero is under it. */
function useBleed(on: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!on || !el || typeof IntersectionObserver === 'undefined') return
    const html = document.documentElement
    const io = new IntersectionObserver(([e]) => {
      html.toggleAttribute('data-bleed', e?.isIntersecting ?? false)
    })
    io.observe(el)
    return () => {
      io.disconnect()
      html.removeAttribute('data-bleed')
    }
  }, [on])
  return ref
}

/** Keep navigation outside the scroll area so no project or action is obscured. */
export function AppFrame({ title, actions, logo = false, hero, dock, children }: AppFrameProps) {
  const bleed = useBleed(!!hero)
  const header = (
    <header
      className={cn(
        'mx-auto flex max-w-6xl items-center gap-3',
        GUTTER,
        hero
          ? 'h-14 md:pr-12!'
          : 'min-h-14 pt-1 pb-4 md:pt-9 md:pb-7 short-wide:pt-3 short-wide:pb-3',
      )}
    >
      {logo && <Logo className="h-7 w-auto md:hidden" />}
      <h1 className="min-w-0 flex-1 text-display" aria-label={logo ? title : undefined}>
        {logo ? <span className={cn('hidden', !hero && 'md:inline')}>{title}</span> : title}
      </h1>
      {actions}
    </header>
  )
  return (
    <div className="flex h-full flex-col">
      <div data-theme="dark" className="hidden bg-canvas pt-safe text-fg md:block">
        <div className={cn('mx-auto flex max-w-6xl items-center justify-between gap-6', GUTTER)}>
          <div className="flex items-center gap-3 font-display text-headline">
            <Logo className="h-6 w-auto" />
            ReelForge
          </div>
          <nav aria-label="Main" className="flex gap-8">
            {NAV.map(({ to, label, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  cn(
                    'pressable flex h-16 items-center text-body',
                    isActive ? 'font-semibold text-fg' : 'font-medium text-muted hover:text-fg',
                  )
                }
              >
                {label}
              </NavLink>
            ))}
          </nav>
        </div>
      </div>
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {hero ? (
          <div data-theme="dark" className="bg-canvas text-fg">
            <div className="relative md:mx-auto md:max-w-6xl md:px-8">
              {/* Seen by the observer above: gone once the picture is about to leave the clock. */}
              <div
                ref={bleed}
                aria-hidden
                className="pointer-events-none absolute inset-x-0 top-0 bottom-[var(--rf-bar-top)]"
              />
              {hero}
              <div className="absolute inset-x-0 top-0 pt-safe md:pt-2">{header}</div>
            </div>
          </div>
        ) : (
          // The title sits on black like the clock above it, in both themes.
          <div data-theme="dark" className="bg-canvas pt-safe text-fg md:pt-0">
            {header}
          </div>
        )}
        <div className={cn('mx-auto max-w-6xl pb-8 md:pt-6 md:pb-16', !hero && 'pt-5', GUTTER)}>
          <NoticeRow />
          {children}
        </div>
      </main>
      {dock && <div className={cn('shrink-0 bg-canvas pt-3 md:hidden', GUTTER)}>{dock}</div>}
      <nav
        aria-label="Main"
        className={cn(
          'flex shrink-0 justify-between bg-canvas px-2.5 pb-safe md:hidden',
          !dock && 'border-t border-line',
        )}
      >
        {NAV.map(({ to, label, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              cn(
                'pressable flex min-h-12 min-w-14 items-center justify-center px-2.5 text-[0.9375rem]',
                isActive ? 'font-semibold text-fg' : 'font-medium text-muted hover:text-fg',
              )
            }
          >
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
        'pressable relative -mr-2.5 flex h-8 items-center gap-1.5 rounded-md px-2.5 text-small hover:bg-surface-2',
        'before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[""]',
        tone === 'accent' ? 'font-semibold text-fg' : 'font-medium text-muted hover:text-fg',
      )}
    >
      {children}
    </button>
  )
}

/** A group of rows on the page itself, separated by hairlines: no box around them. */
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
    <Tag {...rest} className={cn('flex flex-col [&>*+*]:hairline-t', className)}>
      {children}
    </Tag>
  )
}
