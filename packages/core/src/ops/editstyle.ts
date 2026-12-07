/**
 * Edit styles for Auto edit: how a style cuts (shot lengths per music energy), moves photos,
 * uses transitions, effects and text. Pure data; `autoedit.ts` applies it with a seed.
 */
import type { Easing, TransitionType, Us } from '../schema.ts'

export type EditStyleId = 'energetic' | 'cinematic' | 'chill' | 'story'

export const EDIT_STYLE_IDS: readonly EditStyleId[] = ['energetic', 'cinematic', 'chill', 'story']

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
  transitions: {
    /** Palette, most typical first. */
    types: readonly TransitionType[]
    duration: Us
    /** At most one transition per this many cuts. */
    every: number
    max: number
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
  }
  /** Flash + shake on the drop. */
  dropHit: boolean
  /** Soft glow on the hero shot. */
  heroGlow: boolean
  /** Kicker lines across the reel (when there are no captions). */
  kickers: number
  /** Ending lines used when the language model wrote none. */
  endings: readonly string[]
}

const SEC = 1_000_000

export const EDIT_STYLES: Readonly<Record<EditStyleId, EditStyle>> = {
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
  },
  cinematic: {
    id: 'cinematic',
    label: 'Cinematic',
    blurb: 'Long holds, slow camera moves, dips on the phrase',
    bpm: 88,
    beats: { low: [8, 6, 8], mid: [4, 8, 6], high: [4, 4, 8] },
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
    transitions: { types: ['dissolve', 'fade', 'smoothup'], duration: 500_000, every: 3, max: 2 },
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
    transitions: { types: ['fade', 'smoothleft'], duration: 400_000, every: 4, max: 1 },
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
  },
}

/** Old vibe ids (trends links, saved prefs) → edit style. */
const ALIASES: Readonly<Record<string, EditStyleId>> = {
  aesthetic: 'chill',
  fun: 'energetic',
  talking: 'story',
}

export function editStyle(id: string | undefined): EditStyle {
  const key = (id ?? '') as EditStyleId
  return EDIT_STYLES[key] ?? EDIT_STYLES[ALIASES[id ?? ''] ?? 'energetic']
}
