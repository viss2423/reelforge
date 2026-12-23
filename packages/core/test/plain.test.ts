/** Requests understood without the language model, and what is handed on to it instead. */
import { describe, expect, it } from 'vitest'
import {
  bringsBack,
  givesUpShots,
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

describe('"too" is a complaint', () => {
  const look = (q: string) => read(q).steps.map((s) => [s.do, s.text, Math.sign(s.value ?? 1)])
  it.each([
    ['this is too moody', 'moody'],
    ['it looks too dreamy', 'dreamy'],
    ['its too energetic', 'energetic'],
    ['way too cinematic', 'cinematic'],
    ['too much party vibe', 'party'],
    ['a bit too vintage', 'vintage'],
    ['the video feels too gloomy', 'sad'],
  ])('%s: less of it', (q, id) => expect(look(q)).toEqual([['look', id, -1]]))
  it.each(['too boring', 'its so bland', 'the reel looks dull', 'way too flat', 'it looks plain'])(
    '%s: livelier',
    (q) => expect(look(q)).toEqual([['look', 'energetic', 1]]),
  )
  it.each(['make it plain', 'i want it plain', 'keep it flat'])('%s: not livelier', (q) =>
    expect(look(q)).toEqual([]),
  )
  it('praise asks for nothing, whatever the plan makes of it', () => {
    for (const q of ['its fun but too fast', 'this feels romantic, text bigger']) {
      const r = read(q)
      expect(r.steps.filter((s) => s.do === 'look')).toEqual([])
      const plan: EditStep[] = [
        { do: 'look', text: r.liked![0]! },
        { do: 'length', value: 12 },
      ]
      expect(reconcile(plan, r).map((s) => s.do)).not.toContain('look')
    }
  })
  it('turns against what is too much of the song, the text and the captions', () => {
    expect(all('the song is too sad')).toEqual([{ do: 'music', text: 'upbeat' }])
    expect(all('music is too energetic')).toEqual([{ do: 'music', text: 'chill' }])
    for (const q of ['the text is too bold', 'the font is too fancy', 'text too yellow'])
      expect({ q, steps: read(q).steps }).toEqual({ q, steps: [] })
    const said = { ...reel, captions: true }
    expect(all('the captions are too big', said)[0]!.value).toBeLessThan(100)
    expect(all('captions too small', said)[0]!.value).toBeGreaterThan(100)
  })
})

describe('nothing leaves the reel unasked, whatever is planned', () => {
  const gone = (request: string, ...steps: EditStep[]) =>
    planIntents(steps, request, { seconds: 10 }).length
  const drops: EditStep[] = [
    { do: 'remove', clips: [2, 3] },
    { do: 'keep', clips: [1, 4] },
    { do: 'keep_matching', text: 'dog' },
  ]
  it.each([
    'market, then the dog, the others in any order',
    'start with the harbour one',
    'make it feel like a road trip',
    'remove the text and warm it up',
    'remove the text and the music',
    'without music and a bit quicker',
    'keep my song but more cinematic',
    'keep the rest as it is, dog in black and white',
    'brighter except the first clip',
    'cut the video to 8 seconds',
    'start the song at the drop',
    'no transitions please',
    'only the title in red',
    'cut on the beat',
    'make the best reel you can',
    'choose a nicer font',
    'just use a different song',
    'i only want it brighter',
    'it needs to go faster',
    'put the best photo first',
    'end with the nicest shot',
    'open with my favourite photo',
    'i want only black and white',
    'no more than 10 seconds',
    'the bad lighting needs fixing',
    'keep the dog longer',
  ])('%s: every shot stays', (q) => {
    for (const s of drops) expect({ q, do: s.do, n: gone(q, s) }).toEqual({ q, do: s.do, n: 0 })
  })
  it.each([
    'delete the dog and the market',
    'cut the dog',
    'use only the river and harbour',
    'just use the first two',
    'pick the best 3',
    'take the blurry ones out',
    'leave the dog out',
    'use everything except the bridge',
    'remove the text and the dog photo',
    'keep 2 photos',
    'use only 2 photos',
    'start with the best one and remove the rest',
    'remove photo 3 and the music',
    'keep the first and last',
    'the market has to go',
  ])('%s: shots may go', (q) => expect(gone(q, drops[0]!)).toBe(1))
  it('texts neither', () => {
    const off: EditStep = { do: 'remove_text' }
    const other: EditStep = { do: 'edit_text', text: 'Good times' }
    for (const q of [
      'make it 9 seconds',
      'delete the dog photo',
      'add a sticker',
      'remove that photo',
    ])
      expect({ q, n: gone(q, off, other) }).toEqual({ q, n: 0 })
    for (const q of ['remove the title', 'take the words off', 'get rid of it', 'no text please'])
      expect({ q, n: gone(q, off) }).toEqual({ q, n: 1 })
  })
})

describe('what a message forbids to take out', () => {
  const zoo: PlainReel = {
    seconds: 8,
    clips: [clip('river'), clip('cat'), clip('dog'), clip('market')],
    texts: ['Lisbon'],
    music: true,
    captions: false,
  }
  const run = (q: string, ...steps: EditStep[]) =>
    planIntents(steps, q, { seconds: 8, reel: zoo }).map((i) =>
      i.kind === 'do' ? [i.step.do, ...(i.step.clips ?? [])] : [i.kind],
    )
  const drop = (...clips: number[]): EditStep => ({ do: 'remove', clips })

  it.each([
    'dont remove anything, just make it fun',
    'never drop a photo',
    'no photo should be removed',
    'make it fun without removing anything',
    'nothing should be deleted',
    'please dont take out any photos',
    'koi photo mat hatao',
    'make it faster, not deleting anything',
    "don't throw away any",
    "i don't want to lose the dog",
    'the market should not be cut',
    "don't leave the river out",
    "warmer, and don't you dare delete the cat",
    'hatana nahi kuch bhi',
    'bitte keine fotos löschen',
    "don't want anything removed",
    'dont remove the dog or the cat',
    'dont drop the dog, the cat or the river',
    'instead of cutting the dog make it shorter',
    'make sure nothing is left out',
  ])('%s: gives nothing up', (q) => {
    expect(givesUpShots(q)).toBe(false)
    expect(run(q, drop(3, 4), { do: 'keep', clips: [1] })).toEqual([])
    expect(read(q, zoo).steps.filter((x) => /^(?:remove|keep)/.test(x.do))).toEqual([])
    // Not even right after a removal.
    expect(planIntents([drop(3)], q, { seconds: 8, reel: zoo, goesOn: true })).toEqual([])
  })
  it.each([
    'remove the last two',
    'only keep the cat',
    'delete the blurry ones',
    'dont use the last photo',
    'drop the cat but dont remove the dog',
    'lose the second one',
    'keep only the best 5',
    'get rid of photo 3',
    "why don't you remove the dog",
    "don't forget to remove the dog",
    "don't remove anything except the dog",
    'dont remove the cat, remove the dog',
    'ye photo nahi chahiye, hata do',
    'last wali hata do na',
    'no, remove the dog',
  ])('%s: gives something up', (q) => expect(givesUpShots(q)).toBe(true))

  it('a figure of speech gives nothing up either', () => {
    expect(givesUpShots('take it out of the park')).toBe(false)
    expect(run('take it out of the park', drop(3))).toEqual([])
  })

  it('keeps what must stay even when the plan drops it', () => {
    expect(run('drop the cat but dont remove the dog', drop(2, 3))).toEqual([['remove', 2]])
    expect(run('drop the cat, not the dog', drop(2, 3))).toEqual([['remove', 2]])
    expect(run('drop the last two but never the river', drop(1, 3, 4))).toEqual([['remove', 3, 4]])
    expect(run('only keep the cat but dont delete the dog', { do: 'keep', clips: [2] })).toEqual([
      ['remove', 1, 4],
    ])
    // Nothing on the reel is known to be her: only what was asked for by name goes.
    expect(run('drop the cat but dont remove my grandma', drop(2, 4))).toEqual([['remove', 2]])
    expect(run('remove the dog but dont remove the music', drop(3))).toEqual([['remove', 3]])
  })
  it('texts and the ends of the reel too', () => {
    const text: EditStep = { do: 'remove_text' }
    expect(run('dont remove the text, just make it fun', text)).toEqual([])
    expect(run('remove the dog but dont delete the title', drop(3), text)).toEqual([['remove', 3]])
    expect(run('remove the title', text)).toEqual([['remove_text']])
    const start: EditStep = { do: 'cut_start', value: 1 }
    const end: EditStep = { do: 'cut_end', value: 1 }
    expect(run("don't cut the end", end)).toEqual([])
    expect(run("cut the start but don't cut the end", start, end)).toEqual([['cutEdge']])
  })
})
