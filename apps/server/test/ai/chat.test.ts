/** Reel chat planning: keyword parser first, the model (grammar-constrained) for the rest. */
import { afterAll, describe, expect, it } from 'vitest'
import { CHAT_SCHEMA, planChat } from '../../src/ai/assist/chat.ts'
import { createAssistJobs } from '../../src/ai/assist/jobs.ts'
import type { LlmPort, LlmRequest } from '../../src/ai/llm/types.ts'
import { makeContext, makePaths, makeTempDir, MemoryStore } from './helpers.ts'

const fakeLlm = (answer: (req: LlmRequest) => unknown, available = true) => {
  const calls: LlmRequest[] = []
  const llm: LlmPort = {
    available: async () => available,
    complete: async (req) => {
      calls.push(req)
      return { text: '', json: answer(req), tokensPerSecond: 9 }
    },
    info: async () => ({ model: 'fake.gguf', backend: 'cpu', loaded: true }),
  }
  return { llm, calls }
}

const context = { duration: 20_000_000, clips: 5, hasCaptions: true, hasMusic: true }

describe('planChat', () => {
  it('plain requests never reach the model', async () => {
    const { llm, calls } = fakeLlm(() => ({ intents: [] }))
    const r = await planChat({ request: 'make it more cinematic', context, llm })
    expect(r).toMatchObject({
      ranker: 'keywords',
      intents: [{ kind: 'look', look: 'cinematic', amount: 1 }],
    })
    expect(calls).toHaveLength(0)
  })

  it('maps free phrasing through the model, validated', async () => {
    const { llm, calls } = fakeLlm(() => ({
      intents: [
        { intent: 'cinematic', number: 1, text: '' },
        { intent: 'music', number: 0, text: 'cinematic' },
        { intent: 'bogus', number: 0, text: '' },
      ],
    }))
    const r = await planChat({
      request: 'dale un rollo de peli',
      context: { ...context, previous: 'brighter' },
      llm,
    })
    expect(r.ranker).toBe('llm')
    expect(r.model).toBe('fake.gguf')
    expect(r.intents).toEqual([
      { kind: 'look', look: 'cinematic', amount: 1 },
      { kind: 'music', mood: 'cinematic' },
    ])
    expect(calls[0]!.schema).toBe(CHAT_SCHEMA)
    expect(calls[0]!.prompt).toContain('Previous request: brighter')
    expect(calls[0]!.prompt).toContain('5 clips')
  })

  it('one-clip asks: plain forms by keywords, free phrasing as clip intents from the model', async () => {
    const plain = fakeLlm(() => ({ intents: [] }))
    const r = await planChat({ request: 'slow mo the 2nd clip', context, llm: plain.llm })
    expect(r).toMatchObject({
      ranker: 'keywords',
      intents: [{ kind: 'clipSpeed', index: 2, factor: 0.5 }],
    })
    expect(plain.calls).toHaveLength(0)

    const { llm, calls } = fakeLlm(() => ({
      intents: [
        { intent: 'clip_speed', clip: 1, number: 0.5, text: '' },
        { intent: 'clip_mute', clip: 0, number: 0, text: '' },
      ],
    }))
    const free = await planChat({
      request: 'can you make the opening shot play in slow motion',
      context,
      llm,
    })
    expect(free.ranker).toBe('llm')
    // A clip intent without a clip position is dropped.
    expect(free.intents).toEqual([{ kind: 'clipSpeed', index: 1, factor: 0.5 }])
    expect(calls[0]!.system).toMatch(/clip_trim/)
    expect(CHAT_SCHEMA.properties.intents.items.required).toContain('clip')
  })

  it('reads relative speed answers of the model as changes of the current speed', async () => {
    const { llm, calls } = fakeLlm(() => ({
      intents: [{ intent: 'clip_slower', clip: 2, number: 0, text: '' }],
    }))
    const r = await planChat({
      request: 'the 2nd clip is still too fast, slow it down more',
      context,
      llm,
    })
    expect(r.ranker).toBe('llm')
    expect(r.intents).toEqual([{ kind: 'clipSpeed', index: 2, factor: 0.667, relative: true }])
    expect(calls[0]!.system).toMatch(/clip_faster \| clip_slower/)
  })

  it('keeps the plain asks of a ramble the model dropped; never against a negation', async () => {
    const { llm, calls } = fakeLlm(() => ({
      intents: [{ intent: 'brighter', clip: 0, number: 1, text: '' }],
    }))
    const long = await planChat({
      request:
        'ok so honestly its kinda long, cut out the pauses and the ums, oh and make it a little brighter too',
      context,
      llm,
    })
    expect(calls).toHaveLength(1)
    expect(long.ranker).toBe('llm')
    expect(long.intents.map((i) => (i.kind === 'edit' ? i.action.op : i.kind))).toEqual([
      'brightness',
      'silences',
      'fillers',
    ])
    for (const request of [
      "brighter but don't remove the pauses and the ums",
      'the pauses are fine, the ums are my style, just brighter please',
      'brighter, and cut the pauses in the 2nd clip',
    ])
      expect((await planChat({ request, context, llm })).intents).toEqual([
        { kind: 'brightness', amount: 1 },
      ])
    // Nothing from the model stays nothing. ("…but don't touch the music" no longer needs
    // the model: what to leave alone is read by the keywords, see chat-conversation.test.)
    const none = fakeLlm(() => ({ intents: [] }))
    const cannot = await planChat({
      request: 'add a cat sticker and cut the pauses, but not the ones in the intro',
      context,
      llm: none.llm,
    })
    expect(cannot.intents).toEqual([])
  })

  it('leaves a praised soundtrack alone even if the model requests a volume change', async () => {
    const { llm, calls } = fakeLlm(() => ({
      intents: [{ intent: 'music_louder', clip: 0, number: 1, text: '' }],
    }))
    const r = await planChat({ request: 'no cap the music slaps keep it', context, llm })
    expect(calls).toHaveLength(1)
    expect(r.intents).toEqual([])
    const explicit = await planChat({
      request: 'keep the song, but make the music quieter',
      context,
      llm,
    })
    expect(explicit.intents).toEqual([{ kind: 'musicVolume', amount: -1 }])
  })

  it.each([
    ['do not remove the music', 'music'],
    ['do not remove the music', 'music_remove'],
    ['no cap the music slaps keep it', 'music_from_start'],
    ['no cap the music slaps keep it', 'music_from_drop'],
    ['no cap the music slaps keep it', 'music_duck'],
    ['no cap the music slaps keep it', 'music_no_duck'],
    ['do not remove the zoom', 'remove_zoom'],
  ] as const)('keeps existing edits for %s when the model proposes %s', async (request, intent) => {
    const { llm, calls } = fakeLlm(() => ({ intents: [{ intent, clip: 0, number: 0, text: '' }] }))
    expect((await planChat({ request, context, llm })).intents).toEqual([])
    expect(calls).toHaveLength(1)
  })

  it.each([1, -1])('drops an unsolicited second pacing look with amount %s', async (amount) => {
    const { llm, calls } = fakeLlm(() => ({
      intents: [
        { intent: 'energetic', clip: 0, number: 1, text: '' },
        { intent: 'calm', clip: 0, number: amount, text: '' },
        { intent: 'shorter', clip: 0, number: 0, text: '' },
      ],
    }))
    const result = await planChat({
      request:
        "idk what's wrong with it, it just feels flat, like there's no energy and it goes on forever, can u fix it",
      context,
      llm,
    })
    expect(calls).toHaveLength(1)
    expect(result.intents).toEqual([
      { kind: 'look', look: 'energetic', amount: 1 },
      { kind: 'length', direction: 'shorter' },
    ])
  })

  it('handles an explicit Hinglish undo and protects the requested soundtrack direction', async () => {
    const { llm, calls } = fakeLlm(() => ({
      intents: [
        { intent: 'add_text', clip: 0, number: 0, text: 'Goa Trip' },
        { intent: 'music_louder', clip: 0, number: 1, text: '' },
      ],
    }))
    const undo = await planChat({ request: 'undo kar do yaar', context, llm })
    expect(undo.intents).toEqual([{ kind: 'undo' }])
    expect(calls).toHaveLength(0)
    const result = await planChat({
      request: 'title daalo "Goa Trip" aur music ka volume kam karo',
      context,
      llm,
    })
    expect(calls).toHaveLength(1)
    expect(result.intents).toEqual([
      { kind: 'addText', text: 'Goa Trip' },
      { kind: 'musicVolume', amount: -1 },
    ])
  })

  it('recognizes an explicit undo with a transposed “that” without loading the model', async () => {
    const { llm, calls } = fakeLlm(() => ({ intents: [] }))
    const result = await planChat({ request: 'undo taht', context, llm })
    expect(result.intents).toEqual([{ kind: 'undo' }])
    expect(calls).toHaveLength(0)
  })

  it('keeps a named Hinglish clip speed change scoped to that clip', async () => {
    const { llm, calls } = fakeLlm(() => ({
      intents: [{ intent: 'speed', clip: 0, number: 0.5, text: '' }],
    }))
    const result = await planChat({
      request: 'second wala clip slow mo mein karo',
      context,
      llm,
    })
    expect(calls).toHaveLength(1)
    expect(result.intents).toEqual([{ kind: 'clipSpeed', index: 2, factor: 0.5 }])
  })

  it.each(['füge Untertitel hinzu', 'coloca legendas'])(
    'supports the standalone caption command %s even without a model',
    async (request) => {
      const { llm, calls } = fakeLlm(() => ({ intents: [] }))
      const result = await planChat({ request, context, llm })
      expect(calls).toHaveLength(0)
      expect(result.intents).toEqual([{ kind: 'edit', action: { op: 'captions' } }])
    },
  )

  it.each([
    ['extend the 3rd clip by 2 seconds', 'clip_trim', 3],
    ['turn the audio down on clip 2', 'clip_mute', 2],
  ] as const)('does not replace %s with an unsupported guess', async (request, intent, clip) => {
    const { llm, calls } = fakeLlm(() => ({
      intents: [{ intent, clip, number: 2, text: '' }],
    }))
    expect((await planChat({ request, context, llm })).intents).toEqual([])
    expect(calls).toHaveLength(1)
  })

  it('retains an explicit correction when the model only returns its action', async () => {
    const { llm, calls } = fakeLlm(() => ({
      intents: [{ intent: 'clip_speed', clip: 3, number: 0.5, text: '' }],
    }))
    const result = await planChat({
      request: 'sorry i meant slow down clip 2, not clip 3',
      context,
      llm,
    })
    expect(calls).toHaveLength(1)
    expect(result.intents).toEqual([
      { kind: 'correct' },
      { kind: 'clipSpeed', index: 2, factor: 0.667, relative: true },
    ])
  })

  it('typos, shorthand and emoji are read by the keywords without the model', async () => {
    const { llm, calls } = fakeLlm(() => ({ intents: [] }))
    for (const [request, kind] of [
      ['mak it brigther pls', 'brightness'],
      ['remvoe the silnces', 'edit'],
      ['🎬🎬 more', 'look'],
    ] as const)
      expect((await planChat({ request, context, llm })).intents[0]?.kind).toBe(kind)
    expect(calls).toHaveLength(0)
  })

  it('returns nothing without a model for unknown phrasing', async () => {
    const { llm } = fakeLlm(() => ({}), false)
    expect((await planChat({ request: 'dale un rollo de peli', context, llm })).intents).toEqual([])
  })

  it('runs as the assistant job in chat mode', async () => {
    const { dir, cleanup } = makeTempDir('chat')
    afterAll(cleanup)
    const job = createAssistJobs(() => fakeLlm(() => ({}), false).llm).find(
      (j) => j.kind === 'assistant',
    )!
    const result = (await job.handler(
      makeContext(
        'assistant',
        { request: 'put the best shot first', mode: 'chat', context },
        makePaths(dir),
        new MemoryStore(),
      ),
    )) as { intents: unknown[] }
    expect(result.intents).toEqual([{ kind: 'bestFirst' }])
  })
})
