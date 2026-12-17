/**
 * Edit styles for Auto edit: how a style cuts (shot lengths per music energy), moves photos,
 * uses transitions, effects and text. Pure data; `autoedit.ts` applies it with a seed.
 */
import type { Adjustments, Easing, TransitionType, Us } from '../schema.ts'
import type { PhotoMove } from './kenburns.ts'

export type EditStyleId =
  | 'natural'
  | 'energetic'
  | 'hype'
  | 'beatdrop'
  | 'cinematic'
  | 'travel'
  | 'vlog'
  | 'aesthetic'
  | 'chill'
  | 'retro'
  | 'minimal'
  | 'story'

/** Default first, followed by the more stylised choices. */
export const EDIT_STYLE_IDS: readonly EditStyleId[] = [
  'natural',
  'energetic',
  'cinematic',
  'hype',
  'beatdrop',
  'travel',
  'vlog',
  'aesthetic',
  'chill',
  'retro',
  'minimal',
  'story',
]

/**
 * Transition families. `fast`: whips, flashes, glitches (only on phrase changes and drops);
 * `soft`: fades and dissolves; `slide`: directional pushes from place to place.
 */
export type TransitionFeel = 'fast' | 'soft' | 'slide'

export interface EditStyle {
  id: EditStyleId
  label: string
  /** One short line for pickers. */
  blurb: string
  /** Tempo of the virtual beat grid when there is no music. */
  bpm: number
  /** Beats per shot to choose from, by music energy band. */
  beats: { low: readonly number[]; mid: readonly number[]; high: readonly number[] }
  /** Shot length bounds. */
  minShot: Us
  maxShot: Us
  /** First shot (the hook) holds at least / at most this long so the hook can be read. */
  hookMin: Us
  hookMax: Us
  /** Ending snaps to a phrase of this many bars (falls back to a bar). */
  phraseBars: number
  /** Chance that a high-energy shot becomes a punch-in double cut on the beat. */
  punchCut: number
  /**
   * Seconds per shot a few photos are cut at: they come back for a second, faster round
   * instead of each being held to fill the time. Absent: every photo is shown once.
   */
  encore?: number
  transitions: {
    /** Palette, most typical first. */
    types: readonly TransitionType[]
    duration: Us
    /** At most one transition per this many cuts. */
    every: number
    max: number
    /** The family: a pack's preferred transition is used only when it belongs to it. */
    feel: TransitionFeel
    /** Only phrase changes and energy jumps earn a transition (a bar alone does not). */
    phrasesOnly: boolean
  }
  motion: {
    /** Zoom change per second of shot (speed tied to shot length). */
    zoomRate: number
    zoomMin: number
    zoomMax: number
    /** Pan travel in canvas px per second. */
    panRate: number
    easing: Easing
    /** Chance of a punch-in on a downbeat inside a shot. */
    punch: number
    /** The style's move vocabulary (moves that suit the photo, limited to these). */
    moves?: readonly PhotoMove[]
  }
  /** Flash + shake on the drop. */
  dropHit: boolean
  /** Soft glow on the hero shot. */
  heroGlow: boolean
  /** Kicker lines across the reel (when there are no captions). */
  kickers: number
  /** Ending lines used when the language model wrote none. */
  endings: readonly string[]
  /** How the style sets its text (on top of the pack preset's font and colours). */
  text: {
    /** Multiplier on the role size ranges (`TEXT_ROLES`). */
    size: number
    /** Forced casing: `upper` sets uppercase, `lower` lowercases; absent keeps the preset's. */
    case?: 'upper' | 'lower'
    /** Extra tracking (px), for airy title cards. */
    letterSpacing?: number
    /** Typeface the style is known by (a bundled family); absent keeps the preset's. */
    font?: string
    fontWeight?: number
    italic?: boolean
    /** Text colour override (e.g. a warm film cream). */
    color?: string
    /** A solid box behind the text (the platform-native "classic" text look). */
    box?: { color: string; text: string }
    /** Soft shadow with a thin outline for contrast on bright footage. */
    softShadow?: boolean
    /** Preferred centre heights (canvas px) of the hook, kicker lines and the ending. */
    hookY: number
    lineY: number
    endY: number
  }
  /** Light grade on top of the look filter (clips the user already graded keep theirs). */
  grade: Partial<Adjustments>
}

const SEC = 1_000_000

