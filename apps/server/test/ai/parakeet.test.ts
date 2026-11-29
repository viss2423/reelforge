import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  chunkBounds,
  findParakeet,
  FRAME_US,
  PARAKEET_DIR,
  PARAKEET_LANGUAGES,
  parseVocab,
  tdtGreedy,
  tokensToWords,
  type JointStep,
} from '../../src/ai/transcribe/parakeet.ts'
import { wantsParakeet } from '../../src/ai/transcribe/index.ts'
import { guessLanguage, judgeParakeet } from '../../src/ai/transcribe/lang.ts'
import { makeTempDir } from './helpers.ts'

const tmp = makeTempDir('parakeet')
afterAll(() => tmp.cleanup())

describe('parakeet helpers', () => {
  it('parses vocab.txt with the blank last', () => {
    const v = parseVocab('<unk> 0\n▁hello 1\n▁world 2\n, 3\n<blk> 4\n')
    expect(v.pieces).toEqual(['<unk>', '▁hello', '▁world', ',', '<blk>'])
    expect(v.blank).toBe(4)
  })

  it('finds the model only when every file is installed', () => {
    const models = path.join(tmp.dir, 'models')
    expect(findParakeet(models)).toBeUndefined()
    const dir = path.join(models, 'asr', PARAKEET_DIR)
    mkdirSync(dir, { recursive: true })
    for (const f of ['nemo128.onnx', 'encoder-model.int8.onnx', 'decoder_joint-model.int8.onnx'])
      writeFileSync(path.join(dir, f), '')
    expect(findParakeet(models)).toBeUndefined()
    writeFileSync(path.join(dir, 'vocab.txt'), '<blk> 0\n')
    expect(findParakeet(models)?.dir).toBe(dir)
  })

  it('covers the 25 European languages and not e.g. Japanese', () => {
    expect(PARAKEET_LANGUAGES.size).toBe(25)
    for (const l of ['en', 'de', 'es', 'fr', 'it', 'pt', 'uk'])
      expect(PARAKEET_LANGUAGES.has(l)).toBe(true)
    for (const l of ['ja', 'zh', 'hi', 'ar', 'ko']) expect(PARAKEET_LANGUAGES.has(l)).toBe(false)
  })

  it('groups SentencePiece tokens into timed words, punctuation attached', () => {
    const pieces = ['<unk>', '▁Hel', 'lo', '▁world', '.', '▁', '<blk>']
    const words = tokensToWords(
      [
        { id: 1, frame: 2, duration: 1, prob: 0.9 },
        { id: 2, frame: 3, duration: 2, prob: 0.8 },
        { id: 3, frame: 7, duration: 3, prob: 0.95 },
        { id: 4, frame: 10, duration: 1, prob: 0.99 },
      ],
      pieces,
      1_000_000,
    )
    expect(words).toEqual([
      {
        text: 'Hello',
        start: 1_000_000 + 2 * FRAME_US,
        end: 1_000_000 + 5 * FRAME_US,
        confidence: expect.closeTo(0.85, 6),
      },
      {
        text: 'world.',
        start: 1_000_000 + 7 * FRAME_US,
        end: 1_000_000 + 11 * FRAME_US,
        confidence: expect.closeTo(0.97, 6),
      },
    ])
  })

  it('splits words at bare word-boundary pieces (digits come one piece each)', () => {
    const pieces = ['▁at', '▁', '1', '0', '%', '▁for', '<blk>']
    const tk = (id: number, frame: number) => ({ id, frame, duration: 1, prob: 0.9 })
    const words = tokensToWords(
      [tk(0, 0), tk(1, 2), tk(2, 2), tk(3, 3), tk(4, 4), tk(5, 6)],
      pieces,
    )
    expect(words.map((w) => w.text)).toEqual(['at', '10%', 'for'])
    expect(words[1]!.start).toBe(2 * FRAME_US)
  })

  it('decodes greedily: blank advances, durations jump, state only follows real tokens', async () => {
    // vocab: 0 = "a", 1 = "b", 2 = blank; durations 0..4 follow.
    const vocab = 3
    const script: Array<[number, number]> = [
      [0, 2], // frame 0: "a", jump 2
      [2, 0], // frame 2: blank, duration 0 → advance 1
      [1, 0], // frame 3: "b", stay
      [2, 1], // frame 3: blank, jump 1
      [0, 4], // frame 4: "a", jump 4 → 8 ≥ frames
    ]
    const seen: Array<[number, number]> = []
    let i = 0
    const step: JointStep = (frame, prev, state) => {
      seen.push([frame, prev])
      const [tok, dur] = script[i++]!
      const logits = new Float32Array(vocab + 5).fill(-10)
      logits[tok] = 5
      logits[vocab + dur] = 5
      const next = state.map((s) => s.map((x) => x + 1))
      return Promise.resolve({ logits, state: next })
    }
    const tokens = await tdtGreedy(6, vocab, 2, step)
    expect(tokens.map((t) => [t.id, t.frame, t.duration])).toEqual([
      [0, 0, 2],
      [1, 3, 0],
      [0, 4, 4],
    ])
    // The previous token fed back is the last NON-blank one (blank at the start).
    expect(seen.map(([, p]) => p)).toEqual([2, 0, 0, 1, 1])
    expect(tokens[0]!.prob).toBeGreaterThan(0.99)
  })

  it('caps tokens emitted without advancing', async () => {
    const step: JointStep = (_f, _p, state) => {
      const logits = new Float32Array(2 + 5).fill(-10)
      logits[0] = 5 // always a real token
      logits[2] = 5 // duration 0
      return Promise.resolve({ logits, state })
    }
    const tokens = await tdtGreedy(2, 2, 1, step)
    expect(tokens.length).toBe(20) // 10 per frame, 2 frames
  })

  it('cuts long audio at the quietest point before each limit', () => {
    const sr = 1000
    const samples = new Float32Array(200 * sr).fill(0.5)
    // A silent gap at 70 s (inside the 60–75 s search range of the first window).
    samples.fill(0, 70 * sr, 70 * sr + 100)
    const b = chunkBounds(samples, sr, 75, 15)
    expect(b[0]![0]).toBe(0)
    expect(Math.abs(b[0]![1] - 70 * sr)).toBeLessThan(100)
    for (const [a, z] of b) expect(z - a).toBeLessThanOrEqual(75 * sr)
    expect(b.at(-1)![1]).toBe(samples.length)
    for (let k = 1; k < b.length; k++) expect(b[k]![0]).toBe(b[k - 1]![1])
    expect(chunkBounds(new Float32Array(10 * sr), sr, 75, 15)).toEqual([[0, 10 * sr]])
  })
})

