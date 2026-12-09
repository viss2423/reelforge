/**
 * What the host model is told about the reel beyond its length and clip count: the words of
 * the texts already on it (so "change the title" edits one instead of adding another) and
 * the main-track position of the clip selected in the timeline ("this clip").
 */
import { textClips, type Project } from '@reelforge/core'
import { mainMediaClips } from '../panels/model/draft.ts'

export interface ModelReelState {
  texts?: string[]
  selected?: number
}

export const modelReelState = (p: Project, selectedIds: readonly string[]): ModelReelState => {
  const texts = textClips(p)
    .map((c) => c.text.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 20)
  const ids = new Set(selectedIds)
  const at = mainMediaClips(p).findIndex((c) => ids.has(c.id))
  return { ...(texts.length ? { texts } : {}), ...(at >= 0 ? { selected: at + 1 } : {}) }
}
