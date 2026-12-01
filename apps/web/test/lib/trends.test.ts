import { describe, expect, it } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import type { Job } from '@reelforge/core'
import { applyServerEvent, qk } from '@/api/queries.ts'
import type { Packs } from '@/api/schemas.ts'
import { latestMatchingTemplate, listTemplates } from '@/lib/packs.ts'
import {
  autoEditUrl,
  freshness,
  platformBadgeText,
  postText,
  sourceLabel,
  sourceStatusText,
  trendsIntegration,
  vibeForIdea,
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
