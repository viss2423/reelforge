/** Chat routing: which requests the keyword parser may answer alone, and which go to the model. */
import { describe, expect, it } from 'vitest'
import {
  chatNeedsModel,
  editNeedsModel,
  intentToRaw,
  parseChatRequest,
  parseEditRequest,
} from '../src/index.ts'
import { CHAT_CORPUS, chatCaseCorrect, chatRequestFor } from './chat-corpus.ts'
import { CHAT_CORPUS_HARD } from './chat-corpus-hard.ts'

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

  it.each([
    'remove 2 clips',
    'delete 3 shots',
    'remove the last 2 clips',
    'cut the first two clips',
    'drop the last three photos',
  ])('never reads "%s" as removing one numbered clip', (q) => {
    expect(names(q)).not.toContain('remove_clip')
    expect(chatNeedsModel(q, parseChatRequest(q))).toBe(true)
  })

  it('still removes one numbered clip', () => {
    // With or without a noun.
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

  // The hard corpus (phone typing): whatever the keywords answer alone must be right, since
  // the model never sees it. The rest goes to the model (scored by bench/chat-eval.ts).
  it.each(
    CHAT_CORPUS_HARD.filter((c) => {
      const q = chatRequestFor(c)
      const k = parseChatRequest(q)
      return k.length > 0 && !chatNeedsModel(q, k)
    }),
  )('hard: keywords alone read "$q" right', (c) => {
    expect(chatCaseCorrect(c, names(chatRequestFor(c)))).toBe(true)
  })

  it('the keywords answer most typos, emoji and short asks alone', () => {
    const alone = CHAT_CORPUS_HARD.filter(
      (c) =>
        ['typo', 'emoji', 'short'].includes(c.category) &&
        !chatNeedsModel(c.q, parseChatRequest(c.q)),
    )
    expect(alone.length).toBeGreaterThanOrEqual(28)
  })

  it('asks the app cannot do never get an edit from the keywords alone', () => {
    for (const c of CHAT_CORPUS_HARD.filter((x) => x.category === 'cannot')) {
      const k = parseChatRequest(c.q)
      expect([c.q, k.length === 0 || chatNeedsModel(c.q, k)]).toEqual([c.q, true])
    }
  })

  it('mixed-language requests use the model unless a control command is explicit', () => {
    for (const c of CHAT_CORPUS_HARD.filter((x) => x.category === 'mixed')) {
      const control = c.expect.some((name) => name === 'undo' || name === 'redo')
      expect([c.q, chatNeedsModel(c.q, parseChatRequest(c.q))]).toEqual([c.q, !control])
    }
  })

  it('reads a complaint about light as the fix', () => {
    expect(names('why is it so dark?')).toEqual(['brighter'])
    expect(names("it's way too bright")).toEqual(['darker'])
    expect(names('the video looks really dim')).toEqual(['brighter'])
    expect(names('make it so dark it feels like night')).toEqual(['darker'])
  })

  it('pauses, ums or the intro named without asking to cut them go to the model', () => {
    for (const q of [
      'the pauses are fine, the ums are my style, just brighter please',
      'add a sticker on the intro',
    ])
      expect([q, chatNeedsModel(q, parseChatRequest(q))]).toEqual([q, true])
    for (const q of ['remove the ums and the pauses', 'make the intro grab attention', 'silences'])
      expect([q, chatNeedsModel(q, parseChatRequest(q))]).toEqual([q, false])
  })

  it('captions named for something other than adding them go to the model', () => {
    for (const q of ['make the captions yellow', 'write me a caption for instagram'])
      expect([q, chatNeedsModel(q, parseChatRequest(q))]).toEqual([q, true])
    for (const q of ['subs', 'captions please', 'could you add captions?', 'add subs bro'])
      expect([q, chatNeedsModel(q, parseChatRequest(q))]).toEqual([q, false])
    const q = 'make the captions yellow'
    expect(editNeedsModel(q, parseEditRequest(q))).toBe(true)
  })

  it('a nod or praise before "again" / "undo" is still conversation control', () => {
    expect(names("that's deadly, do it again")).toEqual(['more'])
    expect(names('ok undo')).toEqual(['undo'])
    expect(names('love it! more please')).toEqual(['more'])
    expect(names('perfect, thanks')).toEqual([])
  })
})
