/** Freshness loop: reel filter, niches, snapshots, lifecycle labels, ticks and micro-runs. */
import { describe, expect, it } from 'vitest'
import { EventBus } from '../../src/jobs/events.ts'
import { PacksService } from '../../src/packs/service.ts'
import { blockReason, classifyTopic, nichesOf } from '../../src/trends/classify.ts'
import { extractDetailed } from '../../src/trends/extract.ts'
import {
  AFFINITY_BOOST,
  FOR_YOU_AFFINITY,
  MAX_VOTES,
  affinityFactor,
  affinityOf,
  castVote,
  hiddenTopics,
  nicheAffinity,
  type TopicVote,
} from '../../src/trends/feedback.ts'
import { PoliteHttp } from '../../src/trends/http.ts'
import { applyLifecycle, lifecycleOf } from '../../src/trends/lifecycle.ts'
import { noLlm, type LlmPort } from '../../src/trends/llm-port.ts'
import {
  MICRO_PER_DAY,
  TrendsService,
  trendsJob,
  type TrendsServiceOptions,
} from '../../src/trends/service.ts'
import { SnapshotStore, itemKey } from '../../src/trends/snapshots.ts'
import { ALL_SOURCES } from '../../src/trends/sources/index.ts'
import type { Niche, TrendSignal, TrendSource } from '../../src/trends/types.ts'
import { log, makeQueue } from '../helpers.ts'
import { BUNDLED, fakeLlm, fixtureFetch } from './helpers.ts'

const H = 3_600_000

