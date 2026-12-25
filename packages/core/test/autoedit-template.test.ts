import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assembleAutoEdit,
  mainTrackLayout,
  textSpans,
  validateProject,
  type AutoEditPlan,
  type Asset,
} from '../src/index.ts'
import { PackManifest } from '../src/packs.ts'
import { asset, project, words, captionStyle } from './helpers.ts'

const SEC = 1_000_000
const pack = PackManifest.parse(
  JSON.parse(
    readFileSync(new URL('../../../packs/trending-2026-11/pack.json', import.meta.url), 'utf8'),
  ),
)
const reveal = pack.templates.find((t) => t.id === 'reveal-carousel')!
const beats = Array.from({ length: 60 }, (_, i) => (i + 1) * 500_000)
/** Photos that fill the canvas: the moves here are the template's (others: reel/whole.ts). */
const photos = (count: number) =>
  Array.from({ length: count }, () => asset({ kind: 'image', width: 1200, height: 1800 }))

const run = (media: Asset[], extra: Partial<AutoEditPlan> = {}) => {
  const p = project()
  const assets = Object.fromEntries(media.map((a) => [a.id, a]))
  const stats = assembleAutoEdit(
    p,
    {
      moments: media.map((a) => ({ assetId: a.id, start: 0, end: a.duration ?? 2 * SEC })),
      music: { beats },
      creative: { template: reveal, seed: 1, style: 'natural', target: 12 * SEC },
      ...extra,
    },
    assets,
  )
  expect(validateProject(p, assets)).toEqual([])
  const layout = mainTrackLayout(p)
  expect(layout.map((e) => e.clip.assetId)).toEqual([
    ...media.map((a) => a.id),
    ...(extra.creative?.wrapOpening ? [media[0]!.id] : []),
  ])
  return { stats, p, layout, cuts: layout.map((e) => e.start + e.overlap / 2) }
}

