import { describe, expect, it } from 'vitest'
import { aiJobs } from '../../src/ai/index.ts'
import { musicJobs } from '../../src/music/index.ts'
import { allJobDefinitions } from '../../src/jobs/registry.ts'
import { platformJobs } from '../../src/media/jobs.ts'
import { renderJobs } from '../../src/render/index.ts'

describe('job registry', () => {
  it('registers every platform, render, AI and music job kind exactly once', () => {
    const kinds = allJobDefinitions().map((d) => d.kind)
    expect(kinds.toSorted()).toEqual(
      [
        'probe',
        'proxy',
        'thumbnails',
        'waveform',
        'export',
        'preview',
        'transcribe',
        'silence',
        'beats',
        'scenes',
        'film',
        'head',
        'denoise',
        'reframe',
        'matte',
        'music.suggest',
        'highlights',
        'copywriter',
        'emphasis',
        'cover',
        'assistant',
        'translate',
        'shorts',
      ].toSorted(),
    )
    expect(new Set(kinds).size).toBe(kinds.length)
  })

  it('includes the render and AI definition objects themselves', () => {
    const defs = allJobDefinitions()
    for (const d of [...platformJobs, ...renderJobs, ...aiJobs, ...musicJobs])
      expect(defs).toContain(d)
  })

  it('lets the short jobs an edit waits for go before the thumbnails of an import', () => {
    const of = (kind: string) => allJobDefinitions().find((d) => d.kind === kind)!
    const thumbnails = of('thumbnails')
    for (const kind of ['beats', 'scenes']) {
      expect(of(kind).resource).toBe(thumbnails.resource)
      expect(of(kind).defaultPriority).toBeLessThan(thumbnails.defaultPriority)
    }
    // Looking for a song mostly waits for the web: photos being read never hold it up.
    expect(of('music.suggest').resource).toBe('io')
    // Not needed to begin an edit: after every photo has been read.
    expect(of('head').defaultPriority).toBeGreaterThan(thumbnails.defaultPriority)
  })

  it('assigns every job a resource class and a numeric default priority', () => {
    for (const d of allJobDefinitions()) {
      expect(['io', 'cpu', 'gpu-encode', 'gpu-proxy', 'ai']).toContain(d.resource)
      expect(typeof d.defaultPriority).toBe('number')
    }
  })
})
