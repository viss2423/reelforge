/** Requests understood without the language model, and what is handed on to it instead. */
import { describe, expect, it } from 'vitest'
import {
  bringsBack,
  correctedClip,
  outOfReach,
  planIntents,
  readPlain,
  reconcile,
  type EditStep,
  type PlainReel,
} from '../src/index.ts'

const clip = (words: string, seconds = 2) => ({
  words: words.split(' '),
  seconds,
  type: 'image' as const,
})
const reel: PlainReel = {
  seconds: 10,
  clips: [clip('river'), clip('old bridge'), clip('dog'), clip('market'), clip('harbour')],
  texts: ['Lisbon'],
  music: true,
  musicVolume: 0.8,
  captions: false,
}
const read = (q: string, r = reel) => readPlain(q, r)
const all = (q: string, r = reel): EditStep[] => {
  const x = read(q, r)
  expect({ q, rest: x.rest }).toEqual({ q, rest: [] })
  return x.steps
}

describe('several wishes in one message', () => {
  it('reads each clause, typos and all', () => {
    expect(all('mkae it 9 sec n put teh dog last, txt bigger')).toEqual([
      { do: 'order', clips: [1, 2, 4, 5, 3] },
      { do: 'length', value: 9, text: 'exact' },
      { do: 'style_text', value: 135 },
    ])
  })
  it('puts clips in the order they are named', () => {
    expect(all('harbour first then the dog and finish with the river')).toEqual([
      { do: 'order', clips: [5, 3, 2, 4, 1] },
    ])
  })
  it('gives one clip a time of its own', () => {
    expect(all('2 sec each except the first one give it 4')).toEqual([
      { do: 'clip_length', value: 2 },
      { do: 'clip_length', clips: [1], value: 4 },
    ])
  })
  it('keeps words exactly as they were typed', () => {
    expect(all('on the dog pic write "My Boss" and on the market "yum"')).toEqual([
      { do: 'add_text', text: 'My Boss', clips: [3] },
      { do: 'add_text', text: 'yum', clips: [4] },
    ])
    expect(all('write Porto 25 on the last one')).toEqual([
      { do: 'add_text', text: 'Porto 25', clips: [5] },
    ])
  })
  it('knows what to leave alone', () => {
    const x = read("don't change the order or the song just make the photos move more")
    expect(x.steps).toEqual([{ do: 'zoom', text: 'mix' }])
    expect([...x.keeps].toSorted()).toEqual(['order', 'song'])
  })
})

describe('moods', () => {
  it.each([
    ['make it feel like summer', 'summer'],
    ['can u make it dreamy', 'dreamy'],
    ['more expensive looking pls', 'luxury'],
    ['i want it to look like an old home video', 'vintage'],
    ['its for our wedding, make it romantic', 'romantic'],
  ])('%s', (q, look) => {
    const x = read(q)
    expect(x.steps.find((s) => s.do === 'look')?.text).toBe(look)
  })
  it('does not take a song or a negation for a mood', () => {
    for (const q of ['make it not so sad', 'less dreamy', "don't make it cinematic"])
      expect({ q, steps: read(q).steps }).toEqual({ q, steps: [] })
    expect(all('a sad song')).toEqual([{ do: 'music', text: 'emotional' }])
  })
})

describe('what is left to the model', () => {
  it.each([
    'what does the text say',
    'make my hair longer',
    'make the first photo black and white and slower',
    'make this faster but keep 16 seconds',
    'write a caption for instagram',
    "don't make it faster",
    'remove the background',
  ])('%s', (q) => {
    expect(read(q).rest).not.toEqual([])
    expect(read(q).steps).toEqual([])
  })
  it('does not mend real words', () => {
    expect(read('write it differently').rest).toEqual(['write it differently'])
  })
})

describe('with the plan of the model', () => {
  it('puts a wrong number right and adds what was dropped', () => {
    const x = read('8 sec, text yellow, and something wild on the dog')
    expect(x.rest).toHaveLength(1)
    expect(
      reconcile(
        [
          { do: 'length', value: 18, text: 'exact' },
          { do: 'effect', clips: [3], text: 'RGB Glitch' },
        ],
        x,
      ),
    ).toEqual([
      { do: 'length', value: 8, text: 'exact' },
      { do: 'effect', clips: [3], text: 'RGB Glitch' },
      { do: 'style_text', color: '#FFE400' },
    ])
  })
  it('never touches what the message keeps', () => {
    const x = read('something nicer but keep my song')
    expect(
      reconcile(
        [
          { do: 'music', text: 'chill' },
          { do: 'look', text: 'calm', value: 1 },
        ],
        x,
      ),
    ).toEqual([{ do: 'look', text: 'calm', value: 1 }])
  })
  it('writes no words nobody asked for', () => {
    const plan: EditStep[] = [
      { do: 'look', text: 'party', value: 1 },
      { do: 'add_text', text: 'LETS GO', from: 0, to: 9 },
    ]
    expect(planIntents(plan, 'its a crazy night, go wild').map((i) => i.kind)).toEqual(['look'])
    expect(planIntents(plan, 'go wild and add a title').map((i) => i.kind)).toEqual(['look', 'do'])
  })
})

