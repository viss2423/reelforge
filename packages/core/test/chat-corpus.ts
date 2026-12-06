/**
 * Realistic chat requests and what a correct reading must (or must not) produce. Shared by
 * the routing tests and `bench/chat-eval.ts` (the live-model evaluation).
 *
 * `expect`: intent names that must all be present. `forbid`: names that must not appear.
 * `llm: true` marks requests the keyword parser alone cannot read correctly: the router must
 * hand them to the model (and the keyword result may only be a fallback).
 */
export interface ChatCase {
  q: string
  expect: string[]
  forbid?: string[]
  llm?: boolean
}

export const CHAT_CORPUS: ChatCase[] = [
  // Plain asks the keyword parser handles exactly.
  { q: 'Make it more cinematic', expect: ['cinematic'] },
  { q: 'brighter', expect: ['brighter'] },
  { q: 'Put the best shot first', expect: ['best_first'] },
  { q: 'change the music', expect: ['music'] },
  { q: 'Make captions bigger', expect: ['bigger_captions'] },
  { q: 'remove the 3rd clip', expect: ['remove_clip'] },
  { q: 'add captions and remove silences', expect: ['captions', 'silences'] },
  { q: 'cut it to 15 seconds', expect: ['length'] },
  { q: 'undo that', expect: ['undo'] },
  { q: 'more', expect: ['more'] },
  { q: 'translate the captions to spanish', expect: ['translate'] },
  { q: 'make it darker and more vintage', expect: ['darker', 'vintage'] },
  { q: 'sad song please', expect: ['music'] },

  // Qualified or compound asks: one keyword matches, the rest changes the meaning.
  { q: 'make the first clip shorter', expect: [], forbid: ['shorter'], llm: true },
  {
    q: "make it brighter but don't touch the music",
    expect: ['brighter'],
    forbid: ['music'],
    llm: true,
  },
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
  { q: 'make it pop', expect: ['energetic'], llm: true },
  { q: 'ponlo más brillante', expect: ['brighter'], llm: true },
  { q: 'rends-le plus cinématographique', expect: ['cinematic'], llm: true },
]
