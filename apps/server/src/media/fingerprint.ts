/**
 * Full-file fingerprints from core's `fingerprintPlan`. The web app hashes the same bytes, so a
 * file that is already in the library is reused without sending a chunk; files that arrive
 * without one (older clients, plain-HTTP pages without WebCrypto) are recognised when the
 * upload completes.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { fingerprintPlan, type Asset } from '@reelforge/core'
import type { DataPaths } from '../contracts.ts'
import type { SqliteStore } from '../db/store.ts'
import { assetFile } from '../paths.ts'

/** Fingerprint of a file of `size` bytes on disk. */
export const fileFingerprint = async (file: string, size: number): Promise<string> => {
  const plan = fingerprintPlan(size)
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
): Asset | undefined =>
  store
    .assetsByFingerprint(fingerprint)
    .find(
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
