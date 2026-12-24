/**
 * Cut-outs for Auto edit: the clearest photos of a reel get their subject separated on the host
 * (the `matte` job, kept with the photo), so an edit can set the title behind somebody or let
 * them step into the shot before. The host does one AI job at a time, so this comes after
 * everything the edit itself needs, and no edit waits for it: the next version has them.
 */
import type { Asset } from '@reelforge/core'
import { api } from '@/api/index.ts'

/** A reel has one or two ideas: more cut-outs than this are never used. */
const MOST = 2

/** The photos worth cutting out, clearest first; the opening one leads, the title is on it. */
export const worthCutting = (photos: readonly Asset[]): string[] =>
  photos
    .flatMap((a, i) => {
      const s = a.subject
      if (a.kind !== 'image' || !s || a.matte?.status === 'processing') return []
      const thing = s.source === 'face' || !!s.labels?.length
      const area = s.w * s.h
      if (!thing || area < 0.06 || area > 0.8 || s.faces > 2) return []
      return [{ a, score: s.confidence + (i === 0 ? 0.5 : 0) }]
    })
    .toSorted((x, y) => y.score - x.score)
    .slice(0, MOST)
    .flatMap(({ a }) => (a.matte ? [] : [a.id]))

/** Asks for the cut-outs; they arrive on the photos. Without them an edit just has none. */
export const cutOutSubjects = (projectId: string, photos: readonly Asset[]): void => {
  for (const assetId of worthCutting(photos))
    void api
      .createJob({ kind: 'matte', assetId, projectId, payload: { assetId, model: 'auto' } })
      .catch(() => undefined)
}
