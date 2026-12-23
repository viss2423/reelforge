/**
 * Lets the shots of one recording share its footage. Moments are picked as neighbouring
 * windows of about the same length, so when most of a recording is used no shot can be longer
 * than its own window and the edit ends up evenly paced. The windows keep their order and are
 * moved only as far as the wanted lengths need.
 */
import type { Asset, MediaClip, Us } from '../schema.ts'
import { sourceEnds } from './sourceEnds.ts'

/**
 * Moves in-points so that each video shot has room for its share (`weights`) of `target`.
 * Photos take what they are given. Never goes before the first chosen moment of a take, over a
 * scene cut, or past the end of the recording.
 */
export function shareWindows(
  clips: readonly MediaClip[],
  weights: readonly number[],
  assets: Readonly<Record<string, Pick<Asset, 'duration' | 'scenes'>>>,
  target: Us,
  min: Us,
  slack: Us,
): void {
  const videos = clips.filter((c) => c.type === 'video')
  if (videos.some((c) => c.speed !== 1 || c.reverse)) return
  const weight = new Map(clips.map((c, i) => [c, Math.max(1, weights[i] ?? 1)]))
  const ends = sourceEnds(videos, assets, min)
  // Takes: chosen windows of one recording with no scene cut between them.
  const takes: MediaClip[][] = []
  for (const c of videos.toSorted((a, b) => a.assetId.localeCompare(b.assetId) || a.in - b.in)) {
    const prev = takes.at(-1)?.at(-1)
    const cut =
      prev?.assetId !== c.assetId ||
      (assets[c.assetId]?.scenes ?? []).some((t) => t > prev.in && t <= c.in)
    if (cut) takes.push([c])
    else takes.at(-1)!.push(c)
  }
  const units = takes.map((take) => ({
    take,
    weight: take.reduce((n, c) => n + weight.get(c)!, 0),
    room: (ends.get(take.at(-1)!.id) ?? take[0]!.in) - take[0]!.in,
    length: 0,
  }))
  // Recordings too short for their share hand the rest to the others.
  let left = target
  let open = units.slice()
  let sum = [...weight.values()].reduce((a, b) => a + b, 0)
  for (;;) {
    const full = open.filter((u) => u.room < (left * u.weight) / sum)
    if (!full.length || sum <= 0) break
    for (const u of full) {
      u.length = u.room
      left -= u.room
      sum -= u.weight
    }
    open = open.filter((u) => !full.includes(u))
  }
  for (const u of open) u.length = (left * u.weight) / sum
  for (const u of units) {
    const { take } = u
    const n = take.length
    if (n < 2 || u.room < n * min) continue
    const want = take.map((c) => Math.max(min, (u.length * weight.get(c)!) / u.weight))
    if (take.every((c, i) => want[i]! <= (ends.get(c.id) ?? Infinity) - c.in)) continue
    const over = want.reduce((a, b) => a + b, 0) - u.room
    // `min` may have pushed the sum over the footage there is.
    if (over > 0) {
      const spare = want.reduce((a, b) => a + b - min, 0)
      want.forEach((w, i) => (want[i] = w - (over * (w - min)) / Math.max(1, spare)))
    }
    // Some room to move each cut onto a beat.
    const extra = Math.min(slack, Math.max(0, -over) / n)
    const span = want.map((w) => w + extra)
    const at = take.map((c) => c.in)
    const end = take[0]!.in + u.room
    for (let i = 1; i < n; i++) at[i] = Math.max(at[i]!, at[i - 1]! + span[i - 1]!)
    for (let i = n - 1; i >= 0; i--) at[i] = Math.min(at[i]!, (at[i + 1] ?? end) - span[i]!)
    take.forEach((c, i) => (c.in = Math.round(Math.max(take[0]!.in, at[i]!))))
  }
}
