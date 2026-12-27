/**
 * Sound for what moves: a band that slides in, a print that lands, a whip, the last picture.
 * Read off the finished timeline, so every sound has something to be seen with it; a plain cut
 * has the song alone. Ordinary audio clips, like the layers they belong to (reel/layers.ts).
 */
import { newId } from '../ids.ts'
import { reelLength } from '../ops/music.ts'
import { addTrack, mainTrackLayout, sortTrack } from '../ops/project.ts'
import { AudioClip, type Asset, type Origin, type Project, type Track, type Us } from '../schema.ts'
import { isLaid, PREFIX, RUNS } from './layers.ts'
import { SOUND_KIT, SOUND_KIT_ID, type SoundName } from './soundkit.ts'

const NAME = `${PREFIX}Sound`
/** Closer together they are a rattle. */
const APART: Us = 260_000
/** Under the song, never over it. */
const VOLUME: Readonly<Record<SoundName, number>> = {
  slide: 0.24,
  slideBack: 0.24,
  paper: 0.34,
  paperLow: 0.34,
  shutter: 0.26,
  whoosh: 0.32,
  rise: 0.2,
  land: 0.5,
}
/** What each kind of layer sounds like; those that belong to the picture itself have no sound. */
type SoundKind = 'slide' | 'paper' | 'shutter'
const KINDS: Readonly<Record<string, SoundKind>> = {
  [RUNS.band]: 'slide',
  [RUNS.wall]: 'shutter',
  [RUNS.print]: 'paper',
  [RUNS.paper]: 'paper',
  [RUNS.zoom]: 'slide',
  [RUNS.table]: 'slide',
  [RUNS.throw]: 'slide',
  'Band of the day': 'slide',
  'Row of pictures': 'slide',
  Strip: 'slide',
  'Film strip': 'slide',
  'Four at once': 'shutter',
  'Contact sheet': 'shutter',
  Window: 'shutter',
  'Closer look': 'shutter',
  'Match cut': 'shutter',
  Repeat: 'shutter',
  'Next subject': 'paper',
  Inside: 'paper',
}

const isSound = (c: Track['clips'][number]): c is AudioClip =>
  c.type === 'audio' && c.role === 'sfx' && c.origin?.by === 'autoedit' && c.name === NAME

/** Takes out the sounds an earlier run added; true when their track had been muted. */
const clearSounds = (p: Project): boolean => {
  let muted = false
  p.tracks = p.tracks.filter((t) => {
    if (t.kind !== 'audio' || t.locked || !t.clips.some(isSound)) return true
    muted ||= t.muted
    t.clips = t.clips.filter((c) => !isSound(c)) as typeof t.clips
    return t.clips.length > 0
  })
  return muted
}

export interface SoundRun {
  origin: Origin
  /** Calm reels have softer sounds, and nothing that builds up. */
  calm?: boolean
}