describe('reel filter and niches', () => {
  it('drops news (deaths, politics, crime, disasters, results, gossip, deals); keeps reel material', () => {
    const drop = [
      ['jennifer carroll macneill appointed minister', 'politics'],
      ['victoria votes in state election', 'politics'],
      ['election results 2026', 'politics'],
      ['israeli strike hits gaza clinic', 'conflict'],
      ['man arrested after shooting in dublin', 'crime'],
      ['woman admits false allegation to detective', 'crime'],
      ['michael caine has died', 'tragedy'],
      ['rip matthew perry', 'tragedy'],
      ['tributes pour in for actor', 'tragedy'],
      ['earthquake in japan', 'tragedy'],
      ['pop star files for divorce', 'celebrity-news'],
      ['star striker ruled out with acl injury', 'injury'],
      ['arsenal 2-1 win over chelsea', 'sports-result'],
      ['black friday deals on tvs', 'deals'],
      ['30% off winter coats', 'deals'],
      ['ftse 100 shares fall', 'finance'],
      ['weather cork', 'weather'],
      ['euromillions results', 'lottery'],
      ['breaking news', 'news'],
      ['meta layoffs', 'business-news'],
    ] as const
    for (const [t, reason] of drop)
      expect({ t, ...classifyTopic(t) }).toMatchObject({ t, reelable: false, reason })
    for (const t of [
      'grand theft auto vi',
      'christmas nails',
      'black friday',
      'brr basket gifting',
    ])
      expect({ t, ok: classifyTopic(t).reelable }).toEqual({ t, ok: true })
    // A short name is judged with its headlines; a source's own category counts too.
    expect(classifyTopic('ger brennan', 'Ger Brennan named new minister for sport').reelable).toBe(
      false,
    )
    expect(classifyTopic('michael caine', 'English actor; died recently')).toMatchObject({
      reelable: false,
      reason: 'tragedy',
    })
    expect(classifyTopic('bird photography', '', 'politics').reelable).toBe(false)
    // Match chatter is sports news; a sports format stays, lighter.
    expect(classifyTopic('wales vs japan')).toMatchObject({ reelable: false, reason: 'sports' })
    expect(classifyTopic('football skills challenge')).toMatchObject({
      reelable: true,
      reason: 'sports',
      factor: 0.6,
    })
    // A creator roundup is judged by its title: its tips mention shops, deals and police.
    expect(
      classifyTopic(
        'Holiday-Rush Meme',
        'Salons can end with order early; deals end tonight; police the comments',
        'creator-trend',
      ).reelable,
    ).toBe(true)
  })

  it('a news-heavy source (X) needs a creator cue; hashtags are screened inside words', () => {
    expect(classifyTopic('taylor swift', '', undefined, { requireCue: true })).toMatchObject({
      reelable: false,
      reason: 'news-like',
    })
    expect(classifyTopic('housewife dance challenge', '', undefined, { requireCue: true })).toEqual(
      expect.objectContaining({ reelable: true }),
    )
    expect(classifyTopic('taylor swift').reelable).toBe(true)
    for (const tag of ['ripmatthewperry', 'electionnight', 'prayforjapan', 'breakingnews'])
      expect({ tag, r: blockReason(tag) }).toEqual({ tag, r: expect.any(String) })
    for (const tag of ['ripped', 'warmup', 'devoted', 'christmasnails', 'inthistown'])
      expect({ tag, r: blockReason(tag) }).toEqual({ tag, r: undefined })
  })

  it('tags niches from words and source categories', () => {
    expect(nichesOf('easy christmas cookie recipe')).toEqual(['food', 'lifestyle'])
    expect(nichesOf('winter outfits haul')).toEqual(['fashion'])
    expect(nichesOf('grand theft auto vi')).toEqual(['gaming'])
    expect(nichesOf('silksong release date', 'video-games')).toEqual(['gaming'])
    expect(nichesOf('hyrox training plan')).toEqual(['fitness'])
  })

  it('extraction filters topics, tags niches, keeps source velocity and links', () => {
    const { signals, filtered } = extractDetailed(
      [
        {
          source: 'newengen-tiktok-roundup',
          items: [
            { kind: 'topic', title: 'black friday deals on tvs', weight: 1 },
            { kind: 'topic', title: 'christmas cookie recipe', weight: 0.9 },
            { kind: 'topic', title: 'duran duran', weight: 0.5 },
          ],
        },
        {
          source: 'kworb',
          items: [
            {
              kind: 'sound',
              title: 'Ordinary World',
              weight: 1,
              growth: 0.2,
              climb: 6,
              meta: { artist: 'Duran Duran', link: 'https://open.spotify.com/track/x' },
            },
            // A chart speaks for sounds only.
            { kind: 'topic', title: 'chart chatter', weight: 1 },
          ],
        },
      ],
      new Date('2026-11-28T12:00:00Z'),
    )
    expect(filtered).toEqual([
      { text: 'black friday deals on tvs', reason: 'deals', source: 'newengen-tiktok-roundup' },
    ])
    const topic = (t: string) => signals.find((s) => s.kind === 'topic' && s.text === t)
    expect(topic('christmas cookie recipe')?.niches).toContain('food')
    expect(topic('chart chatter')).toBeUndefined()
    // A charting artist's name is music.
    expect(topic('duran duran')?.niches).toContain('music')
    const sound = signals.find((s) => s.kind === 'sound')!
    expect(sound).toMatchObject({
      growth: 0.2,
      climb: 6,
      niches: ['music'],
      meta: { link: 'https://open.spotify.com/track/x' },
    })
  })

  it('a topic one source condemns is dropped from every source', () => {
    const { signals, filtered } = extractDetailed(
      [
        {
          source: 'x-trends',
          items: [
            {
              kind: 'topic',
              title: 'michael caine',
              text: 'English actor; died recently',
              weight: 1,
            },
            { kind: 'topic', title: 'christmas outfit challenge', weight: 0.8 },
          ],
        },
        {
          source: 'newengen-tiktok-roundup',
          items: [{ kind: 'topic', title: 'michael caine', weight: 1 }],
        },
      ],
      new Date('2026-12-06T12:00:00Z'),
    )
    const topics = signals.filter((s) => s.kind === 'topic').map((s) => s.text)
    expect(topics).toContain('christmas outfit challenge')
    expect(topics).not.toContain('michael caine')
    expect(filtered).toContainEqual({
      text: 'michael caine',
      reason: 'tragedy',
      source: 'newengen-tiktok-roundup',
    })
  })

  it('topics keep their strongest context; hashtags pass the reel filter', () => {
    const { signals } = extractDetailed(
      [
        {
          source: 'newengen-tiktok-roundup',
          items: [
            {
              kind: 'topic',
              title: 'lunch in my city',
              text: 'Review the first lunch spot',
              weight: 1,
              category: 'creator-trend',
            },
          ],
        },
        {
          source: 'newengen-instagram-roundup',
          items: [{ kind: 'topic', title: 'lunch in my city', text: 'Food reviews', weight: 0.2 }],
        },
        {
          source: 'newengen-tiktok-roundup',
          items: [
            { kind: 'post', title: '#hamas #caturday', weight: 1 },
            { kind: 'post', title: '#christmasvibes', weight: 0.5 },
          ],
        },
        {
          source: 'x-trends',
          items: [
            // On X a hashtag needs a creator cue: a bare one is a match or a story.
            { kind: 'post', title: '#arsmci #grwmchallenge', weight: 1 },
          ],
        },
      ],
      new Date('2026-12-06T12:00:00Z'),
    )
    expect(signals.find((s) => s.kind === 'topic' && s.text === 'lunch in my city')?.context).toBe(
      'Review the first lunch spot',
    )
    const tags = signals.filter((s) => s.kind === 'hashtag').map((s) => s.text)
    expect(tags).toEqual(expect.arrayContaining(['caturday', 'christmasvibes', 'grwmchallenge']))
    expect(tags).not.toContain('arsmci')
    expect(tags).not.toContain('hamas')
  })
})

