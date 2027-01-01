/** Fast photo runs are read in groups. The main strip keeps the source order for the
 * next edit; ordinary editable layers hold the pictures across the cuts underneath. */
import { normalizeMainTrack } from '../ops/main.ts'
import type { MusicGrid } from '../ops/rhythm.ts'
import type { Asset, MediaClip, Origin, Project, Us } from '../schema.ts'
import { clamp, H, W, key, lay, layerOf, wholeFrame } from './layers.ts'
import { isScreenshot } from './screens.ts'

type Assets = Readonly<Record<string, Asset>>

// Up to nine prints. Try a wide hero above, between or below tighter rows.
// Recent arrangements have to earn their return by preserving more of the pictures.
function rowsFor(group: readonly MediaClip[], assets: Assets, recent: readonly string[]): number[] {
  let best: number[] = []
  let score = -Infinity
  function tryRows(rows: number[], left: number) {
    if (left) {
      if (rows.length >= 5) return
      for (let n = 1; n <= Math.min(3, left); n++) tryRows([...rows, n], left - n)
      return
    }
    const signature = rows.join('')
    const penalty = signature === recent[0] ? 1.2 : recent.includes(signature) ? 0.45 : 0
    let fit = -penalty
    let pos = 0
    for (const count of rows) {
      const ratio = (W * rows.length) / (H * count)
      for (let i = 0; i < count; i++) {
        const a = assets[group[pos++]!.assetId]!
        const factor = (a.width || W) / (a.height || H) / ratio
        fit += Math.min(factor, 1 / factor)
      }
    }
    if (fit > score) {
      score = fit
      best = rows
    }
  }
  tryRows([], group.length)
  return best
}

function frame(c: MediaClip, a: Asset, w: number, h: number): void {
  const aspect = (a.width || W) / (a.height || H)
  const width = Math.min(1, w / h / aspect)
  const height = Math.min(1, (h / w) * aspect)
  const s = a.subject
  // Never cut through groups of faces or the edges of phone screenshots.
  const whole = isScreenshot(a) || (s?.source === 'face' && (s.w > width || s.h > height))
  if (!whole) {
    const x = s?.source === 'face' ? s.x + s.w / 2 : (s?.fx ?? 0.5)
    const y = s?.source === 'face' ? s.y + s.h / 2 : (s?.fy ?? 0.5)
    const left = clamp(x - width / 2, 0, 1 - width)
    const top = clamp(y - height / 2, 0, 1 - height)
    c.crop = { left, top, right: 1 - width - left, bottom: 1 - height - top }
  }
  c.fit = 'contain'
  const ratio = whole ? aspect : w / h
  c.transform.scale.value = Math.min(w / ratio, h) / Math.min(W / ratio, H)
}

export function contactSheet(
  p: Project,
  clips: MediaClip[],
  assets: Assets,
  target: Us,
  grid: MusicGrid,
  origin: Origin,
): boolean {
  const count = clips.length
  const fps = p.settings.fps
  if (
    count < 6 ||
    target / count >= 125_000 ||
    target < count * Math.floor(1_000_000 / fps) ||
    clips.some((c) => c.type !== 'image')
  )
    return false
  const pages = Math.max(1, Math.ceil(count / 9), Math.round(target / 450_000))
  // Distribute rounding across the strip so there is never a leftover flash.
  clips.forEach((clip, i) => {
    clip.duration = Math.round((target * (i + 1)) / count) - Math.round((target * i) / count)
    delete clip.transitionIn
  })
  normalizeMainTrack(p)
  const recent: string[] = []
  let start = 0
  for (let page = 0; page < pages; page++) {
    const group = clips.slice(
      Math.round((page * count) / pages),
      Math.round(((page + 1) * count) / pages),
    )
    const at = (target * (page + 1)) / pages
    const beat = grid.times.find((t) => Math.abs(t - at) < Math.min(55_000, (0.1 * target) / pages))
    const end = page === pages - 1 ? target : wholeFrame(beat ?? at, fps)
    const rows = rowsFor(group, assets, recent)
    recent.unshift(rows.join(''))
    recent.length = Math.min(recent.length, 4)
    const layers: MediaClip[] = []
    rows.forEach((n, r) => {
      const w = W / n
      const h = H / rows.length
      for (let col = 0; col < n; col++) {
        const source = group[layers.length]!
        const c = layerOf(source, 'Contact sheet', origin, start, end - start)
        if (!layers.length) c.backdrop = p.settings.background
        frame(c, assets[source.assetId]!, w - 6, h - 6)
        const x = w * (col + 0.5)
        const y = h * (r + 0.5)
        const slide = (page + r) % 2 ? 6 : -6
        c.transform.x = { value: x, keyframes: [key(0, x - slide), key(end - start, x + slide)] }
        c.transform.y.value = y
        layers.push(c)
      }
    })
    lay(p, layers)
    start = end
  }
  return true
}
