/**
 * The chat's director: what the local model sees of a reel (`describeReel`), the edit steps
 * it may plan (`EditStep`), and how a step changes the project (`runStep`). The model reads
 * the request against the whole timeline and writes a plan; everything a plan can do is
 * here, so a step either changes the reel exactly as written or says why it could not.
 *
 * Clips are named by their position at the moment of the request (1 = first, -1 = last).
 * `clipTargets` turns positions into clips once, before anything changes, so "delete photo 2
 * and make the last one longer" means the photos the creator was looking at.
 */
import { z } from 'zod'
import { newId } from './ids.ts'
import { OpError, clamp } from './ops/errors.ts'
import { deleteClips, duplicateClip, moveClip, setClipSpeed } from './ops/edit.ts'
import { ASPECTS, restoreAspect, type Aspect } from './ops/aspects.ts'
import { insertStickerClip } from './ops/insert.ts'
import { editMain } from './ops/main.ts'
import { musicBed, reelLength, removeMusic, startMusicFrom } from './ops/music.ts'
import { origin, reoriginate, signLook } from './ops/origin.ts'
import { mainTrack, mainTrackLayout, minClipDuration, isMediaClip } from './ops/project.ts'
import { hashSeed, seededRng } from './ops/seed.ts'
import {
  fitMusicToReel,
  keepStarts,
  mixMotion,
  removeMotion,
  settleLength,
  stepLetterbox,
  trimShot,
  type StyleAssets,
} from './ops/style.ts'
import { deleteTexts, editText, TEXT_Y, textClips, textsMatching } from './ops/texts.ts'
import { addTextBeside, clearTextWindow, placeText } from './ops/textlayout.ts'
import { clipTimeToSource } from './ops/timemap.ts'
import {
  TransitionType,
  type Adjustments,
  type Asset,
  type MediaClip,
  type Project,
  type TextClip,
  type Us,
} from './schema.ts'

const SEC = 1_000_000

/* ------------------------------------------------------------------ the plan */

/**
 * Every step the model may plan, with the fields it reads. `clips`: positions (none = every
 * clip, unless the step needs one); `value`: a number; `text`: words or a choice.
 */
export const STEP_NAMES = [
  // Length
  'length',
  'clip_length',
  'cut_start',
  'cut_end',
  // Shots
  'keep',
  'remove',
  'keep_matching',
  'order',
  'swap',
  'move',
  'reverse_order',
  'shuffle',
  'best_first',
  'duplicate',
  'speed',
  'play_backwards',
  // Picture
  'look',
  'adjust',
  'black_white',
  'filter',
  'background',
  'effect',
  'zoom',
  'transition',
  'bars',
  'flip',
  'fit',
  'crop',
  'sticker',
  // Words
  'add_text',
  'edit_text',
  'style_text',
  'remove_text',
  'captions',
  'captions_off',
  'style_captions',
  'translate',
  // Sound
  'music',
  'music_volume',
  'music_start',
  'music_fade',
  'music_remove',
  'music_duck',
  'beats',
  'clip_volume',
  'clean_voice',
  'silences',
  'fillers',
  // The whole edit, and earlier turns
  'auto_edit',
  'undo',
  'restore',
  'redo',
  'revert',
] as const
export type StepName = (typeof STEP_NAMES)[number]

export const PLACES = ['top', 'middle', 'bottom', 'start', 'end'] as const
export type Place = (typeof PLACES)[number]

export const EditStep = z.object({
  do: z.enum(STEP_NAMES),
  clips: z.array(z.number().int().min(-500).max(500)).max(60).optional(),
  value: z.number().optional(),
  text: z.string().max(200).optional(),
  /** The existing text a text step is about ("" = the only / opening one). */
  match: z.string().max(200).optional(),
  place: z.enum(PLACES).optional(),
  /** Seconds on the reel. */
  from: z.number().min(0).max(3600).optional(),
  to: z.number().min(0).max(3600).optional(),
  color: z.string().max(30).optional(),
  /** Kind of lettering (`FONTS`) or the name of a font. */
  font: z.string().max(40).optional(),
})
export type EditStep = z.infer<typeof EditStep>

/** Most steps one request may carry. */
export const MAX_STEPS = 14

/** Validates what the model wrote: unknown or broken steps drop, the rest is kept in order. */
export function readSteps(raw: unknown): EditStep[] {
  if (!Array.isArray(raw)) return []
  const out: EditStep[] = []
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue
    const o = { ...(r as Record<string, unknown>) }
    if (Array.isArray(o.clips))
      o.clips = o.clips.filter((n) => Number.isInteger(n) && n !== 0).slice(0, 60)
    // "all" is every clip; a text on all of them stays for the whole reel.
    if (o.clips === 'all' && o.do === 'add_text') Object.assign(o, { from: 0, to: 3600 })
    if (o.clips === 'all') delete o.clips
    // A field the model has to fill says "keep" when that part stays as it is.
    for (const k of Object.keys(o))
      if (
        o[k] === null ||
        o[k] === '' ||
        (o[k] === 'keep' && (k === 'color' || k === 'place' || k === 'font'))
      )
        delete o[k]
    const s = EditStep.safeParse(o)
    if (!s.success) continue
    // The same step twice is one step (small models repeat themselves).
    if (out.some((x) => JSON.stringify(x) === JSON.stringify(s.data))) continue
    out.push(s.data)
    if (out.length >= MAX_STEPS) break
  }
  return out
}

/* ------------------------------------------------------------------ colours */

