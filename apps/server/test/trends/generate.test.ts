import type { TrendSignal } from '../../src/trends/types.ts'
import { TemplatePreset } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import {
  buildCatalogue,
  refList,
  resolveRef,
  snapFont,
  uniqueId,
} from '../../src/trends/catalogue.ts'
import { extractSignals } from '../../src/trends/extract.ts'
import {
  extractJson,
  fallbackIdea,
  llmGenerate,
  reelIdeas,
  remixTemplates,
  socialTemplates,
  soundsOf,
  templateFocuses,
  resolveNewRef,
  NEW_HOOK,
  NEW_CAPTION,
} from '../../src/trends/generate.ts'
import { appleMusic } from '../../src/trends/sources/apple-music.ts'
import { deezer } from '../../src/trends/sources/deezer.ts'
import { parseRedditListing } from '../../src/trends/sources/reddit.ts'
import { bundledPacks, fakeLlm, fixture, fixtureCtx } from './helpers.ts'

const NOV = new Date('2026-11-20T12:00:00')
const setup = async () => {
  const { manifests, index } = await bundledPacks()
  const cat = buildCatalogue(manifests, index)
  const signals = extractSignals(
    [
      { source: 'reddit', items: parseRedditListing(fixture('reddit-top.json')) },
      { source: 'apple-music', items: await appleMusic.fetch(fixtureCtx()) },
      { source: 'deezer', items: await deezer.fetch(fixtureCtx()) },
    ],
    NOV,
  )
  return { manifests, index, cat, signals }
}

describe('catalogue', () => {
  it('uses essentials + the newest monthly pack', async () => {
    const { cat } = await setup()
    expect(cat.packs.map((p) => p.id)).toEqual(['essentials', 'trending-2026-11'])
    expect(cat.animations.in).toContain('trending-2026-11/punch-in')
    expect(cat.animations.out).toContain('essentials/fade-out')
    expect(cat.fonts.get('Montserrat')?.length).toBeGreaterThan(2)
  })

  it('offers the current looks and none of the retired ones', async () => {
    const { cat } = await setup()
    expect(cat.filters).toContain('essentials/true-tone')
    expect(cat.textPresets).toContain('essentials/title-editorial')
    const retired = cat.packs.flatMap((m) =>
      [...m.filters, ...m.effects, ...m.textPresets, ...m.captionStyles]
        .filter((i) => i.retired)
        .map((i) => `${m.id}/${i.id}`),
    )
    expect(retired.length).toBeGreaterThan(10)
    const offered = [...cat.filters, ...cat.effects, ...cat.textPresets, ...cat.captionStyles]
    expect(offered.filter((r) => retired.includes(r))).toEqual([])
  })

  it('snaps fonts to shipped families and weights', async () => {
    const { cat } = await setup()
    expect(snapFont(cat, 'poppins', 850)).toEqual({ fontFamily: 'Poppins', fontWeight: 800 })
    expect(snapFont(cat, 'Comic Sans MS', 700).fontFamily).toBe('Montserrat')
    expect(snapFont(cat, 'Anton', 900)).toEqual({ fontFamily: 'Anton', fontWeight: 400 })
  })

  it('unique slug ids', () => {
    const taken = new Set(['a-b'])
    expect(uniqueId('A b!', taken)).toBe('a-b-2')
    expect(uniqueId('Ünïcode Name', taken)).toBe('unicode-name')
  })
})

describe('remix (no LLM)', () => {
  it('re-cuts the best matching templates on the beat of the top sounds', async () => {
    const { cat, signals } = await setup()
    const sounds = soundsOf(signals, 3)
    const out = remixTemplates(cat, signals, new Set())
    expect(out).toHaveLength(3)
    for (const [i, { item, origin }] of out.entries()) {
      const bpm = sounds[i]!.bpm
      expect(item.musicHint?.bpm).toBe(bpm)
      expect(item.musicHint?.title).toContain(sounds[i]!.title)
      expect(origin).toEqual({ trend: sounds[i]!.title, kind: 'sound' })
      const beat = 60_000_000 / bpm
      for (const s of item.slots) {
        const beats = s.duration / beat
        expect(Math.abs(beats - Math.round(beats))).toBeLessThan(0.01)
      }
    }
    // Photo dump is the hottest format in the reddit fixture.
    expect(out[0]!.item.tags).toContain('photo-dump')
  })
})

