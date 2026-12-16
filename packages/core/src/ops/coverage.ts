/**
 * Nothing the creator put in is left out: a ranking may choose which part of a clip to show
 * and which shot opens the reel, never that a photo or a clip is not in it.
 */
import type { Asset, MediaClip, Project, Us } from '../schema.ts'
import type { AutoEditMoment } from './autoedit.ts'
import { editStyle } from './editstyle.ts'
import { OpError } from './errors.ts'
import { normalizeMainTrack } from './main.ts'
import { mainTrack, minClipDuration } from './project.ts'
import { musicGrid, planEveryShot } from './rhythm.ts'
import { settleLength } from './style.ts'

export interface ReelSource {
  assetId: string
  image: boolean
  /** The part of the footage on the timeline (videos). */
  start?: Us
  end?: Us
}

/** One entry per photo or clip, in the order they are on the timeline. */
export const distinctSources = <T extends { assetId: string }>(sources: readonly T[]): T[] =>
  [...new Map(sources.toReversed().map((s) => [s.assetId, s])).values()].toSorted(
    (a, b) =>
      sources.findIndex((s) => s.assetId === a.assetId) -
      sources.findIndex((s) => s.assetId === b.assetId),
  )

const SEC = 1_000_000
const length = (m: AutoEditMoment): Us => m.end - m.start

/**
 * `moments` with every source in it at least once, the missing ones at their place in the
 * timeline order. When that is too long for `target`, extra moments of a source shown more
 * than once go first (the weakest before the others), and the rest share the time.
 */
export function withEverySource<M extends AutoEditMoment>(
  moments: readonly M[],
  sources: readonly ReelSource[],
  target: Us,
): (M | AutoEditMoment)[] {
  const all = distinctSources(sources)
  const at = new Map(all.map((s, i) => [s.assetId, i]))
  const image = new Set(all.filter((s) => s.image).map((s) => s.assetId))
  const seen = new Set<string>()
  // A photo picked twice is one photo.
  const out: (M | AutoEditMoment)[] = moments.filter((m) => {
    if (!image.has(m.assetId)) return true
    if (seen.has(m.assetId)) return false
    seen.add(m.assetId)
    return true
  })
  const shown = new Set(out.map((m) => m.assetId))
  const missing = all.filter((s) => !shown.has(s.assetId))
  if (!missing.length) return out
  const share = Math.max(300_000, Math.min(2 * SEC, Math.round(target / all.length)))
  for (const s of missing) {
    const from = s.start ?? 0
    const left = s.image || s.end === undefined ? share : Math.min(share, s.end - from)
    if (left <= 0) continue
    const moment: AutoEditMoment = { assetId: s.assetId, start: from, end: from + left }
    const i = out.findIndex((m, k) => k > 0 && (at.get(m.assetId) ?? -1) > at.get(s.assetId)!)
    // The payoff stays last only when it comes after it anyway.
    out.splice(i < 0 ? out.length : i, 0, { ...moment, role: 'value' })
  }
  const total = () => out.reduce((n, m) => n + length(m), 0)
  while (total() > target * 1.08) {
    let worst = -1
    out.forEach((m, i) => {
      if (i === 0 || out.filter((x) => x.assetId === m.assetId).length < 2) return
      if (worst < 0 || (m.score ?? 0.5) < (out[worst]!.score ?? 0.5)) worst = i
    })
    if (worst < 0) break
    out.splice(worst, 1)
  }
  return out
}

/**
 * Pro's starting point: every clip on the main track in its order, cut on the music's beat
 * and `target` long in all. Nothing else is touched, the rest is the creator's.
 */
export function spreadOnBeat(
  p: Project,
  beats: readonly Us[],
  target: Us,
  assets: Readonly<Record<string, Asset>>,
): void {
  const main = mainTrack(p)
  if (main.locked) throw new OpError('locked', 'The main track is locked')
  const clips = main.clips.filter((c): c is MediaClip => c.type === 'video' || c.type === 'image')
  const grid = musicGrid({ beats, length: target }, editStyle('energetic'))
  const { shots } = planEveryShot(
    clips.map((c) => {
      const total = c.type === 'video' ? assets[c.assetId]?.duration : undefined
      return total === undefined ? {} : { maxLen: Math.max(0, total - c.in) / c.speed }
    }),
    grid,
    target,
  )
  const min = minClipDuration(p.settings.fps)
  for (const s of shots) {
    const c = clips[s.index]
    if (c) c.duration = Math.max(min, s.end - s.start)
  }
  normalizeMainTrack(p)
  settleLength(p, target, assets)
}
