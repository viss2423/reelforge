/**
 * The conversation side of the chat: corrections, undo / redo, "that one", what to leave
 * alone, the ends of the reel, the music level, and relative whole-reel speed.
 */
import { describe, expect, it } from 'vitest'
import {
  chatNeedsModel,
  correctionOf,
  cutReelEdge,
  fixSpeedReading,
  insertMusicClip,
  intentToRaw,
  keepsMusic,
  mainTrack,
  musicLevel,
  normalizeIntents,
  parseChatRequest,
  reelLength,
  resolveFollowUp,
  resolveReferences,
  respectEditNegations,
  respectNegations,
  sec,
  speedOfNoClip,
  validateProject,
  type ChatIntent,
} from '../src/index.ts'
import { asset, projectWithMain } from './helpers.ts'

const read = (q: string) => parseChatRequest(q)
const names = (q: string) => read(q).map((i) => String(intentToRaw(i).intent))

describe('chat: what to leave alone', () => {
  it('never swaps the song the creator said to keep, and reads the rest alone', () => {
    for (const q of [
      "sync cuts to the beat, don't change the song",
      'sync the cuts to the beat but please dont change the song i picked i love it',
      'sync to the beat and keep the music',
    ]) {
      expect([q, names(q)]).toEqual([q, ['beats']])
      expect([q, chatNeedsModel(q, read(q))]).toEqual([q, false])
    }
    expect(names('make it cinematic but keep the song')).toEqual(['cinematic'])
    expect(keepsMusic("brighter, don't touch the music")).toBe(true)
    expect(keepsMusic('change the music')).toBe(false)
  })

  it('drops what a request rules out from any reading (the model too)', () => {
    const model: ChatIntent[] = [
      { kind: 'edit', action: { op: 'beats' } },
      { kind: 'edit', action: { op: 'silences', pace: 'tight' } },
      { kind: 'music' },
    ]
    expect(
      respectNegations(model, "sync the cuts to the beat, don't change the song").map(
        (i) => intentToRaw(i).intent,
      ),
    ).toEqual(['beats', 'silences'])
    expect(
      respectEditNegations(
        [{ op: 'captions' }, { op: 'silences', pace: 'tight' }],
        'add captions but keep the pauses',
      ),
    ).toEqual([{ op: 'captions' }])
    expect(
      respectEditNegations([{ op: 'captions' }], "remove the pauses, don't add captions"),
    ).toEqual([])
  })
})

describe('chat: the ends of the reel and the music level', () => {
  it.each([
    ['cut the first 2 secs', 'cut_start', 2],
    ['trim the last 3 seconds', 'cut_end', 3],
    ['take 1.5s off the end', 'cut_end', 1.5],
    ['chop 2 secs off the start', 'cut_start', 2],
    ['cut off the first second', 'cut_start', 1],
    ['skip the first half a second', 'cut_start', 0.5],
  ])('"%s" → %s %s s', (q, intent, seconds) => {
    expect(read(q).map(intentToRaw)).toEqual([{ intent, number: seconds }])
  })

  it('leaves a cut inside one clip to the model', () => {
    expect(names('cut the last 3 seconds of clip 2')).toEqual([])
  })

  it.each([
    ['make the music quieter', 'music_quieter'],
    ['the music is way too loud', 'music_quieter'],
    ['turn the bgm down a bit', 'music_quieter'],
    ['lower the music', 'music_quieter'],
    ['make the music louder', 'music_louder'],
    ["can't hear the song", 'music_louder'],
    ['turn the music up', 'music_louder'],
  ])('"%s" → %s, never a new track', (q, intent) => {
    expect(names(q)).toEqual([intent])
  })

  it('never reads a clip volume as the music', () => {
    expect(names('turn the audio down on clip 2')).toEqual([])
    expect(names('turn the volume down on clip 2')).toEqual([])
  })

  it('splits a multi-step request with unquoted words at the next ask', () => {
    expect(
      read(
        'cut the first 2 secs then add a title saying Summer Vibes and make the music quieter',
      ).map(intentToRaw),
    ).toEqual([
      { intent: 'add_text', text: 'Summer Vibes', number: -1 },
      { intent: 'cut_start', number: 2 },
      { intent: 'music_quieter', number: 1 },
    ])
    expect(read('add a title saying Tom and Jerry')).toEqual([
      { kind: 'addText', text: 'Tom and Jerry', at: 'start' },
    ])
  })

  it('reads other asks next to a new song', () => {
    expect(names('make it 30 seconds, add subs and swap the song for something upbeat')).toEqual([
      'music',
      'captions',
      'length',
    ])
    // A clause that describes the track is no ask of its own.
    expect(names('the music doesnt match, something more chill')).toEqual(['music'])
  })
})