describe('weekly social formats', () => {
  it('keeps named Instagram formats and uses the source description to match a before/after edit', async () => {
    const { manifests } = await setup()
    const signals = extractSignals(
      [
        {
          source: 'instagram-roundup',
          items: [
            {
              kind: 'video',
              title: 'Year wrapped',
              text: 'A recap from the camera roll',
              weight: 1,
            },
            { kind: 'video', title: 'Breaking news election results', weight: 1 },
          ],
        },
        {
          source: 'tiktok-roundup',
          items: [
            {
              kind: 'topic',
              title: 'Growing up together',
              text: 'Fade from an old photo of two friends to a new one',
              weight: 1,
            },
            {
              kind: 'topic',
              title: 'Credit for my holiday finds',
              text: '#holidayhaul',
              weight: 0.7,
            },
          ],
        },
      ],
      NOV,
    )
    expect(signals.find((s) => s.kind === 'topic' && s.text === 'year wrapped')).toMatchObject({
      platforms: ['instagram'],
      context: 'A recap from the camera roll',
    })
    expect(signals.find((s) => s.text === 'breaking news election results')).toBeUndefined()
    const formats = signals.filter((s) => s.kind === 'format').map((s) => s.text)
    expect(formats).toEqual(
      expect.arrayContaining(['before and after', 'photo dump', 'recap', 'unboxing']),
    )
    expect(formats).not.toContain('beat sync')
    const pool = manifests.flatMap((m) =>
      m.templates.map((item) => ({ item, ref: m.id + '/' + item.id })),
    )
    expect(fallbackIdea('growing up together', pool, signals).template).toMatch(/then-and-now/)
  })
  it('keeps social formats ahead of seasonal colours when remixing songs', async () => {
    const { cat } = await setup()
    const result = remixTemplates(
      cat,
      [
        { kind: 'aesthetic', text: 'holiday', sources: ['calendar'], weight: 1 },
        { kind: 'format', text: 'skit', weight: 0.1, sources: ['tiktok-roundup'] },
        { kind: 'sound', text: 'test beat', weight: 1, sources: ['instagram-roundup'] },
      ],
      new Set(),
    )
    expect(result[0]?.item.tags).toEqual(expect.arrayContaining(['skit', 'comedy']))
  })
  it('repairs placeholder names, missing tags and beat numbers returned as shot lengths', async () => {
    const { cat, signals } = await setup()
    const llm = fakeLlm()
    const fallback = llm.complete.bind(llm)
    llm.complete = async (req) =>
      req.prompt.includes('reel template')
        ? {
            text: '',
            tokensPerSecond: 32,
            json: {
              items: [
                {
                  name: 'trend',
                  description: 'unboxing',
                  trend: 'trend',
                  bpm: 120,
                  hookText: '',
                  hookPreset: '',
                  slots: Array.from({ length: 12 }, (_, i) => ({ beats: i + 1 })),
                },
              ],
            },
          }
        : fallback(req)
    const result = await llmGenerate({
      llm,
      cat,
      signals,
      taken: new Set(),
      signal: new AbortController().signal,
      counts: { templates: 1 },
    })
    const t = result.templates[0]!.item
    expect(t.name).toMatch(/unboxing/i)
    expect(t.tags).toEqual(expect.arrayContaining(['unboxing', 'haul', 'product']))
    expect(t.description).toContain('12 shots')
    expect(t.slots.reduce((sum, s) => s.duration + sum, 0)).toBeLessThanOrEqual(30_000_000)
    expect(t.slots.at(-1)!.duration).toBeGreaterThan(t.slots[2]!.duration)
  })
})

