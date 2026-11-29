/**
 * The sources added for per-country freshness and sound velocity. kworb, Google Trends IE,
 * Wikipedia IE, Google News, Bluesky and Mastodon fixtures are recorded live responses
 * (26-28 Nov 2026, trimmed); Last.fm, GetSongBPM, Pinterest and Instagram need keys, so their
 * fixtures are samples in the documented response shape.
 */
import { describe, expect, it } from 'vitest'
import { enrichSounds, parseGetSongBpm } from '../../src/trends/enrich.ts'
import { bluesky, parseBluesky } from '../../src/trends/sources/bluesky.ts'
import { googleNews, parseGoogleNews } from '../../src/trends/sources/google-news.ts'
import { googleTrends } from '../../src/trends/sources/google-trends.ts'
import { instagram } from '../../src/trends/sources/instagram.ts'
import { kworb, parseKworb } from '../../src/trends/sources/kworb.ts'
import { lastfm, parseLastfmGeo, parseLastfmTags } from '../../src/trends/sources/lastfm.ts'
import { mastodon } from '../../src/trends/sources/mastodon.ts'
import { pinterest } from '../../src/trends/sources/pinterest.ts'
import {
  DEFAULT_REGIONS,
  countryName,
  parseRegions,
  pinterestRegion,
} from '../../src/trends/sources/regions.ts'
import type { TrendSignal } from '../../src/trends/types.ts'
import { fixture, fixtureCtx } from './helpers.ts'

describe('regions', () => {
  it('TRENDS_REGIONS: default IE/GB/US 0.5/0.3/0.2, explicit weights normalised', () => {
    expect(parseRegions(undefined)).toEqual(DEFAULT_REGIONS)
    expect(parseRegions('ie,gb,us')).toEqual(DEFAULT_REGIONS)
    expect(parseRegions('IE:2,US:2')).toEqual([
      { code: 'IE', weight: 0.5 },
      { code: 'US', weight: 0.5 },
    ])
    // A plain list weighs the first region most.
    expect(parseRegions('DE,FR').map((r) => r.code)).toEqual(['DE', 'FR'])
    expect(parseRegions('DE,FR')[0]!.weight).toBeGreaterThan(parseRegions('DE,FR')[1]!.weight)
    expect(() => parseRegions('Ireland')).toThrow(/TRENDS_REGIONS/)
    expect(() => parseRegions('IE:-1')).toThrow(/weight/)
    expect([countryName('IE'), pinterestRegion('IE'), pinterestRegion('GB')]).toEqual([
      'Ireland',
      'GB+IE',
      'GB+IE',
    ])
  })
})

