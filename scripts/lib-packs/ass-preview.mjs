/** Text and caption styles → ASS for pack thumbnails, through core's own generator. */
import {
  buildAss,
  Captions,
  createProject,
  TextClip,
  TextStyle,
  Track,
} from '../../packages/core/src/index.ts'

const blank = () => createProject({ id: 'thumb', name: 'thumb', now: '2026-01-01T00:00:00.000Z' })

/**
 * ASS document showing `text` in `style`, centred at canvas y.
 * @param {import('../../packages/core/src/schema.ts').TextStyle} style
 * @param {string} text
 * @param {number} [y]
 */
export function textPreviewAss(style, text, y = 960) {
  const p = blank()
  const clip = TextClip.parse({
    id: 't',
    type: 'text',
    start: 0,
    duration: 5_000_000,
    text,
    style: TextStyle.parse(style),
  })
  clip.transform.y.value = y
  p.tracks.push(Track.parse({ id: 'text', kind: 'text', name: 'Text', clips: [clip] }))
  return buildAss(p, { resolveAnimation: () => undefined })
}

const SAMPLE_WORDS = 'this is how your captions look on every reel'.split(' ')
/** Index of the "keyword" coloured by emphasizeKeywords. */
const KEYWORD = 4

/**
 * ASS document showing a caption style mid-sentence: the second word is the active one and a
 * keyword is coloured when the style emphasises keywords.
 * @param {import('../../packages/core/src/schema.ts').CaptionStyle} style
 */
export function captionPreviewAss(style) {
  const perBlock = Math.min(SAMPLE_WORDS.length, style.maxWordsPerLine * style.maxLines)
  // Single-word modes show the active word alone; everything else shows a block.
  const start = perBlock === 1 ? KEYWORD : style.maxWordsPerLine >= 5 ? 0 : 3
  const words = SAMPLE_WORDS.slice(start, start + perBlock)
  // Typewriter reveals up to the active word, so give it a few words to show.
  const active = Math.min(words.length - 1, style.mode === 'typewriter' ? 3 : 1)
  // A still shows the active word after its pop or bounce.
  const still = { pop: 'word-by-word', bounce: 'karaoke' }
  const p = blank()
  p.captions = Captions.parse({
    enabled: true,
    style: { ...style, mode: still[style.mode] ?? style.mode },
    words: words.map((text, i) => ({
      id: `w${i}`,
      text,
      start: i <= active ? 0 : 500_000 + i,
      end: i <= active ? 1 : 600_000 + i,
      ...(start + i === KEYWORD ? { emphasis: true } : {}),
    })),
  })
  return buildAss(p, { resolveAnimation: () => undefined })
}
