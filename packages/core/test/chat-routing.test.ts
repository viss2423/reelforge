/** Chat routing: which requests the keyword parser may answer alone, and which go to the model. */
import { describe, expect, it } from 'vitest'
import {
  chatNeedsModel,
  editNeedsModel,
  intentToRaw,
  parseChatRequest,
  parseEditRequest,
} from '../src/index.ts'
import { CHAT_CORPUS } from './chat-corpus.ts'

const names = (q: string) => parseChatRequest(q).map((i) => String(intentToRaw(i).intent))

describe('chat routing', () => {
  it.each(CHAT_CORPUS.filter((c) => !c.llm))('keywords answer "$q" alone and correctly', (c) => {
    const intents = parseChatRequest(c.q)
    expect(chatNeedsModel(c.q, intents)).toBe(false)
    const got = names(c.q)
    for (const e of c.expect) expect(got).toContain(e)
    for (const f of c.forbid ?? []) expect(got).not.toContain(f)
  })

  it.each(CHAT_CORPUS.filter((c) => c.llm))('"$q" goes to the model', (c) => {
    expect(chatNeedsModel(c.q, parseChatRequest(c.q))).toBe(true)
  })

  it('reads caption-size complaints as the fix, never as "add captions"', () => {
    expect(names('the captions are way too big')).toEqual(['smaller_captions'])
    expect(names('the subtitles are too small')).toEqual(['bigger_captions'])
    expect(names('the text is hard to read')).toEqual(['bigger_captions'])
  })

  it('never reads a request about several clips as removing one numbered clip', () => {
    for (const q of [
      'remove 2 clips',
      'delete 3 shots',
      'remove the last 2 clips',
      'cut the first two clips',
      'drop the last three photos',
    ]) {
      expect(names(q), q).not.toContain('remove_clip')
      expect(chatNeedsModel(q, parseChatRequest(q)), q).toBe(true)
    }
    // One clip still works, with or without a noun.
    expect(parseChatRequest('remove the 2nd clip')).toEqual([{ kind: 'removeClip', index: 2 }])
    expect(parseChatRequest('remove the last one')).toEqual([{ kind: 'removeClip', index: -1 }])
    expect(parseChatRequest('delete clip 3')).toEqual([{ kind: 'removeClip', index: 3 }])
    expect(parseChatRequest('drop the last')).toEqual([{ kind: 'removeClip', index: -1 }])
  })

  it('trusts conversation control and plain asks', () => {
    for (const q of ['undo that', 'more', 'start over', 'add captions', 'brighter'])
      expect(chatNeedsModel(q, parseChatRequest(q))).toBe(false)
  })

  it('sends edit requests with negations or a single clip to the model', () => {
    const q = "add captions but don't remove the pauses"
    expect(editNeedsModel(q, parseEditRequest(q))).toBe(true)
    expect(editNeedsModel('add captions', parseEditRequest('add captions'))).toBe(false)
  })
})
