import { describe, expect, it } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import type { Job } from '@reelforge/core'
import { applyServerEvent, qk } from '@/api/queries.ts'
import type { Packs, Trends } from '@/api/schemas.ts'
import { latestMatchingTemplate, listTemplates } from '@/lib/packs.ts'
import {
  autoEditUrl,
  freshness,
  hiddenTopics,
  platformBadgeText,
  postText,
  sourceLabel,
  sourceStatusText,
  topicKey,
  trendsIntegration,
  undoVote,
  vibeForIdea,
  voteOf,
  withVote,
} from '@/lib/trends.ts'

const tpl = (id: string, name: string, trendScore: number, tags: string[] = []) => ({
  id,
  name,
  trendScore,
  tags,
  description: '',
  slots: [{ duration: 1_000_000 }],
})

const packs = {
  index: { fonts: [] },
  manifests: [
    { id: 'trending-2026-11', templates: [tpl('hot', 'Hot One', 99, ['photo-dump'])] },
    {
      id: 'trending-live',
      templates: [
        tpl('old', 'Carried Over', 90),
        tpl('fresh', 'Snow Day Dump', 88, ['new', 'winter']),
      ],
    },
  ],
} as unknown as Packs

describe('generated templates come first', () => {
  it('fresh live → carried live → everything else', () => {
    const items = [
      { ref: 'trending-live/fresh', trend: 'photo dump', fresh: true },
      { ref: 'trending-live/old', trend: 'cozy', fresh: false },
    ] as never
    const list = listTemplates(packs, { items })
    expect(list.map((t) => t.ref)).toEqual([
      'trending-live/fresh',
      'trending-live/old',
      'trending-2026-11/hot',
    ])
    expect(list[0]).toMatchObject({ fresh: true, trend: 'photo dump' })
    expect(list[1]).toMatchObject({ fresh: false, trend: 'cozy' })
    expect(list[2]!.fresh).toBe(false)
  })

  it('falls back to the "new" tag before trend data arrives', () => {
    const list = listTemplates(packs)
    expect(list[0]).toMatchObject({ ref: 'trending-live/fresh', fresh: true })
  })

  it('latest matching template for a topic', () => {
    const list = listTemplates(packs)
    expect(latestMatchingTemplate(list, 'winter snow')!.ref).toBe('trending-live/fresh')
    expect(latestMatchingTemplate(list, 'photo dump')!.ref).toBe('trending-2026-11/hot')
    expect(latestMatchingTemplate(list, 'zzz')!.ref).toBe('trending-live/fresh')
  })
})

describe('trend helpers', () => {
  const idea = {
    topic: 'snow day',
    title: 'Snow',
    hooks: ['POV: snow'],
    shots: ['a', 'b'],
    caption: 'Cold!',
    hashtags: ['snow', '#winter'],
    template: '',
  }
  it('post text and labels', () => {
    expect(postText(idea)).toBe('Cold!\n\n#snow #winter')
    expect(sourceLabel('google-trends')).toBe('Google Trends')
    expect(sourceLabel('x')).toBe('x')
  })

  it('Make this reel opens Auto Edit with topic and vibe (template sheet when unset)', () => {
    expect(autoEditUrl(idea, 'p/t')).toBe(
      '/?autoedit=1&topic=snow+day&vibe=fun&template=p%2Ft&hook=POV%3A+snow',
    )
    expect(vibeForIdea({ ...idea, hooks: ['3 tips for budgeting'], shots: [] })).toBe('talking')
    expect(vibeForIdea({ ...idea, topic: 'x', title: 'y', hooks: [], shots: [] })).toBe('energetic')
    const about = (topic: string) =>
      vibeForIdea({ ...idea, topic, title: topic, hooks: [], shots: [] })
    expect(about('weekend road trip to the coast')).toBe('travel')
    expect(about('a day in my life as a nurse')).toBe('vlog')
    expect(about('90s throwback photos')).toBe('retro')
    const saved = trendsIntegration.autoEditPath
    delete trendsIntegration.autoEditPath
    expect(autoEditUrl(idea, 'p/t')).toBeUndefined()
    trendsIntegration.autoEditPath = saved
  })

  it('a finished trends job or a packs event refreshes trend data', () => {
    const qc = new QueryClient()
    qc.setQueryData(qk.trends, { generatedAt: null })
    const job = { id: 'j1', kind: 'trends', status: 'done', progress: 1, createdAt: '' } as Job
    applyServerEvent(qc, { type: 'job', job })
    expect(qc.getQueryState(qk.trends)?.isInvalidated).toBe(true)
    qc.setQueryData(qk.trends, { generatedAt: null })
    applyServerEvent(qc, { type: 'packs', version: 'v' })
    expect(qc.getQueryState(qk.trends)?.isInvalidated).toBe(true)
  })
})

const sig = (text: string, extra: Record<string, unknown> = {}) => ({
  text,
  weight: 0.5,
  sources: ['google-trends'],
  ...extra,
})
const ideaAbout = (topic: string) => ({
  topic,
  title: topic,
  hooks: ['h'],
  shots: ['a', 'b'],
  caption: '',
  hashtags: [],
  template: '',
})

