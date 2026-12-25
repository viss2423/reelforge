/**
 * The director: the local model reads a request against the whole reel (every clip, the
 * song, the words on it, what was asked before), reasons in a few short lines and writes the
 * edit steps (core director.ts) or an answer. Decoding is grammar-constrained, so a plan
 * always parses; the editor runs the steps, checks the result and reports what it measured.
 */
import {
  ADJUST_NAMES,
  ASPECTS,
  EDIT_STYLE_IDS,
  FONT_KINDS,
  LANGUAGES,
  LOOK_IDS,
  MAX_STEPS,
  MusicMood,
  readSteps,
  TransitionType,
  type EditStep,
  type StepName,
} from '@reelforge/core'
import { systemPrompt } from '../llm/port.ts'
import type { LlmPort } from '../llm/types.ts'

export interface DirectorInput {
  request: string
  /** `describeReel` of the project. */
  reel: string
  /** Earlier turns, oldest first. */
  history?: readonly { you: string; did: string }[]
  /** Names the trend packs have today. */
  filters?: readonly string[]
  effects?: readonly string[]
  captionStyles?: readonly string[]
}

export interface DirectorPlan {
  /** The model's reasoning, for the learning log and the exam. */
  think: string
  steps: EditStep[]
  /** An answer, when the message is not (only) an edit. */
  reply: string
  /** What was asked that no step can do. */
  cannot: string
  ranker: 'llm'
  model?: string
  tokensPerSecond?: number
  ms: number
}