describe('LLM generation (fake port)', () => {
  it('compiles specs into valid items and keeps only valid ones', async () => {
    const { cat, signals } = await setup()
    const calls: string[] = []
    const gen = await llmGenerate({
      llm: fakeLlm({ bad: true, calls }),
      cat,
      signals,
      taken: new Set(),
      signal: new AbortController().signal,
    })
    // One call per template (3, each for a different trend, asked first), hooks, captions, hashtags.
    expect(calls).toHaveLength(6)
    expect(calls.slice(0, 3).every((c) => c.includes('reel template'))).toBe(true)
    const focus = calls.slice(0, 3).map((c) => /built for "([^"]+)"/.exec(c)?.[1])
    expect(new Set(focus).size).toBe(3)
    expect(focus).toEqual(templateFocuses(signals, 3))
    expect(gen.captionStyles.map((c) => c.item.id)).toEqual(['frosted-karaoke'])
    expect(gen.captionStyles[0]!.item.style.base.fontFamily).toBe('Poppins')
    const [cozy, unknown] = gen.textPresets.map((t) => t.item)
    expect(cozy!.animationIn).toBe('trending-2026-11/punch-in')
    expect(unknown!.style.fontFamily).toBe('Montserrat')
    expect(unknown!.animationIn).toBe(cat.animations.in[0]) // unknown ref → safe default
    const t = gen.templates[0]!.item
    const beat = 60_000_000 / 118
    // 118: the tempo of its genre, which another chart in the fixtures publishes.
    expect(t.musicHint).toEqual({ title: 'Dracula — Tame Impala', bpm: 118 })
    expect(t.slots[0]!.text).toEqual({
      text: 'snow day photo dump',
      preset: 'trending-live/cozy-pov-hook',
    })
    expect(t.slots[0]!.transitionIn).toBeUndefined()
    expect(t.slots[1]!.transitionIn).toEqual({ type: 'whip', duration: Math.round(beat / 4) }) // ¼ beat
    expect(t.slots[1]!.effects).toEqual(['trending-2026-11/beat-punch'])
    expect(t.slots[4]!.transitionIn?.duration).toBe(Math.round(Math.round(beat) / 2)) // half the slot
    expect(t.captionStyle).toBe('trending-live/frosted-karaoke')
    expect(gen.templates[0]!.origin.trend).toBe('photo dump')
    expect(gen.hashtags).toEqual(['winterphotodump', 'cozyseason', 'snowday'])
    expect(gen.tokensPerSecond).toBe(42)
  })

  it('a failing step is recorded, not fatal', async () => {
    const { cat, signals } = await setup()
    const llm = {
      available: async () => true,
      complete: async () => ({ text: 'sorry, I cannot', tokensPerSecond: 1 }),
    }
    const gen = await llmGenerate({
      llm,
      cat,
      signals,
      taken: new Set(),
      signal: new AbortController().signal,
    })
    expect(gen.templates).toEqual([])
    // captions, hooks, hashtags and each of the 3 template calls
    expect(gen.errors.length).toBe(6)
    expect(gen.errors.filter((e) => e.startsWith('template '))).toHaveLength(3)
  })

  it('asks independent calls together so parallel slots decode them at once', async () => {
    const { cat, signals } = await setup()
    const base = fakeLlm()
    let inFlight = 0
    const peak: Record<string, number> = {}
    const kind = (p: string): string =>
      p.includes('reel template') ? 'templates' : p.includes('reel idea') ? 'ideas' : 'stage 1'
    const llm = {
      available: () => base.available(),
      complete: async (req: Parameters<typeof base.complete>[0]) => {
        inFlight++
        const k = kind(req.prompt)
        peak[k] = Math.max(peak[k] ?? 0, inFlight)
        await new Promise((r) => setTimeout(r, 20))
        inFlight--
        return base.complete(req)
      },
    }
    const signal = new AbortController().signal
    const gen = await llmGenerate({ llm, cat, signals, taken: new Set(), signal })
    // Everything at once: the templates pick the new presets by placeholder, so they do not wait.
    expect(Math.max(peak['stage 1'] ?? 0, peak.templates ?? 0)).toBe(6)
    expect(gen.templates.length).toBeGreaterThan(0)
    inFlight = 0
    const { ideas } = await reelIdeas({
      llm,
      topics: ['oklahoma state basketball', 'thanksgiving', 'snow day'],
      templates: cat.packs.flatMap((m) =>
        m.templates.map((item) => ({ ref: `${m.id}/${item.id}`, item })),
      ),
      signals,
      signal,
    })
    expect(peak.ideas).toBe(3)
    expect(ideas.map((i) => i.topic)).toEqual([
      'oklahoma state basketball',
      'thanksgiving',
      'snow day',
    ])
  })

  it('maps new-preset placeholders to the live refs written in the same run', () => {
    const live = ['trending-live/a', 'trending-live/b']
    expect(resolveNewRef('new/hook-2', NEW_HOOK, live)).toBe('trending-live/b')
    expect(resolveNewRef('new/hook-3', NEW_HOOK, live)).toBe('') // not written: default
    expect(resolveNewRef('new/hook-x', NEW_HOOK, live)).toBe('')
    expect(resolveNewRef('essentials/title-bold', NEW_HOOK, live)).toBe('essentials/title-bold')
    expect(resolveNewRef('new/caption-1', NEW_CAPTION, live)).toBe('trending-live/a')
  })

  it('template focuses: distinct trends, formats first', async () => {
    const { signals } = await setup()
    const f = templateFocuses(signals, 3)
    expect(f).toHaveLength(3)
    expect(new Set(f).size).toBe(3)
    expect(f[0]).toBe(signals.filter((s) => s.kind === 'format')[0]?.text)
    expect(templateFocuses([], 3)).toEqual([])
  })

  it('extracts JSON from chatty replies', () => {
    expect(extractJson('Sure! {"items":[1]} hope that helps')).toEqual({ items: [1] })
    expect(extractJson('nope')).toBeUndefined()
  })
})

