/** A photo in a photo (reel/zoom.ts): one move of the camera, every photo whole, nothing bare. */
import { describe, expect, it } from 'vitest'
import {
  applyConcept,
  assembleAutoEdit,
  createProject,
  evaluate,
  formOf,
  inViews,
  mainTrackLayout,
  makeConcepts,
  namedIdea,
  meetGoal,
  READ_VERSION,
  readReel,
  reelOfParts,
  validateProject,
  QUICK_FORM,
  type Asset,
  type MediaClip,
  type Project,
} from '../src/index.ts'
import { Stage } from '../src/reel/signatures.ts'
import { zoom } from '../src/reel/zoom.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000
/** Prints of nothing in common, so that none is taken for another. */
const print = (i: number): string =>
  btoa(String.fromCharCode(...Array.from({ length: 128 }, (_, k) => (k % 41 === i ? 100 : 3))))
const [W, H] = [1080, 1920]
type Shape = 'upright' | 'wide' | 'mixed'
const photo = (i: number, shape: Shape): Asset => {
  const wide = shape === 'wide' || (shape === 'mixed' && i % 2 === 0)
  return asset({
    id: `p${i}`,
    kind: 'image',
    width: wide ? 4032 : 3024,
    height: wide ? 3024 : 4032,
    read: {
      v: READ_VERSION,
      seen: true,
      palette: [{ hex: '#3366aa', share: 0.7 }],
      warmth: (i % 3) / 3,
      contrast: 0.5,
      brightness: 0.2 + ((i * 7) % 10) / 14,
      colour: 0.5,
      light: 'day',
      shot: 'medium',
      motion: 0.3,
      moods: {},
      subjects: ['tree'],
      occasions: {},
      stages: {},
      quality: 0.5,
      subject: { x: 0.35, y: 0.3, w: 0.3, h: 0.4 },
    },
  })
}
const make = (
  n: number,
  seconds: number,
  shape: Shape,
  take = 0,
  over: (a: Asset) => Asset = (a) => a,
) => {
  const images = Array.from({ length: n }, (_, i) => over(photo(i, shape)))
  const assets = Object.fromEntries(images.map((a) => [a.id, a]))
  const reel = readReel(images)!
  const o = { target: seconds * SEC, style: 'aesthetic' as const, seed: 1 }
  const concept = makeConcepts(reel, o).find((c) => c.id === 'zoom')!
  const beats = Array.from({ length: 200 }, (_, i) => i * 0.5 * SEC)
  const plan = applyConcept(
    {
      moments: images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
      music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
      creative: { ...o, seed: 1 + take, ending: false },
    },
    concept,
    reel,
    assets,
  )!
  const p = createProject({ name: 'zoom' })
  assembleAutoEdit(p, plan, assets)
  meetGoal(p, { seconds, atMost: false }, assets)
  expect(validateProject(p, assets)).toEqual([])
  const shots = mainTrackLayout(p).map((e) => ({ ...e, clip: e.clip as MediaClip }))
  return { p, assets, shots, held: concept.shots.findIndex((s) => s.part === 'peak') }
}
/** From the lowest up. */
const layers = (p: Project): MediaClip[] =>
  p.tracks.flatMap((t) => (t.kind === 'overlay' ? (t.clips as MediaClip[]) : []))
const at = (p: Project, t: number): MediaClip[] =>
  layers(p).filter((c) => c.start <= t && c.start + c.duration > t)
const box = (c: MediaClip, assets: Record<string, Asset>, t: number) => {
  const a = assets[c.assetId]!
  const [x, y, s] = (['x', 'y', 'scale'] as const).map((k) => evaluate(c.transform[k], t - c.start))
  const fit = Math.min(W / a.width!, H / a.height!) * s!
  const [w, h] = [a.width! * fit, a.height! * fit]
  return { x0: x! - w / 2, x1: x! + w / 2, y0: y! - h / 2, y1: y! + h / 2, w, h }
}

const CASES: [number, number, Shape][] = [
  [4, 5, 'mixed'],
  [8, 15, 'wide'],
  [12, 10, 'mixed'],
  [21, 10, 'upright'],
  [21, 5, 'mixed'],
  [40, 30, 'wide'],
]