const SYSTEM = `You are the editor inside ReelForge, a vertical video app. The creator talks to you in a chat about the reel they are editing. You get the reel as it is now, what was asked before, and the new message. Work out what they really want and write the steps that do it.

Answer as JSON: "think", "steps", "reply", "cannot".
think: at most 80 words. Number every separate thing they ask for, also the ones said in passing, with the clip numbers and any arithmetic (new length, seconds per clip). Every number gets a step or goes in cannot.
steps: one step per thing, in order. [] when they only ask a question, say thanks or chat.
reply: only when steps is []: answer the question or give concrete advice from the reel facts, 1 to 3 short sentences, in their language. Otherwise "".
cannot: only a part of the request that no step below can do, as one short sentence starting with "I can't". Otherwise "".

STEPS ("clips" = clip numbers from the list, -1 = last, or "all" for every clip)
length {value: seconds, text: "exact" or "under"}: length of the whole reel. "under" only for a maximum (under, below, within, max, not more than). All clips stay, each gets shorter or longer.
clip_length {clips, value: seconds}: how long those clips stay. Value 0: equal lengths, the reel stays as long as it is.
cut_start | cut_end {value: seconds}: cut that much off the start / end of the reel. Only when they say cut it off: a total is always length.
remove {clips} | keep {clips}: delete those clips | keep only those clips.
keep_matching {text: "photos", "videos" or a word in the file names}.
order {clips: every clip number in the new order} | swap {clips: [a, b]} | move {clips: [n], value: new position} | reverse_order | shuffle | best_first: put the best shot first.
duplicate {clips} | speed {clips, value: 0.25 to 4, 0.5 = slow motion; videos only} | play_backwards {clips}.
look {text: ${LOOK_IDS.join(', ')}; value: 1, 2 for a lot, -1 for less}: the mood of the whole reel: colour, pace, moves, transitions, lettering and song together. For every wish about a mood or a feeling, one look and nothing to imitate it.
adjust {clips, text: ${ADJUST_NAMES.join(', ')}; value: -100 to 100, 25 = clearly visible}: one picture setting. Warmer is only warmth 25, cooler is only warmth -25, darker is brightness -25.
black_white {clips} | filter {clips, text: filter name or "none"} | effect {clips, text: effect name or "none"}.
background {clips, text: "blur", "remove" or "keep"; color}: what is behind the person or subject.
zoom {clips, text: in, out, left, right, mix or none}: slow movement on the picture; mix = a different one per clip.
crop {clips, value: size in %, 130 = closer, 80 = further out}: how close the picture is, without movement | sticker {text: heart, star, fire, arrow, smiley..., clips, place}: a sticker over those clips.
transition {clips: the clips it leads into, text: none, fade, fadeblack, fadewhite, dissolve, slideleft, slideup, wipeleft, zoomin, whip, flash, glitch, spin, hblur, circleopen; value: seconds}. Hard cuts = none.
bars {text: "on" or "off"}: cinematic bars | flip {clips}: mirror | fit {clips, text: "whole" or "fill"}.
add_text {text: the words; clips: shown during these clips ([1] = at the start, [-1] = at the end, "all" = the whole reel), or from and to: seconds; place: top, middle or bottom; color; value: size in %, 100 = normal}: one new text. It replaces a text at the same moment. Only when they ask for words.
edit_text {match: words of the old text, text: new words} | style_text {match, color, value: size in % (130 = bigger, 75 = smaller, 100 = keep), place: top, middle, bottom, start, end or "keep", font: ${FONT_KINDS.join(', ')}, from, to}: color "keep" when it stays, font only when they ask for other lettering | remove_text {match: its words, "" = all texts}.
captions {color, value: size in %, place}: subtitles of what is said, made automatically (never write them with add_text); "keep" and 100 = normal | captions_off | style_captions {color, value, place, text: style name}: for captions already there | translate {text: language code}.
music {text: mood (${MusicMood.options.join(', ')}) and/or what to look for; "" when they just want another song}: a new song.
music_volume {value: 0 to 200 %} | music_start {text: "beginning" or "chorus", or value: second of the song} | music_fade {value: seconds} | music_remove | music_duck {text: "on" or "off"}: lower under speech | beats: cut on the beat of the song.
clip_volume {clips, value: 0 to 400 %}: the own sound of videos, 0 = mute | clean_voice: remove noise | silences {text: natural, tight or fast}: cut pauses | fillers: cut ums.
auto_edit {text: style (${EDIT_STYLE_IDS.join(', ')}), value: seconds}: edit the whole reel from the clips: cuts, music, motion, texts. For "edit it for me", "turn these into a reel", "start over with another style", "make it a handmade collage / scrapbook / stop motion", mostly when nothing is edited yet. It sets the length and adds a song by itself; extra wishes (a text, other colours) are steps after it.
undo {value: how many of the latest changes; or match: words of one earlier message, to take back only that one and keep what came after} | restore {text: ${ASPECTS.join(', ')}; value: 0 = as before the last change of it, 1 = as at the very start}: only that side of the reel as it was, everything else stays | redo | revert: back to the original.

RULES
- You are the one who edits. "Yourself", "you do it", "add it" and "yes" tell you to do what the last messages were about: write the steps, never tell them to do it by hand. You can change every clip, song and text of this reel; never say you have no access to it.
- A reel without a song and a word about it ("where is the music?", "no sound") asks for one: music.
- Do everything that is asked and nothing else. Never touch what they say to leave alone.
- Everything about one text goes in one step: "yellow, bigger, at the top" is one style_text with color "yellow", value 130 and place "top".
- Work out relative asks from the reel: "half as long" of 12 s is length 6; "3 more seconds" is length 15; "half the volume" of 80% is 40; "same length for all" is clip_length with clips "all" and value 0.
- Two different things are length and clip_length: "each photo 1 second" is clip_length with clips "all" and value 1, "a 10 second reel" is length 10. clip_length changes the total by itself: add length only when they ask for a total.
- Clip numbers are the ones in the list now. Find clips by name, by what they show or by what is said in them when they are described.
- A complaint asks for the fix: "too dark" is brightness 25, "boring" is look energetic, "too fast" is a longer length.
- For every clip write "all", never a list of all the numbers.
- "That", "it", "the same", "again" and "no, I meant" refer to the earlier messages: "no, 6" after a reel length is a new length of the reel, "the one before it" is the clip before the one just talked about.
- A clip that must be the longest or stay longer needs its own clip_length, longer than the rest get.
- Messages are typed fast, in any language or mix (Hindi in Latin letters, Spanish, slang): read typos as meant. Keep the words of a text exactly as written by them.
- If they want a text but give no words, write a short fitting one yourself.
- Music is royalty-free only: a named chart song can't be added (say so in "cannot" and pick music with a similar mood).
- Not possible: making or swapping things inside a picture, a spoken or famous voice, downloading from links, new footage. Say so in "cannot" and still do the rest.
- A question (why, how, what, should I, is it) gets a reply and no steps: say what you see in the reel facts and what they could ask for.
- Posting is done by them: "I can't post it for you: tap Export, then Share."`

