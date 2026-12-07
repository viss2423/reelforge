/** Suggestion chips that fit the reel, and one-tap clarifications instead of guesses. */
import { describe, expect, it } from 'vitest'
import {
  chatClarify,
  chatNeedsModel,
  chatSuggestions,
  parseChatRequest,
  type ReelFacts,
} from '../src/index.ts'

const photos: ReelFacts = {
  clips: 4,
  photos: 4,
  videos: 0,
  texts: [],
  captions: false,
  music: true,
  speech: false,
}
const talking: ReelFacts = {
  clips: 3,
  photos: 0,
  videos: 3,
  texts: ['Day 1'],
  captions: true,
  music: false,
  speech: true,
}

describe('chatSuggestions', () => {
  it('fits a photo reel', () => {
    const labels = chatSuggestions(photos).map((c) => c.label)
    expect(labels).toContain('Add a title…')
    expect(labels).toContain('Slower, calmer pacing')
    expect(labels).toContain('Cut to the beat')
    expect(labels).not.toContain('Bigger captions')
    expect(labels).not.toContain('Add captions')
  })

  it('fits a reel with a title and captions, follow-ups of the last turn first', () => {
    const chips = chatSuggestions(talking, [{ kind: 'look', look: 'cinematic', amount: 1 }])
    expect(chips.slice(0, 2).map((c) => c.label)).toEqual(['More', 'Less'])
    const labels = chips.map((c) => c.label)
    expect(labels).toContain('Move the title to the top')
    expect(labels).toContain('Bigger captions')
    expect(labels).not.toContain('Cut to the beat')
  })

  it('every chip that sends is read by the keywords alone, and fill chips parse once typed', () => {
    const all = [
      ...chatSuggestions(photos, [], 20),
      ...chatSuggestions(talking, [{ kind: 'brightness', amount: 1 }], 20),
    ]
    const typed = all.flatMap((c) => (c.fill ? [`${c.fill}Summer in Lisbon`] : []))
    expect(typed.length).toBeGreaterThan(0)
    expect(
      typed.map((q) => parseChatRequest(q).map((i) => i.kind === 'addText' && i.text)),
    ).toEqual(typed.map(() => ['Summer in Lisbon']))
    const sent = all.flatMap((c) => (c.fill ? [] : [c.send ?? c.label]))
    const readings = sent.map((q) => {
      const intents = parseChatRequest(q)
      return { q, read: intents.length > 0, model: chatNeedsModel(q, intents) }
    })
    expect(readings).toEqual(sent.map((q) => ({ q, read: true, model: false })))
  })

  it('nothing for an empty reel', () => {
    expect(chatSuggestions({ ...photos, clips: 0, photos: 0 })).toEqual([])
  })
})

describe('chatClarify', () => {
  const ask = (q: string, f: ReelFacts) => chatClarify(q, parseChatRequest(q), f)

  it('"bigger" with a title and captions asks which', () => {
    const c = ask('make it bigger', talking)!
    expect(c.chips.map((x) => x.label)).toEqual(['Bigger title', 'Bigger captions'])
    for (const x of c.chips) expect(parseChatRequest(x.send ?? x.label)[0]).toHaveProperty('target')
    expect(ask('bigger text', talking)?.chips).toHaveLength(2)
    // Named: no question.
    expect(ask('bigger title', talking)).toBeUndefined()
    expect(ask('bigger captions', talking)).toBeUndefined()
    // Only one kind of text on the reel: no question either.
    expect(ask('bigger text', { ...talking, captions: false })).toBeUndefined()
    expect(ask('too small', { ...talking, texts: [] })?.chips.map((x) => x.label)).toEqual([
      'Bigger captions',
    ])
  })

  it('moving or removing "the text" with several texts asks which, the chips name one', () => {
    const f = { ...photos, texts: ['quiet luxury edit', 'watch till the end'] }
    const c = ask('move the text to the top', f)!
    expect(c.chips.map((x) => x.label)).toEqual([
      'Move “quiet luxury edit”',
      'Move “watch till the end”',
      'Move all',
    ])
    expect(parseChatRequest(c.chips[1]!.send!)).toEqual([
      { kind: 'textMove', to: 'top', query: 'watch till the end' },
    ])
    expect(parseChatRequest(c.chips[2]!.send!)).toEqual([
      { kind: 'textMove', to: 'top', all: true },
    ])
    expect(ask('remove the title', f)?.chips.at(-1)?.label).toBe('Remove all')
    expect(ask('remove the title', { ...f, texts: ['one'] })).toBeUndefined()
  })

  it('a text with no words asks what it should say', () => {
    const c = ask('add a title', photos)!
    expect(c.text).toMatch(/What should the text say/)
    expect(c.chips[0]).toEqual({ label: 'Type the words…', fill: 'add text at the start saying ' })
    expect(ask('add text "hi"', photos)).toBeUndefined()
  })
})
