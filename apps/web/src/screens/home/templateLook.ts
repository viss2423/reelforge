/**
 * What a template card looks like without a rendered thumbnail: its own hook text in its
 * own text/caption style. The picture under it is one of the person's own (Templates.tsx).
 * Pure, so cards stay cheap to render.
 */
import type { TemplatePreset, TextStyle } from '@reelforge/core'
import type { Packs } from '@/api/schemas.ts'

export interface TemplateLook {
  /** The template's opening text, else its name. */
  hook: string
  /** Style of that text (pack text preset, else the caption style's base). */
  style: TextStyle | undefined
}

const presetStyle = (packs: Packs | undefined, ref: string | undefined) => {
  if (!packs || !ref) return undefined
  const [packId, id] = ref.split('/')
  const m = packs.manifests.find((p) => p.id === packId)
  return {
    text: m?.textPresets.find((t) => t.id === id)?.style,
    caption: m?.captionStyles.find((c) => c.id === id)?.style,
  }
}

export const templateLook = (
  template: TemplatePreset,
  packs: Packs | undefined,
): TemplateLook => {
  const slot = template.slots.find((s) => s.text?.text.trim())
  const textStyle = presetStyle(packs, slot?.text?.preset)?.text
  const caption = presetStyle(packs, template.captionStyle)?.caption
  const style = textStyle ?? caption?.base

  return { hook: slot?.text?.text.trim() || template.name, style }
}