describe('lifecycle', () => {
  const now = Date.parse('2026-11-28T12:00:00Z')
  const pts = (...ranks: number[]) =>
    ranks.map((rank, i) => ({ rank, weight: 1, at: now - (ranks.length - i) * 12 * H }))

  it('labels New / Rising / Peaking / Fading / Steady with velocity', () => {
    const one = { sources: ['kworb'] }
    const two = { sources: ['kworb', 'apple-music'] }
    expect(lifecycleOf(one, 5, [], now - H, now).lifecycle).toBe('new')
    expect(lifecycleOf(two, 5, [], now - H, now).lifecycle).toBe('steady')
    const rising = lifecycleOf(two, 4, pts(20, 12, 8), now - 3 * 24 * H, now)
    expect(rising).toMatchObject({ lifecycle: 'rising', rankDelta: 8 })
    expect(rising.velocity).toBeGreaterThan(0)
    // Source-reported growth alone is enough (kworb +12 %/day).
    expect(
      lifecycleOf({ ...two, growth: 0.12 }, 30, pts(30, 30), now - 3 * 24 * H, now).lifecycle,
    ).toBe('rising')
    expect(lifecycleOf(two, 3, pts(3, 2, 3), now - 3 * 24 * H, now).lifecycle).toBe('peaking')
    const fading = lifecycleOf(two, 25, pts(10, 15, 20), now - 3 * 24 * H, now)
    expect(fading.lifecycle).toBe('fading')
    expect(fading.velocity).toBeLessThan(0)
  })

  it('boosts rising items, and decays items that left every source', () => {
    const sig = (text: string, weight: number): TrendSignal => ({
      kind: 'topic',
      text,
      weight,
      sources: ['google-trends'],
    })
    const history = new Map([['topic:climber', pts(30, 20, 9)]])
    const seen = new Map([
      [
        'topic:gone yesterday',
        {
          kind: 'topic' as const,
          key: 'gone yesterday',
          firstSeen: now - 3 * 24 * H,
          lastSeen: now - 24 * H,
          lastWeight: 0.8,
          signal: sig('gone yesterday', 0.8),
        },
      ],
      [
        'topic:gone last week',
        {
          kind: 'topic' as const,
          key: 'gone last week',
          firstSeen: now - 12 * 24 * H,
          lastSeen: now - 10 * 24 * H,
          lastWeight: 0.8,
          signal: sig('gone last week', 0.8),
        },
      ],
    ])
    const out = applyLifecycle([sig('steady one', 1), sig('climber', 0.9)], history, seen, now)
    expect(out[0]).toMatchObject({ text: 'climber', lifecycle: 'rising', weight: 1 })
    const gone = out.find((s) => s.text === 'gone yesterday')
    expect(gone).toMatchObject({ lifecycle: 'fading', decaying: true })
    expect(gone!.weight).toBeLessThan(0.5)
    expect(out.some((s) => s.text === 'gone last week')).toBe(false) // below the floor
    // A topic the reel filter drops this run is not carried as "fading" either.
    const blocked = applyLifecycle(
      [sig('steady one', 1)],
      history,
      seen,
      now,
      new Set(['topic:gone yesterday']),
    )
    expect(blocked.some((s) => s.text === 'gone yesterday')).toBe(false)
  })
})

describe('snapshot store', () => {
  it('keeps batches, item history, signal history and first-seen; prunes after 30 days', () => {
    const db = new SnapshotStore(':memory:')
    try {
      const t0 = Date.parse('2026-11-01T00:00:00Z')
      const item = {
        kind: 'sound' as const,
        title: 'Babydoll (Sped Up)',
        weight: 1,
        value: 1000,
        meta: { artist: 'Jamie Miller' },
      }
      expect(itemKey(item)).toBe('jamie miller babydoll')
      db.recordBatch({ source: 'kworb', region: 'IE', at: t0, items: [item] })
      db.recordBatch({
        source: 'kworb',
        region: 'IE',
        at: t0 + 24 * H,
        items: [{ ...item, value: 1500 }],
      })
      expect(db.latestBatches()).toHaveLength(1)
      expect(db.latestBatches()[0]!.items[0]!.value).toBe(1500)
      // A list stored by an older release counts as asked when it was stored.
      expect(db.checks().get('kworb@IE')).toMatchObject({ at: t0 + 24 * H, fails: 0 })
      const check = { at: t0 + 26 * H, okAt: t0 + 24 * H, changedAt: t0, fails: 1, notBefore: 0 }
      db.setCheck('kworb', 'IE', check)
      expect(db.checks().get('kworb@IE')).toEqual(check)
      expect(db.itemHistory('kworb', 'IE', 'jamie miller babydoll', 0).map((r) => r.value)).toEqual(
        [1000, 1500],
      )
      const s: TrendSignal = { kind: 'sound', text: 'babydoll', weight: 1, sources: ['kworb'] }
      db.markSeen('IE', t0, [s])
      db.markSeen('IE', t0 + 24 * H, [s])
      db.recordSignals('IE', t0, [s])
      expect(db.seen('IE', 0).get('sound:babydoll')).toMatchObject({
        firstSeen: t0,
        lastSeen: t0 + 24 * H,
      })
      expect(db.history('IE', 0).get('sound:babydoll')).toEqual([{ at: t0, rank: 1, weight: 1 }])
      db.prune(t0 + 40 * 24 * H)
      expect(db.itemHistory('kworb', 'IE', 'jamie miller babydoll', 0)).toEqual([])
      expect(db.history('IE', 0).size).toBe(0)
      // The newest batch per source survives so a restart can still re-rank.
      expect(db.latestBatches()).toHaveLength(1)
    } finally {
      db.close()
    }
  })
})

/**
 * A regional creator-trend feed (the shape an Instagram/TikTok/X source reports), so the
 * service tests have topics in several niches and per country; plus one news item per
 * country that must never come through.
 */
