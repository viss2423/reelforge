/** Size of a chunk hashed independently so the client never buffers an entire video. */
const FINGERPRINT_CHUNK = 4 * 1024 * 1024

export interface FingerprintPlan {
  prefix: string
  ranges: Array<[number, number]>
}

/**
 * The fingerprint is SHA-256 over this prefix and every chunk's SHA-256 digest in file order.
 * The prefix includes the file size and identifies the fingerprint format.
 */
export function fingerprintPlan(size: number): FingerprintPlan {
  return { prefix: `rf2:${size}:`, ranges: chunks(0, size) }
}

const chunks = (from: number, to: number): Array<[number, number]> => {
  const ranges: Array<[number, number]> = []
  for (let start = from; start < to; start += FINGERPRINT_CHUNK)
    ranges.push([start, Math.min(start + FINGERPRINT_CHUNK, to)])
  return ranges
}

/** The start of a photo, where its notes are. */
export const PHOTO_HEAD = 256 * 1024

const DASHES = [8, 13, 18, 23]
const UUID = 36
const isHex = (c: number): boolean =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)

/** Where a UUID is written out in these bytes. */
const uuids = (head: Uint8Array): number[] => {
  const found: number[] = []
  for (let dash = head.indexOf(45, 8); dash >= 0; dash = head.indexOf(45, dash + 1)) {
    const at = dash - DASHES[0]!
    if (at < (found.at(-1) ?? -UUID) + UUID || at + UUID > head.length) continue
    let i = 0
    while (i < UUID && (DASHES.includes(i) ? head[at + i] === 45 : isHex(head[at + i]!))) i++
    if (i === UUID) found.push(at)
  }
  return found
}

/**
 * The same for the picture of a photo. An iPhone writes a new UUID into the notes of a photo
 * each time it is picked, so the same photo is never the same file twice: everything but the
 * UUIDs counts. Undefined for a file without any, which its own fingerprint is enough for.
 */
export function pictureFingerprintPlan(
  size: number,
  head: Uint8Array,
): FingerprintPlan | undefined {
  const found = uuids(head.subarray(0, PHOTO_HEAD))
  if (!found.length) return undefined
  let from = 0
  const ranges: Array<[number, number]> = []
  for (const at of found) {
    if (at > from) ranges.push([from, at])
    from = at + UUID
  }
  ranges.push(...chunks(from, size))
  return { prefix: `rfp1:${size}:${found.join(',')}:`, ranges }
}

/** Of photos that are in the library more than once, the first one there; all others stay. */
export const withoutDoubles = <A extends { id: string; createdAt: string; picture?: string }>(
  assets: readonly A[],
): A[] => {
  const first = new Map<string, A>()
  for (const a of assets) {
    const had = a.picture && first.get(a.picture)
    if (a.picture && (!had || a.createdAt < had.createdAt)) first.set(a.picture, a)
  }
  return assets.filter((a) => !a.picture || first.get(a.picture) === a)
}
