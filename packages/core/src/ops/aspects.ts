/**
 * One side of the edit taken back while everything else stays: "undo just the text", "give me
 * my old song back but keep it at 8 seconds". An edit often changes several sides at once (a
 * look is colour, pace, moves, type and a song), so undoing goes by what a person names, not
 * by which step or turn did it: the side is copied from how the reel was.
 */
import type { AudioClip, MediaClip, Project, TextClip } from '../schema.ts'
import { clone, OpError } from './errors.ts'
import { editMain } from './main.ts'
import { musicBed, reelLength, removeMusic } from './music.ts'
import { defaultTrack, isMediaClip, mainTrack, placeClip } from './project.ts'
import { fitMusicToReel, keepStarts, settleLength, type StyleAssets } from './style.ts'
import { textSpans } from './textlayout.ts'

export const ASPECTS = [
  'text',
  'colour',
  'song',
  'length',
  'order',
  'clips',
  'transitions',
  'movement',
  'captions',
] as const
export type Aspect = (typeof ASPECTS)[number]

const main = (p: Project): MediaClip[] => mainTrack(p).clips.filter(isMediaClip)
const textsOf = (p: Project): TextClip[] => textSpans(p).map((s) => s.clip)

const PICTURE = ['adjustments', 'filter', 'effects', 'background', 'chromaKey'] as const
const MOTION = ['autoMotion', 'autoZoom', 'motionOrigin', 'transform'] as const
const TIMING = ['duration', 'in', 'speed', 'speedRamp'] as const

const pick = <K extends keyof MediaClip>(c: MediaClip, keys: readonly K[]) =>
  Object.fromEntries(keys.map((k) => [k, c[k]]))

/** Object keys in one order: a saved project comes back with its keys in another. */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x !== null && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  )

/** The side `aspect` of a reel as one value: equal values = that side is the same. */
export function aspectKey(p: Project, aspect: Aspect): string {
  const clips = main(p)
  switch (aspect) {
    case 'text':
      return stable(textsOf(p).map(({ start: _s, duration: _d, ...c }) => c))
    case 'colour':
      return stable([p.settings.letterbox, clips.map((c) => [c.id, pick(c, PICTURE)])])
    case 'song': {
      const bed = musicBed(p)
      return stable(bed && [bed.assetId, bed.in, bed.audio.volume, bed.audio.muted])
    }
    case 'length':
      return stable(
        clips.toSorted((a, b) => (a.id < b.id ? -1 : 1)).map((c) => [c.id, pick(c, TIMING)]),
      )
    case 'order':
      return clips.map((c) => c.id).join()
    case 'clips':
      return clips
        .map((c) => c.id)
        .toSorted()
        .join()
    case 'transitions':
      return stable(clips.map((c) => [c.id, c.transitionIn]))
    case 'movement':
      return stable(clips.map((c) => [c.id, pick(c, MOTION)]))
    case 'captions':
      return stable(p.captions && [p.captions.enabled, p.captions.style, p.captions.words.length])
  }
}

/** Puts `keys` of the clips that are in both back as they were. */
const copyBack = <K extends keyof MediaClip>(
  p: Project,
  from: Project,
  keys: readonly K[],
): void => {
  const old = new Map(main(from).map((c) => [c.id, c]))
  for (const c of main(p)) {
    const o = old.get(c.id)
    if (!o) continue
    for (const k of keys)
      if (o[k] === undefined) delete c[k]
      else c[k] = clone(o[k])
  }
}

const NAMES: Readonly<Record<Aspect, string>> = {
  text: 'The text is',
  colour: 'The colours are',
  song: 'The song is',
  length: 'The length is',
  order: 'The order is',
  clips: 'The clips are',
  transitions: 'The transitions are',
  movement: 'The movement is',
  captions: 'The captions are',
}

/** The clips that are in both, in the order they had; the others stay where they are. */
const orderAs = (p: Project, from: Project): void => {
  const rank = new Map(main(from).map((c, i) => [c.id, i]))
  const track = mainTrack(p)
  const known = track.clips
    .filter((c) => rank.has(c.id))
    .toSorted((a, b) => rank.get(a.id)! - rank.get(b.id)!)
  editMain(p, () => {
    track.clips = track.clips.map((c) => (rank.has(c.id) ? known.shift()! : c))
    const first = track.clips[0]
    if (first && isMediaClip(first)) delete first.transitionIn
  })
}

/** Makes one side of `p` what it was in `from`. Returns what changed; throws when nothing did. */
export function restoreAspect(
  p: Project,
  from: Project,
  aspect: Aspect,
  assets: StyleAssets,
): string[] {
  if (aspectKey(p, aspect) === aspectKey(from, aspect))
    throw new OpError('no_change', `${NAMES[aspect]} already as before`)
  const length = reelLength(p)
  switch (aspect) {
    case 'text': {
      const wasLong = reelLength(from)
      for (const t of p.tracks)
        if (t.kind === 'text') t.clips = t.clips.filter((c) => c.type !== 'text')
      for (const t of textsOf(from)) {
        const c = clone(t)
        // An end card stays at the end; nothing runs past it.
        const atEnd = Math.abs(c.start + c.duration - wasLong) < 300_000 && c.start > 0
        c.duration = Math.min(c.duration, length)
        if (atEnd || c.start + c.duration > length) c.start = Math.max(0, length - c.duration)
        placeClip(p, defaultTrack(p, 'text'), c)
      }
      p.tracks = p.tracks.filter((t) => t.kind !== 'text' || t.clips.length > 0)
      break
    }
    case 'colour':
      copyBack(p, from, PICTURE)
      if (from.settings.letterbox === undefined) delete p.settings.letterbox
      else p.settings.letterbox = from.settings.letterbox
      // The look is no longer all there, so a later one must not take its colours off again.
      if (from.look) p.look = clone(from.look)
      else delete p.look
      break
    case 'song': {
      const old = musicBed(from)
      removeMusic(p, { markers: true })
      if (old) {
        const bed: AudioClip = { ...clone(old), duration: Math.min(old.duration, length) }
        placeClip(p, defaultTrack(p, 'audio'), bed)
        p.markers = [
          ...p.markers.filter((m) => m.kind !== 'beat'),
          ...clone(from.markers.filter((m) => m.kind === 'beat' && m.t <= length)),
        ]
        fitMusicToReel(p, assets)
      }
      break
    }
    case 'length': {
      const same = aspectKey(p, 'clips') === aspectKey(from, 'clips')
      if (same) editMain(p, () => copyBack(p, from, TIMING))
      if (Math.abs(reelLength(p) - reelLength(from)) > 40_000)
        settleLength(p, reelLength(from), assets)
      fitMusicToReel(p, assets)
      if (p.look) delete p.look.pace
      break
    }
    case 'order':
      orderAs(p, from)
      break
    case 'clips': {
      const now = new Set(main(p).map((c) => c.id))
      const keep = new Set(main(from).map((c) => c.id))
      const track = mainTrack(p)
      editMain(p, () => {
        track.clips = track.clips.filter((c) => keep.has(c.id))
        main(from).forEach((c, i) => {
          if (!now.has(c.id)) track.clips.splice(Math.min(i, track.clips.length), 0, clone(c))
        })
      })
      fitMusicToReel(p, assets)
      break
    }
    case 'transitions':
      keepStarts(p, () => editMain(p, () => copyBack(p, from, ['transitionIn'])))
      break
    case 'movement':
      copyBack(p, from, MOTION)
      break
    case 'captions':
      if (from.captions) p.captions = clone(from.captions)
      else delete p.captions
      break
  }
  return [`${NAMES[aspect]} as before`]
}
