/**
 * The hard chat corpus: how creators actually type on a phone. Typos and autocorrect,
 * texting slang, emoji, one-word asks, long rambling multi-part asks, Hinglish / Spanglish,
 * other languages, questions, polite indirect phrasing, and asks the app cannot do (those
 * must come back empty, so the chat says what it can do instead, never a wrong edit).
 *
 * Kept apart from chat-corpus.ts (the plain asks) and scored the same way by
 * `CORPUS=hard node apps/server/bench/chat-eval.ts`. Routing tests use it too: whatever the
 * keyword parser answers alone must be right.
 *
 * `expect`: all must be present. `oneOf`: at least one must be present (asks with more than
 * one fair reading). `forbid`: must not appear. No expect, oneOf or forbid = nothing at all.
 *
 * Also the conversation: vague references back to the previous turn ("mute that one too",
 * with `previous`), several steps in one message, corrections ("no I meant the second
 * one"), undo / redo in all their phrasings, and the music level.
 */
import type { ChatCase } from './chat-corpus.ts'

export type HardCategory =
  | 'typo'
  | 'slang'
  | 'emoji'
  | 'short'
  | 'long'
  | 'mixed'
  | 'language'
  | 'question'
  | 'polite'
  | 'cannot'
  | 'vague'
  | 'multi'
  | 'correction'
  | 'undo'
  | 'audio'
  | 'existing'

export interface HardChatCase extends ChatCase {
  category: HardCategory
}

const c = (category: HardCategory, cases: ChatCase[]): HardChatCase[] =>
  cases.map((x) => ({ ...x, category }))

