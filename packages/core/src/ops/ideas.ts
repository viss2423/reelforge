/** The ideas behind the automatic edits of a reel, kept in the reel itself (schema: `ideas`). */
import type { Project } from '../schema.ts'

const MOST = 12
/** An edit that follows a format or an order, and no idea of its own. */
const NONE = 'cut'

/** Called by every automatic edit, with the idea it was made from. */
export function noteIdea(p: Project, idea: string | undefined): void {
  if (!idea && !p.ideas) return
  const now = idea ?? NONE
  const had = [now, ...ideasOf(p).filter((x) => x !== now)].slice(0, MOST)
  p.ideas = { had, at: new Date().toISOString() }
}

/**
 * The ideas this reel has had, newest first. One from before they were noted tells the one that
 * can be seen in it: only a handmade reel has paper.
 */
export const ideasOf = (p: Project): string[] => {
  if (p.ideas) return [...p.ideas.had]
  const paper = p.tracks.some((t) =>
    t.clips.some((c) => 'assetId' in c && c.assetId?.startsWith('paper-')),
  )
  return paper ? ['collage'] : []
}

/**
 * Of the last reels with an automatic edit, newest first, the idea each has now. Read out of the
 * reels themselves it holds for what the host made, what a phone edited and what was undone.
 */
export const lastIdeas = (reels: readonly Project[], most = 6): { id: string; idea: string }[] =>
  reels
    .flatMap((p) =>
      ideasOf(p)
        .slice(0, 1)
        .map((idea) => ({ id: p.id, idea, at: p.ideas?.at ?? p.createdAt })),
    )
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, most)
    .map(({ id, idea }) => ({ id, idea }))
