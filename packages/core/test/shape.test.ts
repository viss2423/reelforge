import { describe, expect, it } from 'vitest'
import { createProject, reshapePhoto, type MediaClip } from '../src/index.ts'
import { makeMediaClip } from '../src/ops/insert.ts'

const LYING = { width: 4032, height: 3024 }
const UPRIGHT = { width: 3024, height: 4032 }
const by = { by: 'autoedit' as const, run: 'r' }
const SEC = 1_000_000

const clip = (over: Partial<MediaClip> = {}): MediaClip =>
  Object.assign(
    makeMediaClip({ id: 'c', type: 'image', assetId: 'a', start: 0, duration: SEC }),
    over,
  )
const reel = (main: MediaClip[], over: MediaClip[] = []) => {
  const p = createProject({ name: 'r' })
  p.tracks.find((t) => t.kind === 'main')!.clips = main
  if (over.length) p.tracks.push({ ...p.tracks[0]!, id: 'o', kind: 'overlay', clips: over })
  return p
}
const placed = (values: number[], motion = true): MediaClip => {
  const c = clip(motion ? { motionOrigin: by } : {})
  c.transform.x = {
    value: values[0]!,
    keyframes: values.map((value, i) => ({ t: i * SEC, value, easing: 'linear' })),
  }
  return c
}
/** Width for height of the part that is shown. */
const shape = (c: MediaClip, s: { width: number; height: number }) =>
  ((1 - c.crop.left - c.crop.right) * s.width) / ((1 - c.crop.top - c.crop.bottom) * s.height)

describe('reels made with the wrong size of a photo', () => {
  it('a move over it ends where the photo ends', () => {
    // As far as a landscape goes: 740 px off the middle. An upright one has 180.
    const c = placed([540, 1280])
    expect(reshapePhoto(reel([c]), 'a', LYING, UPRIGHT)).toBe(true)
    expect(c.transform.x.keyframes.map((k) => k.value)).toEqual([540, 720])
    expect(c.transform.y.value).toBe(960)
  })

  it('what was in the middle stays there', () => {
    const c = placed([640])
    reshapePhoto(reel([c]), 'a', LYING, UPRIGHT)
    // 100 px of 2560 are 56 of 1440.
    expect(c.transform.x.value).toBeCloseTo(596.3, 1)
  })

  it('leaves what somebody placed by hand, unless an edge would show', () => {
    const near = placed([640], false)
    reshapePhoto(reel([near]), 'a', LYING, UPRIGHT)
    expect(near.transform.x.value).toBe(640)
    const far = placed([900], false)
    reshapePhoto(reel([far]), 'a', LYING, UPRIGHT)
    expect(far.transform.x.value).toBe(720)
    // An edge that was to be seen is still seen.
    const out = placed([1500], false)
    reshapePhoto(reel([out]), 'a', LYING, UPRIGHT)
    expect(out.transform.x.value).toBe(1500)
  })

  it('a card keeps its form and its place, with more of the photo in it', () => {
    const w = (1080 / 1920) * (3024 / 4032)
    const crop = { left: 0.4, right: 0.6 - w, top: 0, bottom: 0 }
    const c = clip({ crop, fit: 'contain', origin: by })
    const was = shape(c, LYING)
    const at = structuredClone(c.transform)
    reshapePhoto(reel([], [c]), 'a', LYING, UPRIGHT)
    expect(shape(c, UPRIGHT)).toBeCloseTo(was, 4)
    expect(c.crop.top + c.crop.bottom).toBeCloseTo(0, 5)
    expect(c.crop.left + (1 - c.crop.right)).toBeCloseTo(2 * (0.4 + w / 2), 3)
    expect(c.transform).toEqual(at)
  })

  it('pieces that make one picture still meet', () => {
    const strip = (i: number, start = 0) =>
      clip({
        id: `s${i}`,
        start,
        crop: { left: 0.3 + i * 0.1, right: 0.6 - i * 0.1, top: 0, bottom: 0 },
        fit: 'contain',
        origin: by,
      })
    const all = [strip(0), strip(1), strip(2)]
    reshapePhoto(reel([], all), 'a', LYING, UPRIGHT)
    for (const i of [0, 1]) expect(1 - all[i]!.crop.right).toBeCloseTo(all[i + 1]!.crop.left, 5)
    for (const c of all) {
      expect(shape(c, UPRIGHT)).toBeCloseTo((0.1 * 4) / 3, 4)
      for (const v of Object.values(c.crop)) expect(v).toBeGreaterThanOrEqual(0)
    }
  })

  it('does not touch other photos, nor a size that was right', () => {
    const c = placed([1280])
    const p = reel([c])
    expect(reshapePhoto(p, 'b', LYING, UPRIGHT)).toBe(false)
    expect(reshapePhoto(p, 'a', LYING, { width: 2016, height: 1512 })).toBe(false)
    expect(c.transform.x.value).toBe(1280)
  })
})
