import { describe, expect, it } from 'vitest'
import {
  applyConcept,
  assembleAutoEdit,
  createProject,
  evaluate,
  mainTrackLayout,
  makeConcepts,
  meetGoal,
  projectDuration,
  READ_VERSION,
  readReel,
  validateProject,
  type MediaClip,
} from '../src/index.ts'
import { asset } from './helpers.ts'

function edit(seed: number, faces = false) {
  const images = Array.from({ length: 10 }, (_, i) =>
    asset({
      kind: 'image',
      width: i % 2 ? 1080 : 1920,
      height: i % 2 ? 1440 : 1080,
      read: {
        v: READ_VERSION,
        seen: true,
        palette: [{ hex: ['#ee0000', '#00ff00', '#ffffff', '#2222ff'][i % 4]!, share: 0.6 }],
        warmth: 0,
        contrast: 0.6,
        brightness: (i + 1) / 11,
        colour: 0.4,
        light: i < 5 ? 'day' : 'golden',
        shot: i % 3 ? 'medium' : 'wide',
        motion: 0.25,
        moods: {},
        subjects: ['food'],
        occasions: {},
        stages: {},
        quality: 0.6,
      },
      ...(faces
        ? {
            subject: {
              source: 'face',
              x: 0.2,
              y: 0.2,
              w: 0.6,
              h: 0.6,
              fx: 0.5,
              fy: 0.5,
              faces: 1,
              confidence: 1,
            },
          }
        : {}),
    }),
  )
  const assets = Object.fromEntries(images.map((a) => [a.id, a]))
  const reel = readReel(images)!
  const creative = {
    style: 'natural' as const,
    target: 15_000_000,
    seed: 1,
    ending: false as const,
  }
  const concept = makeConcepts(reel, creative).find((c) => c.id === 'pulse')!
  const plan = applyConcept(
    {
      moments: images.map((a) => ({ assetId: a.id, start: 0, end: 2_000_000 })),
      music: { beats: Array.from({ length: 50 }, (_, i) => i * 500_000) },
      creative,
    },
    concept,
    reel,
    assets,
  )!
  plan.creative!.signature!.seed = seed
  const p = createProject({ name: 'Pictures' })
  assembleAutoEdit(p, plan, assets)
  meetGoal(p, { seconds: 15, atMost: false }, assets)
  expect(validateProject(p, assets)).toEqual([])
  expect(projectDuration(p)).toBe(15_000_000)
  const prints = p.tracks
    .flatMap((t) => t.clips)
    .filter((c): c is MediaClip => c.type === 'image' && c.name === 'Auto edit · Step inside')
  return { p, prints, assets }
}

describe('A photo inside another', () => {
  it('enters the next shot once and matches the opening crop to within half a pixel', () => {
    const { p, prints, assets } = edit(1)
    expect(prints).toHaveLength(1)
    const c = prints[0]!
    expect(c.duration).toBeLessThanOrEqual(720_000)
    const cut = mainTrackLayout(p).find((s) => s.start === c.start + c.duration)!
    expect(cut.clip.assetId).toBe(c.assetId)
    expect(evaluate(c.transform.scale, c.duration)).toBe(1)
    expect(evaluate(c.transform.x, c.duration)).toBe(540)
    expect(evaluate(c.transform.y, c.duration)).toBe(960)
    const a = assets[c.assetId]!
    const sourceScale =
      Math.max(1080 / a.width!, 1920 / a.height!) * evaluate(cut.clip.transform.scale, 0)
    const w = a.width! * sourceScale,
      h = a.height! * sourceScale
    expect((1 - c.crop.left - c.crop.right) * w).toBeCloseTo(1080, 0)
    expect((1 - c.crop.top - c.crop.bottom) * h).toBeCloseTo(1920, 0)
    expect((0.5 - c.crop.left) * w).toBeCloseTo(evaluate(cut.clip.transform.x, 0), 0)
    expect((0.5 - c.crop.top) * h).toBeCloseTo(evaluate(cut.clip.transform.y, 0), 0)
  })
  it('leaves another take alone and never drops an inset on a face', () => {
    expect(edit(3).prints).toHaveLength(0)
    expect(edit(1, true).prints).toHaveLength(0)
  })
})
