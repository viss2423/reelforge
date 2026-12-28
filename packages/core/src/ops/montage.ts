import type { Asset, Origin, Project } from '../schema.ts'
import { isScreenshot } from '../reel/screens.ts'
import { insertMediaClip } from './insert.ts'
import { sourceEnds } from './sourceEnds.ts'
import { addTrack, mainTrackLayout, minClipDuration } from './project.ts'
import type { MusicGrid } from './rhythm.ts'
import { clone } from './errors.ts'

export type Montage = 'recap' | 'travel' | 'chaos' | 'then-now'

const SEC = 1_000_000
const band = 'Auto edit · Film strip'

/** Only replace our own inserts. A locked or hand-composed layer wins. */
export function clearBands(p: Project) {
  p.tracks = p.tracks.filter((t) => {
    if (t.kind !== 'overlay' || t.locked) return true
    const before = t.clips.length
    t.clips = t.clips.filter((c) => c.origin?.by !== 'autoedit' || c.name !== band)
    return !before || !!t.clips.length
  })
}

/** Keep a long montage from repeating exactly the same middle measures.
 * Each chapter has an establishing shot, a rush and a landing. Short edits
 * concentrate the double-time run between the hook and the last hold. */
export function chapterWeights<T extends { duration: number }>(
  slots: readonly T[],
  target: number,
  mode: Montage,
) {
  const n = slots.length
  if (mode === 'recap' && n === 3) {
    // The middle of a compressed 12-shot burst may be only one beat.
    // Reserve enough time for two staggered entries and a settled frame.
    const mean = slots.reduce((sum, s) => sum + s.duration, 0) / n
    return slots.map((s, i) => ({ ...s, duration: Math.round(mean * [0.7, 1.1, 1.2][i]!) }))
  }
  if (n < 4 || mode === 'then-now') return slots
  const parts = Math.max(1, Math.min(Math.floor(n / 4), Math.round(target / (16 * SEC))))
  const shaped = slots.map((s, i) => {
    const pos = (i * parts) / n
    const part = Math.floor(pos)
    const first = Math.ceil((part * n) / parts)
    const last = Math.ceil(((part + 1) * n) / parts) - 1
    const x = (i - first) / (last - first)
    const peak = mode === 'chaos' ? 0.74 : part % 2 ? 0.4 : 0.6
    const pace =
      x === 0
        ? part
          ? 1.55
          : 1
        : x === 1
          ? i === n - 1
            ? 1
            : 1.4
          : Math.abs(x - peak) < 0.2
            ? mode === 'travel'
              ? 0.78
              : 0.58
            : 1
    return { ...s, duration: Math.round(s.duration * pace) }
  })
  // Compress large outliers when a short template has to fill a much
  // longer request. Keep the accents without a five-second frozen ending.
  if (target / n < 1.3 * SEC) return shaped
  const mean = shaped.reduce((sum, s) => sum + s.duration, 0) / n
  return shaped.map((s) => ({ ...s, duration: Math.round(Math.sqrt(mean * s.duration)) }))
}

/** A previous and a coming frame build a three-panel contact sheet around
 * the current shot, then give the full canvas back to the next cut. */
export function filmStrips(
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  grid: MusicGrid,
  generated: Origin,
) {
  if (p.tracks.some((t) => t.kind === 'overlay' && t.clips.length && !t.hidden)) return
  const layout = mainTrackLayout(p)
  const length = layout.at(-1)?.end ?? 0
  const ends = sourceEnds(
    layout.map((e) => e.clip),
    assets,
    minClipDuration(p.settings.fps),
  )
  const chapters = Math.max(
    1,
    Math.min(Math.round(length / (16 * SEC)), Math.floor(layout.length / 4)),
  )
  const lanes: string[] = []
  let last = -3
  for (let j = 0; j < chapters; j++) {
    const goal = (length * (j + (j % 2 ? 0.64 : 0.38))) / chapters
    const shot = layout
      .filter(
        (e, i) =>
          i > 0 &&
          i - last >= 3 &&
          i + 1 < layout.length &&
          ![i - 1, i, i + 1].some((k) => isScreenshot(assets[layout[k]!.clip.assetId])) &&
          !e.overlap &&
          !layout[i + 1]!.overlap &&
          e.end - e.start >= 680_000 &&
          Math.abs((e.start + e.end) / 2 - goal) <= (length * 0.36) / chapters &&
          new Set([layout[i - 1]!.clip.assetId, e.clip.assetId, layout[i + 1]!.clip.assetId])
            .size === 3,
      )
      .toSorted(
        (a, b) => Math.abs(a.start + a.end - 2 * goal) - Math.abs(b.start + b.end - 2 * goal),
      )[0]
    if (!shot) continue
    const i = shot.index
    last = i
    const span = Math.min(shot.end - shot.start, Math.max(1_200_000, 4 * grid.beat), 3 * SEC)
    const start = shot.end - span
    const second =
      grid.times.find((t) => t >= start + 0.24 * span && t <= start + 0.55 * span) ??
      Math.round(start + span / 3)
    for (const k of [0, 1]) {
      const src = layout[i + (k ? 1 : -1)]!.clip
      const asset = assets[src.assetId]
      if (!asset?.width || !asset.height || src.reverse || src.speed !== 1) continue
      const at = k ? second : start
      const duration = shot.end - at
      if (src.type === 'video' && src.in + duration > (ends.get(src.id) ?? 0)) continue
      lanes[k] ??= addTrack(p, 'overlay', { name: k ? 'Lower frame' : 'Upper frame' }).id
      const c = insertMediaClip(p, { asset, at, duration, trackId: lanes[k] })
      c.name = band
      c.origin = clone(generated)
      c.audio.muted = true
      c.in = src.in
      c.adjustments = clone(src.adjustments)
      if (src.filter) c.filter = clone(src.filter)
      // Contain a 1080 x 640 window, centred on the detected subject.
      const ratio = asset.width / asset.height / (1080 / 640)
      const w = Math.min(1, 1 / ratio),
        h = Math.min(1, ratio)
      const f = asset.subject
      const x = f?.fx ?? 0.5
      const y = f?.fy ?? 0.5
      const left = Math.min(1 - w, Math.max(0, x - w / 2))
      const top = Math.min(1 - h, Math.max(0, y - h / 2))
      c.crop = { left, top, right: 1 - w - left, bottom: 1 - h - top }
      c.fit = 'contain'
      const center = k ? 1600 : 320
      c.transform.y.value = center
      c.transform.y.keyframes = [
        { t: 0, value: center + (k ? 640 : -640), easing: 'easeOut' },
        { t: Math.min(190_000, Math.round(duration / 3)), value: center, easing: 'linear' },
      ]
    }
  }
}
