/**
 * Upload throughput of this device's link to the host, learned from finished uploads (and
 * the Connection check), so new uploads pick a chunk size that suits the link.
 *
 * Why it matters: a dropped connection loses the chunks in flight. With the host's 8 MiB
 * chunks, three in parallel over a 2 Mb/s relayed link, a drop throws away ~12 MB on
 * average (about 48 s of sending); with 2 MiB chunks it is ~3 MB (12 s). On a fast link
 * big chunks cost nothing and mean fewer requests, so they stay.
 */
const KEY = 'rf.uplinkBps'
/** Weight of a new measurement. */
const ALPHA = 0.5
const MiB = 1024 * 1024
/** Aim for chunks that take about this long each (all parallel chunks share the link). */
const CHUNK_SECONDS = 8

/** Smoothed link throughput (bytes/s), if any upload measured it. */
export const uplinkEstimate = (): number | undefined => {
  try {
    const v = Number(localStorage.getItem(KEY))
    return Number.isFinite(v) && v > 0 ? v : undefined
  } catch {
    return undefined
  }
}

/** Records a transfer of `bytes` that took `ms` (ignored when too small to mean much). */
export const recordUplink = (bytes: number, ms: number): void => {
  if (bytes < 256 * 1024 || ms <= 0) return
  const sample = (bytes / ms) * 1000
  const prev = uplinkEstimate()
  const next = prev === undefined ? sample : prev + ALPHA * (sample - prev)
  try {
    localStorage.setItem(KEY, String(Math.round(next)))
  } catch {
    // Storage disabled: no learning.
  }
}

/**
 * Chunk size to ask the host for: about `CHUNK_SECONDS` per chunk when `parallel` chunks
 * share the link, as a power-of-two number of MiB in [1, 8]. Undefined: the host's default
 * (unknown link).
 */
export const chunkSizeFor = (
  bytesPerSecond: number | undefined,
  parallel: number,
): number | undefined => {
  if (bytesPerSecond === undefined) return undefined
  const ideal = (bytesPerSecond / Math.max(1, parallel)) * CHUNK_SECONDS
  let size = MiB
  while (size * 2 <= ideal && size < 8 * MiB) size *= 2
  return size
}