const CREATOR_TOPICS: TrendSource = {
  id: 'test-topics',
  name: 'Creator topics (test)',
  ttlMs: 24 * H,
  regional: true,
  disabledReason: () => undefined,
  fetch: async (ctx) => {
    const common = [
      'christmas nails',
      'gym transformation challenge',
      'easy christmas cookie recipe',
      'grand theft auto vi trailer reaction',
      'winter outfit transition',
      'strictly come dancing week 10',
      'cozy room makeover',
      'dog costume challenge',
      'skincare routine',
    ]
    const own: Record<string, string[]> = {
      IE: ['late late toy show outfits', 'minister resigns over scandal'],
      GB: ['bake off showstopper recipe', 'election results 2026'],
      US: ['thanksgiving table hack', 'actor has died aged 81'],
    }
    return [...(own[ctx.region] ?? []), ...common].map((title, i) => ({
      kind: 'topic' as const,
      title,
      weight: 1 - i / 12,
      // The dance show is music: its context says so (as a roundup's description would).
      ...(/strictly/.test(title) ? { text: 'TV dance show: the music and the dances' } : {}),
    }))
  },
}

const engine = async (
  over: { llm?: LlmPort; now?: Date } & Pick<TrendsServiceOptions, 'batchLlm' | 'mains'> = {},
) => {
  const q = await makeQueue([])
  const packs = new PacksService({
    root: q.paths.packs,
    bundledDir: BUNDLED,
    url: 'http://127.0.0.1:9/packs',
    appVersion: '0.1.0',
    log,
    bus: new EventBus(),
  })
  await packs.init()
  const calls: string[] = []
  const fetch = fixtureFetch(calls)
  const clock = { now: over.now ?? new Date('2026-11-28T12:00:00') }
  let settings: import('../../src/trends/service.ts').TrendsSettings | undefined
  const service = new TrendsService({
    dataRoot: q.paths.root,
    packs,
    config: {
      enabled: true,
      regions: [
        { code: 'IE', weight: 0.5 },
        { code: 'GB', weight: 0.3 },
        { code: 'US', weight: 0.2 },
      ],
      hour: 4,
      xBearerToken: 'test-token',
      publish: undefined,
      publishMode: 'pr',
    },
    llm: over.llm ?? fakeLlm(),
    ...(over.batchLlm && { batchLlm: over.batchLlm }),
    ...(over.mains && { mains: over.mains }),
    sources: [...ALL_SOURCES, CREATOR_TOPICS],
    log,
    ffmpeg: 'ffmpeg',
    userAgent: 'test',
    settings: { get: () => settings, set: (v) => (settings = v) },
    fetch,
    http: new PoliteHttp({
      cacheDir: `${q.paths.root}/trends/cache`,
      userAgent: 'test',
      fetch,
      hostGapMs: 0,
      clock: () => clock.now.getTime(),
    }),
    clock: () => clock.now,
    skipThumbs: true,
  })
  await service.init()
  return {
    ...q,
    packs,
    service,
    calls,
    clock,
    cleanup: async () => {
      await service.close()
      await q.cleanup()
    },
  }
}

