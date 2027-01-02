/** Wishes that are no command: a silent reel should have a song, an edit more ideas. */
import { describe, expect, it } from 'vitest'
import {
  asksForCreative,
  asksForWords,
  dislikesIt,
  offersSong,
  overhaul,
  songAsked,
  wantsAnother,
  wantsSong,
} from '../src/asks.ts'
import { readPlain } from '../src/plain.ts'

const silent = { silent: true }
const offered = { silent: true, offered: true }

describe('a song', () => {
  it.each([
    'add music',
    'add music pls',
    'Add some music to this',
    'can you add the music yourself',
    'please add a song',
    'put music on it',
    'give it some music',
    'add a trending song',
    'add background music',
    'music please',
    'music',
    'Where is the music?',
    'where’s the song',
    'why is there no sound',
    'there is no music',
    'the reel has no music',
    'no music?',
    'music is missing',
    'it needs a song',
    'bro where is the music',
    'it is silent',
  ])('%s', (q) => expect(wantsSong(q, silent)).toBe(true))

  it.each(['Add yourself pls', 'add it', 'yes', 'yes add it', 'you do it', 'ok', 'add one for me'])(
    '%s, after an answer about the missing song',
    (q) => {
      expect(wantsSong(q, offered)).toBe(true)
      expect(wantsSong(q, silent)).toBe(false)
    },
  )

  it.each([
    'no music please',
    'i want no music',
    'i dont want music',
    "don't add music",
    'remove the music',
    'keep it without music',
    'add the text music',
    'the music is too loud',
    'the song does not fit',
    'add sound of rain',
    'add music and sync to the beats',
    'where is the photo of the dog',
    'yes make it brighter',
    '',
  ])('not: %s', (q) => expect(wantsSong(q, offered)).toBe(false))

  it('leaves a reel that has a song to the other readers', () => {
    for (const q of ['where is the music?', 'why is there no sound', 'it needs a song'])
      expect(wantsSong(q, { silent: false })).toBe(false)
  })

  it('knows an answer that was about the missing song', () => {
    expect(offersSong('There is no music on this reel yet. You can add a song in Audio.')).toBe(
      true,
    )
    expect(offersSong('Done: brighter.')).toBe(false)
  })
})

describe('more creative', () => {
  it.each([
    'be more creative',
    'make it more creative',
    'more creative editing pls',
    '0 creativity',
    'zero creativity here',
    'there is no creativity in this',
    'its not creative at all',
    'the edit is not creative enough',
    'the editing is so basic',
    'surprise me',
    'try something else',
    'make a more creative edit',
    'think about what different templates you can combine',
    'combine different templates',
    'mix two styles',
    'use several different layouts',
    'try other ideas',
    'give me something completely different',
    'show me something new',
  ])('%s', (q) => expect(asksForCreative(q)).toBe(true))
  it.each([
    'use the vlog template',
    'try a style like retro',
    'mix the songs',
    'think about adding a text',
    'make it brighter',
    'add the text be creative',
    'original',
    'make clip 2 plain',
    'something calmer',
    '',
  ])('not: %s', (q) => expect(asksForCreative(q)).toBe(false))

  it('takes "I don’t like it" for the whole reel only when nothing else is asked', () => {
    for (const q of ['I don’t like it', 'i dont like this', 'don’t like it, try something else'])
      expect(wantsAnother(q)).toBe(true)
    for (const q of ['I don’t like it, make it brighter', 'I don’t like the song', 'I like it'])
      expect(wantsAnother(q)).toBe(false)
    expect(dislikesIt('No, I don’t like it')).toBe(true)
    expect(dislikesIt('I don’t like it, surprise me')).toBe(false)
  })

  it('takes "louder" and "no sound" for the song of a reel of photos', () => {
    const reel = (type: 'image' | 'video') => ({
      seconds: 10,
      clips: [{ words: [], seconds: 10, type }],
      texts: [],
      music: true,
      captions: false,
    })
    expect(readPlain('louder', reel('image'))).toMatchObject({
      steps: [{ do: 'music_volume', value: 150 }],
      rest: [],
    })
    expect(readPlain('no sound', reel('image'))).toMatchObject({
      steps: [{ do: 'music_remove' }],
      rest: [],
    })
    // A video has a sound of its own: what is meant is not certain.
    expect(readPlain('no sound', reel('video')).rest).toEqual(['no sound'])
  })
})

describe('which song is asked for', () => {
  it.each([
    ['a hindi song', { query: 'hindi' }],
    ['put a bollywood song pls', { query: 'bollywood' }],
    ['Change the song to a Punjabi one', { query: 'punjabi' }],
    ['song with sitar', { query: 'sitar' }],
    ['hip hop song', { query: 'hiphop' }],
    ['add a sad piano track', { mood: 'emotional', query: 'piano' }],
    ['a calmer song', { mood: 'chill' }],
    ['make the music calmer', { mood: 'chill' }],
    ['this song is too slow', { mood: 'energetic' }],
    ['not this song', {}],
    ['I don’t like the music', {}],
    ['newer song', {}],
    ['a song like Blinding Lights', { like: 'blinding lights' }],
    ['add the song calm down', { named: 'calm down' }],
    ['add a trending instagram song', { chart: true }],
  ])('%s', (q, song) => expect(songAsked(q)).toEqual(song))

  it('takes "something calmer" for the song only when the talk is of the song', () => {
    expect(songAsked('something calmer')).toBeUndefined()
    expect(songAsked('something calmer', { about: true })).toEqual({ mood: 'chill' })
    // These are said of the picture all the same.
    for (const q of ['darker', 'more cinematic', 'something retro'])
      expect(songAsked(q, { about: true })).toBeUndefined()
  })

  it.each([
    'keep the song',
    'dont change the song',
    'no hindi song',
    'make the song louder',
    'make the song shorter',
    'start the song at the drop',
    'this song is perfect',
    'put the text happy song',
    'pop music and a title hello',
    'a song like this',
    'make a song about my dog',
    'change the song to something romantic and make it 15 seconds',
  ])('leaves "%s" to the others', (q) => expect(songAsked(q)).toBeUndefined())
})

describe('a complaint about the whole edit', () => {
  it.each([
    [
      'Please remove all the wordings in every frame and make it more aesthetic as well please it looks like a slide show',
      true,
    ],
    ['it looks like a slideshow', false],
    ['this is just a slide show bro', false],
    ['it still feels like a powerpoint presentation, no text please', true],
    ['make it more aesthetic', false],
    ['not aesthetic at all', false],
    ['the edit isn’t aesthetic enough, take out the words', true],
  ])('%s', (q, noWords) => {
    expect(overhaul(q)).toEqual({ noWords })
    expect(wantsAnother(q)).toBe(true)
  })
  it.each([
    'remove all the text',
    'make a slideshow of these photos',
    'it looks like a slideshow, make it 10 seconds',
    'make it more aesthetic and add the title Goa',
    'make it brighter',
    'add a song called aesthetic',
    '',
  ])('not: %s', (q) => expect(overhaul(q)).toBeUndefined())
  it('knows who asks for words', () => {
    for (const q of ['add a title', 'with the text Goa 2026', 'put some captions on it'])
      expect(asksForWords(q)).toBe(true)
    for (const q of ['', undefined, 'make a reel, no text', 'remove all the words', 'a calm reel'])
      expect(asksForWords(q)).toBe(false)
  })
})
