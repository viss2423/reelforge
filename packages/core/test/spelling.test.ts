/** Phone typing made readable for the keyword parsers: typos, shorthand, emoji. */
import { describe, expect, it } from 'vitest'
import {
  editDistance,
  normalizeRequest,
  TYPO_PROTECTED,
  TYPO_VOCAB,
  typoFix,
} from '../src/index.ts'

describe('typoFix', () => {
  it.each([
    ['brigther', 'brighter'],
    ['captiosn', 'captions'],
    ['captins', 'captions'],
    ['remvoe', 'remove'],
    ['silnces', 'silences'],
    ['cinamatic', 'cinematic'],
    ['cinemattic', 'cinematic'],
    ['musci', 'music'],
    ['darkr', 'darker'],
    ['translte', 'translate'],
    ['secnd', 'second'],
    ['delte', 'delete'],
    ['vintge', 'vintage'],
    ['subtitels', 'subtitles'],
  ])('%s → %s', (typo, word) => expect(typoFix(typo)).toBe(word))

  it('never "corrects" a real word, a short word or a parser word', () => {
    for (const w of [
      'chance',
      'transition',
      'reverb',
      'filter',
      'linger',
      'related',
      'remote',
      'sixty',
      'fifty',
      'forth',
      'spend',
      'lower',
      'shower',
      'caution',
      'likely',
      'retry',
      'smart',
      'mute',
      'beet',
      'mak',
      ...TYPO_PROTECTED,
      ...TYPO_VOCAB,
    ])
      expect([w, typoFix(w)]).toEqual([w, undefined])
  })

  it('needs the same first letter and a unique closest word', () => {
    expect(typoFix('rbighter')).toBeUndefined()
    expect(typoFix('xusic')).toBeUndefined()
  })
})

describe('editDistance', () => {
  it('counts a swap of neighbours as one edit and stops early', () => {
    expect(editDistance('captiosn', 'captions')).toBe(1)
    expect(editDistance('abc', 'abc')).toBe(0)
    expect(editDistance('kitten', 'sitting')).toBe(3)
    expect(editDistance('a', 'abcdef', 2)).toBe(3)
  })
})

describe('normalizeRequest', () => {
  it.each([
    ['Mak it BRIGTHER pls!!', 'mak it brighter please!!'],
    ['can u remvoe the silnces', 'can you remove the silences'],
    ['🎬🎬 vibes', 'cinematic cinematic vibes'],
    ['📼 retro', 'retro retro'],
    ['🔥🔥 make it hype 🔥', 'make it hype'],
    ['ts way too long fr', 'this way too long fr'],
    ['pleaseee make it brighterrr', 'pleasee make it brighter'],
    ['it’s too dark', "it's too dark"],
    ['ponlo más oscuro', 'ponlo más oscuro'],
  ])('%s → %s', (q, out) => expect(normalizeRequest(q)).toBe(out))

  it('is idempotent', () => {
    for (const q of ['can u remvoe the silnces', '🎬 gimme that film look', 'add captiosn pls'])
      expect(normalizeRequest(normalizeRequest(q))).toBe(normalizeRequest(q))
  })
})
