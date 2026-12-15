/** Background and voice asks: read by keywords, never mixed up with the music or a look. */
import { describe, expect, it } from 'vitest'
import { chatNeedsModel, CHAT_INTENT_NAMES, parseChatRequest } from '../src/index.ts'

const actions = (text: string) =>
  parseChatRequest(text).flatMap((i) => (i.kind === 'edit' ? [i.action] : []))

describe('asking for a background or a clean voice', () => {
  it.each([
    ['remvoe the background', 'remove'],
    ['remove background', 'remove'],
    ['cut out the bg pls', 'remove'],
    ['get rid of the background', 'remove'],
    ['blur the backgroud', 'blur'],
    ['blur the backgroud instead', 'blur'],
    ['can u make the background blurry', 'blur'],
    ['put the background back', 'keep'],
    ['bring back the background', 'keep'],
    ['remove the background blur', 'keep'],
    ['restore the original background', 'keep'],
  ])('%s → %s', (text, mode) => {
    expect(actions(text)).toEqual([{ op: 'background', mode }])
    expect(chatNeedsModel(text, parseChatRequest(text))).toBe(false)
  })

  it.each([
    'clean up my voice',
    'clean the audio',
    'remove the background noise',
    'get rid of the wind noise',
    'reduce noise',
    'make a noise reduction',
  ])('%s → clean voice', (text) => {
    expect(actions(text)).toEqual([{ op: 'voice' }])
  })

  it.each([
    'remove the background music',
    'add background music',
    'make the background music quieter',
    'make it look clean',
    'clean and minimal style',
    'more noise and grain',
    "don't remove the background",
    'keep the background',
  ])('%s is neither', (text) => {
    expect(actions(text).filter((a) => a.op === 'background' || a.op === 'voice')).toEqual([])
  })

  it('is not offered to the language model', () => {
    expect(CHAT_INTENT_NAMES).not.toContain('background')
    expect(CHAT_INTENT_NAMES).not.toContain('voice')
  })

  it('goes with other asks', () => {
    expect(
      actions('add captions and blur the background')
        .map((a) => a.op)
        .toSorted(),
    ).toEqual(['background', 'captions'])
  })
})
