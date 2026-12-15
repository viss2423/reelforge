/** Requests typed by the creator on a phone, word for word, that an earlier version got wrong. */
import { describe, expect, it } from 'vitest'
import { chatNeedsModel, parseChatRequest } from '../src/index.ts'

const beats = { kind: 'edit', action: { op: 'beats' } }
const length = (seconds: number, keepAll = false) => ({
  kind: 'edit',
  action: { op: 'length', seconds, ...(keepAll ? { keepAll } : {}) },
})
const noText = { kind: 'removeText', all: true }

const CASES: ReadonlyArray<[string, unknown[]]> = [
  ['Sync to the beats and no texts on the reel please', [noText, beats]],
  ['Add music and sync to the beats pls', [{ kind: 'music' }, beats]],
  ['Make it below 15 seconds please , under 10 seconds would be ideal', [length(10)]],
  [
    'Can you make the clip within like 5 seconds please i do not want to cut any images all these images should fit under 5 seconds. I need some other songs as well',
    [{ kind: 'music' }, length(5, true)],
  ],
  ['I need some other songs as well', [{ kind: 'music' }]],
  ['give me different songs', [{ kind: 'music' }]],
  ['add some music', [{ kind: 'music' }]],
  ['fit all the photos in 6 seconds', [length(6, true)]],
  ['make it 8 seconds without losing any pics', [length(8, true)]],
  ['no text and more energetic', [noText, { kind: 'look', look: 'energetic', amount: 1 }]],
  ['under 10 seconds and change the song', [{ kind: 'music' }, length(10)]],
]

describe('requests creators really typed', () => {
  it.each(CASES)('%s', (q, want) => {
    const got = parseChatRequest(q)
    expect(got).toHaveLength(want.length)
    expect(got).toEqual(expect.arrayContaining(want))
    // Answered on the device: no wait for the model.
    expect(chatNeedsModel(q, got)).toBe(false)
  })

  it('does not add music or drop texts nobody asked about', () => {
    expect(parseChatRequest("I don't want music").some((i) => i.kind === 'music')).toBe(false)
    expect(
      parseChatRequest('add captions and make the text bigger').some(
        (i) => i.kind === 'removeText',
      ),
    ).toBe(false)
    expect(parseChatRequest('make it 15 seconds')).toEqual([length(15)])
  })
})