describe('freshness loop', () => {
  it('fetches each source on its own cadence, per region, and re-ranks without the LLM', async () => {
    const calls: string[] = []
    const llm = fakeLlm({ calls })
    const t = await engine({ llm })
    try {
      const signal = new AbortController().signal
      const n = await t.service.fetchDue(signal)
      expect(n).toBeGreaterThan(8)
      // Regional sources once per region, global ones once.
      const kworbs = t.calls.filter((u) => u.includes('kworb.net'))
      expect(kworbs.map((u) => /country\/(\w+)_daily/.exec(u)![1])).toEqual(['ie', 'gb', 'us'])
      expect(t.calls.filter((u) => u.includes('/tiktok-trends/'))).toHaveLength(1)
      expect(t.calls.filter((u) => u.includes('/instagram-trends/'))).toHaveLength(1)
      // SocialPilot forbids it, Deezer wants approval first.
      expect(t.calls.some((u) => /socialpilot|deezer/.test(u))).toBe(false)
      // No generic news or search feeds any more.
      expect(t.calls.some((u) => /google\.com|wikimedia|bsky\.app|mastodon\.social/.test(u))).toBe(
        false,
      )
      await t.service.rerank(signal)
      expect(calls).toEqual([]) // no LLM
      const state = t.service.state
      expect(state.byRegion?.IE?.length).toBeGreaterThan(5)
      expect(state.filtered?.map((f) => f.reason)).toEqual(
        expect.arrayContaining(['politics', 'tragedy']),
      )
      expect(state.signals.some((s) => /minister|election|died/.test(s.text))).toBe(false)
      expect(state.signals.every((s) => s.lifecycle)).toBe(true)
      // Ten minutes later nothing is due: no requests, no re-rank needed.
      const before = t.calls.length
      t.clock.now = new Date(t.clock.now.getTime() + 10 * 60_000)
      expect(await t.service.fetchDue(signal)).toBe(0)
      expect(t.calls.length).toBe(before)
      // Daily charts are left alone after a new one, then asked a few times around the hour
      // of the next. The answers here are the same as before, so nothing counts as new.
      const at = async (h: number) => {
        t.clock.now = new Date(Date.parse('2026-11-28T12:00:00') + h * 60 * 60_000)
        const mark = t.calls.length
        expect(await t.service.fetchDue(signal)).toBe(0)
        return [...new Set(t.calls.slice(mark).map((u) => new URL(u).host))].toSorted()
      }
      expect(await at(12)).toEqual([])
      // The two weekly pages rest 24 h ± 10 %, a spread drawn from the time of the last answer
      // (so from the time zone too): both are asked between 21.6 h and 26.4 h.
      const weekly = () => t.calls.filter((u) => u.includes('newengen.com')).length
      const others = (hosts: string[]) => hosts.filter((h) => h !== 'newengen.com')
      const asked = weekly()
      expect(others(await at(23))).toEqual(['kworb.net', 'rss.marketingtools.apple.com'])
      expect(others(await at(24))).toEqual([])
      expect(await at(25.5)).toContain('kworb.net')
      expect(await at(26.5)).not.toContain('kworb.net')
      expect(weekly() - asked).toBeGreaterThanOrEqual(2)
      expect(weekly() - asked).toBeLessThanOrEqual(4)
      // Switching a source off in Settings stops it.
      t.service.setSettings({ disabledSources: ['kworb'] })
      expect(await at(30)).not.toContain('kworb.net')
      await t.service.rerank(signal)
      expect(t.service.state.sources.find((s) => s.id === 'kworb')).toMatchObject({ off: true })
    } finally {
      await t.cleanup()
    }
  })

  it('asks a failing source ever less often, also after a restart, and keeps its last list', async () => {
    const t = await engine({ llm: noLlm })
    try {
      const signal = new AbortController().signal
      await t.service.fetchDue(signal)
      const start = t.clock.now.getTime()
      let asked = 0
      const down = (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input)
        if (!url.includes('newengen.com')) return new Response('', { status: 404 })
        asked++
        return new Response('', { status: 429, headers: { 'retry-after': String(6 * 3600) } })
      }) as typeof fetch
      const make = () =>
        new TrendsService({
          dataRoot: t.paths.root,
          packs: t.packs,
          config: { enabled: true, regions: [], hour: 4, publish: undefined, publishMode: 'pr' },
          llm: noLlm,
          log,
          ffmpeg: 'ffmpeg',
          userAgent: 'test',
          settings: { get: () => undefined, set: () => {} },
          fetch: down,
          clock: () => t.clock.now,
          skipThumbs: true,
        })
      const until = async (s: TrendsService, hour: number) => {
        for (; t.clock.now.getTime() < start + hour * H;) {
          t.clock.now = new Date(t.clock.now.getTime() + 10 * 60_000)
          // oxlint-disable-next-line no-await-in-loop
          await s.fetchDue(signal)
        }
      }
      const one = make()
      await until(one, 30)
      expect(asked).toBeGreaterThan(0)
      const before = asked
      await one.close()
      // Restarted: the rest it asked for still counts, even for a refresh by hand.
      const two = make()
      await two.fetchDue(signal, true)
      expect(asked).toBe(before)
      const status = two.state.sources.find((s) => s.id === 'newengen-tiktok-roundup')!
      expect(status.items).toBeGreaterThan(0)
      expect(Date.parse(status.nextAt!)).toBeGreaterThan(t.clock.now.getTime())
      await two.close()
    } finally {
      await t.cleanup()
    }
  })

  it('serves the recipes of the listed formats, and a format before a song for a micro-run', async () => {
    const t = await engine({ llm: noLlm })
    try {
      await t.service.tick()
      const got = t.service.summary().recipes
      expect(got.map((r) => r.id)).toContain('photo-tunnel-recap')
      expect(got.every((r) => r.evidence[0]!.source === 'New Engen')).toBe(true)
      // The chart has climbing songs, but nothing on the lists moved yet.
      expect(t.service.nextMicroTrend()?.kind).toBe('sound')
      t.service.state.micro = {
        day: '2026-11-28',
        count: 1,
        sounds: 1,
        lastAt: '2026-11-28T01:00:00',
        done: {},
      }
      expect(t.service.nextMicroTrend()).toBeUndefined()
      const top = t.service.state.byRegion!.IE!.find((s) => s.kind === 'topic')!
      top.lifecycle = 'rising'
      expect(t.service.nextMicroTrend()?.text).toBe(top.text)
      // Five weeks on, nothing of it is offered any more.
      t.clock.now = new Date(t.clock.now.getTime() + 35 * 24 * H)
      expect(t.service.summary().recipes).toEqual([])
    } finally {
      await t.cleanup()
    }
  })

  it('platform sources: opt-in toggles, per-source status, platform tags in the summary', async () => {
    const t = await engine({ llm: noLlm })
    try {
      const signal = new AbortController().signal
      await t.service.tick(signal)
      // Nothing is requested from sources whose terms forbid automated reading.
      expect(t.calls.some((u) => /tokchart|trends24|shazam/.test(u))).toBe(false)
      const before = t.service.summary()
      // The Instagram roundup is on by default and tags its sounds.
      expect(before.sounds.some((s) => s.platforms?.includes('instagram'))).toBe(true)
      const roundup = before.sources.find((s) => s.id === 'newengen-instagram-roundup')!
      expect(roundup).toMatchObject({ state: 'ok', platform: 'instagram' })
      expect(roundup.items).toBeGreaterThan(5)
      expect(Date.parse(roundup.checkedAt!)).toBe(t.clock.now.getTime())

      t.service.setSettings({ enabledOptIn: ['tokchart', 'x-trends', 'youtube', 'x-api'] })
      await t.service.tick(signal)
      expect(t.calls.some((u) => /tokchart|trends24|shazam|googleapis/.test(u))).toBe(false)
      expect(t.calls.filter((u) => u.includes('api.x.com'))).toHaveLength(3)
      const after = t.service.summary()
      expect(after.settings.enabledOptIn).toEqual(['x-api'])
      expect(after.sources.find((s) => s.id === 'x-api')).toMatchObject({
        state: 'ok',
        regions: ['IE', 'GB', 'US'],
      })
      expect(t.service.state.signals.find((s) => s.text === 'grwm')?.platforms).toContain('x')
      expect(
        t.service.state.filtered?.some((f) => f.source === 'x-api' && f.text === 'hozier'),
      ).toBe(true)
    } finally {
      await t.cleanup()
    }
  })

  it('summary: per-region switch, niche filter, For you boost, velocity on sounds', async () => {
    const t = await engine({ llm: noLlm })
    try {
      await t.service.tick()
      const all = t.service.summary()
      expect(all.region).toBe('ALL')
      expect(all.regions.map((r) => r.code)).toEqual(['ALL', 'IE', 'GB', 'US'])
      expect(all.topics.every((x) => x.lifecycle)).toBe(true)
      expect(all.topics.some((x) => /minister|election|gaza|died/.test(x.text))).toBe(false)
      const ie = t.service.summary({ region: 'ie' })
      expect(ie.region).toBe('IE')
      expect(ie.topics.map((x) => x.text)).toContain('late late toy show outfits')
      expect(ie.topics.map((x) => x.text)).not.toContain('bake off showstopper recipe')
      expect(t.service.summary({ region: 'zz' }).region).toBe('ALL')
      const gaming = t.service.summary({ niche: 'gaming' })
      expect(gaming.niche).toBe('gaming')
      expect(gaming.topics.length).toBeGreaterThan(0)
      expect(gaming.topics.every((x) => x.niches.includes('gaming'))).toBe(true)
      // Kworb gives growth/climb: sounds carry velocity and the real song link.
      const babydoll = all.sounds.find((s) => s.title.toLowerCase() === 'babydoll')
      expect(babydoll?.link).toMatch(/^https:\/\/open\.spotify\.com\/track\//)
      expect(typeof babydoll?.velocity).toBe('number')
      t.service.setSettings({ niches: ['gaming'] })
      const forYou = t.service.summary()
      const firstGaming = (s: typeof all) => s.topics.findIndex((x) => x.niches.includes('gaming'))
      expect(t.service.summary({ niche: 'gaming' }).topics.every((x) => x.forYou)).toBe(true)
      expect(firstGaming(forYou)).toBeLessThanOrEqual(firstGaming(all))
    } finally {
      await t.cleanup()
    }
  })

  it('micro-runs: one LLM call for a new Rising item, at most 3 a day, 2 h apart', async () => {
    const calls: string[] = []
    const t = await engine({ llm: fakeLlm({ calls }) })
    const q = await makeQueue([trendsJob(() => t.service)])
    try {
      await t.service.refresh()
      expect(t.service.state.ideas.length).toBe(3)
      calls.length = 0
      // Make a topic Rising: it climbed in the top region's history.
      const ie = t.service.state.byRegion!.IE!
      // Sources can label items Rising themselves (the Instagram roundup's "Stage: Rising"):
      // start from a quiet board so the one we make Rising is the next micro-run.
      for (const s of ie) if (s.lifecycle === 'rising') s.lifecycle = 'steady'
      const target = ie.find((s) => s.kind === 'topic' && !s.decaying)!
      target.lifecycle = 'rising'
      const next = t.service.nextMicroTrend()
      expect(next?.text).toBe(target.text)
      const before = t.service.state.items.length
      await t.service.micro({ kind: target.kind, text: target.text })
      expect(calls).toHaveLength(1) // exactly one call
      expect(calls[0]).toContain('Rising right now')
      const items = t.service.state.items
      expect(items.length).toBeGreaterThan(before)
      expect(items.some((i) => i.micro && i.trend === target.text)).toBe(true)
      const idea = t.service.state.ideas.find((i) => i.topic === target.text)
      expect(idea?.hooks).toEqual([
        'Everyone is posting this',
        'I tried the trend',
        'Wait for the drop',
      ])
      expect(t.service.summary().llmBudget).toEqual({ microToday: 1, microMax: MICRO_PER_DAY })
      // Same trend: not again within 72 h; and nothing within 2 h of the last run.
      expect(t.service.nextMicroTrend()).toBeUndefined()
      t.clock.now = new Date(t.clock.now.getTime() + 3 * H)
      expect(t.service.nextMicroTrend()?.text).not.toBe(target.text)
      // The daily cap.
      t.service.state.micro = { ...t.service.state.micro!, count: MICRO_PER_DAY }
      expect(t.service.nextMicroTrend()).toBeUndefined()
      // Runs as a `trends` job with a micro payload.
      t.service.state.micro = { ...t.service.state.micro!, count: 0, lastAt: undefined }
      q.queue.start()
      const job = q.queue.enqueue('trends', { mode: 'micro', kind: 'topic', text: 'snow day' })
      await q.queue.idle()
      expect(q.store.getJob(job.id)?.status).toBe('done')
    } finally {
      await q.cleanup()
      await t.cleanup()
    }
  })
})