describe('chat: corrections, undo and redo', () => {
  it.each([
    ['no I meant the second one', 2],
    ['nope, the 3rd clip', 3],
    ['not that one, the last one', -1],
    ['i meant clip 4', 4],
    ['wrong clip, the first one', 1],
    ['no the 2nd one, not the first', 2],
  ])('"%s" re-targets the last turn at clip %s', (q, index) => {
    expect(read(q)).toEqual([{ kind: 'correct', index }])
    expect(chatNeedsModel(q, read(q))).toBe(false)
  })

  it('a correction with a new ask undoes the last turn first', () => {
    expect(read('oops i meant brighter')).toEqual([
      { kind: 'correct' },
      { kind: 'brightness', amount: 1 },
    ])
    expect(correctionOf('sorry I meant "Hello"')).toEqual({ rest: '"Hello"' })
  })

  it('is no correction without the words for one', () => {
    expect(read('i meant to say make it shorter')).toEqual([
      { kind: 'length', direction: 'shorter' },
    ])
    expect(read('no, make it darker')).toEqual([{ kind: 'brightness', amount: -1 }])
    expect(read('no music please').some((i) => i.kind === 'correct')).toBe(false)
    expect(correctionOf('i mean it looks great')).toBeUndefined()
  })

  it.each([
    ['undo', { kind: 'undo' }],
    ['ctrl z', { kind: 'undo' }],
    ['nvm', { kind: 'undo' }],
    ['put it back how it was', { kind: 'undo' }],
    ['that looks worse, go back', { kind: 'undo' }],
    ['undo the last 2 changes', { kind: 'undo', count: 2 }],
    ['undo twice', { kind: 'undo', count: 2 }],
    ['redo', { kind: 'redo' }],
    ['redo that', { kind: 'redo' }],
    ['bring it back', { kind: 'redo' }],
    ['undo undo', { kind: 'redo' }],
    ['actually i liked it, redo', { kind: 'redo' }],
    ['no cap redo that', { kind: 'redo' }],
    ['start from scratch', { kind: 'revert' }],
  ])('"%s"', (q, intent) => {
    expect(read(q)).toEqual([intent])
  })

  it('round-trips the new intents through the wire form', () => {
    const intents: ChatIntent[] = [
      { kind: 'correct', index: 2 },
      { kind: 'musicVolume', amount: -2 },
      { kind: 'cutEdge', edge: 'end', seconds: 1.5 },
      { kind: 'edit', action: { op: 'speed', factor: 1.25, relative: true } },
    ]
    expect(normalizeIntents(intents.map(intentToRaw))).toEqual(intents)
    for (const i of [{ kind: 'undo', count: 3 }, { kind: 'redo' }] as ChatIntent[])
      expect(normalizeIntents([intentToRaw(i)])).toEqual([i])
    // Control stays alone; a correction goes first.
    expect(
      normalizeIntents([{ intent: 'brighter' }, { intent: 'correct' }]).map((i) => i.kind),
    ).toEqual(['correct', 'brightness'])
    expect(normalizeIntents([{ intent: 'correct' }])).toEqual([])
  })
})

describe('chat: "that one"', () => {
  const slow2: ChatIntent[] = [{ kind: 'clipSpeed', index: 2, factor: 0.667, relative: true }]

  it('names the clip the previous turn acted on', () => {
    expect(resolveReferences('mute that one too', slow2)).toBe('mute clip 2 too')
    expect(read(resolveReferences('mute that one too', slow2))).toEqual([
      { kind: 'clipMute', index: 2 },
    ])
    expect(resolveReferences('move this clip to the end', [{ kind: 'clipMute', index: -1 }])).toBe(
      'move the last clip to the end',
    )
  })

  it('leaves the request alone when it is not clear which clip', () => {
    expect(resolveReferences('mute that one', [])).toBe('mute that one')
    expect(resolveReferences('mute that one', [...slow2, { kind: 'clipMute', index: 3 }])).toBe(
      'mute that one',
    )
    // A removed clip is gone; a request that names its own clip keeps it.
    expect(resolveReferences('mute that one', [{ kind: 'removeClip', index: 2 }])).toBe(
      'mute that one',
    )
    expect(resolveReferences('not that one, clip 3', slow2)).toBe('not that one, clip 3')
  })
})

