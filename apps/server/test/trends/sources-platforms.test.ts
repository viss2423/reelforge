/**
 * Platform sources (TikTok, Instagram without a token, X, Shazam). Tokchart (UK songs and
 * global hashtags, JSON-LD only), trends24 (Ireland, three hourly cards), Shazam (Ireland CSV)
 * and SocialPilot (WordPress REST JSON) are live recordings from 1 Dec 2026, trimmed; the
 * X API fixture is a sample in the documented shape (the API needs a paid token).
 */
import { describe, expect, it } from 'vitest'
import { extractSignals } from '../../src/trends/extract.ts'
import { lifecycleOf } from '../../src/trends/lifecycle.ts'
import { withPlatforms } from '../../src/trends/platform-mix.ts'
import { ALL_SOURCES } from '../../src/trends/sources/index.ts'
import {
  countOf,
  instagramRoundup,
  parseRoundup,
} from '../../src/trends/sources/instagram-roundup.ts'
import { SOURCE_PLATFORM, platformsOf } from '../../src/trends/sources/platforms.ts'
import { parseShazamCsv, shazam } from '../../src/trends/sources/shazam.ts'
import {
  parseTokchartHashtags,
  parseTokchartSongs,
  tiktokHashtags,
  tiktokSongs,
} from '../../src/trends/sources/tiktok.ts'
import { parseTrends24, parseXApiTrends, xApi, xTrends } from '../../src/trends/sources/x.ts'
import { fixture, fixtureCtx } from './helpers.ts'

const NOW = new Date('2026-12-01T12:00:00Z')

describe('TikTok (Tokchart)', () => {
  it('songs: ranked names, artists and genres from the JSON-LD list (no paywalled numbers)', async () => {
    const urls: string[] = []
    const ctx = fixtureCtx({ region: 'GB' })
    const items = await tiktokSongs.fetch({
      ...ctx,
      get: (u, o) => (urls.push(u), ctx.get(u, o)),
    })
    expect(urls).toEqual(['https://tokchart.com/tiktok-trending-songs/uk'])
    expect(items).toHaveLength(10)
    expect(items[0]).toMatchObject({
      kind: 'sound',
      title: 'Boom Clap',
      weight: 1,
      meta: { artist: 'Charli xcx', genre: 'pop' },
    })
    expect(items[2]!.title).toBe("I'm with You")
    for (const i of items) expect(i.value).toBeUndefined()
    expect(items.at(-1)!.weight).toBeGreaterThan(0)
  })

  it('songs: only countries with a free chart (no Irish chart)', () => {
    expect(tiktokSongs.supports!('US')).toBe(true)
    expect(tiktokSongs.supports!('GB')).toBe(true)
    expect(tiktokSongs.supports!('IE')).toBe(false)
  })

  it('hashtags: Latin-script tags only, as hashtag posts', async () => {
    const items = await tiktokHashtags.fetch(fixtureCtx({ region: 'GLOBAL' }))
    const titles = items.map((i) => i.title)
    expect(titles[0]).toBe('#xuhuong1212')
    expect(titles).toContain('#marvelrivalsanniversary')
    expect(titles.some((t) => /[؀-ۿ]/.test(t))).toBe(false)
    expect(items.every((i) => i.kind === 'post')).toBe(true)
  })

  it('a changed layout yields nothing rather than garbage', () => {
    expect(parseTokchartSongs('<html><body>new design</body></html>')).toEqual([])
    expect(parseTokchartHashtags('<script type="application/ld+json">{not json</script>')).toEqual(
      [],
    )
  })
})

