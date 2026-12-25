/**
 * A playable Ogg file (Vorbis, Opus) from two pieces of a longer one: the header pages from its
 * beginning, then the whole pages of a piece from the middle.
 */
const MARK = Buffer.from('OggS')

/** Length of the page at `at`, or 0 when it is not all there. */
const pageSize = (b: Buffer, at: number): number => {
  if (at + 27 > b.length || !b.subarray(at, at + 4).equals(MARK)) return 0
  const segments = b[at + 26]!
  if (at + 27 + segments > b.length) return 0
  let size = 27 + segments
  for (let i = 0; i < segments; i++) size += b[at + 27 + i]!
  return at + size <= b.length ? size : 0
}

export const oggPiece = (head: Buffer, piece: Buffer): Buffer | undefined => {
  // Header pages carry no sound: their position in the song is 0.
  let end = 0
  for (let size = pageSize(head, 0); size > 0; size = pageSize(head, end)) {
    if (head.readBigInt64LE(end + 6) !== 0n) {
      const from = piece.indexOf(MARK)
      return from < 0 ? undefined : Buffer.concat([head.subarray(0, end), piece.subarray(from)])
    }
    end += size
  }
  // A cover picture that fills all of it, or another format.
  return undefined
}