describe('corrections and limits', () => {
  it('finds the clip that was meant', () => {
    expect(correctedClip('no the other one, the market', reel)).toBe(4)
    expect(correctedClip('nah not that one, the dog', reel)).toBe(3)
    expect(correctedClip('no make it brighter', reel)).toBeUndefined()
    expect(correctedClip('the market', reel)).toBeUndefined()
  })
  it('knows a chart song and a spoken voice', () => {
    expect(outOfReach('put bad guy by billie eilish on it').song).toBe('bad guy')
    expect(outOfReach('add a voice over saying hi').voice).toBe(true)
    for (const q of [
      'make it shorter by 2 seconds',
      'text on the dog by the end',
      'my voiceover louder',
    ])
      expect({ q, no: outOfReach(q) }).toEqual({ q, no: {} })
  })
  it('hears "put it back"', () => {
    expect(bringsBack('actually no put it back')).toBe(true)
    expect(bringsBack('put the dog back')).toBe(false)
  })
})

describe('clauses that lean on the one before', () => {
  it.each<[string, EditStep[]]>([
    ['i dont like this song, give me another one', [{ do: 'music' }]],
    ['music is too loud, half the volume', [{ do: 'music_volume', value: 40 }]],
    [
      'cut out the pauses and all the ums',
      [{ do: 'silences', text: 'natural' }, { do: 'fillers' }],
    ],
    ['i dont like the transitions, just hard cuts', [{ do: 'transition', text: 'none' }]],
    ['delete photo 2 and the 5th pics', [{ do: 'remove', clips: [2, 5] }]],
  ])('%s', (q, steps) => {
    expect(all(q)).toEqual(steps)
  })
  it('does not take a length out of a clause it did not understand', () => {
    expect(read('let the opening shot breathe, like 4 seconds').steps).toEqual([])
  })
  it('does not turn the story behind a reel into a wish', () => {
    expect(all('its for my cats birthday, 9 seconds')).toEqual([
      { do: 'length', value: 9, text: 'exact' },
    ])
  })
})

describe('what is said of the others', () => {
  it.each<[string, EditStep[]]>([
    [
      'first two photos quick like half a second, the others can stay how they are',
      [{ do: 'clip_length', clips: [1, 2], value: 0.5 }],
    ],
    [
      'lose the 2nd and 5th pics, whats left should run 1.5 sec each',
      [
        { do: 'remove', clips: [2, 5] },
        { do: 'clip_length', value: 1.5 },
      ],
    ],
    ['photo 3 only in black n white, rest stays in colour', [{ do: 'black_white', clips: [3] }]],
  ])('%s', (q, steps) => {
    expect(all(q)).toEqual(steps)
  })
  it('gives them no length of their own', () => {
    const plan: EditStep[] = [
      { do: 'clip_length', clips: [1], value: 0.5 },
      { do: 'clip_length', clips: [2, 3, 4, 5], value: 2 },
    ]
    expect(planIntents(plan, 'flash the river, keep the rest as it is')).toHaveLength(1)
    expect(planIntents(plan, 'river half a sec and 2 sec for the rest')).toHaveLength(2)
  })
})

describe('one thing in the place of another', () => {
  it('leaves the shot when there is nothing to put there', () => {
    const plan: EditStep[] = [{ do: 'remove', clips: [2] }]
    expect(planIntents(plan, 'swap the bridge for a castle')).toEqual([])
    expect(planIntents(plan, 'the bridge has to go')).toHaveLength(1)
    expect(planIntents(plan, 'swap the first two and drop the bridge for good')).toHaveLength(1)
  })
})

describe('a wish with an exception', () => {
  it.each([
    'make it brighter except the first clip',
    'everything darker but not the last one',
    'make it warmer apart from the dog',
  ])('is not read as one for every shot: %s', (q) => {
    expect(read(q).steps).toEqual([])
    expect(read(q).rest).toHaveLength(2)
  })
  it('leaves the other wishes of the message alone', () => {
    expect(read('9 seconds, brighter except the dog').steps.map((x) => x.do)).toEqual(['length'])
  })
})
