/**
 * An objective "is this edited?" report on a timeline: shot-length variety, cuts on the
 * beat, photo moves (and repeats), transition use, text overlaps, and whether the music ends
 * with the picture. Used by tests and handy when tuning Auto edit.
 */
import type { MediaClip, Project, Us } from '../schema.ts'
import { classifyMove, type PhotoMove } from './kenburns.ts'
import { mainTrackLayout } from './project.ts'
import { textOverlaps, textSpans } from './textlayout.ts'

export interface VarietyReport {
  shots: number
  duration: Us
  /** Distinct shot lengths (to the frame at 30 fps). */
  distinctLengths: number
  /** Coefficient of variation of shot lengths (0 = all the same). */
  lengthVariation: number
  /** Fraction of cuts within 25 ms of a beat (undefined without beats). */
  onBeat?: number
  moves: PhotoMove[]
  /** Neighbouring photos with the same move. */
  repeatedMoves: number
  transitions: number
  /** Transitions per cut. */
  transitionRatio: number
  transitionTypes: string[]
  effects: number
  texts: number
  textOverlaps: number
  /** Every music clip ends by the end of the picture (and the last one exactly at it). */
  musicEndsWithPicture: boolean
}

const moveOf = (c: MediaClip): PhotoMove => {
  const t = c.transform
  if (t.scale.keyframes.length || t.x.keyframes.length || t.y.keyframes.length)
    return classifyMove({ scale: t.scale.keyframes, x: t.x.keyframes, y: t.y.keyframes })
  switch (c.autoMotion) {
    case 'zoomIn':
      return 'in'
    case 'zoomOut':
      return 'out'
    case 'panLeft':
      return 'left'
    case 'panRight':
      return 'right'
    default:
      return 'still'
  }
}

export function varietyReport(p: Project, opts: { beats?: readonly Us[] } = {}): VarietyReport {
  const layout = mainTrackLayout(p)
  // Visible cut = transition midpoint (or the hard cut).
  const cuts = layout.slice(1).map((e) => e.start + e.overlap / 2)
  const bounds = [0, ...cuts, layout.at(-1)?.end ?? 0]
  const lengths = bounds.slice(1).map((b, i) => b - bounds[i]!)
  const mean = lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length)
  const sd = Math.sqrt(
    lengths.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, lengths.length),
  )
  const beats = opts.beats ?? p.markers.filter((m) => m.kind === 'beat').map((m) => m.t)
  const onBeat =
    beats.length && cuts.length
      ? cuts.filter((c) => beats.some((b) => Math.abs(b - c) <= 25_000)).length / cuts.length
      : undefined
  const images = layout.map((e) => e.clip).filter((c) => c.type === 'image')
  const moves = images.map(moveOf)
  let repeatedMoves = 0
  layout.forEach((e, i) => {
    const prev = layout[i - 1]
    if (!prev || e.clip.type !== 'image' || prev.clip.type !== 'image') return
    if (moveOf(e.clip) === moveOf(prev.clip)) repeatedMoves++
  })
  const transitions = layout.filter((e) => e.clip.transitionIn && e.overlap > 0)
  const end = layout.at(-1)?.end ?? 0
  const music = p.tracks.flatMap((t) =>
    t.clips.filter((c) => c.type === 'audio' && c.role === 'music'),
  )
  const musicEndsWithPicture =
    music.every((c) => c.start + c.duration <= end) &&
    (music.length === 0 || Math.max(...music.map((c) => c.start + c.duration)) === end)
  return {
    shots: layout.length,
    duration: end,
    distinctLengths: new Set(lengths.map((l) => Math.round(l / 33_333))).size,
    lengthVariation: mean > 0 ? sd / mean : 0,
    ...(onBeat !== undefined ? { onBeat } : {}),
    moves,
    repeatedMoves,
    transitions: transitions.length,
    transitionRatio: cuts.length ? transitions.length / cuts.length : 0,
    transitionTypes: [...new Set(transitions.map((e) => e.clip.transitionIn!.type))],
    effects: layout.reduce((n, e) => n + e.clip.effects.length, 0),
    texts: textSpans(p).length,
    textOverlaps: textOverlaps(p).length,
    musicEndsWithPicture,
  }
}
