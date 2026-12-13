/**
 * Reel chat: the local LLM turns a free-text request about a finished reel ("give it a
 * moody film vibe", "la musique est nulle", "slow mo on the opening shot") into a few
 * intents. Output is grammar-constrained to `{ intent, clip, number, text }` (`clip` = the
 * position of the one clip an intent acts on) with `intent` an enum of the real
 * intents (core CHAT_INTENT_NAMES), then validated by core's `normalizeIntents`; the
 * editor maps intents to deterministic edits. Requests the keyword parser understands
 * never reach the model.
 */
import {
  CHAT_INTENT_NAMES,
  MAX_CHAT_INTENTS,
  addMissedAsks,
  chatNeedsModel,
  fixSpeedReading,
  normalizeIntents,
  parseChatRequest,
  respectNegations,
  speedOfNoClip,
  type ChatIntent,
} from '@reelforge/core'
import type { LlmPort } from '../llm/types.ts'

export interface ChatContext {
  /** Reel length (µs). */
  duration: number
  /** Main-track clips. */
  clips: number
  hasCaptions: boolean
  hasMusic: boolean
  /** The previous turn's request, for "make it more like that". */
  previous?: string
  /**
   * The words of the texts already on the reel, so "change the title" edits one of them
   * instead of adding another.
   */
  texts?: readonly string[]
  /** Main-track position (1 = first) of the clip selected in the timeline: "this clip". */
  selected?: number
}

export interface ChatPlanResult {
  intents: ChatIntent[]
  ranker: 'llm' | 'keywords'
  model?: string
  tokensPerSecond?: number
  ms: number
}

