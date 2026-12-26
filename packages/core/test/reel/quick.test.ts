/** Fast reels: how each of their forms ends and opens, and where words may lie on them. */
import { describe, expect, it } from 'vitest'
import * as core from '../../src/index.ts'
import type { MediaClip, Project, TextClip } from '../../src/index.ts'
import { origin } from '../../src/ops/origin.ts'
import { insertTextClip } from '../../src/ops/insert.ts'
import { overlapArea, textRect } from '../../src/ops/textfit.ts'
import { facesSeen, wordsOffFaces } from '../../src/reel/faces.ts'
import { madeUp, makeReel, SONGS, type Cell } from './matrix.ts'

const SEC = 1_000_000
const pool = madeUp(core)
const [slow, , fast] = SONGS

const cells: Cell[] = ['daylight', 'colours', 'closer', 'match', 'pulse'].flatMap((idea) =>
  [1, 2, 3].flatMap((seed) =>
    (
      [
        [8, 5],
        [15, 10],
      ] as const
    ).map(([items, seconds]) => ({
      idea,
      seed,
      items,
      seconds,
      kind: 'landscape' as const,
      song: seed % 2 ? fast! : slow!,
    })),
  ),
)
const reels = cells.map((cell) => ({ cell, ...makeReel(core, pool, cell) }))

const layersOf = (p: Project): MediaClip[] =>
  p.tracks.flatMap((t) =>
    t.kind === 'overlay'
      ? t.clips.filter((c): c is MediaClip => c.type === 'image' || c.type === 'video')
      : [],
  )

/** Which ways the layers leave the canvas while the last picture is up. */
const waysOut = (p: Project): string => {
  const last = core.mainTrackLayout(p).at(-1)!
  const ways = new Set<string>()
  for (const c of layersOf(p)) {
    const over = c.start + c.duration
    if (over <= last.start + 0.25 * (last.end - last.start) || over > last.end - 100_000) continue
    const at = (t: number, a: 'x' | 'y'): number => core.evaluate(c.transform[a], t)
    const x = at(c.duration, 'x') - at(c.duration - 200_000, 'x')
    const y = at(c.duration, 'y') - at(c.duration - 200_000, 'y')
    if (Math.abs(x) > 400) ways.add('sideways')
    else if (y > 200) ways.add('down')
    else if (y < -200) ways.add('up')
  }
  return [...ways].toSorted().join(' and ') || 'stay'
}

describe('A fast reel', () => {
  it('ends in one of four ways, each of its own', () => {
    const ends = new Map<string, number>()
    for (const { project } of reels) {
      const way = waysOut(project)
      ends.set(way, (ends.get(way) ?? 0) + 1)
    }
    expect([...ends.keys()].toSorted()).toEqual(['down and up', 'sideways', 'stay', 'up'])
    // None of them is what nearly every reel ends with.
    expect(Math.max(...ends.values())).toBeLessThanOrEqual(reels.length * 0.6)
  })

  it('lies on no more than three colours', () => {
    const many = reels.flatMap(({ cell, project }) => {
      // Only the prints lie on them; the other parts of a longer reel have none to be seen.
      const main = core
        .mainTrackLayout(project)
        .filter((e) => (e.clip as MediaClip).transform.rotation.value)
      if (main.length < 4) return []
      const grounds = new Set(main.map((e) => (e.clip as MediaClip).backdrop))
      let turns = 0
      main.forEach((e, i) => {
        const before = main[i - 1]?.clip as MediaClip | undefined
        if (before && before.backdrop !== (e.clip as MediaClip).backdrop) turns++
      })
      return [{ cell, grounds: grounds.size, often: turns / main.length }]
    })
    expect(many.length).toBeGreaterThan(5)
    expect(Math.max(...many.map((m) => m.grounds))).toBeLessThanOrEqual(3)
    // They change with a group and not with every print.
    expect(Math.max(...many.map((m) => m.often))).toBeLessThan(0.4)
  })

  it('opens on another picture than it ends on, and not on the dark one', () => {
    const [same, dark]: Cell[][] = [[], []]
    for (const { cell, project, assets } of reels) {
      const main = core.mainTrackLayout(project).map((e) => assets[e.clip.assetId]!)
      if (main[0]!.id === main.at(-1)!.id) same!.push(cell)
      const light = main.map((a) => a.read!.brightness).toSorted((a, b) => a - b)
      if (main[0]!.read!.brightness <= light[1]!) dark!.push(cell)
    }
    expect({ same, dark }).toEqual({ same: [], dark: [] })
  })
})

describe('Words over changing pictures', () => {
  const run = 'words'
  const alive = (assets: (typeof reels)[number]['assets']): typeof assets =>
    Object.fromEntries(
      Object.entries(assets).map(([id, a]) => [
        id,
        a.read ? { ...a, read: { ...a.read, subjects: ['dog' as const] } } : a,
      ]),
    )

  it('lie across no face at any moment, or are not there', () => {
    let [stay, moved, shorter, gone] = [0, 0, 0, 0]
    for (const reel of reels) {
      const [p, assets] = [structuredClone(reel.project), alive(reel.assets)]
      const text = insertTextClip(p, {
        at: 0,
        duration: 1.6 * SEC,
        text: 'mostly dogs',
        style: { fontSize: 150 },
      })
      text.origin = origin('autoedit', run)
      wordsOffFaces(p, assets, { run, captions: [], own: () => [] })
      const left = p.tracks
        .flatMap((t) => (t.kind === 'text' ? (t.clips as TextClip[]) : []))
        .find((c) => c.id === text.id)
      if (!left) {
        gone++
        continue
      }
      if (left.duration < 1.6 * SEC) shorter++
      else if (left.transform.y.value !== text.transform.y.value) moved++
      else stay++
      expect(left.duration).toBeGreaterThanOrEqual(800_000)
      const box = textRect(left.text, left.style, left.transform.x.value, left.transform.y.value)
      for (const { faces } of facesSeen(p, assets, left.start, left.start + left.duration))
        for (const r of faces)
          expect(overlapArea(box, r) / ((r.x1 - r.x0) * (r.y1 - r.y0))).toBeLessThan(0.07)
    }
    // It is not only by taking all of them away.
    expect(stay + moved + shorter).toBeGreaterThan(0)
    expect(gone).toBeLessThan(reels.length)
  })
})
