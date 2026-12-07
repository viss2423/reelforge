import { describe, expect, it } from 'vitest'
import { manualTool, routeAsk } from '@/editor/panels/ai/ask.ts'

describe('"Find a tool" routing', () => {
  it.each([
    ['add captions', { kind: 'tool', id: 'captions' }],
    ['Subtitles please', { kind: 'tool', id: 'captions' }],
    ['cut the pauses', { kind: 'tool', id: 'silence' }],
    ['remove the ums', { kind: 'tool', id: 'fillers' }],
    ['write a hook', { kind: 'tool', id: 'copy' }],
    ['hashtags for my post', { kind: 'tool', id: 'copy' }],
    ['make captions pop with emoji', { kind: 'tool', id: 'emphasis' }],
    ['sync to the beat', { kind: 'tool', id: 'beats' }],
    ['add music', { kind: 'music' }],
    ['make my landscape clip vertical', { kind: 'tool', id: 'reframe' }],
    ['remove the background', { kind: 'tool', id: 'removebg' }],
    ['reduce noise', { kind: 'tool', id: 'voice' }],
    ['remove the background noise', { kind: 'tool', id: 'voice' }],
    ['get rid of the background hum', { kind: 'tool', id: 'voice' }],
    ['blur the bg', { kind: 'tool', id: 'removebg' }],
    ['keep the best moments', { kind: 'tool', id: 'highlights' }],
    ['split into shots', { kind: 'tool', id: 'scenes' }],
    ['make it a reel', { kind: 'autoedit' }],
  ] as const)('%s', (text, route) => {
    expect(routeAsk(text)).toEqual(route)
  })

  it('says when it does not understand', () => {
    expect(routeAsk('')).toEqual({ kind: 'unknown' })
    expect(routeAsk('   ')).toEqual({ kind: 'unknown' })
    expect(routeAsk('what is the weather')).toEqual({ kind: 'unknown' })
  })
})

describe('asks for a manual tool', () => {
  it('reads typos like the keyword parsers', () => {
    expect(routeAsk('remvoe the silnces')).toEqual({ kind: 'tool', id: 'silence' })
    expect(routeAsk('add captiosn pls')).toEqual({ kind: 'tool', id: 'captions' })
  })

  it.each([
    ['add a sticker of a cat', /Stickers/],
    ['make the captions yellow', /Captions panel/],
    ['change the font to comic sans', /Captions panel/],
    ['make the music louder', /Volume/],
    ['unmute clip 2', /Volume/],
    ['add a transition between the clips', /Transition/],
    ['add a fade out at the end', /Fade/],
    ['reverse the 2nd clip', /Reverse/],
    ['crop it a bit', /Transform/],
    ['extend the 3rd clip by 2 seconds', /timeline/],
    ['post it to tiktok', /export/],
  ])('%s → %s', (q, where) => {
    const m = manualTool(q)
    expect(m).toBeDefined()
    expect(m!.how).toMatch(where)
  })

  it('leaves the rest to the AI tools and the chat', () => {
    for (const q of ['write me a caption for instagram', 'brighter', 'add captions', 'what now'])
      expect([q, manualTool(q)]).toEqual([q, undefined])
  })
})