/** A step as the model writes it: "all" stands for every clip. */
type Written = Omit<EditStep, 'clips' | 'place'> & {
  clips?: number[] | 'all'
  place?: EditStep['place'] | 'keep'
}

const ex = (
  request: string,
  think: string,
  steps: Written[],
  reply = '',
  cannot = '',
  /** The message before, and what it did. */
  before?: [you: string, did: string],
): string =>
  `${before ? `Creator: ${before[0]}\nYou did: ${before[1]}\n` : ''}Message: ${request}\n${JSON.stringify({ think, steps, reply, cannot })}`

/** Worked examples on one imaginary reel: what small models copy best. */
const EXAMPLES = [
  'EXAMPLES (for a reel of 12 s with 6 photos, a song at 80% and the text "hello" at the end)',
  ex(
    'make it 10 secs, every photo in, and swap the first two',
    'Length 10. All photos stay. Swap 1 and 2.',
    [
      { do: 'swap', clips: [1, 2] },
      { do: 'length', value: 10, text: 'exact' },
    ],
  ),
  ex(
    'not more than 8 seconds. give the last pic the most time, the song is too loud, lose the writing',
    'At most 8 s. Last photo longest: 2.5 s, the other five share 5.5 s. Song 80% to 45%. Remove the text.',
    [
      { do: 'clip_length', clips: [-1], value: 2.5 },
      { do: 'length', value: 8, text: 'under' },
      { do: 'music_volume', value: 45 },
      { do: 'remove_text', match: '' },
    ],
  ),
  ex(
    'photo 4 in b&w pls and blur whats behind him in 5',
    'Photo 4 black and white. Photo 5 background blur.',
    [
      { do: 'black_white', clips: [4] },
      { do: 'background', clips: [5], text: 'blur' },
    ],
  ),
  ex(
    'text "summer" in pink big at the top from second 2 to 4, and end with "see you"',
    'New text summer, pink, bigger, top, 2 to 4 s. New text see you at the end.',
    [
      { do: 'add_text', text: 'summer', from: 2, to: 4, place: 'top', color: 'pink', value: 130 },
      { do: 'add_text', text: 'see you', clips: [-1], place: 'middle', color: 'white', value: 100 },
    ],
  ),
  ex(
    'photo 3 is bad, put the last one there instead',
    'Remove 3. The last photo takes its place: position 3.',
    [
      { do: 'remove', clips: [3] },
      { do: 'move', clips: [-1], value: 3 },
    ],
  ),
  ex('gana badal do aur thoda chhota karo', 'New song. A bit shorter: 12 s to 9 s.', [
    { do: 'music', text: '' },
    { do: 'length', value: 9, text: 'exact' },
  ]),
  ex(
    'the whole thing a little darker, and the writing bigger in blue',
    '1. Darker, all clips: brightness -25. 2. Text hello: blue, 130%.',
    [
      { do: 'adjust', clips: 'all', text: 'brightness', value: -25 },
      { do: 'style_text', match: 'hello', color: 'blue', value: 130, place: 'keep' },
    ],
  ),
  ex(
    'is this too long for a reel?',
    'A question. 12 s, 6 photos at 2 s each.',
    [],
    'At 12 s it is fine, but 2 s per photo is slow. Around 8 s would hold people better.',
  ),
  ex(
    'put the new Drake song on it and make my hair red',
    'A chart song is not possible: hip hop instead. Hair colour is not possible.',
    [{ do: 'music', text: 'energetic hip hop' }],
    '',
    "I can't add Drake's song or change hair colour, so I picked a free track in that style.",
  ),
  ex(
    'wait make that 9',
    '"That" is the reel length: 9.',
    [{ do: 'length', value: 9, text: 'exact' }],
    '',
    '',
    ['15 seconds', 'Length 12 s to 15 s'],
  ),
  ex(
    'ok now delete the one right after it',
    '"It" is photo 2, the one after it is 3. Remove 3.',
    [{ do: 'remove', clips: [3] }],
    '',
    '',
    ['slow zoom on the second pic', 'Clip 2: slow zoom in'],
  ),
  ex(
    'put the colours back but leave the new song',
    'Only the colours as they were, the song stays.',
    [{ do: 'restore', text: 'colour', value: 0 }],
    '',
    '',
    ['more vibrant (then: change the song)', 'Saturation +25; Music: new song'],
  ),
].join('\n\n')

