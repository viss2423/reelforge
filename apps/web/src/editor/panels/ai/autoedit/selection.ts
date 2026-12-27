/** Choose one chart reference locally. Audio always comes from the host's
 * licensed library, never from the chart, its preview or a template URL. */
import { MusicMood, wantsHandmade, type SongWish, type Us } from '@reelforge/core'
import type { MusicPort, MusicSuggestRequest, MusicTrack, TrendingSound, Trends } from './ports.ts'
import type { ReelSong } from './song.ts'
import type { Vibe } from './style.ts'

export type MusicHint = NonNullable<MusicSuggestRequest['sound']>

interface Selection {
  target: Us
  hasSpeech: boolean
  build?: boolean | undefined
  vibe: Vibe
  /** What goes with the pictures. */
  wish?: SongWish | undefined
  mood?: string | undefined
  song?: ReelSong | undefined
  musicHint?: MusicHint | undefined
  topic?: string | undefined
  trends?: Promise<Trends | undefined> | undefined
  onReference?: (sound: TrendingSound) => void
}

const key = (s?: string) => s?.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() ?? ''
const tempo = (n?: number) => (n && n >= 30 && n <= 300 ? n : undefined)
const moodOf = (s?: string) => MusicMood.safeParse(s).data

/** The feed request runs alongside analysis. Let cached metadata win without
 * holding the music lookup behind a slow or offline feed. */
async function quickFeed(feed: Selection['trends'], signal: AbortSignal) {
  if (!feed) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let finish: () => void
  const timeout = new Promise<undefined>((resolve) => {
    finish = () => resolve(undefined)
    timer = setTimeout(finish, 120)
    signal.addEventListener('abort', finish, { once: true })
  })
  try {
    return await Promise.race([feed.catch(() => undefined), timeout])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', finish!)
  }
}

function fromChart(s: TrendingSound): MusicHint {
  const { name, ...rest } = s
  return { title: name, ...rest }
}

function chooseReference(o: Selection, feed: Trends | undefined): MusicHint | undefined {
  if (o.song) return o.song
  // A manual mood is a request to change the soundtrack, including on remakes.
  if (o.mood) return undefined
  const topic = key(o.topic)
  const idea = topic && feed?.ideas?.find((i) => key(i.topic) === topic || key(i.title) === topic)
  const hint: MusicHint | undefined =
    o.musicHint ??
    (idea ? feed?.templates.find((t) => t.ref === idea.template)?.musicHint : undefined)
  const sounds = feed?.sounds ?? []
  // Pack descriptions ('Soft R&B, ~110 BPM') are tempo cues, not song titles.
  const cue = !hint?.artist && hint?.title.match(/(?:^|\s|~)(\d{2,3}(?:\.\d+)?)\s*bpm\b/i)
  if (hint && cue) {
    const bpm = tempo(hint.bpm) ?? tempo(Number(cue[1]))
    if (!bpm) return undefined
    const description = key(hint.title)
    const mood = MusicMood.options.find((name) => description.includes(name)) ?? o.vibe.mood
    let best: TrendingSound | undefined
    let bestDistance = Infinity
    for (const s of sounds) {
      const speed = tempo(s.bpm)
      if (!speed) continue
      const delta = Math.abs(speed - bpm)
      if (delta > bpm * 0.12) continue
      // Keep chart order for ties. A strong genre match can beat a song a few BPM closer.
      const distance =
        delta - (s.mood === mood ? 3 : 0) - (s.genre && description.includes(key(s.genre)) ? 5 : 0)
      if (distance < bestDistance) {
        best = s
        bestDistance = distance
      }
    }
    return best ? { ...fromChart(best), bpm } : { title: '', bpm, mood }
  }
  if (hint) {
    // The trend generator separates title and artist with a dash in a single field.
    const [title, credit] = hint.artist
      ? [hint.title, hint.artist]
      : hint.title.split(/\s+[\u2014\u2013]\s+/, 2)
    const match = sounds.find(
      (s) => key(s.name) === key(title) && (!credit || key(s.artist) === key(credit)),
    )
    return {
      ...(match ? fromChart(match) : {}),
      ...hint,
      title: title!.trim(),
      ...(credit?.trim() ? { artist: credit.trim() } : {}),
    }
  }
  // Ignore a viral song with an unrelated mood. Within a matching mood prefer
  // the closest tempo, preserving chart order for equally good candidates.
  let best: TrendingSound | undefined
  let gap = Infinity
  for (const s of sounds) {
    if (s.mood !== o.vibe.mood) continue
    const bpm = tempo(s.bpm)
    const distance = bpm ? Math.abs(bpm - o.vibe.bpm) : Infinity
    if (!best || distance < gap) {
      best = s
      gap = distance
    }
  }
  return best ? fromChart(best) : undefined
}

