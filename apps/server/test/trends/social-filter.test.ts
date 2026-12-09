/**
 * Trends follow Instagram, TikTok and X only, and never generic news. Sample feeds in the
 * shape each source parses (an X trends page, a TikTok roundup, the Instagram audio API) mix
 * creator trends with news ("… has died", election results, match scores, disasters,
 * celebrity gossip); everything news-like must be filtered out before ranking, ideas and the
 * daily run, by the rules alone and by the LLM screen for what the rules cannot see.
 */
import { describe, expect, it } from 'vitest'
import { extractDetailed } from '../../src/trends/extract.ts'
import type { LlmPort } from '../../src/trends/llm-port.ts'
import { applyScreen, screenPrompt, screenSignals } from '../../src/trends/screen.ts'
import { ALL_SOURCES } from '../../src/trends/sources/index.ts'
import { parseTiktokRoundup, tiktokRoundup } from '../../src/trends/sources/tiktok-roundup.ts'
import { parseTrends24, parseXApiTrends } from '../../src/trends/sources/x.ts'
import type { SourceItem } from '../../src/trends/types.ts'
import { fixture, fixtureCtx } from './helpers.ts'

const NOW = new Date('2026-12-09T12:00:00Z')

/** An X trends page (trends24 markup) with today's mix of news and creator trends. */
const trends24Page = (names: string[]): string =>
  `<h3 data-timestamp="${NOW.getTime() / 1000}">now</h3><ol>${names
    .map((n) => `<li><a class="trend-link" href="#">${n}</a><span data-count="1000"></span></li>`)
    .join('')}</ol>`

const X_FEED = [
  'Matthew Perry',
  '#RIPMatthewPerry',
  'Matthew Perry has died',
  'Election Results',
  '#ElectionNight',
  'Arsenal 2-1 win over Chelsea',
  'Wales vs Japan',
  'Earthquake in Japan',
  '#PrayForJapan',
  'Pop star files for divorce',
  'Breaking News',
  '#HousewifeChallenge',
  'Housewife dance challenge',
  '#ChristmasNails',
  'Brr basket trend',
]

const NEWS = [
  'matthew perry',
  'ripmatthewperry',
  'matthew perry has died',
  'election results',
  'electionnight',
  'arsenal 2 1 win over chelsea',
  'wales vs japan',
  'earthquake in japan',
  'prayforjapan',
  'pop star files for divorce',
  'breaking news',
]

const texts = (items: ReturnType<typeof extractDetailed>['signals']) => items.map((s) => s.text)

