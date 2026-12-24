/** Shared types of the trend engine. */

/** What a signal describes; drives how it is matched and what the generator does with it. */
/** Social platforms a source speaks for ("Trending on TikTok" badges). */
export type Platform = 'tiktok' | 'instagram' | 'x' | 'youtube'

export type SignalKind =
  | 'topic' // a subject people search/watch right now ("oklahoma state basketball")
  | 'hashtag' // "#photodump"
  | 'sound' // a song/sound that is trending (meta: artist, bpm, genre)
  | 'format' // an edit format ("pov", "photo dump", "grwm")
  | 'aesthetic' // a look / colour word ("y2k", "pastel", "neon")
  | 'caption' // a caption-style cue ("lowercase", "word by word", "karaoke")

/** Creator niches a topic or sound can belong to (Settings → Trends → My niches). */
export const NICHES = [
  'fitness',
  'food',
  'travel',
  'fashion',
  'tech',
  'comedy',
  'beauty',
  'gaming',
  'music',
  'lifestyle',
] as const
export type Niche = (typeof NICHES)[number]

/** Where an item is in its life on the charts (Virlo-style creator labels). */
export type Lifecycle = 'new' | 'rising' | 'peaking' | 'steady' | 'fading'

export interface SignalMeta {
  artist?: string
  bpm?: number
  genre?: string
  /** Musical key ("C#m", "F") when an enrichment source knows it. */
  key?: string
  /** Genre/mood tags (Last.fm). */
  tags?: string[]
  /** A page where the real song can be opened (Spotify track, Apple, Deezer…). */
  link?: string
}

export interface TrendSignal {
  kind: SignalKind
  /** Normalised lower-case text ("photo dump", "#fyp" → "fyp"). */
  text: string
  /** 0..1 strength within its source (rank-based). */
  weight: number
  /** Source ids that reported it (filled by aggregation). */
  sources: string[]
  meta?: SignalMeta
  /** Niches it belongs to (topic/sound/hashtag). */
  niches?: Niche[]
  /** Source-reported growth per day (0.12 = +12 %/day), when a source gives one. */
  growth?: number
  /** Source-reported rank change since the previous chart (positive = climbing). */
  climb?: number
  /** Social platforms whose sources reported it (from the sources' `platform`). */
  platforms?: Platform[]
  /** A source's own stage label ("Rising" in an editors' roundup); rising wins. */
  stage?: 'rising' | 'fading'
  /**
   * Topics: what the strongest source said about it (Wikipedia's description, a headline),
   * so idea writing knows "wexford" is an Irish county and not a product.
   */
  context?: string
}

/** Ways of cutting and kinds of footage a format's explanation names (see formats.ts). */
export type FormatCue =
  | 'zoom-through'
  | 'pairs'
  | 'by-month'
  | 'switch'
  | 'sequence'
  | 'own-pictures'
  | 'performed'
  | 'graphic'
  | 'on-beat'
  | 'loop'
  | 'gentle'
  | 'warm-light'
  | 'close'
  | 'labelled'
  | 'opening-line'

/** What an explained format comes down to. */
export interface FormatFacts {
  cues: FormatCue[]
  /** Subjects its explanation keeps coming back to ("christmas", "couple"). */
  about: string[]
  pictures?: [number, number]
  /** Length of the whole thing. */
  seconds?: [number, number]
  /** Seconds per picture. */
  each?: [number, number]
  sound?: { title: string; artist?: string }
}

/** Raw observation from one source before extraction. */
export interface SourceItem {
  /** Title / name (a search term, a video title, a post title, a song). */
  title: string
  /** Extra text that may contain hashtags or format words (description, snippet). */
  text?: string
  /** 0..1 rank strength (1 = top of the chart). */
  weight: number
  kind: 'topic' | 'video' | 'post' | 'sound'
  meta?: SignalMeta & { tags?: string[] }
  /** Raw metric the source ranks by (streams, searches, views, posts). */
  value?: number
  /** Value change per day as a fraction of value (kworb Δstreams/streams…). */
  growth?: number
  /** Rank change since the previous chart (kworb "P+"), positive = up. */
  climb?: number
  /** Category the source assigned ("politics", "sports"…), used by the reel filter. */
  category?: string
  /** The source's own stage label for it (editors marking a sound "Rising"). */
  stage?: 'rising' | 'fading'
  /** Places gained since this source's list before (rise.ts); its own `climb` wins. */
  moved?: number
  /** What the source says about how a format is cut. */
  format?: FormatFacts
  /** Where and when the source published it. */
  from?: { name: string; url: string; date: string }
}

export interface SourceKeys {
  youtube?: string | undefined
  redditId?: string | undefined
  redditSecret?: string | undefined
  lastfm?: string | undefined
  getsongbpm?: string | undefined
  pinterest?: string | undefined
  instagramToken?: string | undefined
  instagramUserId?: string | undefined
  /** X API bearer token (pay-per-use; enables the official X trends source). */
  xBearer?: string | undefined
}

export interface SourceContext {
  /** Polite, cached GET (see http.ts). `cacheKey` keeps secrets out of cache files. */
  get(
    url: string,
    opts?: { headers?: Record<string, string>; ttlMs?: number; cacheKey?: string },
  ): Promise<string>
  /** Raw fetch for the rare non-GET call (OAuth token requests). */
  fetch: typeof fetch
  signal: AbortSignal
  now: Date
  /** ISO 3166-1 alpha-2 country this call is for ("IE"), or "GLOBAL" for global sources. */
  region: string
  /** Optional credentials from config (never logged). */
  keys: SourceKeys
}

/** A pluggable signal source. */
export interface TrendSource {
  id: string
  name: string
  /** How often the source is worth asking (its own cadence; see README "Freshness"). */
  ttlMs: number
  /**
   * How its data really changes, when that is known better than one interval (schedule.ts):
   * asked every `checkMs`, left alone for `quietMs` after a change, and one list compared with
   * the next, which comes after about `changesMs`.
   */
  cadence?: { checkMs: number; quietMs: number; changesMs: number }
  /** Fetched once per configured region (else once, region "GLOBAL"). */
  regional: boolean
  /** Off unless the owner switches it on (opt-in sources). */
  optIn?: boolean
  /** Attribution the UI shows next to its data (required by some terms). */
  credit?: { label: string; url: string }
  /** The social platform its data comes from (drives "Trending on TikTok" badges). */
  platform?: Platform
  /** Terms note shown in Settings → Trends (why an opt-in source starts off). */
  terms?: string
  /** Why it is off (missing key…), or undefined when usable. */
  disabledReason(ctx: Pick<SourceContext, 'keys'>): string | undefined
  /** Region codes it supports (others are skipped); undefined = any. */
  supports?(region: string): boolean
  fetch(ctx: SourceContext): Promise<SourceItem[]>
}

export interface SourceStatus {
  id: string
  name: string
  state: 'ok' | 'error' | 'disabled'
  items: number
  ms?: number
  error?: string
  checkedAt?: string
  /** Regions it was fetched for. */
  regions?: string[]
  /** Next time it is due (ISO). */
  nextAt?: string
  /** Switched off in Settings → Trends. */
  off?: boolean
  optIn?: boolean
  credit?: { label: string; url: string }
  platform?: Platform
  terms?: string
}