/** Puts the sounds to the pictures. Without the kit, or with speech, there are none. */
export function scoreReel(
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  run: SoundRun | undefined,
): number {
  const muted = clearSounds(p)
  if (!run || !assets[SOUND_KIT_ID]) return 0
  // A locked track of them is kept as it is.
  if (p.tracks.some((t) => t.clips.some(isSound))) return 0
  const cuts = mainTrackLayout(p)
  const length = reelLength(p)
  if (cuts.length < 2) return 0
  const wanted: { at: Us; name: SoundName; weight: number }[] = []

  // What is laid over the picture, by when it comes; at the very start nothing arrives.
  const arrivals = new Map<Us, Set<SoundKind>>()
  for (const t of p.tracks)
    if (t.kind === 'overlay' && !t.hidden)
      for (const c of t.clips) {
        const kind = isLaid(c) ? KINDS[c.name!.slice(PREFIX.length)] : undefined
        if (!kind || c.start < 100_000 || c.start >= length) continue
        const at = [...arrivals.keys()].find((x) => Math.abs(x - c.start) < 40_000) ?? c.start
        arrivals.set(at, (arrivals.get(at) ?? new Set()).add(kind))
      }
  let turn = 0
  for (const [at, kinds] of [...arrivals].toSorted((x, y) => x[0] - y[0])) {
    const second = turn++ % 2 === 1
    // On the cut, where the beat is and the new picture is first seen. Heard only once a paper
    // has come to rest, the taps trail the music.
    const name = kinds.has('slide')
      ? second
        ? 'slideBack'
        : 'slide'
      : kinds.has('paper')
        ? second
          ? 'paperLow'
          : 'paper'
        : 'shutter'
    wanted.push({ at, name, weight: 1 })
  }
  for (const e of cuts.slice(1)) {
    const over =
      e.clip.type === 'video' || e.clip.type === 'image' ? e.clip.transitionIn : undefined
    if (over && /^(whip|slide|smooth)/.test(over.type))
      wanted.push({ at: e.start + over.duration / 2, name: 'whoosh', weight: 2 })
  }
  // The last picture arrives, when there is time to look at it.
  const last = cuts.at(-1)!
  if (cuts.length >= 4 && last.end - last.start >= 700_000) {
    wanted.push({ at: last.start, name: 'land', weight: 4 })
    if (!run.calm && length >= 8_000_000) wanted.push({ at: last.start, name: 'rise', weight: 3 })
  }

  // The weightier ones first; a small one too close to another is left out.
  const kept: typeof wanted = []
  for (const w of wanted.toSorted((a, b) => b.weight - a.weight || a.at - b.at))
    if (
      kept.every((k) => Math.abs(k.at - w.at) >= APART || (k.name === 'land' && w.name === 'rise'))
    )
      kept.push(w)

  let track: Track | undefined
  let n = 0
  let free: Us = 0
  const clips = kept
    .map((w) => ({ ...w, from: Math.round(w.at - SOUND_KIT[w.name].hit) }))
    .toSorted((a, b) => a.from - b.from)
  for (const [i, w] of clips.entries()) {
    const s = SOUND_KIT[w.name]
    // One at a time on their track: a tail gives way to the next sound, but not to a build-up.
    // That begins in silence, and would take a whip away at its crest.
    const start = Math.max(free, 0, w.from)
    const next = clips.slice(i + 1).find((x) => x.name !== 'rise')
    const until = Math.min(length, w.from + s.duration, next?.from ?? Infinity)
    if (until - start < 60_000) continue
    track ??= addTrack(p, 'audio')
    track.muted = muted
    const cut = until < w.from + s.duration
    ;(track.clips as AudioClip[]).push(
      AudioClip.parse({
        id: newId('c_'),
        type: 'audio',
        assetId: SOUND_KIT_ID,
        start,
        duration: until - start,
        in: s.in + (start - w.from),
        role: 'sfx',
        name: NAME,
        origin: { ...run.origin },
        audio: {
          volume: VOLUME[w.name] * (run.calm ? 0.7 : 1),
          fadeOut: cut ? Math.min(30_000, until - start) : 0,
        },
      }),
    )
    free = until
    n++
  }
  return n
}

/**
 * Notes which picture each sound belongs to in `was`. The function it returns puts them back
 * there after `p` was cut anew; a sound whose picture is gone goes with it. One that was moved
 * by hand in between stays where it was put.
 */
export function holdSounds(was: Project): (p: Project) => void {
  const cuts = mainTrackLayout(was)
  const held = new Map(
    was.tracks.flatMap((t) =>
      t.clips.filter(isSound).flatMap((c) => {
        const kit = Object.values(SOUND_KIT).find((s) => c.in >= s.in && c.in < s.in + s.duration)
        const hit = c.start + (kit ? Math.max(0, kit.in + kit.hit - c.in) : 0)
        const e = cuts.findLast((x) => x.start <= hit + 20_000)
        return e
          ? [[c.id, { shot: e.clip.id, after: c.start - e.start, start: c.start }] as const]
          : []
      }),
    ),
  )
  return (p) => {
    if (!held.size) return
    const now = new Map(mainTrackLayout(p).map((e) => [e.clip.id, e]))
    const end = reelLength(p)
    // Most edits move no picture: then nothing is written.
    const stays = p.tracks.every((t) =>
      t.clips.every((c) => {
        const h = held.get(c.id)
        const e = h && now.get(h.shot)
        return (
          !h || (e && Math.max(0, e.start + h.after) === h.start && c.start + c.duration <= end)
        )
      }),
    )
    if (stays) return
    p.tracks = p.tracks.filter((t) => {
      if (t.kind !== 'audio' || t.locked || !t.clips.some(isSound)) return true
      const moved = t.clips.flatMap((c) => {
        const h = held.get(c.id)
        if (!h || !isSound(c) || c.start !== h.start) return [c]
        const e = now.get(h.shot)
        if (!e) return []
        c.start = Math.max(0, e.start + h.after)
        return [c]
      })
      t.clips = moved as typeof t.clips
      sortTrack(t)
      t.clips = t.clips.filter((c, i) => {
        if (!isSound(c)) return true
        const next = t.clips[i + 1]?.start ?? Infinity
        c.duration = Math.min(c.duration, end - c.start, next - c.start)
        return c.duration >= 60_000
      }) as typeof t.clips
      return t.clips.length > 0
    })
  }
}
