/**
 * Trending sounds for the editor: a musical profile per chart sound (tempo, genre, mood,
 * energy) that the music library ranks royalty-free tracks against, and — only when the
 * host opts in (TRENDS_SOUND_PREVIEW=1) — Deezer's official 30 s `preview` clip of a sound
 * so the owner can hear the reel with the real sound before posting.
 *
 * Preview audio is only ever streamed through to the editor for playback: it is never
 * written to disk, never becomes a project asset and never reaches an export. Apple's
 * iTunes Search API previews are deliberately not used (Apple's terms forbid previews
 * "synchronized with video"). See music/README.md ("Trending sounds") for the terms review.
 */
import type { MusicMood, TrendSoundProfile } from '@reelforge/core'
import { DEFAULT_BPM } from './bpm.ts'

/** One sound as listed by `GET /api/trends`. */
export interface TrendSound {
  title: string
  artist?: string | undefined
  bpm: number
  measured: boolean
  weight: number
  genre?: string | undefined
  key?: string | undefined
  tags?: string[] | undefined
}

interface GenreFeel {
  re: RegExp
  mood: MusicMood
  energy: number
}

/** Words editors and listeners describe a song with: they say more than its genre. */
const MOOD_WORDS: readonly GenreFeel[] = [
  { re: /\b(sad|melanchol\w*|heartbreak|emotional|bittersweet|tender|nostalgic)\b/i, mood: 'emotional', energy: 0.35 }, // prettier-ignore
  { re: /\b(romantic|love|sensual|flirty|intimate)\b/i, mood: 'romantic', energy: 0.45 },
  { re: /\b(dark|eerie|moody|haunting|ominous)\b/i, mood: 'dark', energy: 0.5 },
  { re: /\b(chill|calm|mellow|soft|relaxed|dreamy|smooth|warm|cozy|laid.?back)\b/i, mood: 'chill', energy: 0.35 }, // prettier-ignore
  { re: /\b(epic|cinematic|dramatic|magical|orchestral)\b/i, mood: 'cinematic', energy: 0.55 },
  { re: /\b(energetic|hype|high.?energy|aggressive|hard.?hitting|fast)\b/i, mood: 'energetic', energy: 0.85 }, // prettier-ignore
  { re: /\b(funny|comedic|silly|quirky|goofy)\b/i, mood: 'funny', energy: 0.6 },
  { re: /\b(inspiring|uplifting|hopeful|motivational)\b/i, mood: 'inspiring', energy: 0.6 },
  { re: /\b(upbeat|happy|fun|playful|bright|cheerful|joyful|festive|celebratory|bouncy)\b/i, mood: 'upbeat', energy: 0.7 }, // prettier-ignore
]

/** Genres worth reading out of a sentence about a song. */
const GENRE_WORDS =
  /\b(hip.?hop|rap|drill|house|techno|edm|r&b|soul|indie|folk|country|rock|punk|metal|pop|k-?pop|reggaeton|latin|afrobeats?|amapiano|jazz|doo.?wop|ballad|acoustic|lo-?fi|bollywood|punjabi|bhangra)\b/gi

/** The mood and genre words of an editor's sentence about a song, as tags (at most 6). */
export const feelTags = (text: string): string[] => {
  const all = [
    ...MOOD_WORDS.flatMap((m) => [...text.matchAll(new RegExp(m.re.source, 'gi'))]),
    ...text.matchAll(GENRE_WORDS),
  ].toSorted((a, b) => a.index - b.index)
  return [...new Set(all.map((m) => m[0].toLowerCase()))].slice(0, 6)
}

