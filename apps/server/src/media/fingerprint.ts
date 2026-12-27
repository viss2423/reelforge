/**
 * Full-file fingerprints from core's `fingerprintPlan`. The web app hashes the same bytes, so a
 * file that is already in the library is reused without sending a chunk; files that arrive
 * without one (older clients, plain-HTTP pages without WebCrypto) are recognised when the
 * upload completes.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import {
  fingerprintPlan,
  isMade,
  PHOTO_HEAD,
  pictureFingerprintPlan,
  type Asset,
  type FingerprintPlan,
} from '@reelforge/core'
import type { DataPaths } from '../contracts.ts'
import type { SqliteStore } from '../db/store.ts'
import { assetFile } from '../paths.ts'

/** Fingerprint of a file of `size` bytes on disk. */
export const fileFingerprint = (file: string, size: number): Promise<string> =>
  hashed(file, fingerprintPlan(size))

/** Of the picture of a photo, whatever was written into its notes when it was picked. */
export const pictureFingerprint = async (
  file: string,
  size: number,
): Promise<string | undefined> => {
  const fh = await open(file, 'r')
  const head = Buffer.alloc(Math.min(size, PHOTO_HEAD))
  try {
    await fh.read(head, 0, head.length, 0)
  } finally {
    await fh.close()
  }
  const plan = pictureFingerprintPlan(size, head)
  return plan && hashed(file, plan)
}

const hashed = async (file: string, plan: FingerprintPlan): Promise<string> => {
  const hash = createHash('sha256').update(plan.prefix)
  const fh = await open(file, 'r')
  try {
    for (const [start, end] of plan.ranges) {
      const buf = Buffer.allocUnsafe(end - start)
      let off = 0
      while (off < buf.length) {
        const { bytesRead } = await fh.read(buf, off, buf.length - off, start + off)
        if (bytesRead === 0) throw new Error('File ended before its declared size')
        off += bytesRead
      }
      hash.update(createHash('sha256').update(buf).digest())
    }
  } finally {
    await fh.close()
  }
  return hash.digest('hex')
}

/** Fingerprint of a stored asset's original (computed and saved when missing). */
export const assetFingerprint = async (
  store: SqliteStore,
  paths: DataPaths,
  asset: Asset,
): Promise<string | undefined> => {
  if (asset.fingerprint) return asset.fingerprint
  try {
    const fp = await fileFingerprint(assetFile(paths, asset, 'original'), asset.size)
    store.patchAsset(asset.id, { fingerprint: fp })
    return fp
  } catch {
    return undefined
  }
}

/** Look up indexed fingerprints synchronously so upload registration can be atomic. */
export const indexedDuplicate = (
  store: SqliteStore,
  paths: DataPaths,
  fingerprint: string,
  size: number,
  exceptId?: string,
): Asset | undefined => usable(store.assetsByFingerprint(fingerprint), paths, size, exceptId)

/** The photo with this picture, the first one that came when there are several. */
export const samePicture = (
  store: SqliteStore,
  paths: DataPaths,
  picture: string,
  size: number,
): Asset | undefined => usable(store.assetsByPicture(picture), paths, size)

/** Earlier photos get what they are recognised by, one after the other. */
export const backfillPictures = async (
  assets: readonly Asset[],
  paths: DataPaths,
  found: (id: string, picture: string) => void,
): Promise<void> => {
  for (const a of assets) {
    if (a.kind !== 'image' || a.picture || isMade(a)) continue
    const picture = await pictureFingerprint(assetFile(paths, a, 'original'), a.size).catch(
      () => undefined,
    )
    if (picture) found(a.id, picture)
  }
}

const usable = (
  assets: readonly Asset[],
  paths: DataPaths,
  size: number,
  exceptId?: string,
): Asset | undefined =>
  assets.find(
    (asset) =>
      asset.size === size &&
      asset.id !== exceptId &&
      !asset.music &&
      existsSync(assetFile(paths, asset, 'original')),
  )

/**
 * The library asset with this content, if any. Assets uploaded before fingerprints existed
 * are fingerprinted lazily: only those of the same size are read.
 */
export const findDuplicate = async (
  store: SqliteStore,
  paths: DataPaths,
  fingerprint: string,
  size: number,
  exceptId?: string,
): Promise<Asset | undefined> => {
  const known = indexedDuplicate(store, paths, fingerprint, size, exceptId)
  if (known) return known
  for (const a of store.listAssets()) {
    if (a.fingerprint || a.size !== size || a.id === exceptId || a.music) continue
    if ((await assetFingerprint(store, paths, a)) === fingerprint) {
      const current = store.getAsset(a.id)
      if (current) return current
    }
  }
  return undefined
}