describe('reel ideas', () => {
  it('LLM ideas for matched topics, template fallback for the rest', async () => {
    const { manifests, signals } = await setup()
    const templates = manifests.flatMap((m) =>
      m.templates.map((item) => ({ ref: `${m.id}/${item.id}`, item })),
    )
    const { ideas, usedLlm } = await reelIdeas({
      llm: fakeLlm(),
      topics: ['oklahoma state basketball', 'thanksgiving'],
      templates,
      signals,
      signal: new AbortController().signal,
    })
    expect(usedLlm).toBe(true)
    expect(ideas[0]).toMatchObject({
      title: 'Game night recap',
      template: 'essentials/countdown-list',
    })
    expect(ideas[0]!.hashtags).toEqual(['gameday', 'hoops'])
    expect(ideas[1]!.topic).toBe('thanksgiving')
    expect(ideas[1]!.hooks).toHaveLength(3)
    expect(templates.map((t) => t.ref)).toContain(ideas[1]!.template)
  })

  it('gives the model each topic’s context; drops blank hooks; marks model ideas', async () => {
    const { manifests, signals } = await setup()
    const templates = manifests.flatMap((m) =>
      m.templates.map((item) => ({ ref: `${m.id}/${item.id}`, item })),
    )
    const prompts: string[] = []
    const idea = (hooks: string[]) => ({
      items: [
        {
          topic: 'x',
          title: 'Wexford weekend',
          hooks,
          shots: ['one', 'two'],
          caption: 'c',
          hashtags: ['#wexford'],
          template: '',
        },
      ],
    })
    const llm = {
      ...fakeLlm(),
      complete: async (req: { prompt: string }) => {
        prompts.push(req.prompt)
        const blank = req.prompt.includes('- blankhooks')
        const json = blank ? idea(['', ' ']) : idea(['A weekend in Wexford', ''])
        return { text: JSON.stringify(json), json, tokensPerSecond: 50 }
      },
    } as unknown as Parameters<typeof reelIdeas>[0]['llm']
    const { ideas } = await reelIdeas({
      llm,
      topics: ['wexford', 'blankhooks'],
      templates,
      signals: [
        ...signals,
        {
          kind: 'topic',
          text: 'wexford',
          weight: 1,
          sources: ['wikipedia'],
          context: 'County in Ireland',
        },
      ],
      signal: new AbortController().signal,
    })
    expect(prompts.find((p) => p.includes('- wexford'))).toContain('context: County in Ireland')
    expect(prompts[0]).toContain('Never invent facts')
    expect(ideas[0]).toMatchObject({ ai: true, hooks: ['A weekend in Wexford'] })
    expect(ideas[0]!.hashtags).toEqual(['wexford'])
    // Nothing but blank hooks: the template-based idea instead.
    expect(ideas[1]!.ai).toBe(false)
    expect(ideas[1]!.hooks).toHaveLength(3)
  })

  it('template-based ideas use the template rhythm, never its sample text', async () => {
    const { manifests, signals } = await setup()
    const templates = manifests.flatMap((m) =>
      m.templates.map((item) => ({ ref: `${m.id}/${item.id}`, item })),
    )
    const idea = fallbackIdea('samantha morton', templates, signals)
    for (const shot of idea.shots) expect(shot).toMatch(/samantha morton|Payoff/)
    expect(idea.shots.join(' ')).not.toMatch(/“/)
  })

  it('fallback idea is deterministic', async () => {
    const { manifests, signals } = await setup()
    const templates = manifests.flatMap((m) =>
      m.templates.map((item) => ({ ref: `${m.id}/${item.id}`, item })),
    )
    expect(fallbackIdea('snow day', templates, signals)).toEqual(
      fallbackIdea('snow day', templates, signals),
    )
  })
})

