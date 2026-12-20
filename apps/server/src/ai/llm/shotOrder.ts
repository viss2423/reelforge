import type { Asset } from '@reelforge/core'
import type { Segment } from './segments.ts'
import type { SceneSample } from './sceneSamples.ts'

export type Sampler = (assetId: string, targets: number[]) => Promise<SceneSample[]>

/** Bound work per edit, not per source. Spread the budget over the full
 * timeline and sample the best candidate in each time window. */
export async function sampleShots(segments: Segment[], sample: Sampler, signal?: AbortSignal) {
  if (segments.some((s) => s.kind === 'speech')) return
  const groups = new Map<string, Segment[]>()
  for (const s of segments) {
    if (s.kind !== 'visual') continue
    const group = groups.get(s.assetId) ?? []
    group.push(s)
    groups.set(s.assetId, group)
  }
  const videos = [...groups.values()]
    .filter((group) => group.length > 1)
    .toSorted((a, b) => b.length - a.length)
    .slice(0, 4)
  let remaining = 16
  for (const [i, group] of videos.entries()) {
    signal?.throwIfAborted()
    const count = Math.min(group.length, Math.floor(remaining / (videos.length - i)))
    remaining -= count
    const candidates = Array.from({ length: count }, (_, k) => {
      const window = group.slice(
        Math.floor((k * group.length) / count),
        Math.floor(((k + 1) * group.length) / count),
      )
      return window.reduce((best, s) => (s.score > best.score ? s : best))
    })
    // Keep only one decoded strip in memory and serialize CPU inference.
    // oxlint-disable-next-line no-await-in-loop
    const frames = await sample(
      group[0]!.assetId,
      candidates.map((s) => Math.round((s.start + s.end) / 2)),
    )
    signal?.throwIfAborted()
    for (const s of candidates) {
      const match = frames.find((f) => f.t >= s.start && f.t < s.end)
      if (!match) continue
      s.sample = match
      if (match.hint !== 'other') s.text = s.text.slice(0, -1) + ' · possible ' + match.hint + ']'
    }
  }
}

function similarity(a: SceneSample, b: SceneSample) {
  let dot = 0
  for (let i = 0; i < a.embedding.length; i++) dot += a.embedding[i]! * b.embedding[i]!
  return dot
}

/** Greedy selection with a penalty for already represented images. A
 * duplicate stays available if the requested running time needs it. */
export function diverseOrder(rest: Segment[], hook: Segment) {
  const seen: SceneSample[] = hook.sample ? [hook.sample] : []
  const represented = new Set<Asset['sceneHint']>(seen.map((s) => s.hint))
  const pool = rest.filter((s) => s.sample)
  if (pool.length + seen.length < 2) {
    // The thumbnail job can still be decoding, or the model may be absent.
    // Physical boundaries alone are enough to spread multi-window takes.
    const all = [hook, ...rest]
    if (
      all.some((s) => s.kind === 'speech') ||
      !all.some((s) => s.shotStart !== undefined && s.start !== s.shotStart)
    )
      return undefined
  }
  const ordered: Segment[] = []
  const deferred: Segment[] = []
  while (pool.length) {
    let best = 0,
      top = -Infinity,
      duplicate = false
    for (const [i, s] of pool.entries()) {
      const f = s.sample!
      const nearest = Math.max(0, ...seen.map((prev) => similarity(prev, f)))
      const fresh = f.hint !== 'other' && !represented.has(f.hint)
      const value = s.score + (fresh ? 0.12 : 0) - Math.max(0, nearest - 0.78) * 1.6
      if (value > top) {
        best = i
        top = value
        duplicate = nearest >= 0.96
      }
    }
    const picked = pool.splice(best, 1)[0]!
    if (duplicate) deferred.push(picked)
    else {
      ordered.push(picked)
      seen.push(picked.sample!)
      represented.add(picked.sample!.hint)
    }
  }
  // Don't let low-quality sampled frames crowd out good unsampled footage.
  const other = rest.filter((s) => !s.sample)
  const result: Segment[] = []
  let next = 0
  for (const s of ordered) {
    while (other[next] && other[next]!.score > s.score + 0.12) result.push(other[next++]!)
    result.push(s)
  }
  // A sampled view and an unsampled neighbour can belong to the same take.
  // Visit each usable camera angle before making a second pass. Very dark
  // or weak windows should never jump ahead merely because they are new.
  const visits = new Map<string, number>()
  const rounds: Segment[][] = []
  const weak: Segment[] = []
  for (const s of [hook, ...result, ...other.slice(next)]) {
    if (s !== hook && s.score < 0.35) {
      weak.push(s)
      continue
    }
    const key = s.assetId + ':' + s.shotStart
    const round = s.shotStart === undefined ? 0 : (visits.get(key) ?? 0)
    visits.set(key, round + 1)
    if (s !== hook) (rounds[round] ??= []).push(s)
  }
  return [...rounds.flat(), ...weak, ...deferred]
}
