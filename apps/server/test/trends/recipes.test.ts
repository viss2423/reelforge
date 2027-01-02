import { suggestRecipes, type TrendRecipe } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { factsOf, mergeRecipes, recipeOf } from '../../src/trends/formats.ts'
import { sameList, withMoves } from '../../src/trends/rise.ts'
import { nextCheck } from '../../src/trends/schedule.ts'
import {
  newengenInstagram,
  newengenTiktok,
  parseNewEngen,
} from '../../src/trends/sources/newengen.ts'
import type { SourceItem } from '../../src/trends/types.ts'
import { fixture, fixtureCtx } from './helpers.ts'

const H = 3_600_000
const NOW = new Date('2026-11-20T12:00:00Z')

const listed = async (now = NOW) =>
  (
    await Promise.all(
      [newengenInstagram, newengenTiktok].map(async (src) =>
        (await src.fetch(fixtureCtx({ now }))).map((item) => ({ source: src.id, item })),
      ),
    )
  ).flat()

describe('New Engen pages', () => {
  it('reads the numbered formats of the week, not the advice further down', async () => {
    const all = await listed()
    expect(all.filter((x) => x.item.kind === 'topic').map((x) => x.item.title)).toEqual([
      'Asking Santa Again',
      'Photo Tunnel Recap',
      'Plans vs. Reality',
      'Year in Numbers',
      'Toss It Challenge',
      'An Ordinary Day In... Recap',
      'Lantern Song Soft Launch',
      'Then It Was Christmas',
    ])
    const sounds = all.filter((x) => x.item.kind === 'sound').map((x) => x.item)
    expect(sounds.map((s) => [s.title, s.meta?.artist])).toEqual([
      ['Under the Fir', 'Test Singer'],
      ['paper lantern', 'nightowl'],
      ['Winter Lights', 'Some Band'],
      ['DOD', 'JT'],
      ['Lantern Song', 'Test Singer'],
    ])
    expect(all.filter((x) => x.item.kind === 'post').map((x) => x.item.title)).toEqual([
      '#spiritweek',
      '#catsoftiktok',
    ])
  })

  it('takes mood words from the song description, not its title, the video instructions or the next song', () => {
    const page = fixture('newengen-tiktok.html').replace(
      'For dancing.',
      'Catchy and high-energy, with a beat for dancing. Film a dreamy scene.',
    )
    const songs = parseNewEngen(page, 'https://newengen.com/insights/tiktok-trends/', NOW).filter(
      (item) => item.kind === 'sound',
    )
    expect(songs.find((s) => s.title === 'DOD')?.meta?.tags).toEqual(['high-energy'])
    expect(songs.find((s) => s.title === 'Winter Lights')?.meta?.tags).toBeUndefined()
    expect(JSON.stringify(songs)).not.toContain('Catchy')
  })

  it('says where and when, and keeps none of their text', async () => {
    for (const { item } of await listed()) {
      expect(item.from).toMatchObject({ name: 'New Engen', date: '2026-11-18T00:00:00.000Z' })
      expect(item.text ?? '').not.toMatch(/zooms them|sits in|Film a|look back/)
    }
  })

  it('a page without a date, or three weeks old, gives nothing', () => {
    const html = fixture('newengen-instagram.html')
    const url = 'https://newengen.com/insights/instagram-trends/'
    expect(parseNewEngen(html, url, new Date('2026-12-12T00:00:00Z'))).toEqual([])
    expect(parseNewEngen(html.replace(/Last updated:[^<]*/, ''), url, NOW)).toEqual([])
    expect(parseNewEngen('<html></html>', url, NOW)).toEqual([])
  })
})