describe('new trend sources (fixtures)', () => {
  it('kworb: per-country Spotify chart with streams, Δstreams growth and climb', async () => {
    const urls: string[] = []
    const ctx = fixtureCtx({ region: 'IE' })
    const get = ctx.get.bind(ctx)
    const items = await kworb.fetch({ ...ctx, get: (u, o) => (urls.push(u), get(u, o)) })
    expect(urls).toEqual(['https://kworb.net/spotify/country/ie_daily.html'])
    expect(items).toHaveLength(40)
    expect(items[0]).toMatchObject({
      kind: 'sound',
      title: 'Last Christmas',
      weight: 1,
      value: 51534,
      climb: 2,
      meta: { artist: 'Wham!', link: 'https://open.spotify.com/track/2FRnf9qhLbvw8fu4IBXx78' },
    })
    // +5,989 on 45,545 yesterday ≈ +13 %/day.
    expect(items[0]!.growth).toBeCloseTo(0.131, 2)
    expect(items[3]).toMatchObject({ title: 'Stop The Wedding!', climb: -2 })
    expect(items[3]!.growth).toBeLessThan(0)
    // A layout change yields nothing rather than garbage.
    expect(parseKworb('<html><body>moved</body></html>')).toEqual([])
    expect(kworb.credit?.url).toBe('https://kworb.net/')
  })

  it('Google Trends per region (hourly)', async () => {
    const items = await googleTrends.fetch(fixtureCtx({ region: 'IE' }))
    expect(items.map((i) => i.title)).toContain('wales vs japan')
    expect(googleTrends.ttlMs).toBe(3_600_000)
    expect(googleTrends.regional).toBe(true)
  })

  it('Google News: entertainment headlines without the publisher suffix', async () => {
    const urls: string[] = []
    const ctx = fixtureCtx({ region: 'IE' })
    const get = ctx.get.bind(ctx)
    const items = await googleNews.fetch({ ...ctx, get: (u, o) => (urls.push(u), get(u, o)) })
    expect(urls[0]).toContain('topic/ENTERTAINMENT?hl=en-IE&gl=IE&ceid=IE:en')
    expect(items.length).toBeGreaterThan(5)
    expect(items[0]!.title).toBe(
      'jennifer carroll macneill: the high-flying minister hoping to avoid a fall',
    )
    expect(items.every((i) => !i.title.endsWith(' - the irish times'))).toBe(true)
    expect(parseGoogleNews('<rss></rss>')).toEqual([])
    expect(googleNews.supports?.('JP')).toBe(false)
  })

  it('Bluesky: trending topics with post counts and categories (politics flagged)', async () => {
    const items = await bluesky.fetch(fixtureCtx())
    expect(items).toHaveLength(25)
    expect(items[0]).toMatchObject({
      title: 'israeli strike hits gaza clinic',
      category: 'politics',
      value: 1982,
    })
    expect(items.find((i) => i.title === 'grand theft auto vi')?.category).toBe('entertainment')
    expect(parseBluesky('{}')).toEqual([])
  })

  it('Mastodon: trending tags with velocity from 7 days of uses', async () => {
    const items = await mastodon.fetch(fixtureCtx())
    expect(items[0]).toMatchObject({ title: '#BooksForTurtles', value: 243, growth: 1 })
    expect(items.every((i) => i.title.startsWith('#'))).toBe(true)
  })

  it('Last.fm: needs a free key; top tracks per country and cleaned tags', async () => {
    expect(lastfm.disabledReason({ keys: {} })).toMatch(/LASTFM_API_KEY/)
    const keys: Array<string | undefined> = []
    const ctx = fixtureCtx({ region: 'IE', keys: { lastfm: 'SECRET' } })
    const get = ctx.get.bind(ctx)
    const items = await lastfm.fetch({ ...ctx, get: (u, o) => (keys.push(o?.cacheKey), get(u, o)) })
    expect(items[0]).toMatchObject({ kind: 'sound', title: 'Last Christmas', value: 51234 })
    expect(keys[0]).toContain('country=Ireland')
    expect(keys[0]).not.toContain('SECRET')
    expect(parseLastfmTags(fixture('lastfm-toptags.json'))).toEqual([
      'christmas',
      'pop',
      '80s',
      'synthpop',
    ])
    expect(() => parseLastfmGeo('{"error":10,"message":"Invalid API key"}')).toThrow(/Invalid/)
  })

  it('GetSongBPM + Last.fm tags enrich sounds (metadata only), keyless → untouched', async () => {
    expect(
      parseGetSongBpm(fixture('getsongbpm-search.json'), {
        title: 'last christmas',
        artist: 'Wham!',
      }),
    ).toEqual({ bpm: 107, key: 'D' })
    expect(parseGetSongBpm('{"search":{"error":"no result"}}', { title: 'x' })).toEqual({})
    const sounds = (): TrendSignal[] => [
      {
        kind: 'sound',
        text: 'last christmas',
        weight: 1,
        sources: ['kworb'],
        meta: { artist: 'Wham!' },
      },
    ]
    const none = sounds()
    expect(await enrichSounds(fixtureCtx(), none)).toBe(0)
    expect(none[0]!.meta).toEqual({ artist: 'Wham!' })
    const s = sounds()
    const n = await enrichSounds(fixtureCtx({ keys: { getsongbpm: 'k', lastfm: 'k' } }), s)
    expect(n).toBe(1)
    expect(s[0]!.meta).toMatchObject({
      bpm: 107,
      key: 'D',
      tags: ['christmas', 'pop', '80s', 'synthpop'],
    })
  })

  it('Pinterest: needs a token; growing keywords for the GB+IE group with growth', async () => {
    expect(pinterest.disabledReason({ keys: {} })).toMatch(/PINTEREST_TOKEN/)
    const urls: string[] = []
    const ctx = fixtureCtx({ region: 'IE', keys: { pinterest: 'tok' } })
    const get = ctx.get.bind(ctx)
    const items = await pinterest.fetch({ ...ctx, get: (u, o) => (urls.push(u), get(u, o)) })
    expect(urls[0]).toContain('/trends/keywords/GB%2BIE/top/growing')
    expect(items[0]).toMatchObject({ kind: 'topic', title: 'christmas nails' })
    expect(items[0]!.growth).toBeCloseTo(85 / 100 / 7, 3)
  })

  it('Instagram trending audio: opt-in, never asks for or keeps download_url', async () => {
    expect(instagram.optIn).toBe(true)
    expect(instagram.disabledReason({ keys: {} })).toMatch(/INSTAGRAM_TOKEN/)
    const calls: string[] = []
    const ctx = fixtureCtx({ keys: { instagramToken: 't', instagramUserId: '42' } })
    const f = ctx.fetch
    let cached = 0
    const items = await instagram.fetch({
      ...ctx,
      get: async () => {
        cached++
        return ''
      },
      fetch: ((u: string, init?: RequestInit) => (calls.push(u), f(u, init))) as typeof fetch,
    })
    expect(cached).toBe(0) // bypasses the disk cache
    expect(calls[0]).toContain('/ig_audio?audio_type=music&user_id=42')
    expect(calls[0]).not.toContain('download_url')
    expect(items[0]).toMatchObject({
      kind: 'sound',
      title: 'Babydoll',
      meta: { artist: 'Jamie Miller', link: 'https://www.instagram.com/reels/audio/1789/' },
    })
    expect(JSON.stringify(items)).not.toContain('never-store-me')
  })
})
