/** The rule the creator set: however short the reel, every photo they gave is in it. */
import { describe, expect, it } from 'vitest'
import {
  EDIT_STYLES,
  applyTemplate,
  assembleAutoEdit,
  fitShotsTo,
  keepToPicture,
  mainTrack,
  mainTrackLayout,
  meetGoal,
  planIntents,
  reelLength,
  validateProject,
  withEverySource,
  type Asset,
  type AutoEditMoment,
  type EditStyleId,
  type MediaClip,
  type TemplatePreset,
} from '../src/index.ts'
import { asset, projectWithMain } from './helpers.ts'

const SEC = 1_000_000
const styles = Object.keys(EDIT_STYLES) as EditStyleId[]

const photos = (n: number) => Array.from({ length: n }, () => asset({ kind: 'image' }))
const byId = (list: readonly Asset[]) => Object.fromEntries(list.map((a) => [a.id, a]))

/** What the ranker hands over: only as many photos as fit at two seconds each. */
const ranked = (list: readonly Asset[], target: number): AutoEditMoment[] =>
  list
    .slice(0, Math.max(1, Math.round(target / (2 * SEC))))
    .map((a, i) => ({ assetId: a.id, start: 0, end: 2 * SEC, role: i ? 'value' : 'hook' }))

const reel = (n: number, seconds: number, style: EditStyleId, bpm = 0, songSeconds = 60) => {
  const list = photos(n)
  const song = asset({ kind: 'audio', duration: songSeconds * SEC, hasVideo: false })
  const assets = byId([...list, song])
  const { p } = projectWithMain([])
  const target = seconds * SEC
  const sources = list.map((a) => ({ assetId: a.id, image: true }))
  const beats = bpm
    ? Array.from({ length: Math.floor((songSeconds * bpm) / 60) }, (_, i) =>
        Math.round((i * 60 * SEC) / bpm),
      )
    : []
  assembleAutoEdit(
    p,
    {
      moments: withEverySource(ranked(list, target), sources, target),
      ...(bpm ? { music: { asset: song, in: 0, beats } } : {}),
      creative: { style, seed: n * 7 + seconds, target },
    },
    assets,
  )
  keepToPicture(p, assets, () => void meetGoal(p, { seconds, atMost: false }, assets))
  return { p, assets, list, beats }
}

const shown = (p: Parameters<typeof mainTrack>[0]) =>
  new Set((mainTrack(p).clips as MediaClip[]).map((c) => c.assetId))

describe('every photo is in the reel', () => {
  for (const style of styles)
    for (const seconds of [3, 5, 10, 15, 30, 60])
      it(`${style}, ${seconds} s, 1 to 40 photos`, () => {
        for (const n of [1, 2, 3, 5, 8, 12, 15, 20, 30, 40])
          for (const bpm of [0, 70, 100, 128, 174]) {
            const { p, assets, list } = reel(n, seconds, style, bpm)
            const at = `${n} photos, ${bpm} bpm`
            expect({
              at,
              shown: shown(p).size,
              onTime: Math.abs(reelLength(p) - seconds * SEC) <= 34_000,
              broken: validateProject(p, assets),
            }).toEqual({ at, shown: list.length, onTime: true, broken: [] })
          }
      })

  it.each([0, 100, 128, 174])('100 photos in 5 s at %i bpm stay readable together', (bpm) => {
    const { p, assets, list } = reel(100, 5, 'energetic', bpm)
    const tiles = p.tracks
      .filter((t) => t.kind === 'overlay')
      .flatMap((t) => t.clips)
      .filter((c): c is MediaClip => c.type === 'image')
    expect(validateProject(p, assets)).toEqual([])
    expect(reelLength(p)).toBe(5 * SEC)
    expect(new Set(tiles.map((c) => c.assetId))).toEqual(new Set(list.map((a) => a.id)))
    expect(tiles).toHaveLength(100)
    expect(Math.min(...tiles.map((c) => c.duration))).toBeGreaterThanOrEqual(300_000)
    const arrangements = new Set(
      tiles
        .filter((c) => c.backdrop)
        .map(({ start }) =>
          tiles
            .filter((t) => t.start === start)
            .map((t) => t.transform.y.value)
            .join(','),
        ),
    )
    expect(arrangements.size).toBeGreaterThanOrEqual(4)
    for (let f = 0; f < 150; f++) {
      const now = Math.round((f * SEC) / 30)
      const visible = tiles.filter((c) => c.start <= now && c.start + c.duration > now)
      expect(visible.length).toBeGreaterThanOrEqual(8)
      expect(visible.length).toBeLessThanOrEqual(9)
      expect(visible.filter((c) => c.backdrop)).toHaveLength(1)
    }
  })

  it('holds groups instead of flashing forty photos one at a time in five seconds', () => {
    const { p } = reel(40, 5, 'energetic', 120)
    const tiles = p.tracks.filter((t) => t.kind === 'overlay').flatMap((t) => t.clips)
    expect(tiles.length).toBe(40)
    expect(Math.min(...tiles.map((c) => c.duration))).toBeGreaterThanOrEqual(300_000)
    expect(reelLength(p)).toBe(5 * SEC)
  })

  it('12 photos in 15 seconds are 12 photos, in the order given', () => {
    const { p, list } = reel(12, 15, 'energetic', 120)
    const order = [...shown(p)]
    expect(order).toEqual(list.map((a) => a.id))
  })

  it.each(styles)('15 photos in 5 seconds, %s: none is a flash, none eats the time', (style) => {
    const { p } = reel(15, 5, style, 120)
    const cuts = mainTrackLayout(p).map((e) => e.end - e.start)
    expect(cuts).toHaveLength(15)
    expect(Math.min(...cuts)).toBeGreaterThan(150_000)
    expect(Math.max(...cuts)).toBeLessThan(900_000)
  })

  it('and the cuts are on the beat or half of one', () => {
    const { p } = reel(15, 5, 'energetic', 120)
    const layout = mainTrackLayout(p)
    const off = layout.slice(1).map((e) => {
      const t = (e.start + e.overlap / 2) / 125_000
      return Math.abs(t - Math.round(t)) * 125_000
    })
    expect(off.filter((x) => x < 20_000).length).toBeGreaterThanOrEqual(12)
  })

  it('a song shorter than the reel costs no photo', () => {
    const { p, list } = reel(20, 15, 'energetic', 120, 8)
    expect(shown(p).size).toBe(list.length)
  })
})