export const DIRECTOR_SYSTEM = `${SYSTEM}\n\n${EXAMPLES}`

/**
 * Has the model read the director's instructions ahead of the first message. They are the same
 * every time and by far the longest part of a request, so the model keeps them (its prompt
 * cache) and the first answer starts as fast as the later ones. One token when it has them.
 */
export const warmDirector = async (llm: LlmPort, signal?: AbortSignal): Promise<void> => {
  const system = systemPrompt({ system: DIRECTOR_SYSTEM, schema: DIRECTOR_SCHEMA })
  await llm.complete({
    ...(system ? { system } : {}),
    prompt: '',
    maxTokens: 1,
    ...(signal ? { signal } : {}),
  })
}

export const directorPrompt = (i: DirectorInput): string =>
  [
    ...(i.filters?.length ? [`Filters: ${i.filters.join(', ')}`] : []),
    ...(i.effects?.length ? [`Effects: ${i.effects.join(', ')}`] : []),
    ...(i.captionStyles?.length ? [`Caption styles: ${i.captionStyles.join(', ')}`] : []),
    ...(i.history?.length
      ? [
          'BEFORE (oldest first)',
          ...i.history.map(
            (h) => `Creator: ${h.you.slice(0, 400)}\nYou did: ${h.did.slice(0, 400)}`,
          ),
        ]
      : []),
    'THE REEL NOW',
    i.reel,
    '',
    `Message: ${i.request}`,
  ].join('\n')

const obj = (
  name: StepName | readonly StepName[],
  properties: Record<string, object> = {},
  optional: Record<string, object> = {},
) => ({
  type: 'object',
  properties: {
    do: typeof name === 'string' ? { const: name } : { type: 'string', enum: [...name] },
    ...properties,
    ...optional,
  },
  required: ['do', ...Object.keys(properties)],
  additionalProperties: false,
})
const oneOf = (options: readonly string[]) => ({ type: 'string', enum: [...options] })
const words = (max: number) => ({ type: 'string', maxLength: max })
const value = { type: 'number' }
/** 1 is the first clip: there is no clip 0. */
const position = {
  anyOf: [{ type: 'integer', minimum: 1, maximum: 400 }, { enum: [-1, -2, -3] }],
}
const some = { type: 'array', minItems: 1, maxItems: 40, items: position }
/** Every clip is one word: a small model that lists them all loses count. */
const clips = { anyOf: [{ const: 'all' }, some] }
const where = oneOf(['top', 'middle', 'bottom'])
const whereOrKeep = oneOf(['top', 'middle', 'bottom', 'start', 'end', 'keep'])
const color = words(20)

/**
 * One form per step, with the fields it cannot do without required: a small model plans
 * "darker" rightly and then leaves the amount out when nothing asks for it.
 */
