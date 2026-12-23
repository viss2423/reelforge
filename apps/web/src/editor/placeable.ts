import type { Asset } from '@reelforge/core'

/** True once the host has probed the asset enough to place it on a timeline. */
export const isAssetPlaceable = (a: Asset): boolean =>
  a.kind === 'image' || (a.duration !== undefined && a.duration > 0)
