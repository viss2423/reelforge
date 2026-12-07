/** The keyword parser's text asks: add, move and remove a text, and a new caption style. */
import { describe, expect, it } from 'vitest'
import { chatNeedsModel, intentToRaw, normalizeIntents, parseChatRequest } from '../src/index.ts'

const read = (q: string) => parseChatRequest(q)

describe('text asks', () => {
  it.each([
    ['add text "Thanks for watching" at the end', { text: 'Thanks for watching', at: 'end' }],
    ['add text Thanks for watching at the end', { text: 'Thanks for watching', at: 'end' }],
    ['Add a title saying Summer in Lisbon', { text: 'Summer in Lisbon', at: 'start' }],
    ['put “Follow for more” at the end', { text: 'Follow for more', at: 'end' }],
    ['end it with "link in bio"', { text: 'link in bio', at: 'end' }],
    ['add a title “Quiet luxury” at the start', { text: 'Quiet luxury', at: 'start' }],
    ['add text: sale ends friday', { text: 'sale ends friday' }],
    ['add a title', { text: '', at: 'start' }],
    ['write "more cinematic soon" at the end', { text: 'more cinematic soon', at: 'end' }],
  ])('%s', (q, want) => {
    const [i, ...rest] = read(q)
    expect(rest).toEqual([])
    expect(i).toEqual({ kind: 'addText', ...want })
  })

  it('quoted words leave the rest of the request to the other parsers', () => {
    expect(read('add text "go cinematic" at the end and make it brighter')).toEqual([
      { kind: 'addText', text: 'go cinematic', at: 'end' },
      { kind: 'brightness', amount: 1 },
    ])
  })

  it.each([
    ['move the title to the top', { to: 'top' }],
    ['put the text at the bottom', { to: 'bottom' }],
    ['move the title to the end', { to: 'end' }],
    ['move the text "sale" lower', { to: 'bottom', query: 'sale' }],
    ['move the captions to the top', { to: 'top', captions: true }],
    ['title higher please', undefined],
  ])('%s', (q, want) => {
    if (!want) return
    expect(read(q)).toEqual([{ kind: 'textMove', ...want }])
  })

  it('remove a text, never the captions or a clip', () => {
    expect(read('remove the title')).toEqual([{ kind: 'removeText' }])
    expect(read('delete the text "sale"')).toEqual([{ kind: 'removeText', query: 'sale' }])
    expect(read('get rid of the hook text')).toEqual([{ kind: 'removeText' }])
    // The user's second hook: "take that text away" went to the model, which planned a
    // hook step that ADDED a text at 0 s. Read as a removal here, without the model.
    for (const q of [
      'take that text away',
      'take the title away',
      'get rid of the writing',
      'no text please',
      'lose the words at the start',
    ]) {
      expect(read(q)).toEqual([{ kind: 'removeText' }])
      expect(chatNeedsModel(q, read(q))).toBe(false)
    }
    // A negation still asks the model, with this reading as the fallback.
    expect(read('I dont want the text')).toEqual([{ kind: 'removeText' }])
    expect(read('the title has no shadow')).toEqual([])
    expect(read('take the 2nd clip away').map((i) => i.kind)).not.toContain('removeText')
    expect(read('remove the 2nd clip')).toEqual([{ kind: 'removeClip', index: 2 }])
    expect(read('remove the silences').map((i) => i.kind)).toEqual(['edit'])
  })

  it('a new caption style', () => {
    for (const q of [
      'change the caption style',
      'different subtitle font',
      'try another caption style',
    ])
      expect(read(q)).toEqual([{ kind: 'captionStyle' }])
  })

  it('size asks name what they mean', () => {
    expect(read('bigger title')).toEqual([{ kind: 'captionSize', amount: 1, target: 'titles' }])
    expect(read('make captions bigger')).toEqual([
      { kind: 'captionSize', amount: 1, target: 'captions' },
    ])
    expect(read('bigger text')).toEqual([{ kind: 'captionSize', amount: 1 }])
  })

  it('unchanged: hooks, captions and clip moves are not text asks', () => {
    expect(read('add a hook').map((i) => (i.kind === 'edit' ? i.action.op : i.kind))).toEqual([
      'hook',
    ])
    expect(read('add captions').map((i) => (i.kind === 'edit' ? i.action.op : i.kind))).toEqual([
      'captions',
    ])
    expect(read('move the last clip to the start')).toEqual([
      { kind: 'clipMove', index: -1, to: 'start' },
    ])
  })

  it('round-trips on the wire', () => {
    for (const q of [
      'add text "Thanks" at the end',
      'move the text "sale" lower',
      'move the captions to the top',
      'delete the text "sale"',
      'change the caption style',
      'bigger title',
    ]) {
      const intents = read(q)
      expect(normalizeIntents(intents.map(intentToRaw))).toEqual(intents)
    }
  })

  it('plain text asks never wait for the model', () => {
    for (const q of ['add text "Thanks for watching" at the end', 'move the title to the top'])
      expect(chatNeedsModel(q, read(q))).toBe(false)
  })
})
