/**
 * Photos from before their size was read as they are seen (probe.ts): the ones a phone keeps on
 * their side were taken for landscapes, and shown squashed in exports, lists and the timeline.
 * Done once, when the server starts, photo by photo: what is done is not done again after a
 * restart. The files that were uploaded are only read.
 */
import { isMade, reshapePhoto, type Asset } from '@reelforge/core'
import type { DataPaths, Store } from '../contracts.ts'
import { assetFile } from '../paths.ts'
import { projectAssetIds } from '../render/assets.ts'
import { forgetCopies } from './photo.ts'
import { readMediaInfo, seenAs, writeMediaInfo } from './probe.ts'
import { photoHead } from './taken.ts'

/** Set when all have been looked at. */
export const UPRIGHT_KEY = 'media.upright'

export interface UprightDeps {
  store: Store & { transaction<T>(fn: () => T): T }
  paths: DataPaths
  ffprobe: string
  /** The poster and the picture in the timeline are made again; `anew`: all that was read, too. */
  remake: (id: string, anew: boolean) => void
  onProject: (id: string, revision: number) => void
  warn: (err: unknown, id: string) => void
}

const rightPhoto = async (d: UprightDeps, asset: Asset): Promise<boolean> => {
  const { store, paths } = d
  const file = assetFile(paths, asset, 'original')
  const info = await readMediaInfo(paths, asset.id)
  const head = await photoHead(file)
  const seen = { ...info, ...(await seenAs(d.ffprobe, file, info, head, {})) }
  const { width, height } = seen
  if (!width || !height || (asset.width === width && asset.height === height)) return false
  // Of a HEIC only a corner was shown: everything that was made of it is of that corner.
  const anew = seen.tiles !== undefined && info.tiles === undefined
  if (anew) await forgetCopies(paths, asset.id)
  await writeMediaInfo(paths, asset.id, seen)
  const saved = store.transaction(() => {
    const now = store.getAsset(asset.id)
    if (!now) return []
    // (Not ready: what a phone fetches meanwhile is not kept.)
    store.patchAsset(asset.id, { width, height, rotation: 0, thumbnails: 'pending' })
    const was = now.width && now.height ? { width: now.width, height: now.height } : undefined
    return store.listProjects().flatMap(({ id }) => {
      const p = store.getProject(id)
      if (!was || !p || !projectAssetIds(p).has(asset.id)) return []
      if (!reshapePhoto(p, asset.id, was, { width, height })) return []
      return [{ id, revision: store.saveProject(p, p.revision) }]
    })
  })
  d.remake(asset.id, anew)
  for (const { id, revision } of saved) d.onProject(id, revision)
  return true
}

/** Tells how many photos were turned. */
export const uprightPhotos = async (d: UprightDeps): Promise<number> => {
  if (d.store.getSetting(UPRIGHT_KEY)) return 0
  let turned = 0
  for (const a of d.store.listAssets()) {
    // Videos were measured as they are seen, and turned once more by whoever read that.
    if (a.kind === 'video' && a.rotation) d.store.patchAsset(a.id, { rotation: 0 })
    if (a.kind !== 'image' || isMade(a) || !a.width) continue
    try {
      // oxlint-disable-next-line no-await-in-loop
      if (await rightPhoto(d, a)) turned++
    } catch (err) {
      d.warn(err, a.id)
    }
  }
  d.store.setSetting(UPRIGHT_KEY, 1)
  return turned
}
