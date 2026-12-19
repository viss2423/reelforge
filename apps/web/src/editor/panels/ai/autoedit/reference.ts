import { hashSeed, TemplatePreset, type Us } from '@reelforge/core'
import { z } from 'zod'

const Timing = z.object({
  name: z.string().trim().min(1).max(72),
  lengths: z.array(z.number().int().min(1).max(3600_000_000)).min(2).max(1200),
})
export type ReferenceTiming = z.infer<typeof Timing>

/** Only measured shot durations travel into a plan. No media, text, grades or sound. */
export function referenceTiming(name: string, duration: Us, cuts: readonly Us[]): ReferenceTiming {
  const boundaries = [0]
  for (const t of cuts.toSorted((a, b) => a - b)) {
    if (Number.isSafeInteger(t) && t - boundaries.at(-1)! >= 120_000 && duration - t >= 120_000)
      boundaries.push(t)
  }
  if (boundaries.length < 2)
    throw new Error('No clear cuts found. Try a video with two or more distinct shots.')
  const lengths = boundaries.map((t, i) => (boundaries[i + 1] ?? duration) - t)
  return Timing.parse({
    name:
      name
        .replace(/\.[^.]+$/, '')
        .trim()
        .slice(0, 72) || 'Reference reel',
    lengths,
  })
}

export function referenceTemplate(t: ReferenceTiming) {
  const id = 'rhythm-' + hashSeed(t.lengths.join(',')).toString(36)
  const name = 'Reference · ' + t.name
  const preset = TemplatePreset.parse({
    id,
    name,
    tags: ['reference'],
    slots: t.lengths.map((duration) => ({ duration })),
  })
  return { ref: 'personal/' + id, name, preset }
}

const key = 'reelforge.referenceTimings.v1'
export function rememberedTimings(): ReferenceTiming[] {
  try {
    return z
      .array(Timing)
      .max(8)
      .parse(JSON.parse(localStorage.getItem(key) ?? '[]'))
  } catch {
    return []
  }
}
export function rememberTimings(items: ReferenceTiming[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(items.slice(0, 8)))
    return true
  } catch {
    return false
  }
}

/** Estimate a compatible music grid for the requested reel length. This is
 * derived from cuts alone, not an identification of the reference's song.
 * Reject weak fits and short examples instead of guessing a tempo. */
export function compatibleTempo(
  t: ReferenceTiming,
  seconds: number,
  preferred: number,
): number | undefined {
  if (t.lengths.length < 5 || seconds <= 0) return undefined
  const total = t.lengths.reduce((sum, d) => sum + d, 0)
  let elapsed = 0
  const times = t.lengths.slice(0, -1).map((d) => {
    elapsed += d
    return (seconds * elapsed) / total
  })
  let best: number | undefined,
    loss = Infinity
  for (let bpm = 72; bpm <= 175; bpm++) {
    let error = 0,
      hits = 0
    for (const time of times) {
      const beats = (time * bpm) / 60
      const offset = Math.abs(beats - Math.round(beats))
      if (offset < 0.11) hits++
      error += offset * offset
    }
    const score = error / times.length + 0.00025 * Math.abs(bpm - preferred)
    if (hits >= 0.75 * times.length && score < loss) {
      best = bpm
      loss = score
    }
  }
  return best
}
