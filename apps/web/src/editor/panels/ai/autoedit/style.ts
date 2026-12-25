/**
 * Vibes: the style presets Auto Edit offers, and how each maps onto the trend packs (caption
 * style, hook text preset, look filter, transitions), music mood/tempo and cut density.
 * The newest matching item from the trends feed wins over the static packs.
 */
import {
  EDIT_STYLES,
  type CaptionStyle,
  type EditStyleId,
  type EffectPreset,
  type FilterRef,
  type MusicMood,
  type TextPreset,
  type TransitionPreset,
  type TransitionType,
  type Us,
} from '@reelforge/core'
import type { Packs } from '../../../../api/schemas.ts'
import { catalog, type CatalogItem } from '../../model/catalog.ts'
import { DEFAULT_CAPTION_STYLE } from '../captionStyle.ts'
import type { Trends } from './ports.ts'

export interface Vibe {
  /** Also the core edit style (`EditStyleId`): how Auto edit cuts, moves and titles. */
  id: EditStyleId
  label: string
  /** One line for pickers. */
  blurb: string
  /** Pack tags this vibe likes. */
  tags: readonly string[]
  /** Music mood and tempo asked of the music library. */
  mood: MusicMood
  bpm: number
  /** Talking footage: cut on every beat / half bar / bar. */
  every: 1 | 2 | 4
  /** Prefer a pack transition for the few transitions the edit uses. */
  transitions: boolean
  /** Look filter strength (0 = no filter). */
  filter: number
}

const vibe = (id: EditStyleId, v: Omit<Vibe, 'id' | 'label' | 'blurb'>): Vibe => ({
  id,
  label: EDIT_STYLES[id].label,
  blurb: EDIT_STYLES[id].blurb,
  ...v,
})

/** The first option is the default for a new edit. */
export const VIBES: readonly Vibe[] = [
  vibe('natural', {
    tags: ['clean', 'subtle', 'simple', 'documentary'],
    mood: 'chill',
    bpm: 104,
    every: 4,
    transitions: false,
    filter: 0,
  }),
  vibe('energetic', {
    tags: ['beat', 'fast', 'energy', 'kinetic', 'bold', 'impact', 'flash', 'zoom', 'whip'],
    mood: 'energetic',
    bpm: 128,
    every: 2,
    transitions: true,
    filter: 0.6,
  }),
  vibe('cinematic', {
    tags: ['cinematic', 'smooth', 'film', 'moody', 'serif', 'blur', 'luxury', 'subtle'],
    mood: 'cinematic',
    bpm: 90,
    every: 4,
    transitions: true,
    filter: 0.8,
  }),
  vibe('hype', {
    tags: ['hype', 'fast', 'beat', 'bold', 'impact', 'glitch', 'energy', 'kinetic', 'vibrant'],
    mood: 'energetic',
    bpm: 140,
    every: 1,
    transitions: true,
    filter: 0.45,
  }),
  vibe('beatdrop', {
    tags: ['beat', 'drop', 'impact', 'zoom', 'bold', 'energy', 'vibrant'],
    mood: 'energetic',
    bpm: 128,
    every: 2,
    transitions: true,
    filter: 0.45,
  }),
  vibe('travel', {
    tags: ['travel', 'cinematic', 'smooth', 'whip', 'bold', 'vibrant', 'adventure'],
    mood: 'inspiring',
    bpm: 118,
    every: 2,
    transitions: true,
    filter: 0.6,
  }),
  vibe('vlog', {
    tags: ['vlog', 'box', 'native', 'clean', 'story', 'warm', 'subtle'],
    mood: 'upbeat',
    bpm: 110,
    every: 2,
    transitions: true,
    filter: 0.4,
  }),
  vibe('aesthetic', {
    tags: ['aesthetic', 'soft', 'pastel', 'serif', 'dreamy', 'lowercase', 'minimal', 'smooth'],
    mood: 'chill',
    bpm: 86,
    every: 4,
    transitions: true,
    filter: 0.6,
  }),
  vibe('chill', {
    tags: ['aesthetic', 'minimal', 'lowercase', 'soft', 'pastel', 'analog', 'film', 'smooth'],
    mood: 'chill',
    bpm: 100,
    every: 4,
    transitions: true,
    filter: 0.7,
  }),
  vibe('retro', {
    tags: ['retro', 'vintage', 'film', 'analog', 'grain', 'warm', 'serif'],
    mood: 'lofi',
    bpm: 96,
    every: 4,
    transitions: true,
    filter: 0.8,
  }),
  vibe('minimal', {
    tags: ['minimal', 'clean', 'subtle', 'lowercase', 'simple'],
    mood: 'chill',
    bpm: 100,
    every: 4,
    transitions: false,
    filter: 0.3,
  }),
  vibe('story', {
    tags: ['podcast', 'bold', 'highlight', 'box', 'hook', 'impact', 'subtle', 'story'],
    // A valid library mood (the host rejects unknown ones, which left Story reels without music).
    mood: 'inspiring',
    bpm: 100,
    every: 4,
    transitions: false,
    filter: 0,
  }),
]

/** Earlier vibe ids (trend links, saved sessions) → today's styles. */
const VIBE_ALIASES: Readonly<Record<string, EditStyleId>> = {
  fun: 'energetic',
  talking: 'story',
}