/** Typical feel of a chart genre (first match wins; pop last because it is the catch-all). */
const GENRE_FEEL: readonly GenreFeel[] = [
  { re: /devotional|bhajan|sufi|ghazal/i, mood: 'chill', energy: 0.4 },
  { re: /punjabi|bhangra/i, mood: 'energetic', energy: 0.8 },
  { re: /bollywood|indian|tamil|telugu|malayalam|kannada|hindi|desi/i, mood: 'upbeat', energy: 0.65 }, // prettier-ignore
  { re: /hip.?hop|rap|trap|drill/i, mood: 'energetic', energy: 0.75 },
  { re: /dance|electronic|edm|house|techno/i, mood: 'energetic', energy: 0.85 },
  { re: /reggaeton|latin|afro/i, mood: 'upbeat', energy: 0.75 },
  { re: /rock|metal|punk/i, mood: 'energetic', energy: 0.8 },
  { re: /k-?pop/i, mood: 'upbeat', energy: 0.75 },
  { re: /r&b|soul/i, mood: 'romantic', energy: 0.5 },
  { re: /alternative|indie/i, mood: 'inspiring', energy: 0.6 },
  { re: /country/i, mood: 'upbeat', energy: 0.6 },
  { re: /singer|songwriter|folk|acoustic/i, mood: 'emotional', energy: 0.4 },
  { re: /holiday|christmas/i, mood: 'upbeat', energy: 0.6 },
  { re: /jazz|blues/i, mood: 'chill', energy: 0.4 },
  { re: /soundtrack|classical|ambient|score/i, mood: 'cinematic', energy: 0.45 },
  { re: /lo-?fi/i, mood: 'lofi', energy: 0.3 },
  { re: /pop/i, mood: 'upbeat', energy: 0.65 },
]

/** Tempo-based fallback when the genre says nothing. */
const tempoFeel = (bpm: number): { mood: MusicMood; energy: number } =>
  bpm >= 125
    ? { mood: 'energetic', energy: 0.8 }
    : bpm >= 100
      ? { mood: 'upbeat', energy: 0.65 }
      : bpm >= 85
        ? { mood: 'inspiring', energy: 0.5 }
        : { mood: 'chill', energy: 0.35 }

/** Mood and energy of a sound from its genre (else its tempo). */
export const soundFeel = (
  s: Pick<TrendSound, 'bpm' | 'genre' | 'tags'>,
): { mood: MusicMood; energy: number } => {
  // Listener tags (Last.fm: "dance", "chill", "sad") say more than a store genre.
  const tags = (s.tags ?? []).join(' ')
  const text = `${tags} ${s.genre ?? ''}`.trim()
  const g = text
    ? (MOOD_WORDS.find((f) => f.re.test(tags)) ?? GENRE_FEEL.find((f) => f.re.test(text)))
    : undefined
  if (g) {
    // Fast songs of a calm genre still feel livelier (and vice versa).
    const nudge = s.bpm >= 128 ? 0.1 : s.bpm <= 80 ? -0.1 : 0
    return { mood: g.mood, energy: Math.min(1, Math.max(0, g.energy + nudge)) }
  }
  return tempoFeel(s.bpm)
}

/**
 * Something is known about how the song sounds. Without a measured tempo, a genre or a word on
 * its mood, the 120 BPM it is listed with is a placeholder: matching songs to that gave every
 * unknown sound the same stand-in.
 */
export const feelKnown = (s: Pick<TrendSound, 'measured' | 'genre' | 'tags'>): boolean =>
  s.measured || Boolean(s.genre) || Boolean(s.tags?.length)

/** The tempo is measured or typical of the genre, not the placeholder. */
const tempoKnown = (s: TrendSound): boolean =>
  s.bpm > 0 && (s.measured || Boolean(s.genre) || s.bpm !== DEFAULT_BPM)

/** The profile the music library ranks against. */
export const soundProfile = (s: TrendSound): TrendSoundProfile => {
  const feel = feelKnown(s) ? soundFeel(s) : undefined
  return {
    title: s.title.slice(0, 300),
    ...(s.artist ? { artist: s.artist.slice(0, 300) } : {}),
    ...(tempoKnown(s) ? { bpm: s.bpm } : {}),
    ...(s.genre ? { genre: s.genre.slice(0, 60) } : {}),
    ...(s.key ? { key: s.key.slice(0, 4) } : {}),
    ...(s.tags?.length ? { tags: s.tags.slice(0, 12).map((t) => t.slice(0, 40)) } : {}),
    ...feel,
    weight: Math.min(1, Math.max(0, s.weight)),
  }
}

/* ------------------------------------------------------------------ official previews */