describe('a micro-run nobody asked for', () => {
  const rising = async (over: Parameters<typeof engine>[0]) => {
    const t = await engine(over)
    await t.service.refresh()
    const ie = t.service.state.byRegion!.IE!
    for (const s of ie) if (s.lifecycle === 'rising') s.lifecycle = 'steady'
    const topic = ie.find((s) => s.kind === 'topic' && !s.decaying)!
    topic.lifecycle = 'rising'
    return { ...t, topic }
  }

  it('leaves the model of the chat alone', async () => {
    const chat: string[] = []
    const background: string[] = []
    const t = await rising({
      llm: fakeLlm({ calls: chat }),
      batchLlm: fakeLlm({ calls: background }),
    })
    try {
      background.length = 0
      await t.service.micro({ kind: t.topic.kind, text: t.topic.text })
      expect(background).toHaveLength(1)
      expect(chat).toEqual([])
    } finally {
      await t.cleanup()
    }
  })

  it('waits for mains power', async () => {
    let mains = false
    const t = await rising({ llm: fakeLlm(), mains: async () => mains })
    const q = await makeQueue([trendsJob(() => t.service)])
    t.service.start(q.queue, { schedule: false })
    const runs = () => q.store.listJobs().filter((j) => j.kind === 'trends').length
    try {
      await t.service.tick()
      expect(runs()).toBe(0)
      mains = true
      await t.service.tick()
      expect(runs()).toBe(1)
    } finally {
      await q.cleanup()
      await t.cleanup()
    }
  })
})