describe('compact ref lists', () => {
  it('groups refs by pack and resolves refs written without their pack', () => {
    const refs = ['essentials/a', 'essentials/b', 'trending-2026-11/c']
    expect(refList(refs)).toBe('essentials/{a, b}; trending-2026-11/{c}')
    expect(refList(refs, (r) => r.toUpperCase())).toBe(
      'essentials/{ESSENTIALS/A, ESSENTIALS/B}; trending-2026-11/{TRENDING-2026-11/C}',
    )
    expect(resolveRef('essentials/b', refs)).toBe('essentials/b')
    expect(resolveRef('c', refs)).toBe('trending-2026-11/c')
    expect(resolveRef('trending-2026-11/{c}', refs)).toBe('trending-2026-11/c')
    expect(resolveRef('  clips  ', ['essentials/clips'])).toBe('essentials/clips')
    expect(resolveRef('other/c', refs)).toBeUndefined()
    expect(resolveRef('essentials/{a}', [...refs, 'other/a'])).toBe('essentials/a')
    expect(resolveRef('nope', refs)).toBeUndefined()
    expect(resolveRef('', refs)).toBeUndefined()
    // Ambiguous bare names are not guessed.
    expect(resolveRef('a', [...refs, 'other/a'])).toBeUndefined()
  })
})

describe('social cut patterns', () => {
  const signals = extractSignals(
    [
      {
        source: 'instagram-roundup',
        items: [
          {
            kind: 'video',
            title: 'ChatGPT Wrapped',
            text: 'A Wrapped-style recap of their year.',
            weight: 1,
          },
          {
            kind: 'video',
            title: 'December really said',
            text: 'The busiest-month-of-the-year format. Show the chaos.',
            weight: 0.7,
          },
        ],
      },
      {
        source: 'tiktok-roundup',
        items: [
          {
            kind: 'topic',
            title: 'Losing our baby faces together',
            text: 'A template that fades from an old photo of two people to a new one.',
            category: 'creator-trend',
            weight: 0.8,
          },
          {
            kind: 'topic',
            title: 'TikTok GO Holiday Getaways',
            text: 'Travel deals for the holiday season.',
            category: 'creator-trend',
            weight: 0.4,
          },
        ],
      },
    ],
    NOV,
  )
  it('maps named formats to edit rhythms even without a matching installed pattern', () => {
    const templates = socialTemplates([], signals, new Set())
    expect(templates).toHaveLength(4)
    for (const t of templates) {
      expect(TemplatePreset.parse(t)).toEqual(t)
      expect(t.tags.filter((tag) => tag.startsWith('cut-'))).toHaveLength(1)
    }
    const find = (tag: string) => templates.find((t) => t.tags.includes(tag))!
    expect(find('cut-then-now').slots).toMatchObject([
      { kind: 'image' },
      { kind: 'image', transitionIn: { type: 'fade', duration: 750000 } },
    ])
    expect(find('cut-travel').slots.at(-1)?.transitionIn?.type).toBe('dissolve')
    expect(find('cut-travel').tags).toContain('tiktok')
    expect(find('cut-recap').tags).toContain('instagram')
    expect(find('cut-recap').slots).toHaveLength(12)
    const chaos = find('cut-chaos')
    expect(chaos.slots.map((s) => s.duration)).toEqual(
      [6, 3, 2, 1, 1, 3, 2, 1, 1, 4].map((n) => n * 468750),
    )
    const pool = templates.map((item) => ({ item, ref: 'trending-live/' + item.id }))
    expect(fallbackIdea('december really said', pool, signals).template).toBe(
      'trending-live/' + chaos.id,
    )
    expect(
      socialTemplates(
        [],
        signals.map((s) => ({ ...s, sources: ['calendar'] })),
        new Set(),
      ),
    ).toEqual([])
    expect(
      socialTemplates([], [...signals, ...signals], new Set(templates.map((t) => t.id))),
    ).toEqual([])
  })
})