describe('idea feedback', () => {
  const trends = {
    topics: [sig('snow day'), sig('café culture', { vote: 'up' })],
    formats: [sig('photo dump')],
    aesthetics: [],
    rising: [{ ...sig('snow day'), kind: 'topic' }],
    ideas: [ideaAbout('snow day'), ideaAbout('photo dump')],
    feedback: {
      votes: [{ topic: 'cafe culture', vote: 'up', at: '2026-12-01T00:00:00Z' }],
      affinity: { food: 0.46 },
    },
  } as unknown as Trends
  const now = new Date('2026-12-07T10:00:00Z')

  it("keys topics the way the host does and finds the owner's vote", () => {
    expect(topicKey('  Café — Culture!! ')).toBe('cafe culture')
    expect(voteOf(trends, 'Café Culture')).toBe('up')
    expect(voteOf(trends, 'snow day')).toBeUndefined()
    expect(voteOf(undefined, 'snow day')).toBeUndefined()
  })

  it('down hides the topic everywhere at once (optimistic), up marks it, clear undoes', () => {
    const down = withVote(trends, 'Snow Day', 'down', now)
    expect(down.topics.map((x) => x.text)).toEqual(['café culture'])
    expect(down.rising).toEqual([])
    expect(down.ideas.map((i) => i.topic)).toEqual(['photo dump'])
    expect(down.feedback?.votes.at(-1)).toEqual({
      topic: 'snow day',
      vote: 'down',
      at: now.toISOString(),
    })
    expect(hiddenTopics(down)).toEqual(['snow day'])
    // The input is left alone (the cache keeps the previous copy to roll back to).
    expect(trends.topics).toHaveLength(2)

    const up = withVote(trends, 'photo dump', 'up', now)
    expect(up.formats[0]).toMatchObject({ text: 'photo dump', vote: 'up' })
    expect(up.ideas).toHaveLength(2)
    expect(voteOf(up, 'photo dump')).toBe('up')

    const cleared = withVote(trends, 'café culture', 'clear', now)
    expect(cleared.topics[1]).not.toHaveProperty('vote')
    expect(cleared.feedback?.votes).toEqual([])
    expect(cleared.feedback?.affinity).toEqual({ food: 0.46 })
  })

  it('undoVote takes back one refused vote, keeping later votes on other topics', () => {
    const down = withVote(trends, 'snow day', 'down', now)
    const both = withVote(down, 'photo dump', 'up', now)
    const undone = undoVote(both, trends, 'snow day', 'down')
    expect(undone.topics.map((x) => x.text)).toEqual(['snow day', 'café culture'])
    expect(undone.rising?.map((x) => x.text)).toEqual(['snow day'])
    expect(undone.ideas.map((i) => i.topic)).toEqual(['snow day', 'photo dump'])
    expect(undone.formats[0]).toMatchObject({ text: 'photo dump', vote: 'up' })
    expect(undone.feedback?.votes.map((v) => [v.topic, v.vote])).toEqual([
      ['cafe culture', 'up'],
      ['photo dump', 'up'],
    ])
    // Voted on again since: the newer vote stands.
    const again = withVote(down, 'snow day', 'clear', now)
    expect(undoVote(again, trends, 'snow day', 'down')).toBe(again)
    // A refused clear puts the old thumbs-up back.
    const clear = withVote(trends, 'café culture', 'clear', now)
    expect(voteOf(undoVote(clear, trends, 'café culture', 'clear'), 'café culture')).toBe('up')
  })
})

describe('platforms and freshness', () => {
  it('platform badge text: Rising when rising, else Trending; first platform', () => {
    expect(platformBadgeText(['tiktok', 'instagram'], 'peaking')).toBe('Trending on TikTok')
    expect(platformBadgeText(['instagram'], 'rising')).toBe('Rising on Instagram')
    expect(platformBadgeText(['x'])).toBe('Trending on X')
    expect(platformBadgeText([], 'rising')).toBeUndefined()
    expect(platformBadgeText(undefined)).toBeUndefined()
  })

  it('freshness: newest successful fetch and the number of sources answering', () => {
    const t = {
      generatedAt: '2026-12-01T04:00:00Z',
      rerankedAt: '2026-12-01T09:00:00Z',
      sources: [
        { state: 'ok', checkedAt: '2026-12-01T09:50:00Z' },
        { state: 'ok', checkedAt: '2026-12-01T08:00:00Z' },
        { state: 'error', checkedAt: '2026-12-01T10:00:00Z' },
        { state: 'disabled' },
      ],
    }
    expect(freshness(t)).toEqual({ at: '2026-12-01T09:50:00Z', sources: 2 })
    expect(freshness({ sources: [] })).toBeUndefined()
    expect(freshness({ rerankedAt: '2026-12-01T09:00:00Z', sources: [] })).toEqual({
      at: '2026-12-01T09:00:00Z',
      sources: 0,
    })
  })

  it('source status line for Settings → Trends', () => {
    const now = Date.parse('2026-12-01T10:00:00Z')
    expect(
      sourceStatusText({ state: 'ok', items: 42, checkedAt: '2026-12-01T09:55:00Z' }, now),
    ).toBe('Updated 5 minutes ago · 42 items')
    expect(
      sourceStatusText(
        { state: 'ok', items: 3, checkedAt: '2026-12-01T09:00:00Z', error: 'HTTP 429' },
        now,
      ),
    ).toBe('Updated 1 hour ago · 3 items · last try failed: HTTP 429')
    expect(sourceStatusText({ state: 'error', items: 0, error: 'HTTP 503' })).toBe(
      'Failed: HTTP 503',
    )
    expect(sourceStatusText({ state: 'disabled', items: 0, error: 'Off (opt-in)' })).toBe(
      'Off (opt-in)',
    )
    expect(sourceLabel('tiktok-songs')).toBe('TikTok songs')
    expect(sourceLabel('instagram-roundup')).toBe('Instagram Reels roundup')
  })
})
