/**
 * What cannot be seen: everything below a picture that fills the canvas, for as long as it does.
 * A handmade reel lies on sheets of paper with the photos on the main track under them; loading
 * and drawing those as well costs a phone as much as the pictures one sees. The export leaves out
 * the same clips (core's `coversEverything`).
 */
import type { Asset, Project } from '@reelforge/core'
import {
  CANVAS_H,
  CANVAS_W,
  computeLayer,
  createLayerState,
  type LayerContext,
  type LayerState,
} from './layers.ts'
import type { VisualClip } from './resolve.ts'

/** Pictures without a clear spot: photos, and the paper a handmade reel is laid on. */
const solid = (a: Asset | undefined): boolean =>
  a?.paper ? a.paper.as === 'sheet' : /^image\/(jpe?g|hei[cf])$/.test(a?.mime ?? '')

/** Whether a layer reaches all four corners of the canvas. */
export function reachesCorners(l: Pick<LayerState, 'm'>): boolean {
  const [a, b, c, d, e, f] = l.m as unknown as [number, number, number, number, number, number]
  const det = a * d - b * c
  if (Math.abs(det) < 1e-9) return false
  // A quarter of a canvas px of rounding.
  const half = 0.5 + 0.25 / CANVAS_W
  for (const x of [-1, 1])
    for (const y of [-1, 1]) {
      const u = (d * (x - e) - c * (y - f)) / det
      const v = (a * (y - f) - b * (x - e)) / det
      if (Math.abs(u) > half || Math.abs(v) > half) return false
    }
  return true
}

const NO_PRESETS: LayerContext = {}
const layer = createLayerState()

/** True when nothing below an overlay clip can be seen in any of its frames. */
export function coversEverything(clip: VisualClip, asset: Asset | undefined, fps: number): boolean {
  if (clip.type !== 'image' || clip.blendMode !== 'normal' || clip.chromaKey?.enabled) return false
  if (!asset?.width || !asset.height || !solid(asset) || clip.effects.length > 0) return false
  if (clip.background?.mode === 'remove') return false
  const src = { width: asset.width, height: asset.height, rotation: 0 as const, duration: 0 }
  const { x, y, scale, rotation, opacity } = clip.transform
  const moves =
    clip.autoMotion !== 'none' ||
    [x, y, scale, rotation, opacity].some((v) => v.keyframes.length > 0)
  const step = 1e6 / fps
  for (let t = 0; t < (moves ? clip.duration : 1); t += step) {
    computeLayer(clip, t, src, NO_PRESETS, layer)
    if (layer.opacity < 0.999 || !reachesCorners(layer)) return false
  }
  return true
}

/** Two clips that should meet do so to within this (us): less than it is no gap. */
const TOUCHING = 1000

interface Span {
  trackIndex: number
  start: number
  end: number
}

/** The clips that cover the canvas, and from when on each other clip can be seen. */
export class CoverIndex {
  readonly #covers: Span[] = []
  readonly #clips = new Set<VisualClip>()

  constructor(p: Project, assets: Readonly<Record<string, Asset>>) {
    const main = p.tracks.findIndex((t) => t.kind === 'main')
    p.tracks.forEach((t, trackIndex) => {
      if (t.kind !== 'overlay' || t.hidden || trackIndex < main) return
      for (const c of t.clips) {
        if (c.type !== 'image') continue
        if (!coversEverything(c, assets[c.assetId], p.settings.fps)) continue
        this.#clips.add(c)
        this.#covers.push({ trackIndex, start: c.start, end: c.start + c.duration })
      }
    })
    this.#covers.sort((a, b) => a.start - b.start)
  }

  /** Whether anything of the reel is covered at all. */
  get any(): boolean {
    return this.#covers.length > 0
  }

  covers(clip: VisualClip | null): boolean {
    return !!clip && this.#clips.has(clip)
  }

  /**
   * From when on, at `from` or later, a clip that ends at `end` can be seen on its track;
   * Infinity when something lies over it until then.
   */
  seenFrom(trackIndex: number, from: number, end: number): number {
    let t = from
    // (In order of their start, so one pass is enough.)
    for (const c of this.#covers) {
      if (c.start > t + TOUCHING) break
      if (c.trackIndex > trackIndex && c.end > t) t = c.end
    }
    return t >= end - TOUCHING ? Number.POSITIVE_INFINITY : t
  }
}
