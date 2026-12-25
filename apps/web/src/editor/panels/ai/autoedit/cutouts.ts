/**
 * Cut-outs for Auto edit: the clearest photos of a reel get their subject separated on the host
 * (the `matte` job, kept with the photo), so an edit can set the title behind somebody or let
 * them step into the shot before. The host does one AI job at a time, so this comes after
 * everything the edit itself needs, and no edit waits for it: the next version has them.
 */
import type { Asset } from '@reelforge/core'
import { api } from '@/api/index.ts'
import { worthCutting } from './worthCutting.ts'

export { worthCutting }

/** Asks for the cut-outs; they arrive on the photos. Without them an edit just has none. */
export const cutOutSubjects = (projectId: string, photos: readonly Asset[]): void => {
  for (const assetId of worthCutting(photos))
    void api
      .createJob({ kind: 'matte', assetId, projectId, payload: { assetId, model: 'auto' } })
      .catch(() => undefined)
}
