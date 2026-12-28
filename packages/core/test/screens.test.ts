import { describe, expect, it } from 'vitest'
import {
  assembleAutoEdit,
  CONCEPT_IDS,
  createProject,
  mainTrackLayout,
  meetGoal,
  projectDuration,
  READ_VERSION,
  validateProject,
  type Asset,
  type AutoEditCreative,
} from '../src/index.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000
const photo = (i: number, screen: boolean) =>
  asset({
    id: 'photo-' + i,
    kind: 'image',
    width: i % 2 ? 1290 : 1920,
    height: i % 2 ? 2796 : 1080,
    read: {
      v: READ_VERSION,
      seen: true,
      palette: [{ hex: '#3388cc', share: 0.9 }],
      warmth: 0,
      contrast: 0.5,
      brightness: 0.6,
      colour: 0.4,
      light: 'day',
      shot: 'medium',
      motion: 0.4,
      moods: {},
      subjects: screen ? ['screen'] : ['dog', 'screen'],
      occasions: {},
      stages: {},
      quality: 0.6,
    },
  })
const roll = (screens: number[], seconds: number, creative?: Partial<AutoEditCreative>) => {
  const images = Array.from({ length: 12 }, (_, i) => photo(i, screens.includes(i)))
  const assets: Record<string, Asset> = Object.fromEntries(images.map((a) => [a.id, a]))
  const p = createProject({ name: 'Screens' })
  const plan = {
    moments: images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
    music: { beats: Array.from({ length: 100 }, (_, i) => i * 500_000) },
    ...(creative
      ? {
          creative: {
            style: 'natural' as const,
            seed: 1,
            target: seconds * SEC,
            ending: false as const,
            ...creative,
          },
        }
      : {}),
  }
  assembleAutoEdit(p, plan, assets)
  meetGoal(p, { seconds, atMost: false }, assets)
  expect(validateProject(p, assets)).toEqual([])
  expect(projectDuration(p)).toBe(seconds * SEC)
  const shots = mainTrackLayout(p)
  expect(shots.map((s) => s.clip.assetId).toSorted()).toEqual(images.map((a) => a.id).toSorted())
  const layers = p.tracks.flatMap((t) => (t.kind === 'overlay' ? t.clips : []))
  for (const i of screens) {
    const shot = shots.find((e) => e.clip.assetId === images[i]!.id)!
    const c = shot.clip
    expect(c.type).toBe('image')
    if (c.type !== 'image') throw Error('image expected')
    expect(c.fit).toBe('contain')
    expect(c.autoMotion).toBe('none')
    expect(Object.values(c.crop).some(Boolean)).toBe(false)
    expect(c.transform.x).toMatchObject({ value: 540, keyframes: [] })
    expect(c.transform.y).toMatchObject({ value: 960, keyframes: [] })
    expect(c.transform.scale).toMatchObject({ value: 1, keyframes: [] })
    expect(layers.filter((l) => 'assetId' in l && l.assetId === c.assetId)).toEqual([])
    expect(layers.filter((l) => l.start < shot.end && l.start + l.duration > shot.start)).toEqual(
      [],
    )
  }
  return { p, shots, layers, assets, plan }
}

describe('Screenshots in auto edits', () => {
  it.each([...CONCEPT_IDS])('leaves the entire screen visible through %s', (id) => {
    for (const seconds of [5, 24]) {
      const { shots } = roll([0, 5, 11], seconds, {
        signature: { id, turns: [5], words: true, fast: seconds === 5 },
      })
      expect(shots.filter(({ clip }) => clip.fit === 'contain')).toHaveLength(3)
    }
  })
  it('keeps neighbouring photos in the layout even if screen is a secondary label', () => {
    expect(
      roll([4], 5, { signature: { id: 'colours', turns: [], fast: true, words: true } }).layers
        .length,
    ).toBeGreaterThan(4)
  })
  it('keeps a reel of screenshots still even without a template', () => {
    const all = Array.from({ length: 12 }, (_, i) => i)
    expect(roll(all, 24).layers).toEqual([])
    expect(roll(all, 24, { montage: 'recap' }).layers).toEqual([])
  })
  it('keeps a manual crop on another take and declines a generated view of part of a screen', () => {
    const { p, shots, assets, plan } = roll([1, 2], 24, {})
    const manual = shots[1]!.clip
    const generated = shots[2]!.clip
    const crop = { top: 0.15, bottom: 0.15, left: 0, right: 0 }
    manual.crop = { ...crop }
    manual.autoMotion = 'panLeft'
    delete manual.motionOrigin
    assembleAutoEdit(
      p,
      { ...plan, moments: plan.moments.map((m) => ({ ...m, view: crop })) },
      assets,
    )
    const after = mainTrackLayout(p)
    const kept = after.find((e) => e.clip.assetId === manual.assetId)!.clip
    expect(kept.crop).toEqual(crop)
    expect(kept.autoMotion).toBe('panLeft')
    const whole = after.find((e) => e.clip.assetId === generated.assetId)!.clip
    expect(whole.view).toBeUndefined()
    expect(whole.fit).toBe('contain')
    expect(Object.values(whole.crop).some(Boolean)).toBe(false)
  })
})
