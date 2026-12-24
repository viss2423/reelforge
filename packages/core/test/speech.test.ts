import { describe, expect, it } from 'vitest'
import {
  assembleAutoEdit,
  mainTrack,
  reelLength,
  sentenceSpans,
  type AutoEditMoment,
  type MediaClip,
  type Word,
} from '../src/index.ts'
import { captionStyle, projectWithMain } from './helpers.ts'

const SEC = 1_000_000

/** Sentences of `n` words, 0.3 s a word, `gap` between them. */
const talk = (lengths: readonly number[], gap = 400_000): Word[] => {
  const out: Word[] = []
  let at = 500_000
  for (const n of lengths) {
    for (let i = 0; i < n; i++) {
      out.push({
        start: at,
        end: at + 280_000,
        text: i === n - 1 ? 'end.' : 'word',
        confidence: 0.9,
      } as Word)
      at += 300_000
    }
    at += gap
  }
  return out
}

const say = (
  words: Word[],
  moments: readonly Omit<AutoEditMoment, 'assetId'>[],
  target: number,
) => {
  const { p, assets, clips } = projectWithMain([60 * SEC])
  const id = clips[0]!.assetId
  assets[id]!.duration = 60 * SEC
  assembleAutoEdit(
    p,
    {
      moments: moments.map((m) => ({ ...m, assetId: id })),
      music: { beats: Array.from({ length: 200 }, (_, i) => (i + 1) * 500_000), every: 4 },
      captions: { transcripts: { [id]: words }, style: captionStyle() },
      creative: { style: 'natural', seed: 1, target },
    },
    assets,
  )
  const shots = mainTrack(p).clips as MediaClip[]
  return { p, shots, end: (c: MediaClip) => c.in + c.duration * c.speed }
}

describe('sentenceSpans', () => {
  it('ends at punctuation and at long pauses', () => {
    const words = talk([5, 6])
    expect(sentenceSpans(words)).toHaveLength(2)
    const loose = talk([5, 6], 900_000).map((w) => ({ ...w, text: 'word' }))
    expect(sentenceSpans(loose)).toHaveLength(2)
  })

  it('cuts somebody who never stops where the pause is longest', () => {
    const words = talk([70]).map((w, i) => ({
      ...w,
      text: 'word',
      start: w.start + (i >= 33 ? 300_000 : 0),
      end: w.end + (i >= 33 ? 300_000 : 0),
    }))
    const spans = sentenceSpans(words)
    expect(spans[0]!.end).toBe(words[32]!.end)
    expect(spans.every((s) => s.end - s.start <= 12 * SEC)).toBe(true)
  })
})

describe('talking footage in an Auto edit', () => {
  const words = talk([10, 12, 8, 14])
  const spans = sentenceSpans(words)
  const around = (i: number) => ({
    start: spans[i]!.start - 80_000,
    end: spans[i]!.end + 150_000,
  })

  it('says every sentence to its end, whatever the beat', () => {
    const { shots, end } = say(words, [around(1), around(3), around(0)], 11 * SEC)
    expect(shots).toHaveLength(3)
    for (const c of shots) {
      const said = spans.find((s) => s.start >= c.in - 1 && s.start < c.in + 200_000)
      expect(said).toBeDefined()
      expect(end(c)).toBeGreaterThanOrEqual(said!.end)
    }
  })

  it('meets the length with the pace and the pauses, not with the words', () => {
    const { p, shots } = say(words, [around(1), around(3), around(0)], 11 * SEC)
    expect(Math.abs(reelLength(p) - 11 * SEC)).toBeLessThan(5_000)
    for (const c of shots) {
      expect(c.speed).toBeGreaterThanOrEqual(0.95)
      expect(c.speed).toBeLessThanOrEqual(1.06)
    }
  })

  it('hears a sentence out that was cut, and drops the start of the next', () => {
    const half = { start: spans[1]!.start - 80_000, end: spans[1]!.end - SEC }
    expect(say(words, [half], 20 * SEC).shots[0]!).toSatisfy(
      (c: MediaClip) => c.in + c.duration * c.speed >= spans[1]!.end,
    )
    const more = { start: spans[1]!.start - 80_000, end: spans[2]!.start + SEC }
    const { shots, end } = say(words, [more], 20 * SEC)
    expect(end(shots[0]!)).toBeLessThanOrEqual(spans[2]!.start)
  })

  it('leaves a sentence out rather than cutting them all', () => {
    const { p, shots, end } = say(
      words,
      [
        { ...around(0), score: 0.9 },
        { ...around(1), score: 0.2 },
        { ...around(2), score: 0.8 },
      ],
      6 * SEC,
    )
    expect(shots).toHaveLength(2)
    expect(end(shots[1]!)).toBeGreaterThanOrEqual(spans[2]!.end)
    expect(reelLength(p)).toBeLessThanOrEqual(6 * SEC + 1_000)
  })
})