const COLORS: Readonly<Record<string, string>> = {
  white: '#FFFFFF',
  black: '#000000',
  red: '#FF3B30',
  orange: '#FF9500',
  yellow: '#FFE400',
  gold: '#FFC83D',
  green: '#34C759',
  lime: '#B4F000',
  teal: '#22C7B8',
  cyan: '#32D4F5',
  blue: '#2F7BFF',
  navy: '#12307A',
  purple: '#A14BFF',
  violet: '#7C4DFF',
  pink: '#FF5CA8',
  magenta: '#FF2D9B',
  brown: '#8B5A2B',
  beige: '#F1E3C8',
  cream: '#FFF6E0',
  grey: '#9A9AA0',
  gray: '#9A9AA0',
  silver: '#C9CCD3',
}
/** Adjectives in front of a colour ("bright yellow") change nothing. */
export const colorOf = (word: string | undefined): string | undefined => {
  const w = word?.trim().toLowerCase()
  if (!w) return undefined
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(w)) return w.toUpperCase()
  if (/^#[0-9a-f]{3}$/.test(w)) return `#${w.slice(1).replace(/./g, '$&$&')}`.toUpperCase()
  const last = w
    .split(/[^a-z]+/)
    .filter((x) => COLORS[x])
    .at(-1)
  return last ? COLORS[last] : undefined
}
const colorName = (hex: string): string =>
  Object.entries(COLORS).find(([, v]) => v.toLowerCase() === hex.slice(0, 7).toLowerCase())?.[0] ??
  hex

/** Kinds of lettering, each with a font every install has. */
export const FONTS = {
  handwritten: { fontFamily: 'Caveat', fontWeight: 700, uppercase: false },
  script: { fontFamily: 'Pacifico', fontWeight: 400, uppercase: false },
  marker: { fontFamily: 'Permanent Marker', fontWeight: 400, uppercase: false },
  serif: { fontFamily: 'Playfair Display', fontWeight: 700, uppercase: false },
  comic: { fontFamily: 'Bangers', fontWeight: 400, uppercase: true },
  condensed: { fontFamily: 'Bebas Neue', fontWeight: 400, uppercase: true },
  bold: { fontFamily: 'Anton', fontWeight: 400, uppercase: true },
  clean: { fontFamily: 'Inter', fontWeight: 600, uppercase: false },
} as const
export const FONT_KINDS = Object.keys(FONTS) as (keyof typeof FONTS)[]
type Font = Pick<TextClip['style'], 'fontFamily' | 'fontWeight' | 'uppercase'>
const fontNamed = (name: string): Font | undefined => {
  const n = name.trim().toLowerCase()
  const kind = FONT_KINDS.find((k) => n === k || n.split(/[^a-z]+/).includes(k))
  return kind ? FONTS[kind] : Object.values(FONTS).find((f) => f.fontFamily.toLowerCase() === n)
}

/* ------------------------------------------------------------------ what the model sees */

const secs = (us: Us): string => `${(Math.round(us / 10_000) / 100).toString()} s`
const at = (us: Us): string => (Math.round(us / 100_000) / 10).toString()
const quote = (s: string, max = 60): string => JSON.stringify(s.replace(/\s+/g, ' ').slice(0, max))

const mainClips = (p: Project): MediaClip[] => mainTrack(p).clips.filter(isMediaClip)

const placeName = (y: number): string => (y < 720 ? 'top' : y > 1200 ? 'bottom' : 'middle')

const clipLine = (p: Project, c: MediaClip, n: number, start: Us, assets: StyleAssets): string => {
  const a = assets[c.assetId]
  const more: string[] = []
  const labels = (a as Asset | undefined)?.subject?.labels
  if (labels?.length) more.push(`shows ${labels.slice(0, 3).join(', ')}`)
  if ((a as Asset | undefined)?.subject?.faces) more.push('has a face')
  if (c.speed !== 1) more.push(`speed ${c.speed}x`)
  if (c.reverse) more.push('backwards')
  if (c.autoMotion !== 'none' || c.autoZoom || c.transform.scale.keyframes.length)
    more.push('moves/zooms')
  if (c.transitionIn && n > 1) more.push(`starts with ${c.transitionIn.type} transition`)
  if (c.filter) more.push(`filter ${c.filter.ref.split('/').at(-1)}`)
  if (c.adjustments.saturation <= -90) more.push('black and white')
  if (c.effects.length)
    more.push(`effect ${c.effects.map((e) => e.ref.split('/').at(-1)).join('+')}`)
  if (c.background && c.background.mode !== 'keep') more.push(`background ${c.background.mode}`)
  if (c.type === 'video') {
    if (c.audio.muted || c.audio.volume === 0) more.push('muted')
    else if (c.audio.volume !== 1) more.push(`volume ${Math.round(c.audio.volume * 100)}%`)
    const spare = (a?.duration ?? 0) - c.in - c.duration * c.speed
    if (spare > 300_000) more.push(`${at(spare)} s more footage`)
    // What is said in it, so "the part about the price" can be found.
    const from = clipTimeToSource(c, 0)
    const to = clipTimeToSource(c, c.duration)
    const said = ((a as Asset | undefined)?.transcript ?? [])
      .filter((w) => w.start >= Math.min(from, to) && w.end <= Math.max(from, to))
      .map((w) => w.text)
      .join(' ')
    if (said) more.push(`says ${quote(said, 140)}`)
  }
  const name = (a as Asset | undefined)?.name ?? c.name
  return (
    `${n}. ${c.type === 'image' ? 'photo' : 'video'} ${at(start)}-${at(start + c.duration)} s ` +
    `(${secs(c.duration)})${name ? ` ${quote(name, 28)}` : ''}${more.length ? `: ${more.join('; ')}` : ''}`
  )
}

/** Only clips in a row: no song, text, captions, look or transition yet. */
export const isUntouched = (p: Project): boolean =>
  !p.captions?.words.length &&
  p.tracks.every((t) => t.kind === 'main' || t.clips.length === 0) &&
  mainTrack(p).clips.every(
    (c) =>
      !isMediaClip(c) ||
      (c.origin?.by !== 'autoedit' && !c.filter && !c.effects.length && !c.transitionIn),
  )