describe('engine routing and transcript judging', () => {
  it('uses Parakeet for its languages and auto, unless a whisper model/backend is asked for', () => {
    expect(wantsParakeet({}, true)).toBe(true)
    expect(wantsParakeet({ language: 'de' }, true)).toBe(true)
    expect(wantsParakeet({ language: 'ja' }, true)).toBe(false)
    expect(wantsParakeet({ language: 'en', model: 'base' }, true)).toBe(false)
    expect(wantsParakeet({ backend: 'hybrid' }, true)).toBe(false)
    expect(wantsParakeet({}, false)).toBe(false)
    expect(wantsParakeet({ backend: 'parakeet', language: 'ja' }, false)).toBe(true)
  })

  it('guesses the language from function words', () => {
    const say = (s: string) => s.split(' ')
    expect(guessLanguage(say('this is the thing that you want and it is good')).language).toBe('en')
    expect(guessLanguage(say('das ist nicht der Weg und ich bin auch mit dabei')).language).toBe(
      'de',
    )
    expect(
      guessLanguage(say('el vuelo es más barato que la otra opción para todos')).language,
    ).toBe('es')
    expect(guessLanguage(say('xq zlorp vint bralk')).language).toBeUndefined()
  })

  it('distrusts long, low-confidence or unrecognisable transcripts only', () => {
    const words = (text: string, confidence: number) =>
      text.split(' ').map((t) => ({ text: t, confidence }))
    const en = 'this is the thing that you want and it is good for you'
    expect(judgeParakeet(words(en, 0.9))).toMatchObject({ trusted: true, language: 'en' })
    expect(judgeParakeet(words(en, 0.3)).trusted).toBe(false)
    expect(judgeParakeet(words('kaz rum moshi tako nibu korel sotu miraq', 0.8)).trusted).toBe(
      false,
    )
    // A minute of audio that produced two words: speech Parakeet cannot write (zh, hi …).
    expect(judgeParakeet(words('Musku ishat.', 0.6), 60_000_000).trusted).toBe(false)
    expect(judgeParakeet([], 87_000_000).trusted).toBe(false)
    // Too short to judge.
    expect(judgeParakeet(words('ka ra mo', 0.2)).trusted).toBe(true)
  })
})
