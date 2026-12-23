/** Editing-assistant jobs: chat plans, caption translation, shorts from a long video. */
import { captionPhrases, translatedWords, Word, type Us } from '@reelforge/core'
import { afterAll, describe, expect, it } from 'vitest'
import { createAssistJobs } from '../../src/ai/assist/jobs.ts'
import {
  direct,
  DIRECTOR_SCHEMA,
  warmDirector,
  type DirectorPlan,
} from '../../src/ai/assist/director.ts'
import { systemPrompt } from '../../src/ai/llm/port.ts'
import { candidateWindows, computeShorts, pickShorts } from '../../src/ai/assist/shorts.ts'
import {
  parseLines,
  TRANSLATE_CHUNK,
  translatePhrases,
  translateSchema,
} from '../../src/ai/assist/translate.ts'
import { buildSegments, type SourceInput } from '../../src/ai/llm/segments.ts'
import type { LlmPort, LlmRequest } from '../../src/ai/llm/types.ts'
import { makeAsset, makeContext, makePaths, makeTempDir, MemoryStore } from './helpers.ts'

const S = 1_000_000

/** A fake model that answers per schema and records every request. */
const fakeLlm = (answer: (req: LlmRequest) => unknown, available = true) => {
  const calls: LlmRequest[] = []
  const llm: LlmPort = {
    available: async () => available,
    complete: async (req) => {
      calls.push(req)
      return { text: '', json: answer(req), tokensPerSecond: 12 }
    },
    info: async () => ({ model: 'fake.gguf', backend: 'cpu', loaded: true }),
  }
  return { llm, calls }
}

/** Sentences of `n` words spaced over the timeline (one per 4 s by default). */
const talk = (sentences: string[], every: Us = 4 * S): Word[] => {
  const out: Word[] = []
  sentences.forEach((s, k) => {
    const ws = s.split(' ')
    ws.forEach((text, i) => {
      const start = k * every + i * 300_000
      out.push(Word.parse({ text, start, end: start + 250_000 }))
    })
  })
  return out
}

describe('the director (chat plans)', () => {
  const payload = {
    mode: 'direct',
    request: 'warmer and 8 seconds',
    reel: 'Length 12 s, 6 clips',
    history: [{ you: 'brighter', did: 'Brighter (every clip)' }],
    filters: ['Golden'],
  }

  it('gives the model the reel, the history and the pack names, and returns its steps', async () => {
    const { llm, calls } = fakeLlm(() => ({
      think: ' 8 s, warmer ',
      steps: [
        { do: 'adjust', text: 'warmth', value: 25 },
        { do: 'length', value: 8, text: 'exact' },
        { do: 'translate', text: 'klingon' },
        { do: 'make_coffee' },
      ],
      reply: '',
      cannot: '',
    }))
    const job = createAssistJobs(() => llm).find((j) => j.kind === 'assistant')!
    const { dir, cleanup } = makeTempDir('direct')
    afterAll(cleanup)
    const r = (await job.handler(
      makeContext('assistant', payload, makePaths(dir), new MemoryStore()),
    )) as DirectorPlan
    expect(r.steps).toEqual([
      { do: 'adjust', text: 'warmth', value: 25 },
      { do: 'length', value: 8, text: 'exact' },
    ])
    expect(r).toMatchObject({ think: '8 s, warmer', ranker: 'llm', model: 'fake.gguf' })
    expect(calls[0]!.schema).toBe(DIRECTOR_SCHEMA)
    for (const part of ['Length 12 s, 6 clips', 'Creator: brighter', 'Golden', payload.request])
      expect(calls[0]!.prompt).toContain(part)
  })

  it('needs the model and a reel', async () => {
    const { dir, cleanup } = makeTempDir('direct')
    afterAll(cleanup)
    const run = (llm: LlmPort, p: unknown) =>
      createAssistJobs(() => llm)
        .find((j) => j.kind === 'assistant')!
        .handler(makeContext('assistant', p, makePaths(dir), new MemoryStore()))
    await expect(run(fakeLlm(() => ({}), false).llm, payload)).rejects.toThrow(
      /not installed|model/i,
    )
    await expect(run(fakeLlm(() => ({})).llm, { request: 'hi' })).rejects.toThrow(/reel/i)
  })
})

describe('reading the instructions ahead', () => {
  it('sends exactly the system text of a real request, so the model has it already', async () => {
    const { llm, calls } = fakeLlm(() => ({}))
    await warmDirector(llm)
    await direct(llm, { request: 'faster', reel: 'Length 5 s, 2 clips.' })
    expect(calls[0]).toMatchObject({ maxTokens: 1 })
    expect(systemPrompt(calls[0]!)).toBe(systemPrompt(calls[1]!))
  })
})