/** The reel in plain lines: its length, every clip, the song, the words on it, the look. */
export function describeReel(
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  selected: readonly string[] = [],
): string {
  const layout = mainTrackLayout(p)
  const total = reelLength(p)
  const lines: string[] = []
  const clips = layout.length
  lines.push(
    clips
      ? `Length ${secs(total)}, ${clips} clip${clips === 1 ? '' : 's'} (average ${secs(total / clips)}).`
      : 'The reel is empty.',
  )
  const shown = layout.length > 40 ? [...layout.slice(0, 30), ...layout.slice(-8)] : layout
  for (const e of shown) {
    const n = layout.indexOf(e) + 1
    lines.push(clipLine(p, e.clip as MediaClip, n, e.start, assets))
  }
  if (clips && isUntouched(p)) lines.push('Nothing is edited yet: only the clips in a row.')
  const bed = musicBed(p)
  if (bed) {
    const m = assets[bed.assetId]
    const title = m?.music
      ? `${m.music.title}${m.music.artist ? ` by ${m.music.artist}` : ''}`
      : (m?.name ?? bed.name ?? 'a song')
    lines.push(
      `Song: ${quote(title, 80)}${m?.music ? '' : " (the creator's own file)"}, volume ${Math.round(bed.audio.volume * 100)}%` +
        `${m?.music?.bpm ? `, ${Math.round(m.music.bpm)} BPM` : ''}, plays from ${at(bed.in)} s of the song` +
        `${bed.duckUnderVoice ? ', lowered under speech' : ''}.`,
    )
  } else lines.push('Song: none.')
  const texts = textClips(p)
  if (texts.length)
    for (const t of texts.slice(0, 12))
      lines.push(
        `Text ${quote(t.text, 80)}: ${at(t.start)}-${at(t.start + t.duration)} s, ` +
          `${placeName(t.transform.y.value)}, ${colorName(t.style.color)}, size ${t.style.fontSize}.`,
      )
  else lines.push('Texts: none.')
  const c = p.captions
  lines.push(
    c?.words.length
      ? `Captions: ${c.enabled ? 'on' : 'hidden'}, ${colorName(c.style.base.color)}, size ${c.style.base.fontSize}, ${placeName(c.style.y)}, language ${c.language}.`
      : 'Captions: none.',
  )
  const look = [
    p.look ? `${p.look.id} look` : '',
    p.settings.letterbox ? 'cinematic bars' : '',
  ].filter(Boolean)
  if (look.length) lines.push(`Look: ${look.join(', ')}.`)
  const at1 = mainClips(p).findIndex((x) => selected.includes(x.id))
  if (at1 >= 0) lines.push(`Selected in the timeline: clip ${at1 + 1} ("this clip").`)
  const picked = texts.find((t) => selected.includes(t.id))
  if (picked) lines.push(`Selected in the timeline: the text ${quote(picked.text)} ("this text").`)
  return lines.join('\n')
}

/* ------------------------------------------------------------------ clips a step means */

interface Snapshot {
  id: string
  assetId: string
  type: MediaClip['type']
  from: Us
  to: Us
}

/** The clips of the reel as the creator saw them, so positions keep meaning the same clips. */
export interface ClipTargets {
  count: number
  /** Ids of the clips a position list means now; throws when a position does not exist. */
  ids(p: Project, positions: readonly number[] | undefined): string[]
}

export function clipTargets(before: Project): ClipTargets {
  const snap: Snapshot[] = mainClips(before).map((c) => {
    const a = clipTimeToSource(c, 0)
    const b = clipTimeToSource(c, c.duration)
    return {
      id: c.id,
      assetId: c.assetId,
      type: c.type,
      from: Math.min(a, b),
      to: Math.max(a, b),
    }
  })
  const known = new Set(snap.map((s) => s.id))
  return {
    count: snap.length,
    ids(p, positions) {
      const now = mainClips(p)
      if (!positions?.length) return now.map((c) => c.id)
      const out: string[] = []
      for (const n of positions) {
        const s = snap[n < 0 ? snap.length + n : n - 1]
        if (!s)
          throw new OpError(
            'no_clip',
            snap.length
              ? `There is no clip ${n} (the reel has ${snap.length})`
              : 'The reel has no clips yet',
          )
        // Cutting pauses or picking moments replaces a video with pieces of it.
        for (const c of now) {
          const a = clipTimeToSource(c, 0)
          const b = clipTimeToSource(c, c.duration)
          const piece =
            s.type === 'video' &&
            c.assetId === s.assetId &&
            !known.has(c.id) &&
            Math.min(a, b) < s.to &&
            Math.max(a, b) > s.from
          // …and a whole new edit makes every clip anew from the same files.
          const remade =
            s.type === 'image' &&
            c.assetId === s.assetId &&
            !known.has(c.id) &&
            !now.some((x) => x.id === s.id)
          if ((c.id === s.id || piece || remade) && !out.includes(c.id)) out.push(c.id)
        }
      }
      return out
    },
  }
}

/* ------------------------------------------------------------------ running a step */

/** What a step needs from the app: the trend packs by name, and how a new title looks. */
export interface StepWorld {
  assets: Readonly<Record<string, Asset>>
  targets: ClipTargets
  /** Clips whose length was asked for: fitting the reel leaves them alone. */
  pinned: Set<string>
  filter?: (name: string) => { ref: string; name: string } | undefined
  effect?: (name: string) => { ref: string; name: string } | undefined
  transition?: (name: string) => TransitionType | undefined
  captionStyle?: (p: Project, name: string) => string | undefined
  /** The pack sticker a name means. */
  sticker?: (name: string) => { ref: string; name: string } | undefined
  /** The reel before one side of it was last changed (`first`: as it was at the very start). */
  past?: (p: Project, side: Aspect, first: boolean) => Project | undefined
  /** The request is to change a text, so a new one takes the place of what it covers. */
  replacesText?: boolean
  /** Gives a new text its look (a title from the packs). */
  dressText?: (p: Project, clip: TextClip, opening: boolean) => void
}

const ADJUST: Readonly<
  Record<string, { keys: Partial<Record<keyof Adjustments, number>>; up: string; down: string }>
