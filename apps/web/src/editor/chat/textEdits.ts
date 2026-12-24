/**
 * Chat edits of the text on the reel: a text added where it fits (a free slot, else in
 * place of the text it would cover), texts moved or resized, the caption style changed to
 * the next one in the gallery. Plus the facts about the reel the chat suggests and asks from.
 */
import {
  describePlaced,
  HOOK_WINDOW,
  moveTextInTime,
  OpError,
  reoriginate,
  signLook,
  putText,
  placeTexts,
  reelLength,
  textClips,
  textsMatching,
  TEXT_Y,
  type Asset,
  type ChatIntent,
  type Project,
  type ReelFacts,
  type TextClip,
} from '@reelforge/core'
import type { Packs } from '@/api/schemas.ts'
import { catalog } from '../panels/model/catalog.ts'
import { isVideo, mainMediaClips } from '../panels/model/draft.ts'
import { applyTextPreset } from '../panels/model/edits.ts'
import { applyCaptionStyle } from '../panels/model/transcript.ts'
import { musicClips } from '../panels/ai/flows.ts'
import { hookPreset } from '../panels/ai/llmtools.ts'

/** A text starting this close to 0 holds the opening slot. */
const OPENING = 1_000_000

/** What the chat knows about the reel (for the chips and the clarifying questions). */
export const reelFacts = (p: Project, assets: Readonly<Record<string, Asset>>): ReelFacts => {
  const main = mainMediaClips(p)
  return {
    clips: main.length,
    photos: main.filter((c) => c.type === 'image').length,
    videos: main.filter(isVideo).length,
    texts: textClips(p).map((c) => c.text),
    captions: !!p.captions?.words.length,
    music: musicClips(p).length > 0,
    speech: main.some((c) => isVideo(c) && !c.audio.muted && assets[c.assetId]?.hasAudio !== false),
  }
}

/** The texts "the title" / "the titles" mean: one title is the opening text, not the end card. */
export const titlesFor = (d: Project, request: string): TextClip[] => {
  const all = textsMatching(d)
  if (!/\b(title|heading|headline|hook)\b/i.test(request)) return all
  const opening = all.find((c) => c.start < HOOK_WINDOW) ?? all[0]
  return opening ? [opening] : []
}

/**
 * What a size ask resizes: the one the request named when the reel has it, else whichever
 * of titles and captions the reel has ("bigger captions" on a reel with only a title means
 * the title). Throws when it has neither.
 */
export const sizeTarget = (
  d: Project,
  i: Extract<ChatIntent, { kind: 'captionSize' }>,
): 'titles' | 'captions' => {
  const titles = textClips(d).length > 0
  const captions = !!d.captions?.words.length
  if (!titles && !captions)
    throw new OpError(
      'no_text',
      'There is no text or captions yet. Try “add captions” or “add a title”',
    )
  if (i.target === 'titles') return titles ? 'titles' : 'captions'
  if (i.target === 'captions') return captions ? 'captions' : 'titles'
  return captions ? 'captions' : 'titles'
}

/** The slot a text goes in when the request did not say: the opening if free, else the end. */
const freeSlot = (d: Project): 'start' | 'end' => {
  const texts = textClips(d)
  if (!texts.some((c) => c.start < OPENING)) return 'start'
  const length = reelLength(d)
  const tail = Math.max(0, length - 3_000_000)
  return texts.some((c) => c.start + c.duration > tail) ? 'start' : 'end'
}

/** "Change the title to X", "X instead of the old text": a new text takes the old one's place. */
export const replacesText = (request: string): boolean =>
  /\b(?:chang\w*|replac\w*|swap\w*|switch\w*|instead|rewrit\w*|reword\w*|renam\w*|updat\w*)\b/i.test(
    request.replace(/["“][^"”]*["”]/g, ''),
  )

/**
 * Adds a text (styled as a title from the packs when new); returns the change line. The texts
 * that are there stay, unless the request is to change one.
 */
export const addTextRecipe = (
  d: Project,
  text: string,
  at: 'start' | 'end' | undefined,
  packs: Packs | undefined,
  replace = false,
): string => {
  const where = at ?? freeSlot(d)
  const placed = putText(d, {
    text,
    at: where,
    y: where === 'start' ? TEXT_Y.top : TEXT_Y.middle,
    beside: !replace,
  })
  // Asked for in the chat: a later Auto edit replaces only its own texts, never this one.
  reoriginate(placed.clip, 'chat')
  if (!placed.replaced.length) {
    const y = placed.clip.transform.y.value
    const presets = catalog(packs, 'textPresets')
    const title =
      where === 'start'
        ? hookPreset(packs)
        : (presets.find((c) => c.item.tags.includes('title')) ?? presets[0])
    if (title) applyTextPreset(d, placed.clip.id, title.item, title.ref)
    placed.clip.transform.y.value = y
    signLook(placed.clip)
  }
  return describePlaced(placed, where)
}

/** Moves the texts a request names (or the captions); returns the change lines. */
export const moveTexts = (d: Project, i: Extract<ChatIntent, { kind: 'textMove' }>): string[] => {
  if (i.captions) {
    const c = d.captions
    if (!c?.words.length)
      throw new OpError('no_captions', 'There are no captions yet. Say “add captions” first')
    const y = TEXT_Y[i.to as keyof typeof TEXT_Y]
    if (c.style.y === y) return [`The captions are already at the ${i.to}`]
    c.style.y = y
    return [`Captions moved to the ${i.to}`]
  }
  const clips = textsMatching(d, i.query)
  if (i.to === 'start' || i.to === 'end') {
    if (clips.length > 1)
      throw new OpError('several', `Only one text can go at the ${i.to}: name it in quotes`)
    return [moveTextInTime(d, clips[0]!, i.to)]
  }
  const lines = placeTexts(clips, i.to)
  return lines.length ? lines : [`The text is already at the ${i.to}`]
}

/** Switches the captions to the next style of the gallery; returns the change line. */
export const nextCaptionStyle = (d: Project, packs: Packs | undefined): string => {
  if (!d.captions?.words.length)
    throw new OpError('no_captions', 'There are no captions yet. Say “add captions” first')
  const styles = catalog(packs, 'captionStyles')
  if (!styles.length) throw new OpError('no_styles', 'No caption styles are available right now')
  const at = styles.findIndex((s) => s.ref === d.captions!.styleRef)
  const next = styles[(at + 1) % styles.length]!
  applyCaptionStyle(d, next.item.style, next.ref)
  return `Caption style: ${next.item.name}`
}