export interface SoundPreview {
  /** Direct URL of the 30 s clip on the provider's CDN (short-lived for Deezer). */
  url: string
  source: 'deezer'
  /** Seconds (Deezer serves 30 s clips). */
  duration: number
  /** Track page on the provider (attribution / "listen on"). */
  link?: string | undefined
}

/** CDN hosts preview audio may be proxied from (anything else is refused). */
const PREVIEW_HOSTS = [/\.dzcdn\.net$/i]

export const isPreviewHost = (url: string): boolean => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && PREVIEW_HOSTS.some((re) => re.test(u.hostname))
  } catch {
    return false
  }
}

const norm = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Loose title/artist check so a search never returns an unrelated song's preview. */
export const sameSong = (
  want: { title: string; artist?: string | undefined },
  got: { title: string; artist?: string | undefined },
): boolean => {
  const wt = norm(want.title)
  const gt = norm(got.title)
  if (!wt || !gt || !(gt.includes(wt) || wt.includes(gt))) return false
  if (!want.artist || !got.artist) return true
  const wa = norm(want.artist).split(' ')[0] ?? ''
  return norm(got.artist).includes(wa)
}

type Fetch = typeof fetch

interface DeezerSearch {
  data?: Array<{ title: string; preview?: string; link?: string; artist?: { name: string } }>
}

/** Resolves sound → official preview (memoised for 10 minutes: Deezer URLs expire). */
export class SoundPreviews {
  readonly #fetch: Fetch
  readonly #ua: string
  readonly #now: () => number
  readonly #cache = new Map<string, { at: number; value: SoundPreview | undefined }>()

  constructor(opts: { fetch?: Fetch; userAgent: string; now?: () => number }) {
    this.#fetch = opts.fetch ?? fetch
    this.#ua = opts.userAgent
    this.#now = opts.now ?? Date.now
  }

  async #json<T>(url: string, signal?: AbortSignal): Promise<T | undefined> {
    try {
      const res = await this.#fetch(url, {
        headers: { 'user-agent': this.#ua, accept: 'application/json' },
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
          : AbortSignal.timeout(8000),
      })
      return res.ok ? ((await res.json()) as T) : undefined
    } catch (err) {
      if (signal?.aborted) throw err
      return undefined
    }
  }

  async resolve(
    sound: { title: string; artist?: string | undefined },
    signal?: AbortSignal,
  ): Promise<SoundPreview | undefined> {
    const key = `${norm(sound.title)}|${norm(sound.artist ?? '')}`
    const hit = this.#cache.get(key)
    if (hit && this.#now() - hit.at < 10 * 60_000) return hit.value
    const value = await this.#deezer(sound, signal)
    this.#cache.set(key, { at: this.#now(), value })
    if (this.#cache.size > 200) this.#cache.delete(this.#cache.keys().next().value!)
    return value
  }

  async #deezer(
    s: { title: string; artist?: string | undefined },
    signal?: AbortSignal,
  ): Promise<SoundPreview | undefined> {
    const q = s.artist ? `artist:"${s.artist}" track:"${s.title}"` : s.title
    const r = await this.#json<DeezerSearch>(
      `https://api.deezer.com/search?limit=5&q=${encodeURIComponent(q)}`,
      signal,
    )
    const hit = r?.data?.find(
      (t) =>
        t.preview &&
        isPreviewHost(t.preview) &&
        sameSong(s, { title: t.title, artist: t.artist?.name }),
    )
    return hit?.preview
      ? { url: hit.preview, source: 'deezer', duration: 30, link: hit.link }
      : undefined
  }

  /** Opens the preview audio for streaming (no caching, no disk). */
  async open(preview: SoundPreview, signal?: AbortSignal): Promise<Response> {
    if (!isPreviewHost(preview.url)) throw new Error('preview host not allowed')
    const res = await this.#fetch(preview.url, {
      headers: { 'user-agent': this.#ua },
      redirect: 'follow',
      ...(signal ? { signal } : {}),
    })
    if (!res.ok || !res.body) throw new Error(`preview unavailable (${res.status})`)
    if (res.url && !isPreviewHost(res.url)) throw new Error('preview redirected off the CDN')
    return res
  }
}
