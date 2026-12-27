/** The ideas behind the last reels: what a new one should not look like. */
import { lastIdeas } from '@reelforge/core'
import type { Store } from '../contracts.ts'

/** Of the reels worked on last, so many are looked into. */
const LOOKED_AT = 16

export const reelIdeas = (store: Pick<Store, 'listProjects' | 'getProject'>) =>
  lastIdeas(
    store
      .listProjects()
      .slice(0, LOOKED_AT)
      .flatMap(({ id }) => store.getProject(id) ?? []),
  )
