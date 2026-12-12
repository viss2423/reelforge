/** The chat understands music requests: song changes and the music options on the bed. */
import { describe, expect, it } from 'vitest'
import {
  CHAT_INTENT_NAMES,
  MUSIC_SETTINGS,
  describeIntent,
  intentToRaw,
  normalizeIntents,
  parseChatRequest,
  type ChatIntent,
} from '../src/index.ts'

const settings = (text: string): string[] =>
  parseChatRequest(text).flatMap((i) => {
    if (i.kind === 'musicSet') return [i.setting]
    if (i.kind === 'musicVolume') return [i.amount > 0 ? 'louder' : 'quieter']
    return []
  })

describe('chat: music requests', () => {
  it.each([
    ['lower the music when I talk', ['duck']],
    ['duck the music under my voice', ['duck']],
    ['the music drowns out my voice', ['duck']],
    ["don't duck the music", ['noDuck']],
    ['start from the chorus', ['drop']],
    ['start the song at the drop', ['drop']],
    ['skip the intro of the song', ['drop']],
    ['play the song from the beginning', ['start']],
    ['turn the music down', ['quieter']],
    ['music is too loud', ['quieter']],
    ['make the music louder', ['louder']],
    ['remove the music', ['remove']],
    ['no music', ['remove']],
    ["don't remove the music", []],
    ["don't mute the music", []],
    ["don't turn off my song", []],
    ['keep the song, but start it at the chorus', ['drop']],
    ['keep the song, but lower the music while I talk', ['duck']],
    ['keep the song, but make the music quieter', ['quieter']],
    ['mute the original sound', ['originalOff']],
    ['make my voice louder', ['originalLouder']],
    ['start the song at the drop and lower it when I talk', ['drop', 'duck']],
  ])('"%s"', (text, want) => {
    expect(settings(text)).toEqual(want)
  })

  it('keeps the other asks of the request', () => {
    const intents = parseChatRequest('lower the music when I talk and add captions')
    expect(intents.map((i) => i.kind)).toEqual(['musicSet', 'edit'])
  })

  it('a different song in a mood stays a song change', () => {
    expect(parseChatRequest('use a more chill song')).toEqual([{ kind: 'music', mood: 'chill' }])
    expect(parseChatRequest('change the music')).toEqual([{ kind: 'music' }])
  })

  it('"sync to the beat" is the beat-sync edit', () => {
    expect(parseChatRequest('sync to the beat')).toEqual([
      { kind: 'edit', action: { op: 'beats' } },
    ])
  })

  it('does not read unrelated words as music options', () => {
    expect(settings('move the title to the start')).toEqual([])
    expect(settings('make it brighter')).toEqual([])
    expect(settings('give it a better hook')).toEqual([])
  })

  it('round-trips through the wire form and the model grammar', () => {
    for (const name of Object.values(MUSIC_SETTINGS))
      expect(CHAT_INTENT_NAMES as readonly string[]).toContain(name)
    const all: ChatIntent[] = Object.keys(MUSIC_SETTINGS).map((setting) => {
      if (setting === 'louder' || setting === 'quieter')
        return { kind: 'musicVolume', amount: setting === 'louder' ? 1 : -1 }
      return { kind: 'musicSet', setting } as ChatIntent
    })
    for (const i of all) {
      expect(normalizeIntents([intentToRaw(i)])).toEqual([i])
      expect(describeIntent(i)).toMatch(/\w/)
    }
    // Opposing volume changes in one turn resolve to the first; other options survive.
    expect(normalizeIntents(all.slice(0, 5).map(intentToRaw))).toEqual([all[0], ...all.slice(2, 5)])
  })
})