describe('idea feedback', () => {
  const D = 24 * H
  const vote = (topic: string, v: 'up' | 'down', at: Date, niches: Niche[] = ['food']) =>
    ({ topic, vote: v, at: at.toISOString(), niches }) satisfies TopicVote

  it('affinity: bounded, decaying, thumbs-down lighter than thumbs-up', () => {
    const now = new Date('2026-12-01T12:00:00Z')
    const one = nicheAffinity([vote('a', 'up', now)], now).food!
    expect(one).toBeGreaterThan(FOR_YOU_AFFINITY)
    expect(one).toBeLessThan(0.6)
    // Many taps saturate below 1: the ranking factor never passes 1 + AFFINITY_BOOST.
    const many = Array.from({ length: 50 }, (_, i) => vote(`t${i}`, 'up', now))
    const max = nicheAffinity(many, now).food!
    expect(max).toBeLessThanOrEqual(1)
    expect(affinityFactor(max)).toBeLessThanOrEqual(1 + AFFINITY_BOOST)
    // A month-old vote counts half; old enough, it no longer marks the niche "For you".
    const month = nicheAffinity([vote('a', 'up', new Date(now.getTime() - 30 * D))], now).food!
    expect(month).toBeLessThan(one)
    expect(month).toBeCloseTo(Math.tanh(0.25), 2)
    expect(month).toBeLessThan(FOR_YOU_AFFINITY)
    // Thumbs-down lowers the niche, but less than a thumbs-up raises it.
    const down = nicheAffinity([vote('a', 'down', now)], now).food!
    expect(down).toBeLessThan(0)
    expect(Math.abs(down)).toBeLessThan(one / 2)
    // Its best niche counts; unknown niches are neutral.
    expect(affinityOf(['food', 'travel'], { food: 0.4, travel: -0.2 })).toBe(0.4)
    expect(affinityOf(['travel'], { food: 0.4, travel: -0.2 })).toBe(-0.2)
    expect(affinityOf(undefined, { food: 0.4 })).toBe(0)
  })

  it('votes: one per topic, clear removes it, old ups forgotten, downs kept, capped', () => {
    const now = new Date('2026-12-01T12:00:00Z')
    let votes = castVote([], { topic: 'a', vote: 'up', niches: ['food'], now })
    votes = castVote(votes, { topic: 'a', vote: 'down', niches: ['food'], now })
    expect(votes.map((v) => [v.topic, v.vote])).toEqual([['a', 'down']])
    expect(hiddenTopics(votes)).toEqual(new Set(['a']))
    votes = castVote(votes, { topic: 'b', vote: 'up', niches: [], now })
    expect(
      castVote(votes, { topic: 'a', vote: 'clear', niches: [], now }).map((v) => v.topic),
    ).toEqual(['b'])
    const later = new Date(now.getTime() + 365 * D)
    expect(
      castVote(votes, { topic: 'c', vote: 'up', niches: [], now: later }).map((v) => v.topic),
    ).toEqual(['a', 'c'])
    let lots: TopicVote[] = []
    for (let i = 0; i < MAX_VOTES + 20; i++)
      lots = castVote(lots, { topic: `t${i}`, vote: 'up', niches: [], now })
    expect(lots).toHaveLength(MAX_VOTES)
    expect(lots.at(-1)!.topic).toBe(`t${MAX_VOTES + 19}`)
  })

  it('thumbs-down hides a topic and its idea, thumbs-up lifts its niche; prefetch follows', async () => {
    const t = await engine({ llm: noLlm })
    try {
      await t.service.refresh()
      const before = t.service.summary()
      const top = before.topics[0]!.text
      expect(before.ideas.some((i) => i.topic === top)).toBe(true)
      expect(before.feedback).toEqual({ votes: [], affinity: {} })

      // Thumbs-down: gone from topics, rising and ideas; kept in the raw state (back on clear).
      const fb = await t.service.vote(top.toUpperCase(), 'down')
      expect(fb.votes).toEqual([{ topic: top, vote: 'down', at: t.clock.now.toISOString() }])
      const hidden = t.service.summary()
      expect(hidden.topics.map((x) => x.text)).not.toContain(top)
      expect(hidden.rising.map((x) => x.text)).not.toContain(top)
      expect(hidden.ideas.map((i) => i.topic)).not.toContain(top)
      expect(t.service.summary({ region: 'IE' }).topics.map((x) => x.text)).not.toContain(top)
      expect(hidden.feedback.votes).toHaveLength(1)
      // The next daily run writes ideas for other topics only; micro-runs skip it too.
      t.clock.now = new Date(t.clock.now.getTime() + 25 * H)
      await t.service.refresh()
      const ideas = t.service.state.ideas
      expect(ideas.filter((i) => i.topic === top).length).toBeLessThanOrEqual(1)
      expect(ideas.slice(-3).map((i) => i.topic)).not.toContain(top)
      for (const s of t.service.state.byRegion!.IE!) if (s.text === top) s.lifecycle = 'rising'
      t.service.state.micro = undefined
      expect(t.service.nextMicroTrend()?.text).not.toBe(top)

      await t.service.vote(top, 'clear')
      expect(t.service.summary().topics.map((x) => x.text)).toContain(top)

      // Thumbs-up on a topic further down: its niche gains affinity, its topics move up and say
      // "For you", and the daily run writes its idea ahead.
      const plain = t.service.summary()
      const liked = plain.topics.find((x, i) => i >= 3 && x.niches.length === 1)!
      const niche = liked.niches[0]!
      await t.service.vote(liked.text, 'up')
      const after = t.service.summary()
      expect(after.feedback.affinity[niche]).toBeGreaterThan(FOR_YOU_AFFINITY)
      const at = (s: typeof plain) => s.topics.findIndex((x) => x.text === liked.text)
      expect(at(after)).toBeLessThan(at(plain))
      expect(after.topics.find((x) => x.text === liked.text)).toMatchObject({
        vote: 'up',
        forYou: true,
      })
      // Bounded: one tap does not take the whole feed over.
      expect(after.topics.slice(0, 5).some((x) => !x.niches.includes(niche))).toBe(true)
      await t.service.vote(liked.text, 'clear')

      // The daily run writes ideas ahead in the same "For you" order: a niche from Settings
      // alone does not lift Strictly (music) into the top three, a thumbs-up on it does.
      const prefetch = async () => {
        t.clock.now = new Date(t.clock.now.getTime() + 25 * H)
        await t.service.refresh()
        const ideas = t.service.state.ideas.slice(-3).map((i) => i.topic)
        expect(ideas).toEqual(
          t.service
            .summary()
            .topics.slice(0, 3)
            .map((x) => x.text),
        )
        return ideas
      }
      const strictly = 'strictly come dancing week 10'
      t.service.setSettings({ niches: ['music'] })
      expect(await prefetch()).not.toContain(strictly)
      await t.service.vote(strictly, 'up')
      expect(await prefetch()).toContain(strictly)
    } finally {
      await t.cleanup()
    }
  })
})