export const CHAT_SYSTEM = [
  'You help a creator edit a short vertical video by chat. Map the request to intents.',
  'Intents (use only these; "number" and "clip" are 0 and "text" is "" when unused):',
  '- cinematic | energetic | calm | vintage: change the whole look and pacing; number = +1 more, -1 less, +2 a lot.',
  '- brighter | darker: picture brightness.',
  '- shorter | longer: the length of the whole reel (no exact time); never for one clip.',
  '- length: cut the whole reel to an exact length; number = seconds.',
  '- music: a different royalty-free track; text = mood (upbeat, energetic, chill, emotional, cinematic, dark, romantic, funny, inspiring, lofi) or "".',
  '- music_duck: lower the music while someone talks (music_no_duck: keep it level). music_from_drop: start the song at its chorus / drop / hook. music_from_start: play the song from its beginning. music_remove: no music.',
  "- original_louder | original_quieter | original_off: the clips' own sound (voices, ambience) for the whole reel.",
  '- best_first: move the best shot to the start.',
  '- bigger_captions | smaller_captions: text size; text = "titles" for a title or heading, "captions" for the captions, else "".',
  '- add_text: put words on the reel; text = the exact words to show; number = 1 at the end, -1 at the start, 0 not said.',
  '- move_text: move the title / text; text = top | middle | bottom | start | end.',
  '- remove_text: remove the title / text (not the captions).',
  '- edit_text: new words for a text already on the reel ("change the text it added to…"); text = the new words, "" when not said.',
  '- transitions: the transitions between shots; number = -1 fewer, -2 none (hard cuts), 1 more.',
  '- remove_zoom: take the zoom / photo motion off; clip = the clip, 0 for the whole reel.',
  '- caption_style: a different caption style (look of the captions).',
  '- keep_only: keep only some clips; text = what to keep, e.g. "beach photos" or "videos".',
  "- captions, silences (text natural|tight|fast), fillers, zoom (number 10..100), hook, beats (cut the clips on the music's beat), speed (number factor, whole reel), translate (text language code).",
  '- music_louder | music_quieter: the music level (not a new track); number = steps, 1 a bit, 2 a lot.',
  '- cut_start | cut_end: cut seconds off the start / the end of the whole reel; number = seconds.',
  'One clip ("clip" = its position: 1 = first, 2 = second, -1 = last; the opening shot is 1):',
  '- remove_clip: delete that clip.',
  '- clip_trim: make that clip shorter; number = its new length in seconds, or 0 for "a bit shorter".',
  '- clip_speed: play that clip at an exact speed; number = factor (slow motion 0.5, 2x = 2, normal speed 1).',
  '- clip_faster | clip_slower: play that clip faster / slower than it is now; number = how many times, 0 for a step.',
  "- clip_mute: silence that clip's sound.",
  '- clip_to_start | clip_to_end: move that clip to the start / the end.',
  'Control:',
  '- more | less: repeat the previous change stronger / weaker.',
  '- undo: revert the last change (number = how many changes, 0 for one). redo: do the undone change again. revert: go back to the original.',
  '- correct: the creator corrects the previous request ("no I meant…"); clip = the clip they meant, plus the intents of the corrected ask if they name one.',
  'Rules:',
  '- A complaint names the problem; return the fix ("too big" → smaller, "too dark" / "so dim" → brighter, "drags" / "boring" → tighten or energise).',
  '- Respect negations: never return an intent for something the creator says to leave alone.',
  '- The request may be in any language or a mix (Hinglish, Spanglish), typed fast on a phone: read typos, texting slang and emoji as meant.',
  '- Questions and polite wishes ("can u…?", "it would be nice if…") are requests.',
  '- Asking for something the reel already has (captions, music) is still a request: return it.',
  '- About one clip, use only the clip intents (whole-reel intents change every clip); with no clip named, never a clip intent.',
  '- A long request may hold several asks: return one intent for each.',
  '- "Cuts" can mean the edit points: "sync the cuts to the beat" is beats, never silences.',
  "- If the request is about something these intents cannot do (one clip longer, unmuting, one clip's volume, fonts or caption colours, stickers, logos, one transition's type, fades, reversing, cropping, blurring, posting, writing a post caption…), return none rather than a guess.",
  `Use only what the request asks for. Return 1 to ${MAX_CHAT_INTENTS} intents, or none if nothing fits.`,
  'Examples:',
  '"the captions are way too big" → smaller_captions number 2',
  '"I can barely read the text" → bigger_captions number 1',
  '"it drags in the middle" → silences text "tight"',
  '"this is boring, spice it up" → energetic number 1',
  '"not so dramatic, more chill" → cinematic number -1, calm number 1',
  '"brighter but don\'t touch the music" → brighter number 1',
  '"I hate the last clip" → remove_clip clip -1',
  '"keep the beach shots and remove the rest" → keep_only text "beach"',
  '"summer travel vibe with happy music" → energetic number 1, music text "upbeat"',
  '"ponlo más oscuro" → darker number 1',
  '"make the second clip slow motion" → clip_speed clip 2 number 0.5',
  '"clip 4 should be a lot quicker" → clip_faster clip 4 number 2',
  '"trim the third clip a bit" → clip_trim clip 3 number 0',
  '"the first shot should only be 2 seconds" → clip_trim clip 1 number 2',
  '"the sound on video 4 is awful, kill it" → clip_mute clip 4',
  '"open with the last clip" → clip_to_start clip -1',
  '"make the first clip longer" → none',
  '"everything at half speed" → speed number 0.5',
  '"mak it mor chil pls 😌" → calm number 1',
  '"subtitulos porfa" → captions',
  '"lose the gaps, sync the cuts to the beat, subtitles on and give it a 90s feel" → silences text "tight", beats, captions, vintage number 1',
  '"change the caption font to something bold" → none',
  '"sync the cuts to the beat, don\'t change the song" → beats',
  '"the music is way too loud" → music_quieter number 2',
  '"cut the first 2 secs and add a title saying Hi" → cut_start number 2, add_text text "Hi" number -1',
  '"no I meant the third one" → correct clip 3',
  '"redo that" → redo',
  '"change the text you added to Goa 2026" → edit_text text "Goa 2026"',
  '"too many transitions" → transitions number -1',
  '"undo the zoom on pic 3" → remove_zoom clip 3',
  '"the song you picked is bad" → music',
  '"lower the music when i talk and start it at the chorus" → music_duck, music_from_drop',
].join('\n')

export const chatPrompt = (request: string, c: ChatContext): string =>
  [
    `Reel: ${(c.duration / 1e6).toFixed(1)} s, ${c.clips} clips, ` +
      `${c.hasCaptions ? 'has captions' : 'no captions'}, ${c.hasMusic ? 'has music' : 'no music'}.`,
    ...(c.texts?.length
      ? [
          `Texts on the reel: ${c.texts
            .slice(0, 5)
            .map((t) => JSON.stringify(t.slice(0, 60)))
            .join(
              ', ',
            )} (asks about "the title" / "the text" mean these; add_text only for new words).`,
        ]
      : []),
    ...(c.selected
      ? [`Selected clip: ${c.selected} ("this clip" / "this one" means clip ${c.selected}).`]
      : []),
    ...(c.previous ? [`Previous request: ${c.previous.slice(0, 200)}`] : []),
    `Request: ${request.slice(0, 300)}`,
  ].join('\n')

