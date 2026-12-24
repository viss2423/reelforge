/**
 * Trend feedback and state edge cases: ideas stored before the `ai` flag, Windows rename
 * refusals on state.json, and votes stamped in the future by clock skew.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { EventBus } from '../../src/jobs/events.ts'
import { PacksService } from '../../src/packs/service.ts'
import { castVote, clampVotes, type TopicVote } from '../../src/trends/feedback.ts'
import type { ReelIdea } from '../../src/trends/generate.ts'
import { PoliteHttp } from '../../src/trends/http.ts'
import type { LlmPort } from '../../src/trends/llm-port.ts'
import {
  TrendsService,
  type TrendsConfig,
  type TrendsServiceOptions,
} from '../../src/trends/service.ts'
import { log, makeQueue } from '../helpers.ts'
import { BUNDLED, fakeLlm, fixtureFetch } from './helpers.ts'

const CONFIG: TrendsConfig = {
  enabled: true,
  regions: [{ code: 'US', weight: 1 }],
  hour: 4,
  youtubeKey: 'k',
  redditId: 'a',
  redditSecret: 'b',
  publish: undefined,
  publishMode: 'pr',
  publishRepo: 'owner/repo',
}

const NOW = new Date('2026-11-20T12:00:00Z')

const setup = async (
  over: { llm?: LlmPort; state?: unknown; rename?: TrendsServiceOptions['rename'] } = {},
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
  const dir = path.join(q.paths.root, 'trends')
  if (over.state !== undefined) {
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'state.json'), JSON.stringify(over.state))
  }
  const fetch = fixtureFetch()
  const service = new TrendsService({
    dataRoot: q.paths.root,
    packs,
    config: CONFIG,
    llm: over.llm ?? fakeLlm(),
    log,
    ffmpeg: 'ffmpeg',
    userAgent: 'test',
    settings: { get: () => undefined, set: () => undefined },
    fetch,
    http: new PoliteHttp({
      cacheDir: path.join(dir, 'cache'),
      userAgent: 'test',
      fetch,
      hostGapMs: 0,
    }),
    clock: () => NOW,
    skipThumbs: true,
    ...(over.rename ? { rename: over.rename } : {}),
  })
  await service.init()
  const cleanup = async () => {
    await service.close()
    await q.cleanup()
  }
  const saved = async () =>
    JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8')) as {
      feedback?: TopicVote[]
    }
  return { service, cleanup, saved }
}

const idea = (topic: string, ai?: boolean): ReelIdea => ({
  topic,
  title: `Idea for ${topic}`,
  hooks: [`POV: ${topic}`],
  shots: ['Wide', 'Close'],
  caption: 'Caption',
  hashtags: ['tag'],
  template: 'essentials/countdown-list',
  ...(ai === undefined ? {} : { ai }),
})

describe('ideas stored before the ai flag', () => {
  it('hides ideas that lost their source but preserves direct access to their cache', async () => {
    const t = await setup({
      state: {
        ideas: [idea('old match results'), idea('winter recap')],
        signals: [
          {
            kind: 'topic',
            text: 'winter recap',
            sources: ['newengen-instagram-roundup'],
            weight: 1,
          },
        ],
      },
    })
    try {
      expect(t.service.summary().ideas.map((i) => i.topic)).toEqual(['winter recap'])
      expect(
        (await t.service.ideaFor('old match results', new AbortController().signal)).title,
      ).toBe('Idea for old match results')
    } finally {
      await t.cleanup()
    }
  })
  it('opening one keeps it (no model call); a known template idea is still rewritten', async () => {
    const calls: string[] = []
    const t = await setup({
      llm: fakeLlm({ calls }),
      state: { ideas: [idea('old legacy topic'), idea('old template topic', false)] },
    })
    try {
      const legacy = await t.service.ideaFor('old legacy topic', new AbortController().signal)
      expect(legacy.title).toBe('Idea for old legacy topic')
      expect(calls).toEqual([])
      await t.service.ideaFor('old template topic', new AbortController().signal)
      expect(calls.length).toBeGreaterThan(0)
    } finally {
      await t.cleanup()
    }
  })

  it('the daily run keeps them until they age out, dropping known template ideas', async () => {
    // The model writes every idea this run asks for.
    const base = fakeLlm()
    const llm: LlmPort = {
      ...base,
      complete: async (req) => {
        if (!req.prompt.includes('reel idea')) return base.complete(req)
        const json = {
          items: [
            { ...idea('any'), hooks: ['A model hook'], template: 'essentials/countdown-list' },
          ],
        }
        return { text: JSON.stringify(json), json, tokensPerSecond: 40 }
      },
    }
    const t = await setup({
      llm,
      state: { ideas: [idea('old legacy topic'), idea('old template topic', false)] },
    })
    try {
      const state = await t.service.refresh()
      const topics = state.ideas.map((i) => i.topic)
      expect(state.ideas.filter((i) => i.ai === true).length).toBeGreaterThan(0)
      expect(topics).toContain('old legacy topic')
      expect(topics).not.toContain('old template topic')
    } finally {
      await t.cleanup()
    }
  })
})

const refuse = (code: string) =>
  Object.assign(new Error(`${code}: operation not permitted, rename`), { code })

describe('state.json rename on Windows', () => {
  it('retries a briefly refused rename (EPERM / EBUSY)', async () => {
    const codes = ['EPERM', 'EBUSY']
    let n = 0
    const t = await setup({
      rename: async (from, to) => {
        n++
        const code = codes.shift()
        if (code) throw refuse(code)
        await rename(from, to)
      },
    })
    try {
      await t.service.vote('snow day', 'up')
      expect(n).toBe(3)
      expect((await t.saved()).feedback?.map((v) => v.topic)).toEqual(['snow day'])
    } finally {
      await t.cleanup()
    }
  })

  it('gives up after a few attempts, and never retries other errors', async () => {
    let n = 0
    const t = await setup({
      rename: async () => {
        n++
        throw refuse('EPERM')
      },
    })
    try {
      await expect(t.service.vote('snow day', 'up')).rejects.toThrow(/EPERM/)
      expect(n).toBeGreaterThan(1)
      expect(n).toBeLessThanOrEqual(6)
      n = 0
      const other = await setup({
        rename: async () => {
          n++
          throw refuse('ENOENT')
        },
      })
      try {
        await expect(other.service.vote('snow day', 'up')).rejects.toThrow(/ENOENT/)
        expect(n).toBe(1)
      } finally {
        await other.cleanup()
      }
    } finally {
      await t.cleanup()
    }
  })
})

describe('votes stamped in the future', () => {
  const future = new Date(NOW.getTime() + 90 * 24 * 3_600_000).toISOString()
  const ahead: TopicVote = { topic: 'snow day', vote: 'up', at: future, niches: ['food'] }

  it('clampVotes pulls future stamps back to now', () => {
    expect(clampVotes([ahead], NOW)).toEqual([{ ...ahead, at: NOW.toISOString() }])
    const past = { ...ahead, at: '2026-11-01T00:00:00.000Z' }
    expect(clampVotes([past], NOW)).toEqual([past])
  })

  it('castVote clamps the votes it keeps', () => {
    const next = castVote([ahead], { topic: 'ugly jumpers', vote: 'down', niches: [], now: NOW })
    expect(next.map((v) => [v.topic, v.at])).toEqual([
      ['snow day', NOW.toISOString()],
      ['ugly jumpers', NOW.toISOString()],
    ])
  })

  it('loading clamps them, so they decay from now', async () => {
    const t = await setup({ state: { feedback: [ahead] } })
    try {
      expect(t.service.feedback().votes).toEqual([
        { topic: 'snow day', vote: 'up', at: NOW.toISOString() },
      ])
    } finally {
      await t.cleanup()
    }
  })
})
