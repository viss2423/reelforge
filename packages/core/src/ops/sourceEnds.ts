import type { Asset, MediaClip, Us } from '../schema.ts'

/**
 * Source end available to each selected video. Timeline order can differ from
 * source order, so work backwards through the selected in-points per recording.
 * A cut in the first frame cannot be represented as a separate shot.
 */
export function sourceEnds(
  clips: readonly MediaClip[],
  assets: Readonly<Record<string, Pick<Asset, 'duration' | 'scenes'>>>,
  frame: Us,
): Map<string, Us> {
  const ends = new Map<string, Us>()
  const next = new Map<string, Us>()
  for (const c of clips.filter((clip) => clip.type === 'video').toSorted((a, b) => b.in - a.in)) {
    const source = assets[c.assetId]
    let end = next.get(c.assetId) ?? source?.duration
    for (const t of source?.scenes ?? []) {
      if (t >= c.in + frame && (end === undefined || t < end)) end = t
    }
    if (end !== undefined) ends.set(c.id, end)
    next.set(c.assetId, c.in)
  }
  return ends
}
