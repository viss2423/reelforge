import type { TextStyle } from '@reelforge/core'
import { useRef, type CSSProperties, type ReactNode } from 'react'
import { usePacks } from '@/api/queries.ts'
import { fontRequestOf, textPreviewStyle } from './textPreview.ts'
import { useNearViewport, usePackFont } from '@/lib/packFontLoader.ts'

/**
 * Text drawn in a pack TextStyle (template cards, style tiles). Renders in the system font
 * first; the style's own face is fetched only once the text is near the viewport.
 */
export function PackText({
  textStyle,
  scale,
  fallback,
  className,
  ariaHidden,
  children,
}: {
  textStyle: TextStyle | undefined
  scale: number
  /** Inline style when there is no TextStyle. */
  fallback?: CSSProperties
  className?: string
  /** Decorative text (the control around it carries the name). */
  ariaHidden?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const packs = usePacks().data
  const near = useNearViewport(ref)
  const ready = usePackFont(packs, textStyle && fontRequestOf(textStyle), near)
  return (
    <span
      ref={ref}
      aria-hidden={ariaHidden}
      className={className}
      data-font-ready={textStyle ? String(ready) : undefined}
      style={textStyle ? textPreviewStyle(textStyle, scale, ready) : fallback}
    >
      {children}
    </span>
  )
}