export const CHAT_CORPUS_HARD: HardChatCase[] = [
  ...c('typo', [
    { q: 'mak it brigther', expect: ['brighter'], forbid: ['darker'] },
    { q: 'add captiosn', expect: ['captions'] },
    { q: 'remvoe silences', expect: ['silences'] },
    { q: 'get rid of the silnces pls', expect: ['silences'] },
    { q: 'make it more cinamatic', expect: ['cinematic'] },
    { q: 'cahnge the musci', expect: ['music'] },
    { q: 'bigger captins', expect: ['bigger_captions'], forbid: ['smaller_captions'] },
    { q: 'make it darkr', expect: ['darker'], forbid: ['brighter'] },
    { q: 'remove the filers', expect: ['fillers'] },
    { q: 'translte the captions to french', expect: ['translate'] },
    { q: 'slow mo the secnd clip', expect: ['clip_speed'], forbid: ['speed', 'calm'] },
    { q: 'delte the last clip', expect: ['remove_clip'] },
    { q: 'make clip 3 a lil fastr', expect: ['clip_faster'], forbid: ['clip_speed', 'speed'] },
    { q: 'more vintge', expect: ['vintage'] },
    { q: 'sync it to the beet', expect: ['beats'] },
    { q: 'cut the frist 2 secs', expect: ['cut_start'], forbid: ['length', 'clip_trim'] },
    { q: 'mak the musci quieter', expect: ['music_quieter'], forbid: ['music'] },
    { q: 'remvoe the last pic', expect: ['remove_clip'] },
    { q: 'speeed it up a bit', expect: ['speed'], forbid: ['clip_speed', 'clip_faster'] },
    { q: 'undo taht', expect: ['undo'] },
    { q: 'add a titel saying Goa Diaries', expect: ['add_text'], forbid: ['captions'] },
  ]),
  ...c('slang', [
    { q: 'pls make it pop fr', expect: ['energetic'], forbid: ['calm'] },
    { q: 'this is mid make it hit harder', expect: ['energetic'], forbid: ['calm'] },
    { q: 'no cap the music slaps keep it', expect: [] },
    {
      q: 'the song slaps dont touch it, just make it brighter',
      expect: ['brighter'],
      forbid: ['music'],
    },
    { q: 'its giving boring, make it go crazy', expect: ['energetic'], forbid: ['calm'] },
    { q: 'lowkey too dark ngl', expect: ['brighter'], forbid: ['darker'] },
    { q: 'add subs bro', expect: ['captions'] },
    { q: 'cut the dead air its so cringe', expect: ['silences'] },
    { q: 'vibes r off, put some lofi on', expect: ['music'] },
    { q: 'yeet the last clip', expect: ['remove_clip'] },
    { q: 'gimme that film look', expect: ['cinematic'] },
    { q: 'ts way too long', expect: [], oneOf: ['shorter', 'length'], forbid: ['longer'] },
    { q: 'yeet the first 3 secs', expect: ['cut_start'], forbid: ['length', 'remove_clip'] },
    { q: 'music lowkey too loud ngl', expect: ['music_quieter'], forbid: ['music'] },
    { q: 'bro the song is mad quiet, crank it', expect: ['music_louder'], forbid: ['music'] },
    { q: 'no cap redo that', expect: ['redo'] },
    { q: 'bruh undo', expect: ['undo'] },
    { q: 'slow it down a lil', expect: ['speed'], forbid: ['clip_speed', 'calm'] },
  ]),
  ...c('emoji', [
    { q: '☀️ brighter ☀️', expect: ['brighter'] },
    { q: 'more 🎬 vibes', expect: ['cinematic'] },
    { q: '🎬🎬🎬', expect: ['cinematic'] },
    { q: '2nd clip 🐌 slow mo pls', expect: ['clip_speed'], forbid: ['speed'] },
    { q: '🔥🔥 make it hype 🔥🔥', expect: ['energetic'], forbid: ['calm'] },
    { q: '📼 retro vibes', expect: ['vintage'] },
    { q: 'so boring 😴 more energy ⚡', expect: ['energetic'], forbid: ['calm'] },
    { q: '🎵 change song 🎵', expect: ['music'] },
    { q: '🌙 darker', expect: ['darker'], forbid: ['brighter'] },
    { q: '😭😭 sad music', expect: ['music'] },
  ]),
  ...c('short', [
    { q: 'faster', expect: [], oneOf: ['energetic', 'speed'], forbid: ['calm'] },
    { q: 'bigger text', expect: ['bigger_captions'] },
    { q: 'subs', expect: ['captions'] },
    { q: 'shorter', expect: ['shorter'], forbid: ['longer'] },
    { q: 'slo mo', expect: [], oneOf: ['speed', 'calm'], forbid: ['clip_speed'] },
    { q: 'zoom', expect: ['zoom'] },
    { q: '15s', expect: ['length'] },
    { q: 'retro', expect: ['vintage'] },
    { q: 'moodier', expect: ['darker'] },
    { q: 'music louder', expect: ['music_louder'] },
    { q: 'start from the drop', expect: ['music_from_drop'] },
  ]),
  ...c('long', [
    {
      q: 'ok so i was thinking the vid is kinda long and boring in the middle, maybe cut out the pauses and the ums, and also can you add captions bc people watch without sound, oh and make it a little brighter too',
      expect: ['silences', 'fillers', 'captions', 'brighter'],
    },
    {
      q: 'honestly i love the clips but the music doesnt fit at all its too sad for a birthday vid so maybe something happy instead, and make the text bigger so my grandma can read it',
      expect: ['music', 'bigger_captions'],
      forbid: ['calm', 'remove_clip'],
    },
    {
      q: 'so the first clip is kinda boring and i want the reel to open with the last one cuz thats the best part, then just make the whole thing feel more like a movie',
      expect: ['clip_to_start', 'cinematic'],
    },
    {
      q: 'can we get it under 20 seconds because its for instagram stories, and sync the cuts to the beat, but please dont change the song i picked i love it',
      expect: ['length', 'beats'],
      forbid: ['music'],
    },
    {
      q: 'the lighting is way off its super dark in most of the shots and also the 2nd clip has my friend yelling in the background so mute that one',
      expect: ['brighter', 'clip_mute'],
      forbid: ['darker', 'remove_clip'],
    },
    {
      q: "idk what's wrong with it, it just feels flat, like there's no energy and it goes on forever, can u fix it",
      expect: ['energetic'],
      forbid: ['calm', 'longer'],
    },
  ]),
  ...c('mixed', [
    { q: 'isko thoda bright karo', expect: ['brighter'], forbid: ['darker'] },
    { q: 'music change karo yaar', expect: ['music'] },
    { q: 'captions bade karo', expect: ['bigger_captions'], forbid: ['smaller_captions'] },
    { q: 'pehla clip hata do', expect: ['remove_clip'] },
    { q: 'video bahut lamba hai, chhota karo', expect: [], oneOf: ['shorter', 'length'] },
    { q: 'hazlo más cinematic porfa', expect: ['cinematic'] },
    { q: 'ponle captions y quita los silences', expect: ['captions', 'silences'] },
    { q: 'el second clip en slow mo please', expect: ['clip_speed'], forbid: ['speed'] },
    {
      q: 'la música está muy sad, change it to algo upbeat',
      expect: ['music'],
      forbid: ['energetic'],
    },
    { q: 'make it más oscuro', expect: ['darker'], forbid: ['brighter'] },
    { q: 'pehle 2 second kaat do', expect: ['cut_start'], forbid: ['length', 'remove_clip'] },
    { q: 'gaane ki awaaz thodi kam karo', expect: ['music_quieter'], forbid: ['music'] },
    { q: 'last wala clip hata do', expect: ['remove_clip'] },
    { q: 'undo kar do yaar', expect: ['undo'] },
    {
      q: 'title daalo "Goa Trip" aur music ka volume kam karo',
      expect: ['add_text', 'music_quieter'],
      forbid: ['music'],
    },
    { q: 'second wala clip slow mo mein karo', expect: ['clip_speed'], forbid: ['speed'] },
  ]),
  ...c('language', [
    { q: 'quita las pausas', expect: ['silences'] },
    { q: 'pon subtítulos', expect: ['captions'] },
    { q: 'elimina el último clip', expect: ['remove_clip'] },
    { q: 'rends la vidéo plus lumineuse', expect: ['brighter'], forbid: ['darker'] },
    { q: 'change la musique', expect: ['music'] },
    { q: 'coupe à 15 secondes', expect: ['length'] },
    { q: 'mach es heller', expect: ['brighter'], forbid: ['darker'] },
    { q: 'füge Untertitel hinzu', expect: ['captions'] },
    { q: 'lösch den zweiten Clip', expect: ['remove_clip'] },
    { q: 'deixa mais animado', expect: ['energetic'] },
    { q: 'coloca legendas', expect: ['captions'] },
    { q: 'वीडियो को और चमकदार बनाओ', expect: ['brighter'], forbid: ['darker'] },
    { q: 'the music is pure muck, change it would ya', expect: ['music'] },
    {
      q: 'the second clip is going on a bit, give it a trim',
      expect: ['clip_trim'],
      forbid: ['shorter'],
    },
    { q: "that's deadly, do it again", expect: ['more'] },
  ]),
  ...c('question', [
    { q: 'can u make the 2nd clip slow mo?', expect: ['clip_speed'], forbid: ['speed'] },
    { q: 'could you add captions?', expect: ['captions'] },
    { q: 'is it possible to remove the silences?', expect: ['silences'] },
    { q: 'can you make it brighter?', expect: ['brighter'] },
    { q: 'how do i make the music more chill?', expect: ['music'], forbid: ['calm'] },
    { q: 'can we put the last clip first?', expect: ['clip_to_start'], forbid: ['best_first'] },
    {
      q: 'can u slow the 2nd clip down even more?',
      expect: ['clip_slower'],
      forbid: ['clip_speed', 'speed'],
    },
    { q: 'why is it so dark?', expect: ['brighter'], forbid: ['darker'] },
  ]),
  ...c('polite', [
    { q: 'would you mind making it slightly brighter please', expect: ['brighter'] },
    {
      q: "if it's not too much trouble, could the captions be a bit smaller",
      expect: ['smaller_captions'],
      forbid: ['bigger_captions'],
    },
    { q: 'I was wondering whether we could try a calmer feel', expect: ['calm'] },
    { q: 'it might be nice to have some upbeat music', expect: ['music'] },
    { q: "perhaps remove the third clip, if you think that's best", expect: ['remove_clip'] },
    { q: "I'd appreciate it if the reel were a little shorter", expect: ['shorter'] },
  ]),
  ...c('cannot', [
    { q: 'add a sticker of a cat', expect: [] },
    { q: 'change the font to comic sans', expect: [] },
    { q: 'add an echo to the music', expect: [] },
    { q: 'post it to tiktok', expect: [] },
    { q: 'make the captions yellow', expect: [] },
    { q: 'add a glitch transition between clip 2 and 3', expect: [] },
    { q: 'put my logo in the corner', expect: [] },
    { q: 'turn the volume down on clip 2', expect: [] },
    { q: 'extend the 3rd clip by 2 seconds', expect: [] },
    { q: 'write me a caption for instagram', expect: [] },
    { q: 'reverse the 2nd clip', expect: [] },
    { q: 'add a fade out at the end', expect: [] },
    { q: 'crop it to a square', expect: [] },
    { q: 'blur the face in clip 3', expect: [] },
    { q: 'turn the audio down on clip 2', expect: [] },
  ]),
  ...c('vague', [
    { previous: 'slow down the 2nd clip', q: 'mute that one too', expect: ['clip_mute'] },
    {
      previous: 'speed up the last clip',
      q: 'and move that clip to the start',
      expect: ['clip_to_start'],
      forbid: ['best_first'],
    },
    {
      previous: 'mute clip 3',
      q: 'slow that one down too',
      expect: ['clip_slower'],
      forbid: ['speed', 'calm'],
    },
    { q: 'delete the last pic', expect: ['remove_clip'], forbid: ['remove_text'] },
    { q: 'remove the text', expect: ['remove_text'], forbid: ['captions', 'remove_clip'] },
    { q: 'make the text a bit smaller', expect: ['smaller_captions'] },
    { q: 'move the text up', expect: ['move_text'] },
    {
      q: 'get rid of that text at the end',
      expect: ['remove_text'],
      forbid: ['remove_clip', 'cut_end'],
    },
    { q: 'the first pic is too long', expect: ['clip_trim'], forbid: ['shorter'] },
    { q: 'swap the music for something lofi', expect: ['music'] },
  ]),
  ...c('multi', [
    {
      q: 'cut the first 2 secs then add a title saying Summer Vibes and make the music quieter',
      expect: ['cut_start', 'add_text', 'music_quieter'],
      forbid: ['length', 'music'],
    },
    {
      q: 'add captions, remove the ums and make it brighter',
      expect: ['captions', 'fillers', 'brighter'],
    },
    {
      q: 'trim the last 3 seconds and sync it to the beat',
      expect: ['cut_end', 'beats'],
      forbid: ['length'],
    },
    {
      q: 'mute clip 2, speed up clip 4 and put the best shot first',
      expect: ['clip_mute', 'clip_faster', 'best_first'],
    },
    {
      q: 'make it more cinematic then add text "the end" at the end',
      expect: ['cinematic', 'add_text'],
    },
    {
      q: 'remove the 3rd clip then make the music louder',
      expect: ['remove_clip', 'music_louder'],
      forbid: ['music'],
    },
    {
      q: 'first cut out the pauses, then translate the captions to hindi',
      expect: ['silences', 'translate'],
    },
    {
      q: 'add a title saying Day 1 in Goa and then cut the last second',
      expect: ['add_text', 'cut_end'],
      forbid: ['length'],
    },
    {
      q: 'make it 30 seconds, add subs and swap the song for something upbeat',
      expect: ['length', 'captions', 'music'],
    },
    {
      q: 'speed up the whole thing and add captions',
      expect: ['speed', 'captions'],
      forbid: ['clip_speed', 'clip_faster'],
    },
  ]),
  ...c('correction', [
    { q: 'no I meant the second one', expect: ['correct'] },
    { q: 'nope, the 3rd clip', expect: ['correct'] },
    { q: 'not that one, the last one', expect: ['correct'] },
    { q: 'oops i meant brighter', expect: ['correct', 'brighter'], forbid: ['darker'] },
    { q: 'i meant clip 4', expect: ['correct'] },
    { q: 'wrong clip, the first one', expect: ['correct'] },
    {
      q: 'sorry i meant slow down clip 2, not clip 3',
      expect: ['correct', 'clip_slower'],
      forbid: ['clip_faster'],
    },
    { q: 'i meant to say make it shorter', expect: ['shorter'], forbid: ['correct'] },
    { q: 'no, make it darker', expect: ['darker'], forbid: ['correct', 'brighter'] },
  ]),
  ...c('undo', [
    { q: 'ctrl z', expect: ['undo'] },
    { q: 'nvm', expect: ['undo'] },
    { q: 'put it back how it was', expect: ['undo'] },
    { q: 'undo the last 2 changes', expect: ['undo'] },
    { q: 'that looks worse, go back', expect: ['undo'] },
    { q: 'redo', expect: ['redo'] },
    { q: 'bring it back', expect: ['redo'] },
    { q: 'undo undo', expect: ['redo'] },
    { q: 'actually i liked it, redo', expect: ['redo'] },
    { q: 'start from scratch', expect: ['revert'] },
    { q: 'go back to the original version', expect: ['revert'] },
  ]),
  ...c('audio', [
    { q: 'make the music louder', expect: ['music_louder'], forbid: ['music'] },
    { q: 'the music is way too loud', expect: ['music_quieter'], forbid: ['music'] },
    { q: 'turn the bgm down a bit', expect: ['music_quieter'], forbid: ['music'] },
    { q: "can't hear the song at all", expect: ['music_louder'], forbid: ['music'] },
    {
      q: "sync cuts to the beat, don't change the song",
      expect: ['beats'],
      forbid: ['music', 'silences'],
    },
    { q: 'make it cinematic but keep the song', expect: ['cinematic'], forbid: ['music'] },
    { q: 'lower the music under my voice', expect: ['music_duck'], forbid: ['music'] },
    {
      q: 'add captions but keep the pauses',
      expect: ['captions'],
      forbid: ['silences'],
    },
  ]),
  ...c('existing', [
    { q: 'add a transition between the clips', expect: ['transitions'] },
    { q: 'change the text it added', expect: ['edit_text'], forbid: ['add_text'] },
    { q: 'change the text to Goa 2026', expect: ['edit_text'], forbid: ['add_text'] },
    { q: 'chnage the titel to day 1 in goa', expect: ['edit_text'], forbid: ['add_text'] },
    { q: 'the title should say Weekend in Goa', expect: ['edit_text'], forbid: ['add_text'] },
    { q: 'the song you picked is bad', expect: ['music'], forbid: ['music_louder'] },
    { q: 'i hate this song, use another one', expect: ['music'] },
    { q: 'less transitions', expect: ['transitions'] },
    { q: 'too many transitions bro', expect: ['transitions'] },
    { q: 'no transitions, just hard cuts', expect: ['transitions'] },
    { q: 'add some smooth transitions', expect: ['transitions'] },
    { q: 'undo the zoom on pic 3', expect: ['remove_zoom'], forbid: ['zoom', 'undo'] },
    { q: 'remove the zoom', expect: ['remove_zoom'], forbid: ['zoom'] },
    { q: 'stop zooming on the photos', expect: ['remove_zoom'], forbid: ['zoom'] },
    { q: 'the zoom is too much, makes me dizzy', expect: ['remove_zoom'], forbid: ['zoom'] },
    {
      q: 'remove the transitions and make it brighter',
      expect: ['transitions', 'brighter'],
    },
    {
      q: 'change the title to Goa diaries and make the music quieter',
      expect: ['edit_text', 'music_quieter'],
      forbid: ['music'],
    },
  ]),
]
