/** Size of a chunk hashed independently so the client never buffers an entire video. */
const FINGERPRINT_CHUNK = 4 * 1024 * 1024

/**
 * The fingerprint is SHA-256 over this prefix and every chunk's SHA-256 digest in file order.
 * The prefix includes the file size and identifies the fingerprint format.
 */
export function fingerprintPlan(size: number): { prefix: string; ranges: Array<[number, number]> } {
  const ranges: Array<[number, number]> = []
  for (let start = 0; start < size; start += FINGERPRINT_CHUNK)
    ranges.push([start, Math.min(start + FINGERPRINT_CHUNK, size)])
  return { prefix: `rf2:${size}:`, ranges }
}