export const EDIT_STYLES: Readonly<Record<EditStyleId, EditStyle>> = {
  natural: {
    id: 'natural',
    label: 'Natural',
    blurb: 'Clean cuts, gentle photo movement and original colours. No added slogans.',
    bpm: 104,
    beats: { low: [6, 8], mid: [3, 4, 4, 6], high: [2, 3, 4] },
    minShot: 1.1 * SEC,
    maxShot: 4.2 * SEC,
    hookMin: 1.65 * SEC,
    hookMax: 3 * SEC,
    phraseBars: 4,
    punchCut: 0,
    transitions: {
      types: ['fade'],
      duration: 300_000,
      every: 4,
      max: 2,
      feel: 'soft',
      phrasesOnly: true,
    },
    motion: {
      zoomRate: 0.018,
      zoomMin: 0.008,
      zoomMax: 0.055,
      panRate: 23,
      easing: 'linear',
      punch: 0,
    },
    dropHit: false,
    heroGlow: false,
    kickers: 1,
    endings: [],
    text: {
      size: 0.72,
      font: 'Inter',
      fontWeight: 600,
      softShadow: true,
      hookY: 1280,
      lineY: 1320,
      endY: 1320,
    },
    grade: {},
  },
  energetic: {
    id: 'energetic',
    label: 'Energetic',
    blurb: 'Fast cuts on the beat, punch-ins, a hit on the drop',
    bpm: 124,
    beats: { low: [4, 6, 8], mid: [2, 4, 4, 6], high: [2, 2, 4] },
    minShot: 450_000,
    maxShot: 2.6 * SEC,
    hookMin: 1.4 * SEC,
    hookMax: 2.6 * SEC,
    phraseBars: 4,
    punchCut: 0.45,
    transitions: {
      types: ['whip', 'zoomin', 'flash', 'spin'],
      duration: 260_000,
      every: 4,
      max: 3,
      feel: 'fast',
      phrasesOnly: true,
    },
    motion: {
      zoomRate: 0.07,
      zoomMin: 0.06,
      zoomMax: 0.16,
      panRate: 110,
      easing: 'easeOut',
      punch: 0.35,
    },
    dropHit: true,
    heroGlow: false,
    kickers: 2,
    endings: ['wait for part 2', 'follow for more', 'run it back'],
    // Loud and upper-centre, like a thumb-stopping hook.
    text: {
      size: 1,
      case: 'upper',
      color: '#FFFFFF',
      softShadow: true,
      hookY: 620,
      lineY: 1180,
      endY: 1040,
    },
    grade: { contrast: 8, vibrance: 12, highlights: -6 },
  },
  cinematic: {
    id: 'cinematic',
    label: 'Cinematic',
    blurb: 'Long holds, slow camera moves, dips on the phrase',
    bpm: 88,
    beats: { low: [8, 8, 4], mid: [4, 8], high: [4, 4, 8] },
    minShot: 1.4 * SEC,
    maxShot: 5 * SEC,
    hookMin: 2 * SEC,
    hookMax: 3.6 * SEC,
    phraseBars: 4,
    punchCut: 0,
    transitions: {
      types: ['fadeblack', 'dissolve', 'hblur'],
      duration: 700_000,
      every: 3,
      max: 2,
      feel: 'soft',
      phrasesOnly: false,
    },
    motion: {
      zoomRate: 0.035,
      zoomMin: 0.05,
      zoomMax: 0.15,
      panRate: 45,
      easing: 'linear',
      punch: 0,
    },
    dropHit: false,
    heroGlow: false,
    kickers: 1,
    endings: ['save this one', 'some places stay with you', 'keep this for later'],
    // A quiet, tracked-out title card in the lower third.
    text: { size: 0.8, letterSpacing: 3, hookY: 1180, lineY: 1240, endY: 980 },
    grade: { contrast: 10, saturation: -12, highlights: -12, vignette: 30 },
  },
  chill: {
    id: 'chill',
    label: 'Chill',
    blurb: 'Soft pacing, gentle drifts, crossfades',
    bpm: 96,
    beats: { low: [8, 4], mid: [4, 8, 4], high: [4, 4, 2] },
    minShot: 1.1 * SEC,
    maxShot: 4 * SEC,
    hookMin: 1.8 * SEC,
    hookMax: 3.2 * SEC,
    phraseBars: 4,
    punchCut: 0,
    transitions: {
      types: ['dissolve', 'fade', 'smoothup'],
      duration: 500_000,
      every: 3,
      max: 2,
      feel: 'soft',
      phrasesOnly: false,
    },
    motion: {
      zoomRate: 0.03,
      zoomMin: 0.05,
      zoomMax: 0.12,
      panRate: 40,
      easing: 'easeInOut',
      punch: 0,
    },
    dropHit: false,
    heroGlow: true,
    kickers: 2,
    endings: ['save for a slow day', 'little moments', 'more of this soon'],
    // Soft lowercase lines, mid-frame.
    text: { size: 0.86, case: 'lower', hookY: 780, lineY: 1200, endY: 960 },
    grade: { brightness: 4, contrast: -10, saturation: -8, temperature: 8, shadows: 10 },
  },
  story: {
    id: 'story',
    label: 'Story',
    blurb: 'Clear beginning to end, cuts on the bar, captions first',
    bpm: 100,
    beats: { low: [8, 4], mid: [4, 8], high: [4] },
    minShot: 1.2 * SEC,
    maxShot: 4.5 * SEC,
    hookMin: 1.8 * SEC,
    hookMax: 3.4 * SEC,
    phraseBars: 4,
    punchCut: 0,
    transitions: {
      types: ['fade', 'smoothleft'],
      duration: 400_000,
      every: 4,
      max: 1,
      feel: 'soft',
      phrasesOnly: false,
    },
    motion: {
      zoomRate: 0.035,
      zoomMin: 0.05,
      zoomMax: 0.13,
      panRate: 50,
      easing: 'linear',
      punch: 0,
    },
    dropHit: false,
    heroGlow: false,
    kickers: 1,
    endings: ['follow for part 2', 'the end (for now)', 'more soon'],
    // Plain and legible, the hook high like a title.
    text: { size: 0.92, hookY: 560, lineY: 1220, endY: 1100 },
    grade: { contrast: 4, vibrance: 8 },
  },
  hype: {
    id: 'hype',
    label: 'Hype',
    blurb: 'Rapid-fire cuts on every beat, punch-ins and glitch hits',
    bpm: 140,
    // One- and two-beat shots when the track is loud: the fastest pacing of any style.
    beats: { low: [4, 2, 4], mid: [2, 2, 1], high: [1, 1, 2] },
    minShot: 280_000,
    maxShot: 1.8 * SEC,
    hookMin: 1.2 * SEC,
    hookMax: 2 * SEC,
    phraseBars: 4,
    punchCut: 0.6,
    encore: 0.9,
    transitions: {
      types: ['glitch', 'whip', 'flash', 'zoomin'],
      duration: 200_000,
      every: 5,
      max: 3,
      feel: 'fast',
      phrasesOnly: true,
    },
    motion: {
      zoomRate: 0.11,
      zoomMin: 0.08,
      zoomMax: 0.2,
      panRate: 170,
      easing: 'easeOut',
      punch: 0.5,
      moves: ['in', 'out', 'left', 'right'],
    },
    dropHit: true,
    heroGlow: false,
    kickers: 3,
    endings: ['run it back', 'turn it up', 'again?'],
    // Huge condensed caps dead-centre, like a hype trailer.
    text: {
      size: 1.12,
      case: 'upper',
      font: 'Anton',
      color: '#FFE14D',
      softShadow: true,
      hookY: 760,
      lineY: 960,
      endY: 900,
    },
    // Punchy but clean: contrast from the shadows, highlights held back, no sharpening halos.
    grade: { contrast: 10, saturation: 2, vibrance: 10, shadows: -6, highlights: -10 },
  },
  beatdrop: {
    id: 'beatdrop',
    label: 'Beat drop',
    blurb: 'Long holds while it builds, then a burst of cuts and a flash on the drop',
    bpm: 128,
    // The widest gap between calm and loud: 8-beat holds, then 1–2 beat cuts.
    beats: { low: [8, 8, 4], mid: [4, 4, 2], high: [1, 2, 1, 2] },
    minShot: 300_000,
    maxShot: 4.2 * SEC,
    hookMin: 2 * SEC,
    hookMax: 3.6 * SEC,
    phraseBars: 4,
    punchCut: 0.5,
    encore: 1.3,
    transitions: {
      types: ['flash', 'zoomin', 'spin'],
      duration: 240_000,
      every: 4,
      max: 2,
      feel: 'fast',
      phrasesOnly: true,
    },
    motion: {
      zoomRate: 0.05,
      zoomMin: 0.06,
      zoomMax: 0.2,
      panRate: 70,
      easing: 'easeIn',
      punch: 0.45,
      moves: ['in', 'left', 'right', 'out'],
    },
    dropHit: true,
    heroGlow: false,
    kickers: 1,
    endings: ['wait for it', 'drop count: 1', 'volume up'],
    // Tall tracked caps, mid-frame where the drop lands.
    text: {
      size: 1.06,
      case: 'upper',
      font: 'Bebas Neue',
      letterSpacing: 3,
      hookY: 880,
      lineY: 1000,
      endY: 900,
    },
    grade: { contrast: 10, vibrance: 8, shadows: -8, highlights: -6 },
  },
  travel: {
    id: 'travel',
    label: 'Travel',
    blurb: 'Sweeping pans, whips from place to place, bold tracked titles',
    bpm: 118,
    beats: { low: [4, 8], mid: [4, 2, 4], high: [2, 4, 2] },
    minShot: 700_000,
    maxShot: 3.2 * SEC,
    hookMin: 1.8 * SEC,
    hookMax: 3.2 * SEC,
    phraseBars: 4,
    punchCut: 0.15,
    transitions: {
      types: ['whip', 'smoothleft', 'smoothright', 'zoomin'],
      duration: 320_000,
      every: 3,
      max: 3,
      feel: 'slide',
      phrasesOnly: false,
    },
    motion: {
      zoomRate: 0.045,
      zoomMin: 0.05,
      zoomMax: 0.14,
      panRate: 140,
      easing: 'easeInOut',
      punch: 0.1,
      // Mostly camera travel: pans first, a slow push now and then.
      moves: ['left', 'right', 'up', 'down', 'in'],
    },
    dropHit: false,
    heroGlow: false,
    kickers: 2,
    endings: ['save this for your next trip', 'where to next?', 'take me back'],
    // The classic travel title: wide-tracked condensed caps in the upper third.
    text: {
      size: 1.04,
      case: 'upper',
      font: 'Bebas Neue',
      letterSpacing: 8,
      hookY: 600,
      lineY: 1200,
      endY: 960,
    },
    grade: { vibrance: 26, saturation: 6, contrast: 10, temperature: 6, highlights: -8 },
  },
  vlog: {
    id: 'vlog',
    label: 'Vlog',
    blurb: 'Day-in-my-life: steady cuts, quick slides, boxed native-style text',
    bpm: 110,
    beats: { low: [4, 8], mid: [4, 4, 2], high: [2, 4] },
    minShot: 800_000,
    maxShot: 3 * SEC,
    hookMin: 1.6 * SEC,
    hookMax: 3 * SEC,
    phraseBars: 4,
    punchCut: 0.15,
    transitions: {
      types: ['slideleft', 'smoothleft', 'whip'],
      duration: 300_000,
      every: 4,
      max: 2,
      feel: 'slide',
      phrasesOnly: false,
    },
    motion: {
      zoomRate: 0.04,
      zoomMin: 0.04,
      zoomMax: 0.1,
      panRate: 60,
      easing: 'easeOut',
      punch: 0.15,
      moves: ['in', 'left', 'right', 'out'],
    },
    dropHit: false,
    heroGlow: false,
    // Little time-stamp style notes across the day.
    kickers: 3,
    endings: ['that was my day', 'see you tomorrow', 'come along next time'],
    // White box, dark sentence-case text: the platform's own "classic" text.
    text: {
      size: 0.72,
      font: 'Inter',
      fontWeight: 700,
      box: { color: '#FFFFFF', text: '#111111' },
      hookY: 700,
      lineY: 1180,
      endY: 1000,
    },
    grade: { temperature: 8, vibrance: 12, contrast: 6, shadows: 6 },
  },
  aesthetic: {
    id: 'aesthetic',
    label: 'Aesthetic',
    blurb: 'Airy and soft: slow drifts, white dissolves, small italic serif',
    bpm: 84,
    beats: { low: [8, 8], mid: [8, 4], high: [4, 4, 8] },
    minShot: 1.6 * SEC,
    maxShot: 4.5 * SEC,
    hookMin: 2.2 * SEC,
    hookMax: 3.8 * SEC,
    phraseBars: 4,
    punchCut: 0,
    transitions: {
      // Soft blends only: a dip to white reads as a blank frame.
      types: ['dissolve', 'hblur', 'smoothup'],
      duration: 800_000,
      every: 3,
      max: 2,
      feel: 'soft',
      phrasesOnly: false,
    },
    motion: {
      zoomRate: 0.025,
      zoomMin: 0.04,
      zoomMax: 0.1,
      panRate: 30,
      easing: 'easeInOut',
      punch: 0,
      moves: ['in', 'up', 'out', 'down'],
    },
    dropHit: false,
    heroGlow: true,
    kickers: 1,
    endings: ['soft days', 'romanticise the little things', 'slow living'],
    text: {
      size: 0.8,
      case: 'lower',
      font: 'Playfair Display',
      italic: true,
      letterSpacing: 1,
      softShadow: true,
      hookY: 860,
      lineY: 1240,
      endY: 960,
    },
    // Bright, low-contrast, a touch pink: the pastel "aesthetic" look.
    grade: {
      brightness: 8,
      exposure: 4,
      contrast: -14,
      saturation: -14,
      highlights: -10,
      shadows: 18,
      temperature: -4,
      tint: 4,
    },
  },
  retro: {
    id: 'retro',
    label: 'Retro',
    blurb: 'Film look: warm faded grade, grain, soft dissolves, cream type',
    bpm: 96,
    beats: { low: [8, 4], mid: [4, 4, 8], high: [2, 4] },
    minShot: 1 * SEC,
    maxShot: 3.6 * SEC,
    hookMin: 1.8 * SEC,
    hookMax: 3.2 * SEC,
    phraseBars: 4,
    punchCut: 0,
    transitions: {
      types: ['dissolve', 'fade', 'fadeblack'],
      duration: 450_000,
      every: 3,
      max: 2,
      feel: 'soft',
      phrasesOnly: false,
    },
    motion: {
      zoomRate: 0.03,
      zoomMin: 0.05,
      zoomMax: 0.12,
      panRate: 35,
      easing: 'linear',
      punch: 0,
      moves: ['in', 'out', 'left', 'right'],
    },
    dropHit: false,
    heroGlow: true,
    kickers: 1,
    endings: ['shot on memories', 'the good old days', 'rewind'],
    // A film title in the lower third: cream, condensed, tracked.
    text: {
      size: 0.86,
      case: 'upper',
      font: 'Oswald',
      letterSpacing: 4,
      color: '#FFE6B8',
      hookY: 1280,
      lineY: 1260,
      endY: 1000,
    },
    // Faded blacks, warm cast, muted colour, grain and a vignette.
    grade: {
      contrast: -8,
      saturation: -20,
      temperature: 14,
      tint: 3,
      highlights: -18,
      shadows: 20,
      grain: 40,
      vignette: 35,
    },
  },
  minimal: {
    id: 'minimal',
    label: 'Minimal',
    blurb: 'Clean hard cuts on the bar, barely-there motion, small neat type',
    bpm: 100,
    beats: { low: [8], mid: [4, 8], high: [4] },
    minShot: 1.4 * SEC,
    maxShot: 4 * SEC,
    hookMin: 2 * SEC,
    hookMax: 3.4 * SEC,
    phraseBars: 4,
    punchCut: 0,
    // Hard cuts only.
    transitions: {
      types: [],
      duration: 0,
      every: 4,
      max: 0,
      feel: 'soft',
      phrasesOnly: true,
    },
    motion: {
      zoomRate: 0.015,
      zoomMin: 0.03,
      zoomMax: 0.06,
      panRate: 20,
      easing: 'easeInOut',
      punch: 0,
      moves: ['in', 'out'],
    },
    dropHit: false,
    heroGlow: false,
    kickers: 0,
    endings: ['less, but better', 'quiet', 'that is all'],
    text: {
      size: 0.6,
      case: 'lower',
      font: 'Inter',
      fontWeight: 600,
      softShadow: true,
      hookY: 1320,
      lineY: 1320,
      endY: 1320,
    },
    grade: { contrast: 4, saturation: -6 },
  },
}

/** Old vibe ids (trends links, saved prefs) → edit style. */
const ALIASES: Readonly<Record<string, EditStyleId>> = {
  fun: 'energetic',
  talking: 'story',
  fast: 'hype',
  drop: 'beatdrop',
  'beat-drop': 'beatdrop',
  film: 'retro',
  vintage: 'retro',
  clean: 'minimal',
  soft: 'aesthetic',
  'day-in-my-life': 'vlog',
}

export function editStyle(id: string | undefined): EditStyle {
  const key = (id ?? '') as EditStyleId
  return EDIT_STYLES[key] ?? EDIT_STYLES[ALIASES[id ?? ''] ?? 'energetic']
}
