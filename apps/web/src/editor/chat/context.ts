/**
 * What the chat offers around the current selection and after a reply that did nothing:
 * - `selectionChips`: asks about the selected clip or text ("Slow motion on this clip",
 *   "Move “Day 1” to the top"), phrased so the on-device keyword parser reads them alone;
 * - `alternativeFor`: when chat can't do a request, the tool that does, as one tap
 *   ("Open Stickers").
 */
import type { ChatChip, Clip, Project } from '@reelforge/core'
import { CLIP_PANEL, ROOT_PANEL, type PanelId } from '../panels/panelIds.ts'
import { MAGIC_TOOL_LABELS, manualTool, routeAsk, type MagicToolId } from '../panels/ai/ask.ts'

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** Where the selected clip sits: its track kind and its 1-based number on the main track. */
const place = (p: Project, id: string): { kind: string; n: number } | undefined => {
  for (const t of p.tracks) {
    const i = t.clips.findIndex((c) => c.id === id)
    if (i >= 0) return { kind: t.kind, n: i + 1 }
  }
  return undefined
}

/**
 * Up to four chips about the one selected clip (none without a selection or for clips chat
 * can't address, such as stickers and audio).
 */
export const selectionChips = (p: Project, clip: Clip | undefined): ChatChip[] => {
  if (!clip) return []
  const at = place(p, clip.id)
  if (!at) return []
  if (clip.type === 'text') {
    const words = clip.text.trim().replace(/\s+/g, ' ')
    if (!words) return []
    const query = short(words, 40).replace(/…$/, '')
    const label = short(words, 18)
    return [
      { label: `Move “${label}” to the top`, send: `move the text “${query}” to the top` },
      { label: `Move “${label}” to the bottom`, send: `move the text “${query}” to the bottom` },
      { label: `Remove “${label}”`, send: `remove the text “${query}”` },
    ]
  }
  if (at.kind !== 'main' || (clip.type !== 'video' && clip.type !== 'image')) return []
  const n = at.n
  const out: ChatChip[] = []
  if (clip.type === 'video') {
    out.push(
      { label: 'Slow motion on this clip', send: `slow motion on clip ${n}` },
      { label: 'Speed this clip up', send: `speed up clip ${n}` },
    )
  }
  out.push({ label: 'Shorten this clip', send: `trim clip ${n}` })
  if (n > 1) out.push({ label: 'Move this clip first', send: `move clip ${n} to the start` })
  if (clip.type === 'video') out.push({ label: 'Mute this clip', send: `mute clip ${n}` })
  out.push({ label: 'Remove this clip', send: `remove clip ${n}` })
  return out.slice(0, 4)
}

/** Chips for the selection first, then the reel's own suggestions (no duplicates). */
export const mergeChips = (first: readonly ChatChip[], rest: readonly ChatChip[]): ChatChip[] => {
  const seen = new Set<string>()
  return [...first, ...rest].filter((c) => !seen.has(c.label) && seen.add(c.label))
}

/** A one-tap way to do what chat could not: open the tool that does it. */
export interface Alternative {
  label: string
  /** The panel to open… */
  panel?: PanelId
  /** …or the AI tool to open in the AI panel. */
  aiTool?: MagicToolId
}

/**
 * The tool for a request chat could not do, or undefined. Clip tools (Volume, Fade…) are
 * offered only while a clip that has them is selected.
 */
export const alternativeFor = (request: string, selected?: Clip): Alternative | undefined => {
  const manual = manualTool(request)
  if (manual) {
    const media = selected?.type === 'video' || selected?.type === 'image'
    const sound = selected?.type === 'video' || selected?.type === 'audio'
    switch (manual.what) {
      case 'add stickers':
        return { label: 'Open Stickers', panel: ROOT_PANEL.stickers }
      case 'change fonts or text colours':
        return selected?.type === 'text'
          ? { label: 'Edit this text', panel: CLIP_PANEL.text }
          : { label: 'Open Captions', panel: ROOT_PANEL.captions }
      case 'change the volume':
        return sound ? { label: 'Open Volume', panel: CLIP_PANEL.volume } : undefined
      case 'add fades':
        return sound ? { label: 'Open Fade', panel: CLIP_PANEL.fade } : undefined
      case 'add transitions':
        return media ? { label: 'Open Transition', panel: CLIP_PANEL.transition } : undefined
      case 'crop':
        return media || selected?.type === 'sticker'
          ? { label: 'Open Transform', panel: CLIP_PANEL.transform }
          : undefined
      default:
        return undefined
    }
  }
  const route = routeAsk(request)
  if (route.kind === 'tool')
    return { label: `Open ${MAGIC_TOOL_LABELS[route.id]}`, aiTool: route.id }
  if (route.kind === 'music') return { label: 'Open Audio', panel: ROOT_PANEL.audio }
  if (route.kind === 'autoedit') return { label: 'Open Auto edit', panel: ROOT_PANEL.ai }
  return undefined
}