function clean(hint: MusicHint): MusicHint {
  const title = hint.title.trim().slice(0, 300)
  const artist = hint.artist?.trim().slice(0, 300)
  const genre = hint.genre?.trim().slice(0, 60)
  const mood = moodOf(hint.mood)
  const bpm = tempo(hint.bpm)
  const energy = hint.energy
  return {
    title,
    ...(artist ? { artist } : {}),
    ...(genre ? { genre } : {}),
    ...(mood ? { mood } : {}),
    ...(bpm ? { bpm } : {}),
    ...(energy !== undefined && Number.isFinite(energy)
      ? { energy: Math.max(0, Math.min(1, energy)) }
      : {}),
  }
}

/**
 * A quick reel builds up to something, so its music should too. Told by its pace, the style or the
 * words, because the song is chosen before the idea of the reel.
 */
export const buildsUp = (o: {
  length: Us
  pictures: number
  hasSpeech: boolean
  style: Vibe['id']
  words?: string | undefined
}): boolean =>
  !o.hasSpeech &&
  o.pictures >= 4 &&
  (o.length / o.pictures < 1_300_000 ||
    o.style === 'energetic' ||
    o.style === 'hype' ||
    o.style === 'beatdrop' ||
    wantsHandmade(o.words))

/** For many short shots: a song with the beats for them before one a little better, no more. */
export const quickFirst = (tracks: readonly MusicTrack[]): MusicTrack[] => {
  const at = (t: MusicTrack): number => (t.score ?? 0) + ((t.bpm ?? 0) >= 115 ? 0.12 : 0)
  return tracks.toSorted((a, b) => at(b) - at(a))
}

/** Called only for automatic library music, after checking manual audio,
 * explicit track picks, no-music mode and Instagram-only beat matching. */
export async function suggestMusic(
  music: Pick<MusicPort, 'suggest'>,
  o: Selection,
  signal: AbortSignal,
): Promise<MusicTrack[]> {
  signal.throwIfAborted()
  const feed = o.song || o.mood ? undefined : await quickFeed(o.trends, signal)
  signal.throwIfAborted()
  const hint = chooseReference(o, feed)
  const profile = hint && clean(hint)
  const sound = profile?.title && !/^any track at\b/i.test(profile.title) ? profile : undefined
  if (sound && !(o.wish && !o.song && !o.mood)) {
    const { title, ...rest } = sound
    o.onReference?.({ name: title, ...rest })
  }
  const base: MusicSuggestRequest = {
    order: 'trend',
    duration: o.target,
    hasSpeech: o.hasSpeech,
    ...(o.build ? { build: true } : {}),
    limit: 5,
    fast: true,
    analyze: 0,
  }
  // Nobody named a song or a mood: the pictures say what goes with them, not today's biggest hit.
  // The tempo of a template or an idea still counts.
  if (o.wish && !o.song && !o.mood) {
    const { mood: feel = o.vibe.mood, styles, not } = o.wish
    const tempo = o.musicHint || o.topic ? profile?.bpm : undefined
    return music.suggest(
      { ...base, mood: feel, styles, not, ...(tempo ? { targetBpm: tempo } : {}) },
      signal,
    )
  }
  const mood = moodOf(o.mood) ?? profile?.mood ?? o.vibe.mood
  const tracks = await music.suggest(
    {
      ...base,
      ...(sound
        ? { sound, ...(sound.mood || sound.genre ? {} : { mood }) }
        : { mood, ...(profile?.bpm ? { targetBpm: profile.bpm } : {}) }),
    },
    signal,
  )
  if (!sound?.artist) return tracks
  // Preserve version qualifiers. Case and spacing are cosmetic, but an edit,
  // cover or remix with another credit is only a similar song.
  return tracks
    .map((t) =>
      t.license && key(t.title) === key(sound.title) && key(t.artist) === key(sound.artist)
        ? { ...t, exactMatch: true }
        : t,
    )
    .toSorted((a, b) => Number(!!b.exactMatch) - Number(!!a.exactMatch))
}