describe('recipes from the listed formats', () => {
  const byId = (rs: readonly TrendRecipe[]) => new Map(rs.map((r) => [r.id, r]))

  it('makes one of each format that can be cut from own pictures, and of no other', async () => {
    const rs = byId(mergeRecipes([], await listed()))
    // Not the clip at work, the slides or the tossing game.
    expect([...rs.keys()].toSorted()).toEqual([
      'an-ordinary-day-in-recap',
      'lantern-song-soft-launch',
      'photo-tunnel-recap',
      'plans-vs-reality',
      'then-it-was-christmas',
    ])
    expect(rs.get('photo-tunnel-recap')).toMatchObject({
      platforms: ['instagram'],
      sound: { title: 'paper lantern', artist: 'nightowl' },
      suits: { count: [8, 12] },
      rising: 0,
    })
    expect(rs.get('photo-tunnel-recap')!.pacing.at(-1)!.techniques).toContain('loop')
    expect(rs.get('plans-vs-reality')!.suits).toMatchObject({ pairs: true, count: [8, 16] })
    expect(rs.get('lantern-song-soft-launch')!.suits).toMatchObject({
      subjects: ['couple'],
      shots: ['close', 'detail'],
    })
    expect(rs.get('then-it-was-christmas')!.suits.needs).toEqual(['christmas'])
  })

  it('a format nobody has seen before needs no code of its own', () => {
    const format = factsOf(
      'Pocket Atlas',
      'Travel clips from one trip after another, travel posters, travel tickets.',
      'Pick six to nine photos from your camera roll and zoom into the next one on the beat.',
    )
    const item: SourceItem = {
      kind: 'topic',
      title: 'Pocket Atlas',
      weight: 1,
      format,
      from: { name: 'New Engen', url: 'https://newengen.com/x/', date: NOW.toISOString() },
    }
    const r = recipeOf({ source: 'newengen-tiktok-roundup', item })!
    expect(r).toMatchObject({ id: 'pocket-atlas', suits: { count: [6, 9], subjects: ['travel'] } })
    const trip = Array.from({ length: 7 }, () => ({ kind: 'image' as const, subjects: ['travel'] }))
    expect(suggestRecipes([r], trip, { now: NOW.getTime() })[0]).toMatchObject({
      reason: 'Mostly travel',
    })
  })

  it('one format on both platforms is one recipe; one off the lists keeps its date and sinks', async () => {
    const [first] = (await listed()).filter((x) => x.item.title === 'Photo Tunnel Recap')
    const later = {
      source: 'newengen-tiktok-roundup',
      item: {
        ...first!.item,
        moved: 6,
        from: {
          name: 'New Engen',
          url: 'https://newengen.com/insights/tiktok-trends/',
          date: '2026-11-25T00:00:00.000Z',
        },
      },
    }
    const before = mergeRecipes([], [first!])
    const [both] = mergeRecipes(before, [first!, later])
    expect(both).toMatchObject({
      platforms: ['instagram', 'tiktok'],
      firstSeen: '2026-11-18T00:00:00.000Z',
      lastSeen: '2026-11-25T00:00:00.000Z',
      rising: 0.6,
    })
    expect(both!.evidence).toHaveLength(2)
    const [gone] = mergeRecipes([both!], [])
    expect(gone).toMatchObject({ lastSeen: both!.lastSeen, rising: -0.3 })
  })
})

describe('rises between two lists', () => {
  const item = (title: string): SourceItem => ({ kind: 'topic', title, weight: 1 })
  it('sees a climb, a high entry and a low entry at once', () => {
    const was = ['a', 'b', 'c', 'd', 'e'].map(item)
    const is = withMoves(['e', 'new', 'a', 'b', 'late'].map(item), was)
    expect(is.map((i) => i.moved)).toEqual([4, 4, -2, -2, 1])
    // What was added does not make an unchanged list look new.
    expect(sameList(is, ['e', 'new', 'a', 'b', 'late'].map(item))).toBe(true)
    expect(sameList(is, was)).toBe(false)
  })
  it('claims nothing without a list before', () => {
    expect(withMoves([item('a')], []).map((i) => i.moved)).toEqual([undefined])
  })
})

describe('when to ask again', () => {
  const src = { ttlMs: 24 * H, cadence: { checkMs: 2 * H, quietMs: 20 * H, changesMs: 24 * H } }
  const t = Date.parse('2026-12-01T00:00:00Z')
  const ok = { at: t, okAt: t, changedAt: t, fails: 0, notBefore: 0 }
  const hours = (c: typeof ok) => (nextCheck('kworb@IE', src, c) - c.at) / H

  it('at once the first time, late after a change, often when one is due', () => {
    expect(nextCheck('kworb@IE', src, undefined)).toBe(0)
    expect(hours(ok)).toBeGreaterThanOrEqual(18)
    expect(hours(ok)).toBeLessThanOrEqual(22)
    const due = hours({ ...ok, changedAt: t - 23 * H })
    expect(due).toBeGreaterThanOrEqual(1.8)
    expect(due).toBeLessThanOrEqual(2.2)
  })
  it('ever later while it fails, up to a day, and never before the time it named', () => {
    const waits = [1, 2, 3, 4, 9].map((fails) => hours({ ...ok, fails }))
    for (const [i, h] of [1, 2, 4, 8, 24].entries())
      expect(Math.abs(waits[i]! / h - 1)).toBeLessThan(0.11)
    expect(nextCheck('kworb@IE', src, { ...ok, fails: 1, notBefore: t + 30 * H })).toBe(t + 30 * H)
  })
  it('spreads sources, but answers the same each time it is asked', () => {
    expect(nextCheck('a', src, ok)).toBe(nextCheck('a', src, ok))
    expect(nextCheck('a', src, ok)).not.toBe(nextCheck('b', src, ok))
  })
})
