/**
 * CSS previews of text/caption styles for gallery tiles, template cards and the font list.
 * Pack fonts load on demand (see `lib/packFontLoader.ts`): a preview renders in the system
 * font until its own face has loaded, so pass `fontReady` from `usePackFont`.
 */
import type { TextStyle } from '@reelforge/core'
import type { CSSProperties } from 'react'
import type { FontRequest } from '@/lib/packFontLoader.ts'

/** The pack face a style renders in. */
export const fontRequestOf = (s: TextStyle): FontRequest => ({
  family: s.fontFamily,
  weight: s.fontWeight,
  italic: s.italic,
})

/** Font families every install ships (shared convention), used before packs load. */
export const FALLBACK_FAMILIES = [
  'Anton',
  'Archivo Black',
  'Bangers',
  'Bebas Neue',
  'Caveat',
  'Covered By Your Grace',
  'DM Mono',
  'Instrument Serif',
  'Inter',
  'Lilita One',
  'Montserrat',
  'Oswald',
  'Pacifico',
  'Permanent Marker',
  'Playfair Display',
  'Poppins',
  'Roboto',
  'Rubik',
] as const

/**
 * Inline style approximating a TextStyle at `scale` (1 = canvas px). Stroke uses
 * paint-order so the outline sits behind the fill, as libass renders it. Until
 * `fontReady`, the family is left out (system font) so the browser doesn't fetch it.
 */
export const textPreviewStyle = (
  s: TextStyle,
  scale: number,
  fontReady: boolean,
): CSSProperties => ({
  fontFamily: fontReady ? `"${s.fontFamily}", system-ui, sans-serif` : 'system-ui, sans-serif',
  fontWeight: s.fontWeight,
  fontStyle: s.italic ? 'italic' : 'normal',
  fontSize: Math.max(8, s.fontSize * scale),
  lineHeight: s.lineHeight,
  letterSpacing: s.letterSpacing * scale,
  textTransform: s.uppercase ? 'uppercase' : 'none',
  textAlign: s.align,
  color: s.color,
  WebkitTextStroke:
    s.strokeWidth > 0
      ? `${Math.max(0.5, s.strokeWidth * scale * 2)}px ${s.strokeColor}`
      : undefined,
  paintOrder: 'stroke fill',
  textShadow:
    s.shadowBlur > 0 || s.shadowX !== 0 || s.shadowY !== 0
      ? `${s.shadowX * scale}px ${s.shadowY * scale}px ${s.shadowBlur * scale}px ${s.shadowColor}`
      : undefined,
  backgroundColor: s.backgroundColor,
  padding: s.backgroundColor
    ? `${s.backgroundPadding * scale * 0.5}px ${s.backgroundPadding * scale}px`
    : undefined,
  borderRadius: s.backgroundColor ? s.backgroundRadius * scale : undefined,
  overflowWrap: 'anywhere',
})