> = {
  brightness: {
    keys: { brightness: 0.7, exposure: 0.4, shadows: 0.4 },
    up: 'brighter',
    down: 'darker',
  },
  contrast: { keys: { contrast: 1 }, up: 'more contrast', down: 'softer contrast' },
  saturation: { keys: { saturation: 1 }, up: 'stronger colours', down: 'muted colours' },
  warmth: { keys: { temperature: 1 }, up: 'warmer', down: 'cooler' },
  tint: { keys: { tint: 1 }, up: 'more magenta', down: 'more green' },
  highlights: { keys: { highlights: 1 }, up: 'brighter highlights', down: 'softer highlights' },
  shadows: { keys: { shadows: 1 }, up: 'lighter shadows', down: 'deeper shadows' },
  sharpness: { keys: { sharpen: 1 }, up: 'sharper', down: 'less sharp' },
  vignette: { keys: { vignette: 1 }, up: 'darker edges', down: 'less vignette' },
  grain: { keys: { grain: 1 }, up: 'film grain', down: 'less grain' },
  blur: { keys: { blur: 1 }, up: 'blurred', down: 'less blur' },
}
/** The settings `adjust` takes, for the model. */
export const ADJUST_NAMES = Object.keys(ADJUST)
const ADJUST_ALIAS: Readonly<Record<string, string>> = {
  temperature: 'warmth',
  warm: 'warmth',
  warmer: 'warmth',
  exposure: 'brightness',
  light: 'brightness',
  colour: 'saturation',
  color: 'saturation',
  colors: 'saturation',
  colours: 'saturation',
  vibrance: 'saturation',
  sharpen: 'sharpness',
}
const FLOOR_ZERO = new Set(['sharpen', 'vignette', 'grain', 'blur'])

const TRANSITION_ALIAS: Readonly<Record<string, TransitionType>> = {
  'fade to black': 'fadeblack',
  'fade black': 'fadeblack',
  black: 'fadeblack',
  'dip to black': 'fadeblack',
  'fade to white': 'fadewhite',
  white: 'fadewhite',
  'cross fade': 'fade',
  crossfade: 'fade',
  'cross dissolve': 'dissolve',
  zoom: 'zoomin',
  'whip pan': 'whip',
  swipe: 'slideleft',
  slide: 'slideleft',
  push: 'slideleft',
  wipe: 'wipeleft',
  blur: 'hblur',
  circle: 'circleopen',
  clock: 'radial',
  pixel: 'pixelize',
}
export const transitionOf = (name: string): TransitionType | undefined => {
  const t = name.trim().toLowerCase()
  const plain = TransitionType.safeParse(t.replace(/[^a-z]/g, ''))
  return plain.success ? plain.data : TRANSITION_ALIAS[t.replace(/[-_]+/g, ' ')]
}

/** Steps that change which shots play, in what order or for how long; they run first. */
const STRUCTURE: ReadonlySet<StepName> = new Set([
  'clip_length',
  'cut_start',
  'cut_end',
  'keep',
  'remove',
  'order',
  'swap',
  'move',
  'reverse_order',
  'shuffle',
  'duplicate',
  'speed',
  'play_backwards',
  'transition',
])
export const isStructural = (s: EditStep): boolean =>
  STRUCTURE.has(s.do) || (s.do === 'restore' && ['length', 'order', 'clips'].includes(s.text ?? ''))