describe('Template timing on Auto edit', () => {
  it('uses a real pack’s closing hold, preserves the beat through fades and ignores template text', () => {
    const { cuts, layout, p, stats } = run(photos(5))
    expect(cuts).toEqual([0, 2, 4, 6, 8].map((t) => t * SEC))
    expect(stats.beatSynced).toBe(true)
    expect(layout.at(-1)!.end).toBe(12 * SEC)
    expect(layout.filter((e) => e.overlap).map((e) => e.clip.transitionIn?.type)).toEqual(['fade'])
    expect(textSpans(p)).toEqual([])
    expect(layout.every((e) => e.clip.effects.length === 0)).toBe(true)
    const dx = layout.slice(0, 2).map(({ clip }) => {
      const keys = clip.transform.x.keyframes
      return keys.at(-1)!.value - keys[0]!.value
    })
    expect(dx[0]! * dx[1]!).toBeGreaterThan(0)
  })
  it.each([3, 8, 36])('adapts to %i inputs without repeating clips or adding a slogan', (n) => {
    const { layout, p } = run(photos(n), {
      creative: { style: 'energetic', seed: 5, template: reveal, target: 12 * SEC },
    })
    expect(layout.at(-1)!.end).toBe(12 * SEC)
    expect(textSpans(p)).toEqual([])
  })
  it('keeps dense montages on the half-beat even with a long opening or reveal', () => {
    for (const heavy of [0, 14]) {
      const slots = Array.from({ length: 15 }, (_, i) => ({
        duration: i === heavy ? 12 * SEC : SEC,
      }))
      const { cuts, layout } = run(photos(15), {
        creative: { style: 'natural', seed: 1, template: { slots }, target: 5 * SEC },
      })
      expect(cuts.every((c) => c % 250000 === 0)).toBe(true)
      expect(layout.at(-1)!.end).toBe(5 * SEC)
    }
  })
  it('starts the opening camera move on the last beat without changing source timing', () => {
    const { layout } = run(photos(5), {
      creative: {
        style: 'natural',
        seed: 1,
        target: 12 * SEC,
        template: reveal,
        wrapOpening: true,
      },
    })
    const first = layout[0]!,
      last = layout.at(-1)!
    expect(last.start).toBe(11500000)
    expect(last.end).toBe(12 * SEC)
    expect(first.clip.transform.scale.keyframes[0]?.value).toBeDefined()
    for (const k of ['x', 'y', 'scale'] as const)
      expect(first.clip.transform[k].keyframes[0]?.value).toBe(
        last.clip.transform[k].keyframes.at(-1)?.value,
      )
  })
  it('ends as it begins with photos that do not fill the canvas as well', () => {
    const wide = Array.from({ length: 5 }, () =>
      asset({ kind: 'image', width: 4032, height: 3024 }),
    )
    for (const seed of [1, 2, 3, 4]) {
      const { layout } = run(wide, {
        creative: { style: 'natural', seed, target: 12 * SEC, template: reveal, wrapOpening: true },
      })
      const [first, last] = [layout[0]!.clip, layout.at(-1)!.clip]
      const edge = (c: typeof first, at: 0 | -1): number[] =>
        (['x', 'y', 'scale'] as const).map(
          (k) => c.transform[k].keyframes.at(at)?.value ?? c.transform[k].value,
        )
      expect(edge(last, -1)).toEqual(edge(first, 0))
      expect(last.fit).toBe(first.fit)
    }
  })
  it('moves the reveal when the song changes and keeps both sections in proportion', () => {
    for (const at of [4, 8]) {
      const { cuts } = run(photos(5), {
        creative: {
          style: 'natural',
          seed: 1,
          target: 12 * SEC,
          template: reveal,
          revealAt: 3,
          energy: beats.map((t) => (t < at * SEC ? 0.05 : 1)),
        },
      })
      expect(cuts[3]).toBe(at * SEC)
    }
  })
  it('keeps the proportions with beat sync off, despite a different song grid', () => {
    const { cuts, stats } = run(photos(5), {
      music: { beats, beatSync: false },
      creative: { style: 'natural', seed: 5, template: reveal, target: 9 * SEC },
    })
    expect(cuts).toEqual([0, 1.5, 3, 4.5, 6].map((t) => t * SEC))
    expect(stats.beatSynced).toBe(false)
  })
  it('reserves time for short source videos at either end and a short beat map', () => {
    const { layout } = run(
      [asset({ duration: 425000 }), ...photos(3), asset({ duration: 320000 })],
      { music: { beats: beats.slice(0, 9) } },
    )
    expect(layout[0]!.clip.duration).toBeLessThanOrEqual(425000)
    expect(layout.at(-1)!.clip.duration).toBeLessThanOrEqual(320000)
    expect(layout.at(-1)!.end).toBe(12 * SEC)
  })
  it('keeps a face framed through a push and still when it fills the screen', () => {
    const media = photos(5)
    const { layout } = run(media, {
      creative: {
        style: 'natural',
        seed: 1,
        template: reveal,
        target: 12 * SEC,
        focus: {
          [media[0]!.id]: { x: 0.57, y: 0.5, box: { x: 0.51, y: 0.3, w: 0.12, h: 0.4 } },
          [media[1]!.id]: { x: 0.5, y: 0.5, box: { x: 0, y: 0, w: 1, h: 1 } },
        },
      },
    })
    const transform = layout[0]!.clip.transform
    const subjectX = transform.scale.keyframes.map(
      (k, i) => transform.x.keyframes[i]!.value + (0.57 - 0.5) * 1280 * k.value,
    )
    expect(Math.abs(subjectX[0]! - subjectX[1]!)).toBeLessThan(1)
    expect(layout[1]!.clip.transform.scale.keyframes.map((k) => k.value)).toEqual([1, 1])
  })
  it('does not impose template timing on speech', () => {
    const clips = [asset(), asset(), asset()]
    const captions = { transcripts: { [clips[0]!.id]: words(8) }, style: captionStyle() }
    const plain = run(clips, {
      captions,
      creative: { style: 'natural', seed: 1, target: 12 * SEC },
    })
    const templated = run(clips, { captions })
    expect(templated.cuts).toEqual(plain.cuts)
    expect(templated.stats.captionWords).toBeGreaterThan(0)
  })
})
