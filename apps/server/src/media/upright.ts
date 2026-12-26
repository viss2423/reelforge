/**
 * Photos from before their size was read as they are seen (probe.ts): the ones a phone keeps on
 * their side were taken for landscapes, and shown squashed in exports, lists and the timeline.
 * Done once, when the server starts, all of them together: one that is stopped half-way begins
 * again, and one photo that cannot be read just then is tried at the next start. The files that were uploaded are only read.
 */
import { isMade, reshapePhoto, type Asset, type Project } from '@reelforge/core'
import type { DataPaths, Store } from '../contracts.ts'
import { assetFile } from '../paths.ts'
import { forgetCopies } from './photo.ts'
import { readMediaInfo, seenAs, writeMediaInfo } from './probe.ts'
import { photoHead } from './taken.ts'

/** `{ left: [] }` when all are done, else those that could not be read yet. */
export const UPRIGHT_KEY = 'media.upright'
/** Starts at which one that cannot be read is tried again. A broken one is not tried forever. */
const TRIES = 5

interface Progress {
  /** Photos still to be read; undefined: all of them. */
  left?: string[]
  tries: number
}

export interface UprightDeps {
  store: Store & { transaction<T>(fn: () => T): T }
  paths: DataPaths
  ffprobe: string
  /** The poster and the picture in the timeline are made again; `anew`: all that was read, too. */
  remake: (id: string, anew: boolean) => void
  onProject: (id: string, revision: number) => void
  /** In the same transaction: a reel went from one revision to another, by `fix`. */
  onReel?: (id: string, from: number, to: number, fix: (p: Project) => unknown) => void
  warn: (err: unknown, id: string) => void
}

interface Turned {
  asset: Asset
  size: { width: number; height: number }
  /** Of a HEIC only a corner was shown: everything that was made of it is of that corner. */
  anew: boolean
}

/** Its size as it is seen, where the library has another one. */
const turnedPhoto = async (d: UprightDeps, asset: Asset): Promise<Turned | undefined> => {
  const file = assetFile(d.paths, asset, 'original')
  const info = await readMediaInfo(d.paths, asset.id)
  const seen = {
    ...info,
    ...(await seenAs(d.ffprobe, file, info, await photoHead(file), { strict: true })),
  }
  const { width, height } = seen
  if (!width || !height || (asset.width === width && asset.height === height)) return undefined
  const anew = seen.tiles !== undefined
  if (anew) await forgetCopies(d.paths, asset.id)
  await writeMediaInfo(d.paths, asset.id, seen)
  return { asset, size: { width, height }, anew }
}

/** Tells how many photos were turned. */
export const uprightPhotos = async (d: UprightDeps): Promise<number> => {
  const { store } = d
  const last = store.getSetting<Progress>(UPRIGHT_KEY)
  if (last?.left && (!last.left.length || last.tries >= TRIES)) return 0
  const turned: Turned[] = []
  const left: string[] = []
  for (const a of store.listAssets()) {
    if (last?.left && !last.left.includes(a.id)) continue
    // Videos were measured as they are seen, and turned once more by whoever read that.
    if (a.kind === 'video' && a.rotation) store.patchAsset(a.id, { rotation: 0 })
    if (a.kind !== 'image' || isMade(a) || !a.width) continue
    try {
      // oxlint-disable-next-line no-await-in-loop
      const t = await turnedPhoto(d, a)
      if (t) turned.push(t)
    } catch (err) {
      left.push(a.id)
      d.warn(err, a.id)
    }
  }
  // All or nothing, so that no reel is laid out for a size that is not the photo's.
  const saved = store.transaction(() => {
    const now = turned.filter((t) => store.getAsset(t.asset.id))
    // (Not ready: what a phone fetches meanwhile is not kept.)
    for (const { asset, size } of now)
      store.patchAsset(asset.id, { ...size, rotation: 0, thumbnails: 'pending' })
    const fix = (p: Project): boolean => {
      let changed = false
      for (const { asset, size } of now) {
        const was = { width: asset.width!, height: asset.height || asset.width! }
        changed = reshapePhoto(p, asset.id, was, size) || changed
      }
      return changed
    }
    const reels = store.listProjects().flatMap(({ id }) => {
      const p = store.getProject(id)
      if (!p) return []
      const from = p.revision
      if (!fix(p)) return []
      // (Its date stays: nobody has worked on it.)
      const revision = store.saveProject(p, from)
      d.onReel?.(id, from, revision, fix)
      return [{ id, revision }]
    })
    for (const t of now) d.remake(t.asset.id, t.anew)
    store.setSetting<Progress>(UPRIGHT_KEY, { left, tries: (last?.tries ?? 0) + 1 })
    return reels
  })
  for (const { id, revision } of saved) d.onProject(id, revision)
  return turned.length
}