describe('making a reel shorter', () => {
  it('keeps every photo down to a few seconds', () => {
    for (const n of [12, 15, 30, 60])
      for (const seconds of [5, 6, 10]) {
        const { p, assets } = reel(n, 30, 'energetic', 120)
        const before = shown(p).size
        expect(fitShotsTo(p, seconds * SEC, assets), `${n} in ${seconds}`).toBe(true)
        meetGoal(p, { seconds, atMost: true }, assets)
        expect(shown(p).size).toBe(before)
        expect(reelLength(p)).toBeLessThanOrEqual(seconds * SEC + 1)
      }
  })
})

describe('photos and videos together', () => {
  const video = (s: number) => asset({ kind: 'video', duration: s * SEC })
  it('each clip has a moment, the ranked ones keep theirs', () => {
    const list = [video(20), ...photos(3), video(12), ...photos(2), video(1)]
    const sources = list.map((a) => ({
      assetId: a.id,
      image: a.kind === 'image',
      start: 0,
      end: a.duration ?? 0,
    }))
    const moments: AutoEditMoment[] = [
      { assetId: list[0]!.id, start: 4 * SEC, end: 7 * SEC, role: 'hook', score: 0.9 },
      { assetId: list[0]!.id, start: 9 * SEC, end: 12 * SEC, role: 'value', score: 0.3 },
      { assetId: list[4]!.id, start: SEC, end: 4 * SEC, role: 'payoff', score: 0.8 },
    ]
    const out = withEverySource(moments, sources, 10 * SEC)
    expect(new Set(out.map((m) => m.assetId)).size).toBe(list.length)
    expect(out[0]).toEqual(moments[0])
    // The weaker second moment of the same video made room.
    expect(out.some((m) => m.start === 9 * SEC)).toBe(false)
    const { p } = projectWithMain([])
    assembleAutoEdit(
      p,
      { moments: out, creative: { style: 'travel', seed: 3, target: 10 * SEC } },
      byId(list),
    )
    expect(shown(p).size).toBe(list.length)
  })

  it('a photo on the timeline twice, from an earlier edit, is one photo', () => {
    const [a, b] = photos(2) as [Asset, Asset]
    const m = (x: Asset): AutoEditMoment => ({ assetId: x.id, start: 0, end: SEC })
    const sources = [a, b, a].map((x) => ({ assetId: x.id, image: true }))
    expect(withEverySource([m(a), m(b), m(a)], sources, 5 * SEC)).toEqual([m(a), m(b)])
  })
})

describe('templates', () => {
  it('take more photos than they have places for', () => {
    const template = {
      id: 't',
      name: 'T',
      fps: 30,
      slots: [
        { duration: SEC, kind: 'any', speed: 1, effects: [] },
        { duration: SEC / 2, kind: 'any', speed: 1, effects: [] },
      ],
    } as unknown as TemplatePreset
    const list = photos(9)
    expect(shown(applyTemplate(template, list, { packs: [] })).size).toBe(9)
  })
})

describe('the chat', () => {
  const kinds = (request: string, steps: Parameters<typeof planIntents>[0]) =>
    planIntents(steps, request, { seconds: 24 }).flatMap((i) =>
      i.kind === 'do' ? [i.step.do] : [i.kind],
    )
  const drop = { do: 'remove', clips: [9, 10, 11, 12] } satisfies Parameters<
    typeof planIntents
  >[0][number]
  const five = { do: 'length', value: 5, text: 'exact' } as const
  it('never drops a photo to make a length', () => {
    for (const ask of [
      'make it 5 seconds',
      'cut my video to 5 seconds on the beat',
      'fit all 12 photos in 5 sec',
      'under 5 seconds but dont remove any photo',
      'give me the best 5 second reel',
      'only 5 seconds long please',
    ])
      expect([ask, ...kinds(ask, [drop, five])]).toEqual([ask, 'fit'])
  })
  it('still removes what it is told to', () => {
    expect(kinds('remove the last 4 and make it 5 seconds', [drop, five])).toContain('remove')
    expect(kinds('only the first 8 photos, 5 seconds', [drop, five])).toContain('remove')
    // Right after a removal it goes on; on its own it names nothing to remove.
    const next = 'and the one after it'
    expect(planIntents([drop], next, { seconds: 24, goesOn: true })).toHaveLength(1)
    expect(kinds(next, [drop])).toEqual([])
    expect(kinds('delete photo 2, then fit all the photos in 5 seconds', [drop, five])).toContain(
      'remove',
    )
    expect(kinds('aakhri 4 photo hata do, 5 second', [drop, five])).toContain('remove')
  })
})
