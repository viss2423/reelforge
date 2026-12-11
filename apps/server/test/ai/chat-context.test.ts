/** The reel state the model reads besides the request: texts on the reel, the selected clip. */
import { describe, expect, it } from 'vitest'
import { chatPrompt } from '../../src/ai/assist/chat.ts'
import { AssistantPayloadSchema } from '../../src/ai/assist/jobs.ts'

const base = { duration: 20_000_000, clips: 5, hasCaptions: true, hasMusic: false }

describe('chat prompt reel state', () => {
  it('names the texts already on the reel and the selected clip', () => {
    const p = chatPrompt('change the title to Goa 2026', {
      ...base,
      texts: ['Day 1 in Goa', 'Thanks for watching'],
      selected: 3,
    })
    expect(p).toContain('Texts on the reel: "Day 1 in Goa", "Thanks for watching"')
    expect(p).toContain('add_text only for new words')
    expect(p).toContain('Selected clip: 3 ("this clip" / "this one" means clip 3)')
    expect(p.split('\n').at(-1)).toBe('Request: change the title to Goa 2026')
  })

  it('says nothing about texts or a selection the reel does not have', () => {
    const p = chatPrompt('slow mo this clip', base)
    expect(p).not.toMatch(/Texts on the reel|Selected clip/)
  })

  it('bounds what the editor may send', () => {
    const ok = AssistantPayloadSchema.parse({
      request: 'make this one shorter',
      mode: 'chat',
      context: { texts: ['Hi'], selected: 2 },
    })
    expect(ok.context).toMatchObject({ texts: ['Hi'], selected: 2 })
    expect(() => AssistantPayloadSchema.parse({ request: 'x', context: { selected: 0 } })).toThrow(
      /selected/,
    )
    expect(() =>
      AssistantPayloadSchema.parse({ request: 'x', context: { texts: Array(21).fill('a') } }),
    ).toThrow(/texts/)
  })
})
