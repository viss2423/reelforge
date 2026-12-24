import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useBackCloses } from '@/lib/back.ts'
import { cn } from '@/lib/cn.ts'
import { useIsDesktop } from '@/lib/useMediaQuery.ts'
import { IconButton } from './IconButton.tsx'
import { Sheet } from './Sheet.tsx'

export interface DialogProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  className?: string
  /** Prevents closing via Escape/backdrop (e.g. while a request is running). */
  locked?: boolean
}

/**
 * Centered modal built on native `<dialog>`: the browser provides the top layer, focus
 * trapping, inert background and Escape handling for free.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  className,
  locked,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useBackCloses(open, locked ? undefined : onClose)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open && !el.open) {
      if (typeof el.showModal === 'function') el.showModal()
      else el.setAttribute('open', '')
    } else if (!open && el.open) {
      el.close()
    }
  }, [open])

  // In the body, not where it was opened: the editor's top bar is black in both themes.
  return createPortal(
    <dialog
      ref={ref}
      aria-label={title}
      className={cn(
        'm-auto w-[min(92vw,32rem)] max-h-[88vh] overflow-hidden rounded-sheet bg-surface p-0 text-fg shadow-pop backdrop:bg-scrim',
        className,
      )}
      onCancel={(e) => {
        e.preventDefault()
        if (!locked) onClose()
      }}
      onClick={(e) => {
        // Clicks on the ::backdrop target the dialog element itself.
        if (e.target === e.currentTarget && !locked) onClose()
      }}
    >
      {open && (
        <div className="flex max-h-[88vh] flex-col">
          <header className="flex items-start gap-3 px-6 pt-6 pb-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-title">{title}</h2>
              {description && <p className="mt-1 text-small text-muted">{description}</p>}
            </div>
            <IconButton
              label="Close"
              icon={<X size={20} />}
              onClick={onClose}
              disabled={locked}

              className="-mt-2.5 -mr-2.5"
            />
          </header>
          <div className={cn('min-h-0 flex-1 overflow-y-auto px-6', footer ? 'pb-4' : 'pb-6')}>
            {children}
          </div>
          {footer && <footer className="flex gap-2 px-6 pt-2 pb-6">{footer}</footer>}
        </div>
      )}
    </dialog>,
    document.body,
  )
}

/** Dialog on desktop, bottom sheet on phones (sized to its content unless `fit` is false). */
export function AdaptiveModal(
  props: DialogProps & { snapPoints?: readonly number[]; fit?: boolean },
) {
  const desktop = useIsDesktop()
  if (desktop) return <Dialog {...props} />
  const { open, onClose, title, description, children, footer, locked, snapPoints, className } =
    props
  const fit = props.fit ?? true
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      dismissible={!locked}
      snapPoints={snapPoints ?? [0.88]}
      fit={fit}
      {...(className ? { className } : {})}
    >
      <div className="px-5 pb-5">
        {description && <p className="mb-3 text-small text-muted">{description}</p>}
        {children}
      </div>
      {footer && (
        <div className="sticky bottom-0 flex gap-2 bg-surface px-5 pt-2 pb-4">{footer}</div>
      )}
    </Sheet>
  )
}
