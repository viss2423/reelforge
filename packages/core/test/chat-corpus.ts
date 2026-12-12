/**
 * Realistic chat requests and what a correct reading must (or must not) produce. Shared by
 * the routing tests and `bench/chat-eval.ts` (the live-model evaluation).
 *
 * `expect`: intent names that must all be present. `oneOf`: at least one must be present.
 * `forbid`: names that must not appear. None of the three: the reading must be empty.
 * `llm: true` marks requests the keyword parser alone cannot read correctly: the router must
 * hand them to the model (and the keyword result may only be a fallback). `previous`: the
 * request before (see `chatRequestFor`).
 */
import { parseChatRequest, resolveReferences } from '../src/index.ts'

export interface ChatCase {
  q: string
  expect: string[]
  oneOf?: string[]
  forbid?: string[]
  llm?: boolean
  /**
   * The previous request of the conversation, for asks that refer back to it ("mute that
   * one too"): "that one" is the clip the previous turn acted on.
   */
  previous?: string
}

export const CHAT_CORPUS: ChatCase[] = [
  // Plain asks the keyword parser handles exactly.
  { q: 'Make it more cinematic', expect: ['cinematic'] },
  { q: 'brighter', expect: ['brighter'] },
  { q: 'Put the best shot first', expect: ['best_first'] },
  { q: 'change the music', expect: ['music'] },
  { q: 'Make captions bigger', expect: ['bigger_captions'] },
  { q: 'remove the 3rd clip', expect: ['remove_clip'], forbid: ['clip_trim'] },
  { q: 'add captions and remove silences', expect: ['captions', 'silences'] },
  { q: 'cut it to 15 seconds', expect: ['length'] },
  { q: 'undo that', expect: ['undo'] },
  { q: 'more', expect: ['more'] },
  { q: 'translate the captions to spanish', expect: ['translate'] },
  { q: 'make it darker and more vintage', expect: ['darker', 'vintage'] },
  { q: 'sad song please', expect: ['music'] },

  // One clip: trim, speed, mute, move. Never the whole reel.
  { q: 'make the first clip shorter', expect: ['clip_trim'], forbid: ['shorter', 'length'] },
  { q: 'trim the 3rd clip to 2 seconds', expect: ['clip_trim'], forbid: ['length', 'remove_clip'] },
  { q: 'cut the 3rd clip to 2 seconds', expect: ['clip_trim'], forbid: ['length', 'remove_clip'] },
  { q: 'the first clip is too long', expect: ['clip_trim'], forbid: ['shorter'] },
  { q: 'slow motion on the second clip', expect: ['clip_speed'], forbid: ['speed', 'calm'] },
  { q: 'slow mo the 2nd clip', expect: ['clip_speed'], forbid: ['speed', 'calm'] },
  {
    q: 'speed up the last clip',
    expect: ['clip_faster'],
    forbid: ['speed', 'energetic', 'clip_speed'],
  },
  { q: 'I want the last clip to play at half speed', expect: ['clip_speed'], forbid: ['speed'] },
  {
    q: 'take the second clip and slow it down',
    expect: ['clip_slower'],
    forbid: ['speed', 'clip_speed'],
  },
  { q: 'mute clip 2', expect: ['clip_mute'] },
  { q: 'move the last clip to the start', expect: ['clip_to_start'], forbid: ['best_first'] },
  { q: 'put the second clip first', expect: ['clip_to_start'], forbid: ['best_first'] },
  { q: 'move clip 1 to the end', expect: ['clip_to_end'] },
  {
    q: 'make the 2nd clip 3 seconds long and the 4th one faster',
    expect: ['clip_trim', 'clip_faster'],
    forbid: ['length', 'energetic', 'speed'],
  },
  { q: 'mute clip 2 and slow mo clip 3', expect: ['clip_mute', 'clip_speed'] },
  { q: 'can you make the opening shot play in slow motion', expect: ['clip_speed'], llm: true },
  {
    q: 'the third video has annoying sound, turn it off',
    expect: ['clip_mute'],
    forbid: ['remove_clip'],
    llm: true,
  },
  // A speed change is relative to the clip's speed now; a named speed or preset sets it.
  {
    q: 'slow clip 2 down even more',
    expect: ['clip_slower'],
    forbid: ['clip_speed', 'speed', 'calm'],
  },
  { q: 'make clip 3 a bit faster', expect: ['clip_faster'], forbid: ['clip_speed', 'energetic'] },
  {
    q: 'clip 2 back to normal speed',
    expect: ['clip_speed'],
    forbid: ['clip_faster', 'clip_slower', 'speed'],
  },
  {
    q: 'the 2nd clip is still too fast, slow it down more',
    expect: ['clip_slower'],
    forbid: ['clip_speed', 'speed', 'calm'],
    llm: true,
  },
  {
    q: 'the last clip drags, can it go quicker',
    expect: ['clip_faster'],
    forbid: ['clip_speed', 'speed', 'energetic'],
    llm: true,
  },
  {
    q: 'remove the 2nd clip and slow down the 3rd',
    expect: ['remove_clip', 'clip_slower'],
    forbid: ['speed', 'calm'],
  },
  // …and the reel-wide asks stay reel-wide; what one clip cannot do is not guessed.
  { q: 'make it shorter', expect: ['shorter'], forbid: ['clip_trim'] },
  { q: 'speed it up', expect: ['speed'], forbid: ['clip_speed'] },
  { q: 'slow motion everywhere', expect: ['speed'], forbid: ['clip_speed'], llm: true },
  { q: 'make the first clip longer', expect: [], forbid: ['longer', 'shorter'], llm: true },
  { q: 'unmute clip 2', expect: [], forbid: ['clip_mute'], llm: true },

  // Qualified or compound asks: one keyword matches, the rest changes the meaning.
  // What to leave alone is read exactly ("don't change the song" never swaps it).
  { q: "make it brighter but don't touch the music", expect: ['brighter'], forbid: ['music'] },
  { q: 'the captions are way too big', expect: ['smaller_captions'] },
  { q: 'the text is hard to read', expect: ['bigger_captions'] },
  {
    q: 'this feels slow and boring, spice it up',
    expect: ['energetic'],
    forbid: ['calm', 'speed'],
    llm: true,
  },
  { q: 'it drags in the middle', expect: ['silences'], forbid: ['calm'], llm: true },
  { q: 'too many awkward pauses', expect: ['silences'], llm: true },
  { q: 'I want a summer travel vibe with happy music', expect: ['music'] },
  { q: 'make it feel like a movie trailer', expect: ['cinematic'] },
  { q: 'can you make the intro grab attention more', expect: ['hook'] },
  { q: 'it is too dark, fix the lighting', expect: ['brighter'], forbid: ['darker'] },
  {
    q: 'keep the beach shots and remove the rest',
    expect: ['keep_only'],
    forbid: ['remove_clip'],
    llm: true,
  },
  { q: 'make it under 30 seconds and sync to the beat', expect: ['length', 'beats'] },
  { q: 'get rid of the ums', expect: ['fillers'] },
  {
    q: 'not so dramatic, a bit more chill please',
    expect: ['calm'],
    forbid: ['cinematic'],
  },
  { q: 'the music doesnt match, something more chill', expect: ['music'], forbid: ['calm'] },
  { q: 'I hate the last clip', expect: ['remove_clip'], llm: true },
  // Text on the reel: add (to a free slot, or in place of the text there), move, remove.
  { q: 'add text "Thanks for watching" at the end', expect: ['add_text'], forbid: ['captions'] },
  { q: 'add a title saying Summer in Lisbon', expect: ['add_text'], forbid: ['captions'] },
  { q: 'end it with "follow for more"', expect: ['add_text'] },
  { q: 'move the title to the top', expect: ['move_text'], forbid: ['clip_to_start'] },
  { q: 'remove the title', expect: ['remove_text'], forbid: ['remove_clip'] },
  { q: 'take that text away', expect: ['remove_text'], forbid: ['hook', 'add_text'] },
  { q: 'change the caption style', expect: ['caption_style'], forbid: ['captions'] },
  { q: 'bigger title', expect: ['bigger_captions'] },
  { q: 'make it pop', expect: ['energetic'], llm: true },
  { q: 'ponlo más brillante', expect: ['brighter'], llm: true },
  { q: 'rends-le plus cinématographique', expect: ['cinematic'], llm: true },
]

/** Whether intent names `got` are a correct reading of case `c`. */
export const chatCaseCorrect = (c: ChatCase, got: readonly string[]): boolean =>
  c.expect.every((e) => got.includes(e)) &&
  (!c.oneOf?.length || c.oneOf.some((o) => got.includes(o))) &&
  !(c.forbid ?? []).some((f) => got.includes(f)) &&
  (c.expect.length > 0 || !!c.oneOf?.length || !!c.forbid?.length || got.length === 0)

/**
 * The request as the chat reads it: "that one" / "this clip" resolved against the clip the
 * previous request acted on (as the editor does with the previous turn).
 */
export const chatRequestFor = (c: ChatCase): string =>
  c.previous ? resolveReferences(c.q, parseChatRequest(c.previous)) : c.q