describe('social-only sources', () => {
  it('Instagram, TikTok and X lead; generic news sources are gone; other platforms opt in', () => {
    const ids = ALL_SOURCES.map((s) => s.id)
    for (const gone of ['google-trends', 'google-news', 'wikipedia', 'bluesky', 'mastodon'])
      expect(ids).not.toContain(gone)
    expect(ids.slice(0, 2)).toEqual(['instagram-roundup', 'tiktok-roundup'])
    // On by default without keys: the two roundups and the music charts (sounds only).
    const onByDefault = ALL_SOURCES.filter((s) => !s.optIn && !s.disabledReason({ keys: {} }))
    expect(onByDefault.map((s) => s.id)).toEqual([
      'instagram-roundup',
      'tiktok-roundup',
      'kworb',
      'apple-music',
      'deezer',
    ])
    for (const id of ['youtube', 'reddit', 'pinterest'])
      expect(ALL_SOURCES.find((s) => s.id === id)).toMatchObject({
        optIn: true,
        terms: expect.stringMatching(/Instagram, TikTok and X/),
      })
  })

  it('TikTok roundup: formats, sounds, moments and hashtags from the weekly post', async () => {
    const items = await tiktokRoundup.fetch(fixtureCtx({ now: NOW }))
    const topics = items.filter((i) => i.kind === 'topic').map((i) => i.title)
    expect(topics.slice(0, 4)).toEqual([
      'Brr Basket Gifting',
      'Decorate My Salon With Me Christmas Reveal',
      'Holiday-Rush Meme',
      'Lunch in My City',
    ])
    expect(topics).toContain('Giving Tuesday')
    const sounds = items.filter((i) => i.kind === 'sound')
    expect(sounds[0]).toMatchObject({
      title: 'Housewife',
      value: 766_600,
      meta: {
        artist: 'Tate McRae',
        link: expect.stringMatching(/^https:\/\/www\.tiktok\.com\/music\//),
      },
    })
    expect(sounds.find((s) => s.title === 'Numbers')?.stage).toBe('rising')
    // "original sound" is named by what people call it.
    expect(sounds.map((s) => s.title)).toContain('Huss Huss Huss')
    const tags = items.filter((i) => i.kind === 'post').map((i) => i.title)
    expect(tags[0]).toBe('#inthistown')
    expect(items.find((i) => i.title === '#inthistown')?.stage).toBe('rising')
    // A roundup older than three weeks is stale.
    expect(
      parseTiktokRoundup(fixture('socialpilot-tiktok.json'), new Date('2027-01-15T00:00:00Z')),
    ).toEqual([])
    // Everything in it is creator content: nothing is filtered as news.
    const x = extractDetailed([{ source: 'tiktok-roundup', items }], NOW)
    expect(x.filtered.filter((f) => f.reason !== 'deals')).toEqual([])
    expect(x.signals.find((s) => s.text === 'brr basket gifting')?.platforms).toEqual(['tiktok'])
  })
})

describe('news never becomes a trend', () => {
  it('rules: deaths, elections, results, disasters and gossip on X are filtered out', () => {
    const items = parseTrends24(trends24Page(X_FEED))
    const { signals, filtered } = extractDetailed([{ source: 'x-trends', items }], NOW)
    const kept = texts(signals.filter((s) => s.kind === 'topic' || s.kind === 'hashtag'))
    for (const n of NEWS) expect({ n, kept: kept.includes(n) }).toEqual({ n, kept: false })
    for (const n of NEWS) expect(filtered.map((f) => f.text)).toContain(n)
    // Creator trends from the same feed stay.
    expect(kept).toEqual(
      expect.arrayContaining([
        'housewifechallenge',
        'housewife dance challenge',
        'christmasnails',
        'brr basket trend',
      ]),
    )
  })

  it('rules: the official X API and a roundup feed are screened the same way', () => {
    const api = parseXApiTrends(
      JSON.stringify({
        data: [
          { trend_name: 'Queen Elizabeth', tweet_count: 900_000 },
          { trend_name: '#RIPQueen', tweet_count: 500_000 },
          { trend_name: 'Polls close in Ohio', tweet_count: 80_000 },
          { trend_name: '#GRWMChallenge', tweet_count: 20_000 },
        ],
      }),
    )
    const roundup: SourceItem[] = [
      { kind: 'topic', title: 'Singer dies aged 81', weight: 1 },
      { kind: 'topic', title: 'Wait, Let Me Wipe the Lens Reveal', weight: 0.9 },
    ]
    const { signals } = extractDetailed(
      [
        { source: 'x-api', items: api },
        { source: 'tiktok-roundup', items: roundup },
      ],
      NOW,
    )
    const kept = texts(signals)
    expect(kept).not.toContain('queen elizabeth')
    expect(kept).not.toContain('ripqueen')
    expect(kept).not.toContain('polls close in ohio')
    expect(kept).not.toContain('singer dies aged 81')
    expect(kept).toContain('grwmchallenge')
    expect(kept).toContain('wait let me wipe the lens reveal')
  })

  it('LLM screen: what the rules cannot see (a bare name) is judged once and cached', async () => {
    // A name with a creator cue gets past the rules from a trusted roundup; the model knows.
    const items: SourceItem[] = [
      { kind: 'topic', title: 'Wexford tribute walk', weight: 1, category: 'creator-trend' },
      { kind: 'topic', title: 'Brr Basket Gifting', weight: 0.9, category: 'creator-trend' },
      { kind: 'post', title: '#inthistown', weight: 0.8 },
    ]
    const x = extractDetailed([{ source: 'tiktok-roundup', items }], NOW)
    const prompts: string[] = []
    const llm: LlmPort = {
      available: async () => true,
      complete: async (req) => {
        prompts.push(req.prompt)
        const lines = req.prompt.split('\n').filter((l) => /^\d+\. /.test(l))
        const json = {
          items: lines.map((l, k) => ({ i: k + 1, why: /wexford/.test(l) ? 'death' : 'creator' })),
        }
        return { text: JSON.stringify(json), json, tokensPerSecond: 10 }
      },
    }
    const first = await screenSignals({ llm, signals: x.signals, cache: undefined, now: NOW })
    expect(first.rejected).toBe(1)
    expect(first.cache['topic:wexford tribute walk']).toMatchObject({ keep: false, why: 'death' })
    // Cached: a second run asks nothing.
    const again = await screenSignals({ llm, signals: x.signals, cache: first.cache, now: NOW })
    expect(again.asked).toBe(0)
    expect(prompts).toHaveLength(1)
    const screened = applyScreen(x, first.cache)
    expect(texts(screened.signals)).not.toContain('wexford tribute walk')
    expect(texts(screened.signals)).toContain('brr basket gifting')
    expect(screened.filtered).toContainEqual({
      text: 'wexford tribute walk',
      reason: 'llm:death',
      source: 'tiktok-roundup',
    })
    // The prompt numbers items and shows hashtags as hashtags.
    expect(screenPrompt(x.signals.filter((s) => s.kind === 'hashtag'))).toBe(
      'Items:\n1. #inthistown',
    )
  })

  it('LLM screen: a failing model leaves the rules in charge', async () => {
    const llm: LlmPort = {
      available: async () => true,
      complete: () => Promise.reject(new Error('boom')),
    }
    const x = extractDetailed(
      [{ source: 'tiktok-roundup', items: [{ kind: 'topic', title: 'Brr Basket', weight: 1 }] }],
      NOW,
    )
    const r = await screenSignals({ llm, signals: x.signals, cache: undefined, now: NOW })
    expect(r).toMatchObject({ rejected: 0, error: 'boom' })
    expect(applyScreen(x, r.cache)).toEqual(x)
  })
})