describe('formats change the edit, not only its label', () => {
  const NEW = [
    'clap-cuts',
    'midnight-countdown',
    'every-season',
    'one-word-a-shot',
    'when-i-leave',
    'two-characters',
    'fresh-start',
    'slow-to-fast',
  ]
  /** Share of the reel at which each cut falls. */
  const cuts = (t: { slots: ReadonlyArray<{ duration: number }> }): string => {
    const total = t.slots.reduce((a, s) => a + s.duration, 0)
    let at = 0
    return t.slots.map((s) => ((at += s.duration) / total).toFixed(2)).join(' ')
  }

  it('gives every new pack format its own timing, on whole beats', async () => {
    const { manifests } = await setup()
    const all = manifests.flatMap((m) => m.templates)
    const fresh = NEW.map((id) => all.find((t) => t.id === id)!)
    expect(new Set(fresh.map(cuts)).size).toBe(NEW.length)
    for (const t of fresh) {
      expect(new Set(t.slots.map((s) => s.duration)).size).toBeGreaterThan(2)
      for (const s of t.slots) {
        const beats = (s.duration * t.musicHint!.bpm!) / 60_000_000
        expect(Math.abs(beats - Math.round(beats))).toBeLessThan(0.001)
      }
    }
  })

  const topic = (text: string, context: string): TrendSignal => ({
    kind: 'topic',
    text,
    context,
    weight: 1,
    sources: ['tiktok-roundup'],
  })

  it('cuts a punchline, a two-sided skit and a daily vlog each in their own way', () => {
    const out = socialTemplates(
      [],
      [
        topic('in my hood', 'Everybody ___, except me, and then the punchline plays out.'),
        topic('boss vs. new guy skit', 'Short workplace skits with a nervous new hire.'),
        topic('vlogmas', 'A daily December vlog, numbered day 1, day 2.'),
      ],
      new Set(),
    )
    expect(out.map((t) => t.tags.find((x) => x.startsWith('cut-')))).toEqual([
      'cut-punchline',
      'cut-two-sides',
      'cut-diary',
    ])
    expect(new Set(out.map(cuts)).size).toBe(3)
  })

  it('stops offering formats that are past their date', async () => {
    const { cat, manifests, signals } = await setup()
    const later = new Date('2027-06-01')
    const expired = new Set(
      manifests.flatMap((m) => m.templates.filter((t) => t.expiresAt).map((t) => t.name)),
    )
    expect(expired.size).toBeGreaterThan(10)
    const names = remixTemplates(cat, signals, new Set(), 3, later).map(
      (r) => r.item.name.split(' · ')[0]!,
    )
    expect(names).toHaveLength(3)
    for (const n of names) expect(expired.has(n)).toBe(false)
  })

  it('names a remix in whole words and leaves Christmas songs for last', async () => {
    const { cat } = await setup()
    const sound = (text: string, weight: number): TrendSignal => ({
      kind: 'sound',
      text,
      weight,
      sources: ['kworb'],
    })
    const [first] = remixTemplates(
      cat,
      [sound('driving home for christmas', 1), sound('a very long song title about summer', 0.4)],
      new Set(),
      1,
    )
    expect(first!.origin.trend).toMatch(/summer/i)
    expect(first!.item.name.length).toBeLessThanOrEqual(40)
    const last = first!.item.name.split(' ').at(-1)!.toLowerCase()
    expect('a very long song title about summer'.split(' ')).toContain(last)
  })
})