export const CHAT_SCHEMA = {
  type: 'object',
  properties: {
    intents: {
      type: 'array',
      maxItems: MAX_CHAT_INTENTS,
      items: {
        type: 'object',
        properties: {
          intent: { type: 'string', enum: [...CHAT_INTENT_NAMES] },
          // Clip position for the one-clip intents (1 = first, -1 = last), else 0.
          clip: { type: 'integer', minimum: -1, maximum: 500 },
          number: { type: 'number' },
          text: { type: 'string', maxLength: 40 },
        },
        required: ['intent', 'clip', 'number', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['intents'],
  additionalProperties: false,
} as const

export interface ChatPlanInput {
  request: string
  context: ChatContext
  llm?: LlmPort
  signal?: AbortSignal
}

const pacingLook = (intent: ChatIntent): 'energetic' | 'calm' | undefined =>
  intent.kind === 'look' && (intent.look === 'energetic' || intent.look === 'calm')
    ? intent.look
    : undefined

/**
 * Keyword parser for plain asks; the model for anything the parser does not read with
 * confidence (negations, one clip singled out, complaints, other languages, long requests).
 * The keyword reading stays the fallback when the model finds nothing.
 */
export const planChat = async (i: ChatPlanInput): Promise<ChatPlanResult> => {
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  const keywords = parseChatRequest(i.request)
  if (keywords.length && !chatNeedsModel(i.request, keywords))
    return { intents: keywords, ranker: 'keywords', ms: ms() }
  if (i.llm && (await i.llm.available())) {
    const r = await i.llm.complete({
      system: CHAT_SYSTEM,
      prompt: chatPrompt(i.request, i.context),
      schema: CHAT_SCHEMA,
      maxTokens: 40 + MAX_CHAT_INTENTS * 32,
      temperature: 0.1,
      urgent: true,
      ...(i.signal ? { signal: i.signal } : {}),
    })
    const raw = (r.json as { intents?: unknown } | undefined)?.intents
    const read = normalizeIntents(raw)
    const correction = keywords[0]?.kind === 'correct' ? keywords[0] : undefined
    const volume = keywords.find((intent) => intent.kind === 'musicVolume')
    const clipSpeeds = keywords.filter((intent) => intent.kind === 'clipSpeed')
    const explicitClip =
      clipSpeeds.length === 1 &&
      !keywords.some((intent) => intent.kind === 'edit' && intent.action.op === 'speed')
        ? clipSpeeds[0]
        : undefined
    // Long rambles: the plain literal asks the model dropped ("…and the ums") are kept;
    // what the request rules out ("don't change the song") is dropped; a "faster" is a
    // change of the speed now, whatever factor the model gave.
    // A one-clip speed with no clip named is the whole reel's ("slo mo").
    const planned = speedOfNoClip(
      respectNegations(addMissedAsks(read, i.request), i.request),
      i.request,
    ).flatMap((x): ChatIntent[] => {
      if (x.kind === 'musicVolume' && volume && Math.sign(x.amount) !== Math.sign(volume.amount))
        return [volume]
      if (x.kind === 'clipSpeed' && correction && explicitClip) return [explicitClip]
      if (x.kind === 'edit' && x.action.op === 'speed') {
        if (explicitClip)
          return read.some(
            (intent) => intent.kind === 'clipSpeed' && intent.index === explicitClip.index,
          )
            ? []
            : [explicitClip]
        return [{ kind: 'edit', action: fixSpeedReading([x.action], i.request)[0]! }]
      }
      return [x]
    })
    // If the rule reader and model agree on a single pacing look, do not also apply the
    // other look. Applying a second preset changes more than the requested pacing.
    const pace = new Set(keywords.map(pacingLook).filter((look) => look !== undefined))
    const [requestedPace] = pace
    const intents =
      pace.size === 1 && planned.some((intent) => pacingLook(intent) === requestedPace)
        ? planned.filter((intent) => {
            const look = pacingLook(intent)
            return look === undefined || look === requestedPace
          })
        : planned
    const info = await i.llm.info?.()
    // An answer of "nothing I can do" is respected: these requests reached the model
    // because the keyword reading is doubtful ("make the first clip longer" must not
    // lengthen the whole reel). The keywords stay the fallback only for a broken answer.
    if (intents.length || Array.isArray(raw)) {
      // An explicit correction replaces the preceding turn even when the model only
      // returned the corrected action and omitted the conversation instruction.
      const corrected =
        correction && intents.length && !intents.some((intent) => intent.kind === 'correct')
          ? [correction, ...intents].slice(0, MAX_CHAT_INTENTS)
          : intents
      return {
        intents: corrected,
        ranker: 'llm',
        tokensPerSecond: r.tokensPerSecond,
        ...(info ? { model: info.model } : {}),
        ms: ms(),
      }
    }
  }
  return { intents: keywords, ranker: 'keywords', ms: ms() }
}