const STEP_FORMS = [
  obj('length', { value, text: oneOf(['exact', 'under']) }),
  obj('clip_length', { clips, value }),
  obj(['cut_start', 'cut_end'], { value }),
  obj(['remove', 'keep', 'order', 'swap', 'duplicate'], { clips: some }),
  obj('keep_matching', { text: words(80) }),
  obj('move', { clips: some, value }),
  obj(['reverse_order', 'shuffle', 'best_first']),
  obj('speed', { clips, value }),
  obj(['play_backwards', 'black_white', 'flip'], { clips }),
  obj('look', { text: oneOf(LOOK_IDS), value }),
  obj('adjust', { clips, text: oneOf(ADJUST_NAMES), value }),
  obj(['filter', 'effect'], { clips, text: words(60) }),
  obj('background', { clips, text: oneOf(['blur', 'remove', 'keep']) }, { color }),
  obj('zoom', { clips, text: oneOf(['in', 'out', 'left', 'right', 'mix', 'none']) }),
  obj('crop', { clips: some, value }),
  obj('sticker', { text: words(30), clips, place: where }),
  obj('restore', { text: oneOf(ASPECTS), value }),
  obj('transition', { clips, text: oneOf(['none', ...TransitionType.options]) }, { value }),
  obj(['bars', 'music_duck'], { text: oneOf(['on', 'off']) }),
  obj('fit', { clips, text: oneOf(['whole', 'fill']) }),
  obj('add_text', { text: words(120), clips, place: where, color, value }),
  obj('add_text', { text: words(120), from: value, to: value, place: where, color, value }),
  obj('edit_text', { match: words(80), text: words(120) }),
  obj(
    'style_text',
    { match: words(80), color, value, place: whereOrKeep },
    { font: oneOf(FONT_KINDS), from: value, to: value },
  ),
  obj('remove_text', { match: words(80) }),
  obj(
    ['captions', 'style_captions'],
    { color, value, place: oneOf(['top', 'middle', 'bottom', 'keep']) },
    {
      text: words(60),
    },
  ),
  obj(['captions_off', 'music_remove', 'beats', 'clean_voice', 'fillers', 'redo', 'revert']),
  obj('translate', { text: oneOf(Object.keys(LANGUAGES)) }),
  obj('music', { text: words(80) }),
  obj(['music_volume', 'music_fade'], { value }),
  obj('music_start', {}, { text: oneOf(['beginning', 'chorus']), value }),
  obj('clip_volume', { clips, value }),
  obj('silences', { text: oneOf(['natural', 'tight', 'fast']) }),
  obj('auto_edit', { text: oneOf(EDIT_STYLE_IDS), value }),
  obj('undo', {}, { value, match: words(80) }),
]

export const DIRECTOR_SCHEMA = {
  type: 'object',
  properties: {
    think: { type: 'string', maxLength: 700 },
    steps: { type: 'array', maxItems: MAX_STEPS, items: { anyOf: STEP_FORMS } },
    reply: { type: 'string', maxLength: 500 },
    cannot: { type: 'string', maxLength: 240 },
  },
  required: ['think', 'steps', 'reply', 'cannot'],
  additionalProperties: false,
} as const

/** Most tokens of one plan (a long brief with many steps fits). */
const MAX_TOKENS = 900

export const direct = async (
  llm: LlmPort,
  input: DirectorInput,
  signal?: AbortSignal,
): Promise<DirectorPlan> => {
  const started = performance.now()
  const r = await llm.complete({
    system: DIRECTOR_SYSTEM,
    prompt: directorPrompt(input),
    schema: DIRECTOR_SCHEMA,
    maxTokens: MAX_TOKENS,
    temperature: 0.1,
    urgent: true,
    ...(signal ? { signal } : {}),
  })
  const o = (r.json ?? {}) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const info = await llm.info?.()
  return {
    think: str(o.think),
    // A code the translator does not know would fail the whole turn.
    steps: readSteps(o.steps).filter(
      (s) => s.do !== 'translate' || Object.keys(LANGUAGES).includes(s.text ?? ''),
    ),
    reply: str(o.reply),
    cannot: str(o.cannot),
    ranker: 'llm',
    ...(info ? { model: info.model } : {}),
    tokensPerSecond: r.tokensPerSecond,
    ms: Math.round(performance.now() - started),
  }
}