describe.each(CASES)('%d photos in %d s, %s', (n, seconds, shape) => {
  const { p, assets, shots, held } = make(n, seconds, shape)

  it('shows each of them whole, over nearly all of the width', () => {
    for (const [i, e] of shots.entries()) {
      if (i === held || i === n - 1) continue
      const t = e.end - 1000
      const own = at(p, t).find((c) => c.assetId === e.clip.assetId)!
      const b = box(own, assets, t)
      expect(Object.values(own.crop).some(Boolean)).toBe(false)
      expect(b.w).toBeGreaterThan(0.9 * W)
      expect(Math.min(b.x0, b.y0, W - b.x1, H - b.y1)).toBeGreaterThan(-2)
    }
  })

  it('is one move: over a cut everything stays where it is', () => {
    let seen = 0
    for (const [i, e] of shots.entries()) {
      if (!i) continue
      const [a, b] = [at(p, e.start - 1), at(p, e.start)]
      for (const c of a) {
        const next = b.find((x) => x.assetId === c.assetId)
        if (!next || n === 4) continue
        const [was, is] = [box(c, assets, e.start - 1), box(next, assets, e.start)]
        // What is seen of it: far off the canvas a rounded scale is many pixels.
        const off = Math.max(Math.abs(was.x0 - is.x0), Math.abs(was.y0 - is.y0)) / (is.w / W)
        expect(off).toBeLessThan(6)
        seen++
      }
    }
    expect(seen).toBeGreaterThanOrEqual(n === 4 ? 0 : n - 1)
  })

  it('leaves nothing bare, with few pictures at once', () => {
    const end = shots.at(-1)!.end
    for (let t = 0; t < end; t += 100_000) {
      const on = at(p, t)
      expect(on.length).toBeLessThan(6)
      const boxes = on.map((c) => box(c, assets, t))
      const main = shots.find((e) => t >= e.start && t < e.end)!
      // Under them is the photo itself, which fills the canvas.
      const covered = [20, W / 2, W - 20].flatMap((x) =>
        [20, H / 2, H - 20].map((y) =>
          boxes.some((b) => b.x0 <= x && b.x1 >= x && b.y0 <= y && b.y1 >= y),
        ),
      )
      expect([main.clip.fit, covered.every(Boolean)]).toEqual(['cover', true])
    }
  })

  it('stops on one, and at the end, with nothing on it', () => {
    const alone = [held, n - 1].filter(
      (i) => i > 0 && assets[shots[i]!.clip.assetId]!.height! > 3500,
    )
    for (const i of alone) {
      const e = shots[i]!
      if (e.end - e.start < 1.2 * SEC) continue
      const on = at(p, e.end - 1000)
      // What is under it is hidden by it.
      const own = on.findIndex((c) => c.assetId === e.clip.assetId)
      const seen = on.slice(own).filter((c) => {
        const b = box(c, assets, e.end - 1000)
        return b.x1 > 0 && b.x0 < W && b.y1 > 0 && b.y0 < H
      })
      expect(seen.map((c) => c.assetId)).toEqual([e.clip.assetId])
      const b = box(seen[0]!, assets, e.end - 1000)
      expect(b.w).toBeGreaterThan(W)
      expect(b.h).toBeGreaterThan(H)
    }
  })
})

it('goes into the photos after the one it stops on, and comes out of them before', () => {
  const { p, assets, shots, held } = make(21, 10, 'upright')
  const grows = (i: number): boolean => {
    const e = shots[i]!
    const own = (time: number) => at(p, time).find((c) => c.assetId === e.clip.assetId)
    const first = own(e.start)!
    const late = e.end - 1000
    return box(first, assets, e.start).w < box(own(late) ?? first, assets, late).w
  }
  expect(shots.slice(1, held).map((_, i) => grows(i + 1))).not.toContain(true)
  expect(shots.slice(held + 1).map((_, i) => grows(held + 1 + i))).not.toContain(false)
})

it('has no print on the face of anybody', () => {
  for (const [fx, fy] of [
    [0.3, 0.3],
    [0.72, 0.35],
    [0.5, 0.2],
    [0.6, 0.62],
  ] as const) {
    const face = (a: Asset): Asset => ({
      ...a,
      read: { ...a.read!, subject: { x: fx - 0.18, y: fy - 0.12, w: 0.36, h: 0.36 } },
      subject: {
        fx,
        fy,
        x: fx - 0.18,
        y: fy - 0.12,
        w: 0.36,
        h: 0.36,
        faces: 1,
        confidence: 0.9,
        source: 'face',
      },
    })
    const { p, assets, shots } = make(21, 15, 'mixed', 0, face)
    for (const e of shots) {
      const t = e.end - 1000
      const on = at(p, t)
      const i = on.findIndex((c) => c.assetId === e.clip.assetId)
      const own = box(on[i]!, assets, t)
      const [x, y] = [own.x0 + fx * own.w, own.y0 + fy * own.h]
      const half = 0.05 * own.w
      for (const c of on.slice(i + 1)) {
        const b = box(c, assets, t)
        const off = b.x0 > x + half || b.x1 < x - half || b.y0 > y + half || b.y1 < y - half
        expect(off).toBe(true)
      }
    }
  }
})

it('stands on one and goes straight through the next ones, but not where all are quick', () => {
  const long = (n: number, seconds: number): number[] =>
    make(n, seconds, 'upright').shots.map((e) => (e.end - e.start) / SEC)
  const some = long(21, 15).slice(1, -1)
  expect(Math.max(...some) / Math.min(...some)).toBeGreaterThan(2)
  expect(Math.min(...long(12, 4).slice(1, -1))).toBeGreaterThan(0.2)
})

it('stops on an upright one when there is any', () => {
  for (const take of [0, 1, 2]) {
    const { assets, shots, held } = make(12, 10, 'mixed', take)
    const a = assets[shots[held]!.clip.assetId]!
    expect(a.height!).toBeGreaterThan(a.width!)
  }
})