describe('trending formats in the pack', () => {
  it('ships the 26 late-November formats as beat-aligned templates that cool after expiry', async () => {
    const { FORMATS } = await import('../../../../scripts/lib-packs/formats.mjs')
    const { bundledPacks } = await import('./helpers.ts')
    const { rankItems, EXPIRED, rescore } = await import('../../src/trends/rank.ts')
    const tree = await bundledPacks()
    const pack = tree.manifests.find((m) => m.id === 'trending-2026-11')!
    expect(FORMATS).toHaveLength(26)
    for (const f of FORMATS as Array<{ id: string; bpm: number }>) {
      const tpl = pack.templates.find((x) => x.id === f.id)
      expect(tpl).toBeDefined()
      expect(tpl!.thumb).toBe(`thumbs/template-${f.id}.webp`)
      expect(tpl!.expiresAt).toMatch(/^2026-12|^2027-01/)
      // Whole beats at the suggested tempo: cuts land on the beat.
      for (const s of tpl!.slots) {
        const beats = (s.duration * f.bpm) / 60_000_000
        expect(Math.abs(beats - Math.round(beats))).toBeLessThan(0.001)
      }
    }
    const recap = pack.templates.find((x) => x.id === 'year-recap-months')!
    const before = rankItems([pack], [], new Date('2026-12-01T00:00:00Z')).get(
      'trending-2026-11/year-recap-months',
    )
    const after = rankItems([pack], [], new Date('2027-02-01T00:00:00Z')).get(
      'trending-2026-11/year-recap-months',
    )
    expect(before).toBe(rescore(recap.trendScore, 0))
    expect(after).toBe(Math.round(before! * EXPIRED))
    // Expiry follows the local calendar day: 00:30 on the day after `expiresAt` is past it.
    const [y, m, d] = recap.expiresAt!.split('-').map(Number)
    const nextMorning = new Date(y!, m! - 1, d! + 1, 0, 30)
    expect(rankItems([pack], [], nextMorning).get('trending-2026-11/year-recap-months')).toBe(
      Math.round(before! * EXPIRED),
    )
  })
})