const names = (p: Project, ids: readonly string[]): string => {
  const all = mainClips(p)
  if (ids.length >= all.length && all.length > 1) return 'every clip'
  const n = ids.map((id) => all.findIndex((c) => c.id === id) + 1).filter((x) => x > 0)
  if (!n.length) return 'the clip'
  return `clip${n.length > 1 ? 's' : ''} ${n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n.at(-1)}` : n[0]}`
}
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/** Puts the main clips in the order of `ids`; clips not named keep their place after them. */
const reorder = (p: Project, ids: readonly string[]): void => {
  editMain(p, () => {
    const track = mainTrack(p)
    const rank = new Map(ids.map((id, i) => [id, i]))
    const before = track.clips.map((c) => c.id)
    track.clips = track.clips.toSorted(
      (a, b) =>
        (rank.get(a.id) ?? ids.length + before.indexOf(a.id)) -
        (rank.get(b.id) ?? ids.length + before.indexOf(b.id)),
    )
    // The opening shot has nothing to come in from.
    const first = track.clips[0]
    if (first && isMediaClip(first)) delete first.transitionIn
  })
}

const needClips = (s: EditStep): void => {
  if (!s.clips?.length) throw new OpError('no_clip', 'Say which clip, for example “the 2nd photo”')
}

const textTarget = (p: Project, s: EditStep): TextClip[] => textsMatching(p, s.match)

/** When on the reel a new text shows: the named clips, the seconds, or the start / end. */
const textWindow = (p: Project, s: EditStep, w: StepWorld): [Us, Us] => {
  const total = reelLength(p)
  const min = Math.max(minClipDuration(p.settings.fps), 500_000)
  if (s.from !== undefined || s.to !== undefined) {
    const from = clamp(Math.round((s.from ?? 0) * SEC), 0, Math.max(0, total - min))
    const to = clamp(Math.round((s.to ?? (s.from ?? 0) + 3) * SEC), from + min, total)
    return [from, Math.min(to, total)]
  }
  if (s.clips?.length) {
    const ids = new Set(w.targets.ids(p, s.clips))
    const spans = mainTrackLayout(p).filter((e) => ids.has(e.clip.id))
    if (spans.length) {
      // On a shot too short to read it on, a text stays a moment longer.
      const read = Math.min(1_500_000, total)
      const from = Math.min(spans[0]!.start, total - read)
      return [from, Math.max(spans.at(-1)!.end, from + read)]
    }
  }
  const long = Math.min(3 * SEC, total)
  if (s.place === 'end') return [total - Math.min(long, Math.max(min, total / 3)), total]
  return [0, long]
}

const styleText = (p: Project, clips: readonly TextClip[], s: EditStep): string[] => {
  const out: string[] = []
  const color = colorOf(s.color)
  if (s.color && !color) out.push(`“${s.color}” is not a colour I know`)
  const font = s.font ? fontNamed(s.font) : undefined
  if (s.font && !font) out.push(`There is no “${s.font}” font`)
  for (const c of clips) {
    const did: string[] = []
    if (color && c.style.color !== color) {
      c.style.color = color
      did.push(colorName(color))
    }
    if (s.value && s.value > 0 && s.value !== 100) {
      const size = clamp(Math.round((c.style.fontSize * s.value) / 100), 16, 400)
      if (size !== c.style.fontSize) did.push(size > c.style.fontSize ? 'bigger' : 'smaller')
      c.style.fontSize = size
    }
    if (font && c.style.fontFamily !== font.fontFamily) {
      Object.assign(c.style, font, { italic: false })
      did.push(`in ${font.fontFamily}`)
    }
    if (s.place && s.place !== 'start' && s.place !== 'end') {
      const y = TEXT_Y[s.place]
      if (c.transform.y.value !== y || c.transform.y.keyframes.length) did.push(`at the ${s.place}`)
      c.transform.y.value = y
      c.transform.y.keyframes = []
    }
    if (s.from !== undefined || s.to !== undefined || s.place === 'start' || s.place === 'end') {
      const total = reelLength(p)
      const min = minClipDuration(p.settings.fps)
      const length = c.duration
      const from =
        s.from !== undefined
          ? s.from * SEC
          : s.place === 'end'
            ? total - length
            : s.place === 'start'
              ? 0
              : c.start
      const to =
        s.to !== undefined
          ? s.to * SEC
          : s.from === undefined && !s.place
            ? c.start + length
            : from + length
      const start = clamp(Math.round(from), 0, Math.max(0, total - min))
      const end = clamp(Math.round(to), start + min, total)
      const moved = start !== c.start || end - start !== c.duration
      // Its new window is cleared of other texts: two texts never share the screen.
      if (moved) {
        const track = p.tracks.find((t) => t.clips.includes(c))!
        track.clips = track.clips.filter((x) => x !== c)
        clearTextWindow(p, start, end)
        c.start = start
        c.duration = end - start
        const home = p.tracks.includes(track) ? track : undefined
        if (home) home.clips = [...home.clips, c].toSorted((a, b) => a.start - b.start)
        else p.tracks.push({ ...track, clips: [c] })
        did.push(`from ${at(start)} to ${at(end)} s`)
      }
    }
    if (did.length) {
      reoriginate(c, 'chat')
      out.push(`Text “${c.text}”: ${did.join(', ')}`)
    }
  }
  return out
}

/**
 * Runs one step of the plan on the project; returns what changed, one line each. Throws an
 * `OpError` with a line for the creator when it cannot be done. Steps the host must prepare
 * (captions, music, silences…) are not here: the editor runs those (chat/applyPlan.ts).
 */
export function runStep(p: Project, s: EditStep, w: StepWorld): string[] {
  const { assets, targets } = w
  const ids = () => targets.ids(p, s.clips)
  const clips = (): MediaClip[] => {
    const set = new Set(ids())
    const found = mainClips(p).filter((c) => set.has(c.id))
    if (!found.length) throw new OpError('no_clip', 'That clip is not in the reel any more')
    return found
  }
  const who = (list: readonly MediaClip[]) =>
    names(
      p,
      list.map((c) => c.id),
    )

  switch (s.do) {
    case 'clip_length': {
      const list = clips()
      // No number: the clips share the time they have now evenly.
      const each0 = list.reduce((n, c) => n + c.duration, 0) / list.length / SEC
      // "All the same", worked out as 8 / 6 = 1.33: the same length as now, shared evenly.
      const shared = list.length === mainClips(p).length ? reelLength(p) / list.length / SEC : 0
      const even = !s.value || Math.abs(s.value - shared) < 0.02
      const want = s.value && s.value > 0 && !even ? s.value : each0
      const out: string[] = []
      for (const c of list) {
        out.push(...trimShot(p, c.id, want, assets).changes)
        w.pinned.add(c.id)
      }
      const all = mainClips(p)
      const each = new Set(all.map((c) => Math.round(c.duration / 50_000)))
      return out.length === all.length && all.length > 1 && each.size === 1
        ? [`Every clip is ${secs(all[0]!.duration)}`]
        : out
    }
    case 'remove': {
      needClips(s)
      const gone = ids()
      if (gone.length >= mainClips(p).length)
        throw new OpError('last_clip', 'That would leave the reel empty')
      const line = `Removed ${names(p, gone)}`
      deleteClips(p, gone)
      fitMusicToReel(p, assets)
      return [line]
    }
    case 'keep': {
      needClips(s)
      const keep = new Set(ids())
      const gone = mainClips(p).filter((c) => !keep.has(c.id))
      if (!gone.length) return ['Every clip stays']
      const line = `Kept ${names(p, [...keep])}, removed ${gone.length}`
      deleteClips(
        p,
        gone.map((c) => c.id),
      )
      fitMusicToReel(p, assets)
      return [line]
    }
    case 'order': {
      needClips(s)
      const order = () =>
        mainClips(p)
          .map((c) => c.id)
          .join()
      const was = order()
      reorder(p, ids())
      return [order() === was ? 'The clips are already in that order' : 'New order']
    }
    case 'reverse_order':
      reorder(
        p,
        mainClips(p)
          .map((c) => c.id)
          .toReversed(),
      )
      return ['Clips in the opposite order']
    case 'shuffle': {
      const list = mainClips(p).map((c) => c.id)
      const mixed = seededRng(hashSeed(list.join())).shuffle(list)
      reorder(p, mixed.join() === list.join() ? [...mixed.slice(1), mixed[0]!] : mixed)
      return ['Clips shuffled']
    }
    case 'swap': {
      const [a, b] = [
        targets.ids(p, s.clips?.slice(0, 1))[0],
        targets.ids(p, s.clips?.slice(1, 2))[0],
      ]
      if ((s.clips?.length ?? 0) < 2 || !a || !b || a === b)
        throw new OpError('no_clip', 'Say which two clips to swap')
      const line = `Swapped clips ${s
        .clips!.slice(0, 2)
        .map((n) => (n < 0 ? targets.count + n + 1 : n))
        .join(' and ')}`
      reorder(
        p,
        mainClips(p).map((c) => (c.id === a ? b : c.id === b ? a : c.id)),
      )
      return [line]
    }
    case 'move': {
      needClips(s)
      const moving = ids()
      const rest = mainClips(p)
        .map((c) => c.id)
        .filter((id) => !moving.includes(id))
      const want = s.place === 'start' ? 1 : s.place === 'end' ? -1 : Math.round(s.value ?? 1)
      const to = want < 0 ? rest.length + want + 1 : clamp(want - 1, 0, rest.length)
      const line = `Moved ${names(p, moving)} to ${want === 1 ? 'the start' : want === -1 || to >= rest.length ? 'the end' : `position ${to + 1}`}`
      reorder(p, [...rest.slice(0, to), ...moving, ...rest.slice(to)])
      return [line]
    }
    case 'duplicate': {
      needClips(s)
      const line = `Copied ${names(p, ids())}`
      for (const id of ids()) {
        const copy = duplicateClip(p, id)
        const i = mainClips(p).findIndex((c) => c.id === id)
        if (mainClips(p)[i + 1]?.id !== copy.id) moveClip(p, copy.id, { index: i + 1 })
      }
      fitMusicToReel(p, assets)
      return [line]
    }
    case 'speed': {
      const factor = clamp(s.value && s.value > 0 ? s.value : 1, 0.25, 4)
      const all = clips()
      const list = all.filter((c) => c.type === 'video')
      const photos = all.filter((c) => c.type === 'image')
      for (const c of list) setClipSpeed(p, c.id, factor)
      // A photo has no speed: twice as fast is half as long on screen.
      for (const c of photos) {
        trimShot(p, c.id, c.duration / SEC / factor, assets)
        w.pinned.add(c.id)
      }
      fitMusicToReel(p, assets)
      const still = photos.length
        ? [`${cap(who(photos))} ${factor > 1 ? 'shorter' : 'longer'} on screen (${factor}x)`]
        : []
      if (!list.length) return still
      return [
        ...still,
        `${cap(who(list))} ${factor < 1 ? `in slow motion (${factor}x)` : factor > 1 ? `sped up (${factor}x)` : 'at normal speed'}`,
      ]
    }
    case 'play_backwards': {
      needClips(s)
      const list = clips().filter((c) => c.type === 'video')
      if (!list.length) throw new OpError('not_timed', 'A photo cannot play backwards')
      for (const c of list) c.reverse = !c.reverse
      return [`${cap(who(list))} ${list[0]!.reverse ? 'plays backwards' : 'plays forwards again'}`]
    }
    case 'adjust': {
      const key = (s.text ?? '').trim().toLowerCase()
      const a = ADJUST[ADJUST_ALIAS[key] ?? key]
      if (!a) throw new OpError('no_setting', `I can’t adjust “${s.text ?? ''}”`)
      const v = clamp(s.value || 25, -100, 100)
      const list = clips()
      for (const c of list)
        for (const [k, share] of Object.entries(a.keys) as Array<[keyof Adjustments, number]>)
          c.adjustments[k] = clamp(
            Math.round(c.adjustments[k] + v * share),
            FLOOR_ZERO.has(k) ? 0 : -100,
            100,
          )
      return [`${cap(v > 0 ? a.up : a.down)} (${who(list)})`]
    }
    case 'black_white': {
      const list = clips()
      for (const c of list) {
        c.adjustments.saturation = -100
        c.adjustments.vibrance = 0
        delete c.filter
      }
      return [`Black and white (${who(list)})`]
    }
    case 'filter': {
      const list = clips()
      if (!s.text || /^(none|off|no|remove|original)$/i.test(s.text.trim())) {
        for (const c of list) {
          delete c.filter
          if (c.adjustments.saturation <= -90) c.adjustments.saturation = 0
        }
        return [`No filter (${who(list)})`]
      }
      const f = w.filter?.(s.text)
      if (!f) throw new OpError('no_filter', `There is no filter called “${s.text}”`)
      const intensity =
        s.value && s.value > 0 ? clamp(s.value > 1 ? s.value / 100 : s.value, 0.1, 1) : 0.85
      for (const c of list) c.filter = { ref: f.ref, intensity }
      return [`${f.name} filter (${who(list)})`]
    }
    case 'effect': {
      const list = clips()
      if (!s.text || /^(none|off|no|remove)$/i.test(s.text.trim())) {
        for (const c of list) c.effects = []
        return [`No effects (${who(list)})`]
      }
      const f = w.effect?.(s.text)
      if (!f) throw new OpError('no_effect', `There is no effect called “${s.text}”`)
      for (const c of list) {
        c.effects = [
          ...c.effects.filter((e) => e.ref !== f.ref),
          { id: newId('e_'), ref: f.ref, start: 0, intensity: 1 },
        ]
      }
      return [`${f.name} effect (${who(list)})`]
    }
    case 'background': {
      const list = clips()
      const t = (s.text ?? 'blur').trim().toLowerCase()
      const color = colorOf(s.color) ?? (t !== 'blur' && t !== 'remove' ? colorOf(t) : undefined)
      const mode = color
        ? 'color'
        : /blur/.test(t)
          ? 'blur'
          : /remove|cut/.test(t)
            ? 'remove'
            : 'keep'
      for (const c of list)
        c.background = {
          color: color ?? c.background?.color ?? '#000000',
          blur: c.background?.blur ?? 50,
          feather: c.background?.feather ?? 0,
          mode,
        }
      return [
        `${mode === 'blur' ? 'Background blurred' : mode === 'keep' ? 'Background as filmed' : mode === 'color' ? `Background ${colorName(color!)}` : 'Background removed'} (${who(list)})`,
      ]
    }
    case 'zoom': {
      const t = (s.text ?? 'in').trim().toLowerCase()
      const list = clips()
      for (const c of list) removeMotion(p, c.id)
      if (/^(none|off|no|stop|remove|still)/.test(t)) return [`No more movement (${who(list)})`]
      if (t === 'mix') {
        mixMotion(p)
        return ['A different slow move on every clip']
      }
      const motion = /out/.test(t)
        ? 'zoomOut'
        : /left/.test(t)
          ? 'panLeft'
          : /right/.test(t)
            ? 'panRight'
            : 'zoomIn'
      for (const c of list) {
        if (c.type === 'image') {
          c.autoMotion = motion
          c.motionOrigin = origin('chat')
          continue
        }
        const base = c.transform.scale.value
        const [a, b] = motion === 'zoomOut' ? [base * 1.12, base] : [base, base * 1.12]
        c.transform.scale.keyframes = [
          { t: 0, value: a, easing: 'linear' },
          { t: Math.max(1, c.duration - 1), value: b, easing: 'linear' },
        ]
        c.autoZoom = { intensity: 0.2 }
      }
      const label = {
        zoomIn: 'Slow zoom in',
        zoomOut: 'Slow zoom out',
        panLeft: 'Slow pan left',
        panRight: 'Slow pan right',
      }[motion]
      return [`${label} (${who(list)})`]
    }
    case 'transition': {
      const t = (s.text ?? 'fade').trim().toLowerCase()
      const none = /^(none|no|off|cut|cuts|hard cuts?|remove)$/.test(t)
      const type = none ? undefined : (w.transition?.(t) ?? transitionOf(t))
      if (!none && !type)
        throw new OpError('no_transition', `There is no transition called “${s.text}”`)
      const all = mainClips(p)
      if (all.length < 2) throw new OpError('one_clip', 'A transition needs two clips')
      // "On clip 1" means the cut after it: nothing comes before the first shot.
      const set = new Set(s.clips?.length ? ids() : all.slice(1).map((c) => c.id))
      if (set.has(all[0]!.id)) set.add(all[1]!.id)
      let n = 0
      const change = () => {
        all.forEach((c, i) => {
          if (!i || !set.has(c.id)) return
          if (none) {
            if (c.transitionIn) n++
            delete c.transitionIn
            return
          }
          const most = Math.floor(Math.min(all[i - 1]!.duration, c.duration) / 2)
          const want = s.value && s.value > 0 ? Math.round(s.value * SEC) : 400_000
          c.transitionIn = {
            type: type!,
            duration: clamp(want, 50_000, Math.max(50_000, Math.min(most, 1_500_000))),
          }
          n++
        })
      }
      keepStarts(p, () => editMain(p, change))
      if (none) return [n ? 'Plain cuts, no transitions' : 'There are no transitions on the reel']
      return [
        `${cap(type!)} transition (${n === all.length - 1 ? 'every cut' : `${n} cut${n === 1 ? '' : 's'}`})`,
      ]
    }
    case 'bars': {
      if (/^(off|none|no|remove)/i.test(s.text ?? '') || s.value === 0) {
        if (!p.settings.letterbox) return ['There are no bars on the reel']
        delete p.settings.letterbox
        return ['Removed the cinematic bars']
      }
      return [stepLetterbox(p, assets, 1) ?? 'The bars are already as wide as they go']
    }
    case 'flip': {
      const list = clips()
      for (const c of list) c.transform.flipH = !c.transform.flipH
      return [`Mirrored ${who(list)}`]
    }
    case 'fit': {
      const whole = /contain|whole|full|fit|entire|show/i.test(s.text ?? '')
      const list = clips()
      for (const c of list) c.fit = whole ? 'contain' : 'cover'
      if (whole) p.settings.backgroundBlur = true
      return [`${whole ? 'Whole picture visible' : 'Picture fills the screen'} (${who(list)})`]
    }
    case 'crop': {
      needClips(s)
      const list = clips()
      const by = clamp(s.value && s.value > 0 ? s.value : 130, 20, 400) / 100
      for (const c of list) {
        const scale = c.transform.scale
        const to = (v: number) => clamp(Math.round(v * by * 1000) / 1000, 0.1, 8)
        scale.value = to(scale.value)
        for (const k of scale.keyframes) k.value = to(k.value)
      }
      return [`${by >= 1 ? 'Closer on' : 'Further out on'} ${who(list)}`]
    }
    case 'sticker': {
      const found = w.sticker?.(s.text ?? '')
      if (!found) throw new OpError('no_sticker', `There is no “${s.text ?? ''}” sticker`)
      const [from, to] = textWindow(p, s, w)
      const clip = insertStickerClip(p, { at: from, duration: to - from, ref: found.ref })
      clip.transform.y.value =
        TEXT_Y[s.place === 'top' || s.place === 'bottom' ? s.place : 'middle']
      clip.origin = origin('chat')
      return [`${found.name} sticker from ${at(from)} to ${at(to)} s`]
    }
    case 'restore': {
      const side = ASPECTS.find((a) => a === s.text)
      if (!side)
        throw new OpError('no_past', 'Say what to bring back: the text, the song, the colours…')
      const from = w.past?.(p, side, s.value === 1)
      if (!from) throw new OpError('no_past', `The ${side} has not changed in this chat`)
      return restoreAspect(p, from, side, assets)
    }
    case 'add_text': {
      const words = s.text?.trim()
      if (!words) throw new OpError('no_text', 'What should the text say?')
      const [from, to] = textWindow(p, s, w)
      if (to <= from) throw new OpError('no_clips', 'Add some clips first')
      const opening = from < 500_000
      const y =
        s.place === 'top' || s.place === 'middle' || s.place === 'bottom'
          ? TEXT_Y[s.place]
          : opening
            ? TEXT_Y.top
            : TEXT_Y.middle
      const args = { text: words, at: from, duration: to - from }
      const added = w.replacesText
        ? { clip: placeText(p, args, { mode: 'replace' })!, y }
        : addTextBeside(p, args, y)
      const clip = added.clip
      clip.transform.y.value = added.y
      clip.origin = origin('chat')
      w.dressText?.(p, clip, opening)
      clip.transform.y.value = added.y
      // A colour, a font or a size that was asked for comes after: that look is theirs.
      signLook(clip)
      if (s.place) clip.origin = { ...clip.origin!, look: 'theirs' }
      const color = colorOf(s.color)
      if (color) clip.style.color = color
      const font = s.font ? fontNamed(s.font) : undefined
      if (font) Object.assign(clip.style, font, { italic: false })
      if (s.value && s.value > 0 && s.value !== 100)
        clip.style.fontSize = clamp(Math.round((clip.style.fontSize * s.value) / 100), 16, 400)
      return [`Text “${words}” from ${at(clip.start)} to ${at(clip.start + clip.duration)} s`]
    }
    case 'edit_text':
      return [editText(p, s.text ?? '', s.match)]
    case 'style_text':
      return styleText(p, textTarget(p, s), s)
    case 'remove_text':
      return deleteTexts(p, textTarget(p, s))
    case 'captions_off':
      if (!p.captions?.words.length)
        throw new OpError('no_captions', 'There are no captions on the reel')
      p.captions.enabled = false
      return ['Captions hidden']
    case 'style_captions': {
      const c = p.captions
      if (!c?.words.length)
        throw new OpError('no_captions', 'There are no captions on the reel yet')
      const did: string[] = []
      if (s.text) {
        const name = w.captionStyle?.(p, s.text)
        if (name) did.push(name)
      }
      const style = p.captions!.style
      const color = colorOf(s.color)
      if (color) {
        style.base.color = color
        // The word being said still stands out from the rest.
        if (style.activeColor.slice(0, 7).toLowerCase() === color.toLowerCase())
          style.activeColor = color === COLORS.white ? COLORS.yellow! : COLORS.white!
        did.push(colorName(color))
      }
      if (s.value && s.value > 0 && s.value !== 100) {
        const size = clamp(Math.round((style.base.fontSize * s.value) / 100), 24, 200)
        if (size !== style.base.fontSize)
          did.push(size > style.base.fontSize ? 'bigger' : 'smaller')
        style.base.fontSize = size
      }
      if (s.place && s.place !== 'start' && s.place !== 'end') {
        style.y = TEXT_Y[s.place]
        did.push(`at the ${s.place}`)
      }
      return did.length ? [`Captions: ${did.join(', ')}`] : []
    }
    case 'music_volume': {
      const bed = musicBed(p)
      if (!bed) throw new OpError('no_music', 'There is no music on the reel yet')
      const before = Math.round(bed.audio.volume * 100)
      const v = clamp(Math.round(s.value ?? before), 0, 200)
      bed.audio.volume = v / 100
      bed.audio.muted = false
      return [`Music volume ${before} → ${v} %`]
    }
    case 'music_start': {
      if (!musicBed(p)) throw new OpError('no_music', 'There is no music on the reel yet')
      const t = s.text ?? ''
      const from =
        s.value !== undefined && s.value > 0
          ? Math.round(s.value * SEC)
          : /chorus|drop|hook|best/i.test(t)
            ? ('drop' as const)
            : ('start' as const)
      const now = startMusicFrom(p, assets, { from })
      return now === undefined
        ? []
        : [now > 0 ? `The song starts at ${at(now)} s` : 'The song plays from its beginning']
    }
    case 'music_fade': {
      const bed = musicBed(p)
      if (!bed) throw new OpError('no_music', 'There is no music on the reel yet')
      const long = clamp(Math.round((s.value ?? 1.5) * SEC), 0, Math.floor(bed.duration / 2))
      const both = !s.place || (s.place !== 'start' && s.place !== 'end')
      if (s.place === 'start') bed.audio.fadeIn = long
      if (s.place === 'end' || both) bed.audio.fadeOut = long
      return [
        long
          ? `The music fades ${s.place === 'start' ? 'in' : 'out'} over ${at(long)} s`
          : 'No music fade',
      ]
    }
    case 'music_remove':
      return removeMusic(p, { markers: true })
        ? ['Music removed']
        : ['There is no music on the reel']
    case 'clip_volume': {
      const v = clamp(Math.round(s.value ?? 100), 0, 400)
      const list = clips().filter((c) => c.type === 'video')
      if (!list.length) throw new OpError('no_audio', 'Photos have no sound of their own')
      for (const c of list) {
        c.audio.muted = v === 0
        if (v > 0) c.audio.volume = v / 100
      }
      return [v === 0 ? `Muted ${who(list)}` : `Own sound at ${v} % (${who(list)})`]
    }
    default:
      throw new OpError('not_a_step', `“${s.do}” is prepared by the editor`)
  }
}

/* ------------------------------------------------------------------ the length asked for */

/** How long the reel has to be: exactly, or at most. */
export interface LengthGoal {
  seconds: number
  /** "under 5 s": never over, and a reel already shorter stays as it is. */
  atMost: boolean
}

/**
 * The last word on length: whatever the other steps did, the reel ends up as long as asked,
 * to the frame. Clips whose own length was asked for keep it unless the rest cannot make
 * room. Returns a line only when the footage does not allow it.
 */
export function meetGoal(
  p: Project,
  goal: LengthGoal,
  assets: StyleAssets,
  pinned: ReadonlySet<string> = new Set(),
): string | undefined {
  const now = reelLength(p)
  const want = Math.round(goal.seconds * SEC)
  if (!now || (goal.atMost && now <= want)) return undefined
  settleLength(p, want, assets, pinned)
  const after = reelLength(p)
  const frame = minClipDuration(p.settings.fps) + 1_000
  if (Math.abs(after - want) <= frame) return undefined
  return after < want
    ? `That is all the footage there is: ${secs(after)}. Add a clip or a photo to make it ${goal.seconds} s`
    : `${mainClips(p).length} clips need at least ${secs(after)}. Remove some to get to ${goal.seconds} s`
}