describe('caption translation', () => {
  it('fixes the number of lines in the schema and keeps one line per phrase', () => {
    const schema = translateSchema(3) as { properties: { lines: { required: string[] } } }
    expect(schema.properties.lines.required).toEqual(['line1', 'line2', 'line3'])
    // A skipped line stays empty: the lines after it keep their own place.
    expect(parseLines({ lines: { line1: '1. Hola', line3: 'Adiós' } }, 3)).toEqual([
      'Hola',
      '',
      'Adiós',
    ])
    expect(parseLines({ lines: { line1: '3.5 millones' } }, 1)).toEqual(['3.5 millones'])
  })

  it('translates in chunks and the words land on the original timing', async () => {
    const words = talk(Array.from({ length: 30 }, (_, i) => `Line number ${i} here.`))
    const phrases = captionPhrases(words)
    expect(phrases).toHaveLength(30)
    const { llm, calls } = fakeLlm((req) => {
      const n = req.prompt.split('\n').length - 1
      return {
        lines: Object.fromEntries(
          Array.from({ length: n }, (_, i) => [`line${i + 1}`, `Línea ${i}`]),
        ),
      }
    })
    const progress: number[] = []
    const r = await translatePhrases({
      llm,
      phrases: phrases.map((p) => p.text),
      to: 'es',
      from: 'en',
      onProgress: (p) => progress.push(p),
    })
    expect(calls).toHaveLength(Math.ceil(30 / TRANSLATE_CHUNK))
    expect(calls[0]!.prompt.split('\n')[0]).toBe('Translate from English into Spanish.')
    expect(r.lines).toHaveLength(30)
    expect(progress.at(-1)).toBe(1)
    const out = translatedWords(words, phrases, r.lines)
    expect(out[0]).toMatchObject({ text: 'Línea', start: 0 })
    expect(out.at(-1)!.end).toBe(words.at(-1)!.end)
  })

  it('the job needs the model and validates the language', async () => {
    const { dir, cleanup } = makeTempDir('assist')
    afterAll(cleanup)
    const paths = makePaths(dir)
    const store = new MemoryStore()
    const off = createAssistJobs(() => fakeLlm(() => ({}), false).llm).find(
      (j) => j.kind === 'translate',
    )!
    await expect(
      off.handler(makeContext('translate', { phrases: ['hi'], language: 'es' }, paths, store)),
    ).rejects.toThrow(/not installed/)
    await expect(
      off.handler(makeContext('translate', { phrases: ['hi'], language: 'xx' }, paths, store)),
    ).rejects.toThrow(/unsupported language/)
  })
})

describe('shorts from a long video', () => {
  const sentences = [
    'Hi everyone welcome back to the channel.',
    'Why do most people fail at saving money?',
    'It is because they never track a single expense.',
    'I tracked every coffee for 30 days and saved 400 dollars.',
    'Here is the simple system I used every day.',
    'First write down every purchase the moment you make it.',
    'Second review the list every Sunday night with a coffee.',
    'Third cut the three biggest leaks you find on that list.',
    'The best part is it takes five minutes a day.',
    'Follow for part two where I show my spreadsheet.',
    'Now let me tell you about my trip to Lisbon.',
    'The food was incredible and very cheap there.',
    'We walked for twelve hours every single day.',
    'How did we not get tired? Comfortable shoes.',
    'Subscribe if you want the full travel guide.',
  ]
  const source: SourceInput = {
    assetId: 'long',
    kind: 'video',
    start: 0,
    end: sentences.length * 4 * S,
    words: talk(sentences),
  }

  it('candidates fit the target and the picks never overlap', () => {
    const segs = buildSegments([source])
    const cands = candidateWindows(segs, 15 * S)
    expect(cands.length).toBeGreaterThan(5)
    for (const c of cands) {
      expect(c.end - c.start).toBeGreaterThanOrEqual(0.6 * 15 * S)
      expect(c.end - c.start).toBeLessThanOrEqual(1.35 * 15 * S)
    }
    const picks = pickShorts(cands, 3)
    expect(picks).toHaveLength(3)
    const overlaps = picks.flatMap((a) =>
      picks.filter((b) => a !== b && a.start < b.end && b.start < a.end),
    )
    expect(overlaps).toEqual([])
  })

  it('heuristic: scored, titled, never starts on the greeting', async () => {
    const r = await computeShorts({ source, target: 15 * S, count: 3 })
    expect(r.ranker).toBe('heuristic')
    expect(r.shorts).toHaveLength(3)
    expect(r.shorts.every((s) => s.score > 0 && s.score <= 100 && s.title.length > 0)).toBe(true)
    expect(r.shorts.some((s) => s.hook.startsWith('Hi everyone'))).toBe(false)
  })

  it('with the model: its titles and ratings, topped up to the count', async () => {
    const { llm, calls } = fakeLlm(() => ({
      picks: [{ id: 0, rating: 9, title: 'Why saving fails', reason: 'Question hook' }],
    }))
    const r = await computeShorts({ source, target: 15 * S, count: 3, llm })
    expect(calls).toHaveLength(1)
    expect(r.ranker).toBe('llm')
    expect(r.shorts).toHaveLength(3)
    expect(r.shorts[0]).toMatchObject({ title: 'Why saving fails', reason: 'Question hook' })
  })

  it('the job reads the cached transcript of the asset', async () => {
    const { dir, cleanup } = makeTempDir('shorts')
    afterAll(cleanup)
    const store = new MemoryStore()
    store.putAsset(
      makeAsset('long', 'long.mp4', {
        duration: source.end,
        transcript: source.words as Word[],
        scenes: [],
      }),
    )
    const job = createAssistJobs(() => fakeLlm(() => ({}), false).llm).find(
      (j) => j.kind === 'shorts',
    )!
    const result = (await job.handler(
      makeContext('shorts', { assetId: 'long', target: 15 * S, count: 4 }, makePaths(dir), store),
    )) as { shorts: unknown[]; ranker: string }
    expect(result.ranker).toBe('heuristic')
    expect(result.shorts.length).toBeGreaterThanOrEqual(3)
  })
})
