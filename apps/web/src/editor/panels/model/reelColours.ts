/**
 * Colours to offer first: those of the reel's own pictures, so a title or a backdrop belongs
 * to them. After them come a few that read well on anything.
 */
import type { Asset, Project } from '@reelforge/core'
import { mainMediaClips } from './draft.ts'

const PLAIN = ['#FFFFFF', '#000000'] as const
const ALWAYS = ['#F5E6C8', '#FFE400', '#FF3B30', '#007AFF', '#34C759'] as const
const MOST = 7
/** Closer than this (0..441 in RGB) two colours look like one swatch twice. */
const APART = 64

type Rgb = readonly [number, number, number]

const rgbOf = (hex: string): Rgb => {
  const n = Number.parseInt(hex.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}
const apart = (a: Rgb, b: Rgb): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

export function reelColours(
  project: Project | null | undefined,
  assets: Readonly<Record<string, Pick<Asset, 'read'>>>,
): string[] {
  const used = new Set(project ? mainMediaClips(project).map((c) => c.assetId) : [])
  const found = [...used]
    .flatMap((id) => assets[id]?.read?.palette ?? [])
    .map(({ hex, share }) => {
      const rgb = rgbOf(hex)
      const colourful = (Math.max(...rgb) - Math.min(...rgb)) / 255
      // A small strong colour is remembered before a large grey one.
      return { hex: hex.toUpperCase(), rgb, weight: (0.08 + colourful) * Math.sqrt(share) }
    })
    .toSorted((a, b) => b.weight - a.weight || a.hex.localeCompare(b.hex))
  const taken: Rgb[] = PLAIN.map(rgbOf)
  const own: string[] = []
  for (const { hex, rgb } of found) {
    if (own.length === MOST) break
    if (taken.some((t) => apart(t, rgb) < APART)) continue
    taken.push(rgb)
    own.push(hex)
  }
  return [...PLAIN, ...own, ...ALWAYS]
}
