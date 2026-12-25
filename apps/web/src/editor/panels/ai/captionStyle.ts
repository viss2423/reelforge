import type { CaptionStyle } from '@reelforge/core'

/** Schema-default caption look (used when no pack style is available). */
export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  base: {
    fontFamily: 'Montserrat',
    fontWeight: 800,
    italic: false,
    fontSize: 72,
    color: '#FFFFFF',
    strokeColor: '#000000',
    strokeWidth: 6,
    shadowColor: '#00000099',
    shadowBlur: 0,
    shadowX: 0,
    shadowY: 4,
    backgroundPadding: 16,
    backgroundRadius: 12,
    align: 'center',
    letterSpacing: 0,
    lineHeight: 1.1,
    uppercase: false,
    maxWidth: 900,
  },
  activeColor: '#FFE400',
  activeScale: 1.15,
  mode: 'karaoke',
  maxWordsPerLine: 3,
  maxLines: 1,
  y: 1300,
  emphasizeKeywords: true,
  keywordColor: '#00E5FF',
}
