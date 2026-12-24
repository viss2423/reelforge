import { expect, it } from 'vitest'
import {
  assembleAutoEdit,
  mainTrackLayout,
  validateProject,
  type AutoEditPlan,
} from '../src/index.ts'
import { asset, project } from './helpers.ts'

const sec = 1_000_000
const reel = (seconds: number, n: number, mode: 'recap' | 'then-now' | 'chaos' | 'travel') => {
  const p = project()
  const images = Array.from({ length: n }, (_, i) =>
    asset({ kind: 'image', width: i % 2 ? 900 : 2160, height: 1440 }),
  )
  const assets = Object.fromEntries(images.map((a) => [a.id, a]))
  const beats = {
    'then-now': [7, 9],
    chaos: [6, 3, 2, 1, 1, 3, 2, 1, 1, 4],
    travel: [6, 2, 2, 4, 2, 2, 6],
    recap: [2, 4, 2, 2, 4, 1, 1, 2, 4, 2, 2, 6],
  }[mode]
  const plan: AutoEditPlan = {
    moments: images.map((a) => ({ assetId: a.id, start: 0, end: sec * 3 })),
    creative: {
      style: 'natural',
      seed: 32,
      target: seconds * sec,
      montage: mode,
      template: {
        slots: beats.map((d) => ({ duration: (d * sec) / 2 })),
      },
    },
  }
  const run = () => assembleAutoEdit(p, plan, assets)
  run()
  expect(validateProject(p, assets)).toEqual([])
  const list = mainTrackLayout(p)
  expect(list.map((e) => e.clip.assetId)).toEqual(images.map((a) => a.id))
  expect(list.at(-1)?.end).toBe(seconds * sec)
  return { p, plan, run, list }
}

it.each([1, 2.5, 5, 7.5, 10, 15, 30, 45, 60, 90, 120, 180])(
  'keeps a %s second recap in bounds through remixes',
  (seconds) => {
    const n = Math.max(3, Math.round(seconds / 1.5))
    const { p, plan, run } = reel(seconds, n, 'recap')
    // The recap's own strips; without the recap the reel may get another idea (techniques.ts).
    const overlays = () =>
      p.tracks
        .filter((t) => t.kind === 'overlay')
        .flatMap((t) => t.clips)
        .filter((c) => c.name === 'Auto edit · Film strip')
    const count = overlays().length
    expect(count).toBeGreaterThanOrEqual(seconds >= 5 ? 2 : 0)
    expect(count).toBeLessThanOrEqual(2 * Math.max(1, Math.round(seconds / 16)))
    for (const c of overlays()) {
      expect(c.start + c.duration).toBeLessThanOrEqual(seconds * sec)
      expect(c.type === 'image' && c.audio.muted).toBe(true)
    }
    run()
    expect(overlays()).toHaveLength(count)
    delete plan.creative!.montage
    run()
    expect(overlays()).toHaveLength(0)
  },
)

it('crossfades two photos on their only cut without shortening the song window', () => {
  const { list } = reel(10, 2, 'then-now')
  expect(list[1]?.clip.transitionIn).toEqual({ type: 'fade', duration: 750000 })
})
it('uses hard cuts for chaos and a soft landing for travel', () => {
  const rush = reel(15, 9, 'chaos').list
  const trip = reel(15, 9, 'travel').list
  expect(rush.every((e) => !e.overlap)).toBe(true)
  expect(trip.at(-1)?.clip.transitionIn?.type).toBe('dissolve')
  expect(rush.map((e) => e.start)).not.toEqual(trip.map((e) => e.start))
})

it.each(['recap', 'chaos', 'travel', 'then-now'] as const)(
  'assembles every integer length from 1 to 180 seconds for %s',
  (mode) => {
    for (let seconds = 1; seconds <= 180; seconds++) {
      const { list } = reel(
        seconds,
        mode === 'then-now' ? 2 : Math.max(4, Math.min(32, Math.round(seconds / 1.4))),
        mode,
      )
      expect(list.every((e) => e.end > e.start)).toBe(true)
    }
  },
)

it('uses silent, in-bounds video inserts and respects manually locked layers', () => {
  const p = project()
  const footage = Array.from({ length: 5 }, () =>
    asset({ kind: 'video', duration: 6 * sec, width: 1920, height: 1080, hasAudio: true }),
  )
  const assets = Object.fromEntries(footage.map((a) => [a.id, a]))
  const plan: AutoEditPlan = {
    moments: footage.map((a) => ({ assetId: a.id, start: sec, end: 4 * sec })),
    creative: {
      style: 'natural',
      seed: 32,
      target: 10 * sec,
      montage: 'recap',
      template: { slots: [{ duration: 2 * sec }] },
    },
  }
  assembleAutoEdit(p, plan, assets)
  const layers = p.tracks.filter((t) => t.kind === 'overlay')
  expect(layers).toHaveLength(2)
  for (const t of layers) {
    const c = t.clips[0]!
    expect(c.type === 'video' && c.audio.muted && c.in + c.duration <= 6 * sec).toBe(true)
  }
  expect(validateProject(p, assets)).toEqual([])
  const locked = layers[0]!
  locked.locked = true
  const snapshot = structuredClone(locked)
  assembleAutoEdit(p, plan, assets)
  expect(p.tracks.filter((t) => t.kind === 'overlay')).toEqual([snapshot])
})