describe('chat: whole-reel speed is relative to now', () => {
  it('"faster" / "slower" change the speed the reel has', () => {
    expect(read('speed it up')).toEqual([
      { kind: 'edit', action: { op: 'speed', factor: 1.25, relative: true } },
    ])
    expect(read('slow it down a lot')).toEqual([
      { kind: 'edit', action: { op: 'speed', factor: 0.667, relative: true } },
    ])
    expect(read('play everything at 2x')).toEqual([
      { kind: 'edit', action: { op: 'speed', factor: 2 } },
    ])
  })

  it('the model reading follows the direction the request asks', () => {
    expect(fixSpeedReading([{ op: 'speed', factor: 1.25 }], 'a bit slower')).toEqual([
      { op: 'speed', factor: 0.909, relative: true },
    ])
    expect(fixSpeedReading([{ op: 'speed', factor: 1.5 }], 'make it go quicker')).toEqual([
      { op: 'speed', factor: 1.5, relative: true },
    ])
    expect(fixSpeedReading([{ op: 'speed', factor: 2 }], 'play at 2x')).toEqual([
      { op: 'speed', factor: 2 },
    ])
  })

  it('"more" repeats a relative change, "less" goes back half of the way', () => {
    const faster: ChatIntent = {
      kind: 'edit',
      action: { op: 'speed', factor: 1.25, relative: true },
    }
    expect(resolveFollowUp('more', [faster])).toEqual([faster])
    expect(resolveFollowUp('less', [faster])).toEqual([
      { kind: 'edit', action: { op: 'speed', factor: 0.894, relative: true } },
    ])
    expect(resolveFollowUp('more', [{ kind: 'musicVolume', amount: -1 }])).toEqual([
      { kind: 'musicVolume', amount: -1 },
    ])
  })
})

describe('chat ops: the ends of the reel and the music level', () => {
  it('cutReelEdge trims the opening shot, or drops shots that fall inside the cut', () => {
    const { p, clips, assets } = projectWithMain([sec(2), sec(3), sec(2)])
    cutReelEdge(p, 'start', 2.5, assets)
    expect(reelLength(p)).toBe(sec(4.5))
    expect(mainTrack(p).clips.map((c) => c.id)).toEqual([clips[1]!.id, clips[2]!.id])
    cutReelEdge(p, 'end', 1, assets)
    expect(reelLength(p)).toBe(sec(3.5))
    expect(validateProject(p, assets)).toEqual([])
    expect(() => cutReelEdge(p, 'end', 9, assets)).toThrow(/only/)
  })

  it('musicLevel steps the music bed and refuses a reel without music', () => {
    const { p, assets } = projectWithMain([sec(4)])
    expect(() => musicLevel(p, -1)).toThrow(/no music/)
    const a = asset({ kind: 'audio', duration: sec(30) })
    assets[a.id] = a
    const bed = insertMusicClip(p, { asset: a })
    musicLevel(p, -1)
    expect(bed.audio.volume).toBeCloseTo(1 / 1.4, 2)
    musicLevel(p, 2)
    expect(bed.audio.volume).toBeCloseTo(1.4, 1)
  })
})

describe('chat: a clip speed with no clip named', () => {
  it('is the whole reel’s speed ("slo mo"), but stays on a clip that is named', () => {
    const model: ChatIntent[] = [{ kind: 'clipSpeed', index: 1, factor: 0.5 }]
    expect(speedOfNoClip(model, 'slo mo')).toEqual([
      { kind: 'edit', action: { op: 'speed', factor: 0.5 } },
    ])
    expect(speedOfNoClip(model, 'slo mo on the first clip')).toEqual(model)
    expect(speedOfNoClip(model, 'slow mo the 2nd pic')).toEqual(model)
  })
})