describe('X trends', () => {
  it('trends24: newest hourly card, topics vs hashtags, tweet counts and the hourly climb', async () => {
    const urls: string[] = []
    const ctx = fixtureCtx({ region: 'IE' })
    const items = await xTrends.fetch({ ...ctx, get: (u, o) => (urls.push(u), ctx.get(u, o)) })
    expect(urls).toEqual(['https://trends24.in/ireland/'])
    expect(items[0]).toMatchObject({ kind: 'topic', title: 'spain', weight: 1, value: 326670 })
    expect(items[2]).toMatchObject({ kind: 'topic', title: "anne o'connor" })
    expect(items.find((i) => i.title === '#ARSMCI')).toMatchObject({ kind: 'post' })
    // Compared with the card about an hour earlier.
    expect(items.some((i) => i.climb !== undefined)).toBe(true)
    expect(parseTrends24('<html></html>')).toEqual([])
  })

  it('official API: needs a token, keeps it out of the URL and the cache key', async () => {
    expect(xApi.disabledReason({ keys: {} })).toMatch(/X_BEARER_TOKEN/)
    const seen: Array<{ url: string; cacheKey?: string; auth?: string }> = []
    const ctx = fixtureCtx({ region: 'IE', keys: { xBearer: 'secret-token' } })
    const items = await xApi.fetch({
      ...ctx,
      get: (u, o) => {
        seen.push({
          url: u,
          ...(o?.cacheKey ? { cacheKey: o.cacheKey } : {}),
          ...(o?.headers?.authorization ? { auth: o.headers.authorization } : {}),
        })
        return ctx.get(u, o)
      },
    })
    expect(seen[0]!.url).toContain('/trends/by/woeid/23424803')
    expect(seen[0]!.url).not.toContain('secret')
    expect(seen[0]!.cacheKey).not.toContain('secret')
    expect(seen[0]!.auth).toBe('Bearer secret-token')
    expect(items[0]).toMatchObject({ kind: 'post', title: '#WinterWonderland', value: 48210 })
    expect(items[1]).toMatchObject({ kind: 'topic', title: 'hozier' })
    expect(() => parseXApiTrends('{"errors":[{"message":"Unauthorized"}]}')).toThrow(/Unauthorized/)
  })
})

describe('Shazam', () => {
  it('Top 200 CSV per country: rank order, artist and title (quoted commas kept)', async () => {
    const urls: string[] = []
    const ctx = fixtureCtx({ region: 'IE' })
    const items = await shazam.fetch({ ...ctx, get: (u, o) => (urls.push(u), ctx.get(u, o)) })
    expect(urls).toEqual(['https://www.shazam.com/services/charts/csv/top-200/ireland'])
    expect(items).toHaveLength(50)
    expect(items[0]).toMatchObject({
      kind: 'sound',
      title: 'Flower In A Hurricane',
      weight: 1,
      meta: { artist: 'Justice, SZA, King Gizzard & The Lizard Wizard & Tame Impala' },
    })
    expect(parseShazamCsv('Rank,Artist,Title\n1,"A ""B""","C, D"\n')).toEqual([
      { kind: 'sound', title: 'C, D', weight: 1, meta: { artist: 'A "B"' } },
    ])
    expect(parseShazamCsv('<html>moved</html>')).toEqual([])
  })
})

describe('Instagram weekly roundup (SocialPilot, WordPress REST)', () => {
  it('songs with artist, Instagram audio link, mood tags, Reels count and stage', async () => {
    const items = await instagramRoundup.fetch(fixtureCtx({ region: 'GLOBAL', now: NOW }))
    const sounds = items.filter((i) => i.kind === 'sound')
    expect(sounds.length).toBeGreaterThanOrEqual(10)
    expect(sounds[0]).toMatchObject({
      title: 'Deck The Halls (Jazz)',
      weight: 1,
      value: 971_000,
      meta: {
        artist: 'Global Genius',
        link: 'https://www.instagram.com/reels/audio/228749304435329/',
        tags: ['jazzy', 'festive'],
      },
    })
    expect(sounds[0]!.stage).toBeUndefined() // "Peak"
    expect(sounds.find((s) => s.title === 'Vogue (Single Version)')).toMatchObject({
      stage: 'rising',
      meta: { artist: 'Madonna' },
    })
    // Edit formats from the "Templates and Formats" section.
    const format = items.find((i) => i.kind === 'video')
    expect(format).toMatchObject({ title: 'Christmas Tree Filming Hack', stage: 'rising' })
    expect(format!.text).toMatch(/exposure/)
  })

  it('a roundup older than three weeks counts as stale', () => {
    const json = fixture('socialpilot-ig-reels.json')
    expect(parseRoundup(json, new Date('2026-12-30T00:00:00Z'))).toEqual([])
    expect(parseRoundup('[]', NOW)).toEqual([])
  })

  it('reads Reels counts', () => {
    expect(countOf('971K Reels')).toBe(971_000)
    expect(countOf('1.1M Reels')).toBe(1_100_000)
    expect(countOf('2,345 Reels')).toBe(2345)
    expect(countOf('lots')).toBeUndefined()
  })
})