const print = (i: number): string =>
  btoa(String.fromCharCode(...Array.from({ length: 128 }, (_, k) => (k % 41 === i ? 100 : 3))))

it('holds another moment in the middle than it begins and ends with', () => {
  const best = ['p3', 'p9', 'p15']
  for (const take of [0, 1, 2, 3, 4]) {
    // The best one is there three times, as copies are.
    const { shots, held } = make(21, 10, 'upright', take, (a) => ({
      ...a,
      read: {
        ...a.read!,
        print: print(best.includes(a.id) ? 3 : Number(a.id.slice(1))),
        ...(best.includes(a.id) ? { shot: 'close' as const, quality: 0.95 } : {}),
      },
    }))
    const there = [0, held, shots.length - 1].filter((i) => best.includes(shots[i]!.clip.assetId))
    expect(there.length).toBeLessThan(2)
  }
})

it('puts a strong one between two weak ones', () => {
  const pale = ['p2', 'p3', 'p4', 'p5', 'p6', 'p7']
  for (const take of [0, 1, 2]) {
    const { shots } = make(21, 10, 'upright', take, (a) => ({
      ...a,
      read: {
        ...a.read!,
        print: print(Number(a.id.slice(1))),
        ...(pale.includes(a.id) ? { quality: 0.05, colour: 0.05, contrast: 0.1 } : {}),
      },
    }))
    const at = shots.flatMap((e, i) => (pale.includes(e.clip.assetId) ? [i] : []))
    for (const i of at) expect(at).not.toContain(i + 1)
  }
})

describe('Over some shots in a row, with other looks before and after', () => {
  it.each([
    [0, 5],
    [4, 9],
    [9, 14],
  ])('from %d to %d: only there, from one photo alone to one alone', (a, b) => {
    const { p, assets } = make(14, 15, 'upright')
    p.tracks = p.tracks.filter((t) => t.kind !== 'overlay')
    const beats = Array.from({ length: 60 }, (_, i) => i * 0.5 * SEC)
    const st = new Stage(p, { assets, beats, beat: 0.5 * SEC, origin: { by: 'autoedit' } }, false)
    const part = st.shots.slice(a, b)
    zoom(st, undefined, 1, part)
    const [from, to] = [part[0]!.e.start, part.at(-1)!.e.end]
    const all = layers(p)
    expect(all.length).toBeGreaterThan(b - a)
    expect(all.every((c) => c.start >= from && c.start + c.duration <= to)).toBe(true)
    const own = new Set(part.map((s) => s.clip.assetId))
    expect(all.every((c) => own.has(c.assetId))).toBe(true)
    for (const [t, s] of [
      [from, part[0]!],
      [to - 1000, part.at(-1)!],
    ] as const) {
      const top = at(p, t).findLast((c) => {
        const q = box(c, assets, t)
        return q.x1 > 0 && q.x0 < W && q.y1 > 0 && q.y0 < H
      })
      expect(top?.assetId ?? s.clip.assetId).toBe(s.clip.assetId)
      if (!top) continue
      const q = box(top, assets, t)
      expect(Math.max(q.x0, q.y0, W - q.x1, H - q.y1)).toBeLessThan(1)
    }
  })
})

describe('Where it is offered', () => {
  const ideas = (images: readonly Asset[], seconds = 10): string[] => {
    const assets = Object.fromEntries(images.map((a) => [a.id, a]))
    const moments = images.map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC }))
    const all = images.length < 4 ? inViews(moments, assets, seconds * SEC, 1) : moments
    const parts = reelOfParts(all, assets)!
    const o = { target: seconds * SEC, style: 'aesthetic' as const, seed: 1 }
    return makeConcepts(parts.reel, { ...o, words: 'an infinite zoom' }).map((c) => c.id)
  }
  const some = (n: number): Asset[] => Array.from({ length: n }, (_, i) => photo(i, 'upright'))

  it('not for one, two or three photos, whose parts would lie on each other', () => {
    for (const n of [1, 2, 3])
      for (const seconds of [5, 15, 30]) expect(ideas(some(n), seconds)).not.toContain('zoom')
  })

  it('not for one photo that was added several times', () => {
    const same = some(6).map((a) => ({ ...a, read: { ...a.read!, print: print(3) } }))
    expect(ideas(same)).not.toContain('zoom')
  })

  it('first when it is asked for by name, from four photos on', () => {
    const own = (n: number) =>
      some(n).map((a, i) => ({ ...a, read: { ...a.read!, print: print(i) } }))
    for (const n of [4, 14, 40]) expect(ideas(own(n))[0]).toBe('zoom')
    expect(namedIdea('a photo in a photo please')).toBe('zoom')
    expect(namedIdea('zoom in on the dog')).toBeUndefined()
  })

  it('as a form that no other idea has, at any pace', () => {
    for (const each of [0.3, 1, 3]) {
      const forms = Object.keys(QUICK_FORM).map((id) => formOf(id, each * SEC))
      expect(forms.filter((x) => x === 'zoom')).toHaveLength(1)
    }
  })
})