export const vibeById = (id: string | undefined): Vibe => {
  const key = VIBE_ALIASES[id ?? ''] ?? id
  if (!key) return VIBES[0]!
  return VIBES.find((v) => v.id === key) ?? VIBES.find((v) => v.id === 'energetic')!
}

export interface AutoStyle {
  caption: { style: CaptionStyle; ref?: string }
  hookText?: { item: TextPreset; ref: string }
  filter?: FilterRef
  transition?: { type: TransitionType; duration: Us }
  /** Pack effects for the hits: flash + shake on the drop, glow on the hero. */
  effects?: { flash?: string; shake?: string; glow?: string }
}

const overlap = (a: readonly string[], b: readonly string[]): number =>
  a.reduce((n, t) => n + (b.includes(t) ? 1 : 0), 0)

/** Best catalog item for the vibe: tag overlap first, then trend score; `boost` refs win ties. */
export const bestMatch = <T extends { tags: string[]; trendScore: number }>(
  items: readonly CatalogItem<T>[],
  tags: readonly string[],
  boost: ReadonlyMap<string, number> = new Map(),
  require?: (item: T) => boolean,
): CatalogItem<T> | undefined => {
  let best: CatalogItem<T> | undefined
  let bestScore = -Infinity
  for (const c of items) {
    if (require && !require(c.item)) continue
    const s = overlap(c.item.tags, tags) * 30 + c.item.trendScore * 0.3 + (boost.get(c.ref) ?? 0)
    if (s > bestScore) {
      best = c
      bestScore = s
    }
  }
  return best
}

/**
 * Refs the trends feed recommends for this vibe, newest first → a score boost (the newest
 * matching generated item decides; older ones still nudge). Generated caption styles and
 * text presets are boosted themselves; templates boost the looks they reference. Items the
 * feed lists without tags are matched by their pack tags (`tagsOf`).
 */
export const trendBoosts = (
  trends: Trends | undefined,
  vibe: Vibe,
  tagsOf: (ref: string) => readonly string[] | undefined = () => undefined,
): Map<string, number> => {
  const out = new Map<string, number>()
  if (!trends) return out
  const matching = trends.templates
    .map((t) => ({ t, tags: t.tags.length ? t.tags : (tagsOf(t.ref) ?? []) }))
    .filter(({ tags }) => overlap(tags, vibe.tags) > 0 || tags.includes(vibe.id))
    .toSorted((a, b) => (b.t.createdAt ?? '').localeCompare(a.t.createdAt ?? ''))
  matching.forEach(({ t }, rank) => {
    const weight = rank === 0 ? 100 : Math.max(5, 40 - rank * 10)
    for (const ref of [t.ref, t.captionStyle, t.filter, t.transition, t.textPreset])
      if (ref && !out.has(ref)) out.set(ref, weight)
  })
  return out
}

/** Caption style, hook text preset, filter and transition for a vibe. */
export const pickStyle = (
  packs: Packs | undefined,
  vibe: Vibe,
  trends?: Trends,
  current?: { style: CaptionStyle; ref?: string },
): AutoStyle => {
  const captions = catalog(packs, 'captionStyles')
  const presets = catalog(packs, 'textPresets')
  const tags = new Map<string, readonly string[]>()
  for (const c of [...captions, ...presets]) tags.set(c.ref, c.item.tags)
  const boost = trendBoosts(trends, vibe, (ref) => tags.get(ref))
  const caption = bestMatch(captions, vibe.tags, boost)
  const hook =
    bestMatch(presets, [...vibe.tags, 'hook'], boost, (t) => t.tags.includes('hook')) ??
    bestMatch(presets, vibe.tags, boost)
  const filter =
    vibe.filter > 0 ? bestMatch(catalog(packs, 'filters'), vibe.tags, boost) : undefined
  const transition = vibe.transitions
    ? bestMatch<TransitionPreset>(catalog(packs, 'transitions'), vibe.tags, boost)
    : undefined
  const effects = catalog(packs, 'effects')
  const effect = (tag: string, also: readonly string[]): string | undefined =>
    bestMatch<EffectPreset>(effects, [tag, ...also], boost, (e) => e.tags.includes(tag))?.ref
  const fx = {
    flash: effect('flash', ['beat']),
    shake: effect('shake', ['impact']),
    glow: effect('glow', ['aesthetic', 'dreamy']),
  }
  const hits = Object.fromEntries(Object.entries(fx).filter(([, v]) => v)) as AutoStyle['effects']
  return {
    ...(vibe.id !== 'natural' && hits && Object.keys(hits).length ? { effects: hits } : {}),
    // A project that already has captions keeps its look.
    caption:
      current ??
      (caption
        ? { style: caption.item.style, ref: caption.ref }
        : { style: DEFAULT_CAPTION_STYLE }),
    ...(hook && vibe.id !== 'natural' ? { hookText: { item: hook.item, ref: hook.ref } } : {}),
    ...(filter ? { filter: { ref: filter.ref, intensity: vibe.filter } } : {}),
    ...(transition
      ? {
          transition: {
            type: transition.item.type,
            duration: Math.min(transition.item.duration, 400_000),
          },
        }
      : {}),
  }
}