describe('platforms', () => {
  it('every active source with a platform is in the extractor table', () => {
    for (const s of ALL_SOURCES) expect(SOURCE_PLATFORM[s.id]).toBe(s.platform)
  })

  it('omits feeds whose terms prohibit automated reading', () => {
    for (const id of [
      'tiktok-songs',
      'tiktok-hashtags',
      'x-trends',
      'shazam',
      'instagram-roundup',
      'tiktok-roundup',
    ]) {
      expect(ALL_SOURCES.find((x) => x.id === id)).toBeUndefined()
    }
    // Closed to automated reading unless Deezer approved the owner's use.
    expect(ALL_SOURCES.find((x) => x.id === 'deezer')).toMatchObject({ optIn: true })
    expect(ALL_SOURCES.find((x) => x.id === 'newengen-instagram-roundup')!.optIn).toBeUndefined()
  })

  it('platformsOf: badge order, unknown sources ignored', () => {
    expect(platformsOf(['x-trends', 'kworb', 'tiktok-songs', 'instagram-roundup'])).toEqual([
      'tiktok',
      'instagram',
      'x',
    ])
    expect(platformsOf(['kworb'])).toEqual([])
  })

  it('extract tags signals with platforms; a song on TikTok and Instagram is both', () => {
    const signals = extractSignals(
      [
        {
          source: 'tiktok-songs',
          items: [
            { kind: 'sound', title: 'Babydoll', weight: 1, meta: { artist: 'Jamie Miller' } },
          ],
        },
        {
          source: 'instagram-roundup',
          items: [
            { kind: 'sound', title: 'Babydoll', weight: 0.8, stage: 'rising' },
            { kind: 'video', title: 'Outfit transition with a glow up', weight: 1 },
          ],
        },
        { source: 'kworb', items: [{ kind: 'sound', title: 'Other Song', weight: 1 }] },
        { source: 'tiktok-hashtags', items: [{ kind: 'post', title: '#photodump', weight: 1 }] },
        {
          source: 'x-trends',
          items: [{ kind: 'topic', title: 'toy show outfit challenge', weight: 1 }],
        },
      ],
      NOW,
    )
    const by = (kind: string, text: string) =>
      signals.find((s) => s.kind === kind && s.text === text)
    expect(by('sound', 'babydoll')).toMatchObject({
      platforms: ['tiktok', 'instagram'],
      stage: 'rising',
    })
    expect(by('sound', 'other song')!.platforms).toBeUndefined()
    expect(by('hashtag', 'photodump')!.platforms).toEqual(['tiktok'])
    expect(by('topic', 'toy show outfit challenge')!.platforms).toEqual(['x'])
    expect(by('format', 'outfit transition')).toMatchObject({ platforms: ['instagram'] })
  })

  it('a source-labelled stage drives the lifecycle (Rising on Instagram)', () => {
    const t = NOW.getTime()
    expect(
      lifecycleOf({ sources: ['instagram-roundup'], stage: 'rising' }, 8, [], t, t).lifecycle,
    ).toBe('rising')
    expect(
      lifecycleOf({ sources: ['a', 'b'], stage: 'fading' }, 8, [], t - 3 * 86_400_000, t).lifecycle,
    ).toBe('fading')
  })
})

describe('withPlatforms', () => {
  it('swaps each missing platform’s best item in for the lowest untagged one, order kept', () => {
    const pool = [
      { id: 'a' },
      { id: 'b', platforms: ['x' as const] },
      { id: 'c' },
      { id: 'd' },
      { id: 'e', platforms: ['tiktok' as const] },
      { id: 'f', platforms: ['tiktok' as const] },
      { id: 'g', platforms: ['instagram' as const] },
    ]
    expect(withPlatforms(pool, 4).map((x) => x.id)).toEqual(['a', 'b', 'e', 'g'])
    expect(withPlatforms(pool, 10)).toHaveLength(7)
    expect(withPlatforms(pool.slice(0, 4), 2).map((x) => x.id)).toEqual(['a', 'b'])
  })
})
