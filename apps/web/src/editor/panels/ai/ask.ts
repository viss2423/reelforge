/**
 * "Ask Magic…": turns a short request ("cut the pauses", "add music") into the Magic tool
 * that does it. Plain keyword matching on the device — nothing is sent anywhere.
 */
import { normalizeRequest } from '@reelforge/core'

/** Magic tool ids (a superset of the AI task ids: some tiles open another panel). */
export type MagicToolId =
  | 'captions'
  | 'silence'
  | 'copy'
  | 'beats'
  | 'reframe'
  | 'removebg'
  | 'voice'
  | 'highlights'
  | 'fillers'
  | 'scenes'
  | 'emphasis'
  | 'magic'
  | 'zoom'
  | 'translate'
  | 'shorts'
  | 'transcript'

export type AskRoute =
  { kind: 'tool'; id: MagicToolId } | { kind: 'autoedit' } | { kind: 'music' } | { kind: 'unknown' }

/** First match wins, so the specific phrases come before the broad ones. */
const RULES: ReadonlyArray<readonly [RegExp, AskRoute]> = [
  [
    /\b(emoji|emphas|key ?words?|chapters?|improve.*captions?|captions?.*(pop|better))/,
    { kind: 'tool', id: 'emphasis' },
  ],
  [/\b(fillers?|um+s?|uh+s?|erm)\b/, { kind: 'tool', id: 'fillers' }],
  [/\b(silen|pauses?|dead air|gaps?|quiet)/, { kind: 'tool', id: 'silence' }],
  [
    /\b(hooks?|hashtags?|post caption|caption for|write|copy|title)\b/,
    { kind: 'tool', id: 'copy' },
  ],
  [/\b(captions?|subtitles?|subs|transcri)/, { kind: 'tool', id: 'captions' }],
  [/\b(beats?|rhythm|sync)\b/, { kind: 'tool', id: 'beats' }],
  [/\b(music|song|sound ?track|track)\b/, { kind: 'music' }],
  [/\b(reframe|landscape|vertical|9:16|portrait|follow)/, { kind: 'tool', id: 'reframe' }],
  // "Background noise/music" is audio, not the picture behind the subject.
  [
    /\b(background|bg)\b(?! ?(noise|sound|hum|hiss|music|audio|chatter|voices?))|\b(green ?screen|cut ?out|remove .*behind)/,
    { kind: 'tool', id: 'removebg' },
  ],
  [/\b(noise|voice|audio|hum|wind|clean)/, { kind: 'tool', id: 'voice' }],
  [/\b(best|highlights?|moments?|shorter|shorten)/, { kind: 'tool', id: 'highlights' }],
  [/\b(scenes?|shots?|split)/, { kind: 'tool', id: 'scenes' }],
  [/\b(quick|one tap|clean ?up|tidy)/, { kind: 'tool', id: 'magic' }],
  [/\b(reel|auto ?edit|edit (it|this|my)|make (it|a|me)|finish)/, { kind: 'autoedit' }],
]

export const routeAsk = (text: string): AskRoute => {
  // Typos and shorthand read as meant ("remvoe silnces"), like the keyword parsers.
  const q = ` ${normalizeRequest(text)} `
  if (q.trim() === '') return { kind: 'unknown' }
  for (const [re, route] of RULES) if (re.test(q)) return route
  return { kind: 'unknown' }
}

const STYLE_WORDS =
  /\b(fonts?|colou?rs?|yellow|red|blue|green|white|black|pink|purple|orange|gold|bold|italic|outline|shadow)\b/
const TEXT_WORDS = /\b(captions?|subtitles?|subs|text|titles?|words?|fonts?)\b/

/**
 * Asks that chat and the Ask bar cannot do but a manual tool does: what can't be done by
 * asking, and where it is done. First match wins. (AI tools are found by `routeAsk`.)
 */
const MANUAL_TOOLS: ReadonlyArray<readonly [(q: string) => boolean, string, string]> = [
  [(q) => /\b(stickers?|gifs?|emojis?)\b/.test(q), 'add stickers', 'the Stickers tool does'],
  [
    (q) => STYLE_WORDS.test(q) && TEXT_WORDS.test(q),
    'change fonts or text colours',
    'the Captions panel does for captions, and Text for titles',
  ],
  [
    (q) => /\b(volume|louder|quieter|unmute|turn (it |the \w+ )?(up|down))\b/.test(q),
    'change the volume',
    'select the clip (or the music) and use Volume',
  ],
  [(q) => /\btransitions?\b/.test(q), 'add transitions', 'select a clip and use Transition'],
  [(q) => /\bfade/.test(q), 'add fades', 'select the clip and use Fade'],
  [
    (q) => /\b(reverse|backwards?|rewind)\b/.test(q),
    'play a clip backwards',
    'select it and use Reverse',
  ],
  [(q) => /\bcrop/.test(q), 'crop', 'select the clip and use Transform'],
  [
    (q) =>
      /\b(extend|lengthen|longer)\b.*\b(clip|shot|scene)\b|\b(clip|shot|scene)\b.*\b(extend|lengthen|longer)\b/.test(
        q,
      ),
    'make one clip longer',
    'drag its edge on the timeline',
  ],
  [
    (q) =>
      !/\b(captions?|hashtags?|title|hook)\b/.test(q) &&
      /\b(post|upload|share|publish|tiktok|instagram|insta|youtube)\b/.test(q),
    'post the reel',
    'export it (top right) and share the file',
  ],
]

/** The manual tool for a request that asking cannot do, or undefined. */
export const manualTool = (request: string): { what: string; how: string } | undefined => {
  const q = request.toLowerCase().replace(/[’']/g, "'")
  const hit = MANUAL_TOOLS.find(([fits]) => fits(q))
  return hit ? { what: hit[1], how: hit[2] } : undefined
}

/** Tile names in the AI panel, for replies that point at a tool. */
export const MAGIC_TOOL_LABELS: Readonly<Record<MagicToolId, string>> = {
  captions: 'Auto captions',
  silence: 'Remove silences',
  copy: 'Hook & caption',
  beats: 'Beat sync',
  reframe: 'Auto reframe',
  removebg: 'Remove background',
  voice: 'Clean audio',
  highlights: 'Best moments',
  fillers: 'Remove filler words',
  scenes: 'Split scenes',
  emphasis: 'Highlight key words',
  magic: 'Quick clean',
  zoom: 'Auto zoom',
  translate: 'Translate',
  shorts: 'Shorts',
  transcript: 'Transcript',
}
