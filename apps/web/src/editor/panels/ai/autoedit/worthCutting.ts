import { canCutOut, type Asset } from '@reelforge/core'

/** What most ideas can use; a handmade reel asks the host for more itself (`/api/papers`). */
const MOST = 2

/** The photos worth cutting out, clearest first; the opening one leads, the title is on it. */
export const worthCutting = (photos: readonly Asset[]): string[] =>
  photos
    .flatMap((a, i) => {
      const s = a.subject
      if (a.kind !== 'image' || !s || a.matte?.status === 'processing') return []
      if (!canCutOut(s)) return []
      return [{ a, score: s.confidence + (i === 0 ? 0.5 : 0) }]
    })
    .toSorted((x, y) => y.score - x.score)
    .slice(0, MOST)
    .flatMap(({ a }) => (a.matte ? [] : [a.id]))
