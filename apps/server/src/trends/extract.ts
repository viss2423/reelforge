/**
 * Signal extraction: raw source items (search terms, video/post titles, songs) → weighted,
 * de-duplicated trend signals (topics, hashtags, sounds, edit formats, aesthetics, caption
 * cues). Pure and deterministic; the lexicons below are the engine's vocabulary and the
 * same words pack items are tagged with, which is what makes ranking work without an LLM.
 */
import { blockReason, classifyTopic, hasCreatorCue, nichesOf } from './classify.ts'
import { platformsOf } from './sources/platforms.ts'
import {
  NICHES,
  type Niche,
  type SignalKind,
  type SignalMeta,
  type SourceItem,
  type TrendSignal,
} from './types.ts'

/** Canonical phrase → pattern (matched on normalised text). */
type Lexicon = ReadonlyArray<readonly [string, RegExp]>

export const FORMATS: Lexicon = [
  ['pov', /\bpov\b|point of view/],
  ['photo dump', /photo ?dump|camera roll/],
  ['grwm', /\bgrwm\b|get ready with me/],
  ['day in my life', /day in (my|the) life|\bditl\b|a day with me/],
  ['storytime', /\bstory ?time\b|\banimated story\b/],
  ['outfit transition', /outfit (transition|change|check)|\bootd\b/],
  [
    'before and after',
    /\bbefore (?:and|&|n) after\b|\bthen (?:and|vs|&) now\b|\bold photo\b.{0,65}\b(?:new|recent|current) (?:one|photo)\b/,
  ],
  ['skit', /\bskits?\b|\bparod(?:y|ies)\b/],
  ['reveal', /\b(?:reveal|soft launch|big reveal)\b/],
  ['lip sync', /\blip ?sync(?:s|ing)?\b/],
  ['text overlay', /\b(?:open|start)s? with text\b|\btext overlay\b/],
  ['glow up', /glow ?up|transformation/],
  ['tutorial', /tutorial|how to\b|step by step/],
  ['recipe', /recipe|what i eat|cooking/],
  ['unboxing', /\bunbox(?:ing)?\b|\bhaul\b|#\w*haul\b/],
  ['routine', /(morning|night|skincare|gym) routine/],
  ['tier list', /tier list|ranking (every|all)/],
  ['reaction', /reacting to|reaction/],
  ['wait for it', /wait for it|watch (till|until) the end/],
  ['part two', /\bpart (2|two|ii)\b/],
  ['come with me', /come with me|join me/],
  ['vlog', /\bvlog/],
  ['challenge', /challenge\b/],
  ['countdown', /\btop (3|5|10)\b|countdown/],
  ['travel', /\btravel|\btrip\b|vacation|itinerary/],
  ['workout', /workout|\bgym\b|fitness/],
  ['podcast', /podcast|interview/],
  ['product', /review\b|must ?haves?|amazon finds|product/],
  ['recap', /recap|year in review|wrapped/],
  ['carousel', /carousel|slideshow/],
  ['beat sync', /\bbeat ?sync|\bon (?:the )?beat\b|\b(?:beat|rhythm|velocity) edit\b/],
]

export const AESTHETICS: Lexicon = [
  ['y2k', /\by2k\b|digicam/],
  ['coquette', /coquette/],
  ['clean girl', /clean girl|that girl/],
  ['old money', /old money|quiet luxury/],
  ['cottagecore', /cottagecore/],
  ['dark academia', /dark academia/],
  ['retro', /\bretro\b|throwback|\b2016\b|nostalgi/],
  ['vintage', /vintage|sepia/],
  ['film', /\bfilm (look|grain|camera)|\b35 ?mm|analog/],
  ['cinematic', /cinematic|movie look/],
  ['neon', /\bneon\b|cyberpunk/],
  ['pastel', /pastel/],
  ['minimal', /minimal/],
  ['cozy', /\bcozy|\bcosy|hygge/],
  ['moody', /\bmoody|dark aesthetic/],
  ['lofi', /lo-?fi/],
  ['dreamy', /dreamy|ethereal/],
  ['glitch', /glitch|\bvhs\b/],
  ['warm', /\bwarm|golden hour|autumn|fall\b/],
  ['cool', /\bwinter|\bsnow|\bicy\b|frost/],
  ['holiday', /christmas|holiday|xmas|festive|thanksgiving|halloween|new year/],
  ['red', /\bred\b/],
  ['pink', /\bpink\b/],
  ['green', /\bgreen\b/],
  ['gold', /\bgold(en)?\b/],
  ['black and white', /black (and|&) white|\bb&w\b|monochrome/],
]

export const CAPTION_CUES: Lexicon = [
  ['lowercase', /lowercase|lower case|no caps/],
  ['uppercase', /all caps|uppercase/],
  ['karaoke', /karaoke|word highlight/],
  ['word by word', /word by word|one word at a time/],
  ['typewriter', /typewriter|typing/],
  ['text message', /text message|imessage|texting/],
  ['handwritten', /handwritten|handwriting|\bmarker\b/],
  ['bold', /\bbold\b|big text/],
  ['highlight', /highlight/],
  ['subtitles', /subtitles|captions?\b/],
]

/** Calendar moments that are always in season (free, always-available signals). */
const SEASONAL: Record<number, string[]> = {
  0: ['new year', 'winter', 'goals'],
  1: ['valentines', 'winter', 'love'],
  2: ['spring', 'spring break'],
  3: ['spring', 'easter'],
  4: ['summer', 'graduation'],
  5: ['summer', 'travel'],
  6: ['summer', 'travel'],
  7: ['summer', 'back to school'],
  8: ['autumn', 'back to school'],
  9: ['autumn', 'halloween'],
  10: ['autumn', 'holiday', 'thanksgiving', 'black friday'],
  11: ['holiday', 'christmas', 'winter', 'recap', 'new year'],
}

/**
 * How much a source's items count. Instagram, TikTok and X are what ReelForge follows; music
 * charts only confirm which sounds are trending.
 */
export const SOURCE_WEIGHT: Record<string, number> = {
  // Platform charts and editors' roundups: what short-form video is actually using.
  instagram: 1.3,
  'newengen-instagram-roundup': 1.2,
  'newengen-tiktok-roundup': 1.3,
  'instagram-roundup': 1.2,
  'tiktok-roundup': 1.3,
  'tiktok-songs': 1.3,
  'tiktok-hashtags': 1,
  // X trends are mostly news and sport chatter (filtered hard): light confirmation weight.
  'x-trends': 0.6,
  'x-api': 0.6,
  // Music charts: sound signals only (they confirm a sound that is trending on the apps).
  kworb: 1.1,
  'apple-music': 1,
  deezer: 1,
  lastfm: 0.7,
  shazam: 0.9,
  // Off by default (not Instagram, TikTok or X): opt-in only.
  youtube: 0.8,
  reddit: 0.6,
  pinterest: 0.6,
  calendar: 0.5,
}

/**
 * Sources whose topics are mostly news (X trends): a topic from them must name creator
 * content (a format, challenge, sound…) to count; their hashtags pass the usual news filter.
 */
export const NEWS_PRONE_SOURCES: ReadonlySet<string> = new Set(['x-trends', 'x-api'])

/**
 * Sources that only speak for sounds (music charts): anything else they report is ignored,
 * so a chart never brings a topic or a hashtag of its own.
 */
export const SOUND_ONLY_SOURCES: ReadonlySet<string> = new Set([
  'kworb',
  'apple-music',
  'deezer',
  'lastfm',
  'shazam',
])

/** Lower-case, accents stripped, punctuation → spaces, whitespace collapsed. */
export const normalize = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}#&'\s-]+/gu, ' ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const HASHTAG = /#([\p{L}\p{N}_]{2,40})/gu
/** Platform-generic tags that say nothing about a trend. */
const GENERIC_TAGS = new Set([
  'fyp',
  'foryou',
  'foryoupage',
  'viral',
  'trending',
  'shorts',
  'short',
  'reels',
  'reel',
  'tiktok',
  'youtube',
  'explore',
  'explorepage',
  'instagram',
  'subscribe',
  'like',
])

export const hashtags = (text: string): string[] =>
  [...text.matchAll(HASHTAG)]
    .map((m) => (m[1] ?? '').toLowerCase())
    .filter((t) => !GENERIC_TAGS.has(t) && !/^\d+$/.test(t))

const lexiconHits = (lex: Lexicon, text: string): string[] =>
  lex.filter(([, re]) => re.test(text)).map(([name]) => name)

interface Acc {
  kind: SignalKind
  text: string
  weight: number
  sources: Set<string>
  meta: SignalMeta
  niches: Set<Niche>
  growth?: number
  climb?: number
  stage?: 'rising' | 'fading'
  /** Topics: the context of its strongest item that had one. */
  context?: { text: string; weight: number }
}

/** Longest topic context kept (a description or a headline, not a whole article). */
const CONTEXT_CHARS = 200

/** A song title without "(feat. …)" / " - Remix" noise, for cross-chart matching. */
export const soundKey = (title: string): string =>
  normalize(
    title
      .replace(/[\u2018\u2019\u02bc]/g, "'")
      .replace(/\s*[([].*?[)\]]\s*/g, ' ')
      .replace(/\s+-\s+.*$/, ''),
  )

// A remix and a radio edit can share a genre with the original, but importing the
// original as an exact match for either would give the creator a different song.
const recordingKey = (title: string): string =>
  /(?:[([]|\s+-\s+)[^()[\]]*\b(?:remix|edit|version|mix|cover|acoustic|instrumental|live|slowed|sped up)\b/i.test(
    title,
  )
    ? normalize(title.replace(/[\u2018\u2019\u02bc]/g, "'"))
    : soundKey(title)

const artistsOf = (s: string): string[] =>
  s
    .split(/,|&| x | feat\.? /i)
    .map((x) => normalize(x))
    .filter(Boolean)

/**
 * Genres by song and by artist from the charts that publish them (an artist's most listed
 * one). Most lists give a name and nothing else, which made nearly every sound the same
 * "120 BPM, upbeat".
 */
const genreBook = (bySource: readonly SourceBatch[]) => {
  const songs = new Map<string, string>()
  const artists = new Map<string, Map<string, number>>()
  for (const { items } of bySource)
    for (const { kind, title, meta } of items) {
      if (kind !== 'sound' || !meta?.genre || !meta.artist) continue
      const names = artistsOf(meta.artist)
      if (names[0]) songs.set(`${soundKey(title)}|${names[0]}`, meta.genre)
      for (const n of names) {
        const g = artists.get(n) ?? new Map<string, number>()
        artists.set(n, g.set(meta.genre, (g.get(meta.genre) ?? 0) + 1))
      }
    }
  return (song: string, artist: string): string | undefined => {
    const names = artistsOf(artist)
    const own = songs.get(`${song}|${names[0]}`)
    if (own) return own
    const known = names.map((n) => artists.get(n)).find((g) => g)
    // A Christmas song in December says nothing about the artist's other songs.
    return [...(known ?? [])]
      .filter(([g]) => !/holiday|christmas/i.test(g))
      .toSorted((a, b) => b[1] - a[1])[0]?.[0]
  }
}

/** One source's items for one region; `factor` scales them (region weight). */
export interface SourceBatch {
  source: string
  items: readonly SourceItem[]
  factor?: number
}

export interface Extraction {
  signals: TrendSignal[]
  /** Topics dropped as not reel material, with the reason (politics, deals…). */
  filtered: Array<{ text: string; reason: string; source: string }>
}

const maxOf = (a: number | undefined, b: number | undefined): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.max(a, b)

/**
 * Turns per-source items into ranked signals. Weights add up across sources (a song charting
 * on two services beats one charting on one) and are normalised to 0..1 per kind. Topics
 * that are not reel material (politics, crime, injuries, deals…) are filtered out.
 */
export const extractDetailed = (bySource: readonly SourceBatch[], now: Date): Extraction => {
  const acc = new Map<string, Acc>()
  const filtered: Extraction['filtered'] = []
  const add = (
    kind: SignalKind,
    text: string,
    weight: number,
    source: string,
    extra: {
      meta?: SignalMeta | undefined
      niches?: readonly Niche[]
      growth?: number | undefined
      climb?: number | undefined
      stage?: 'rising' | 'fading' | undefined
      context?: string | undefined
    } = {},
  ): void => {
    if (!text || weight <= 0) return
    const key = `${kind}:${text}`
    let a = acc.get(key)
    if (!a) {
      a = { kind, text, weight: 0, sources: new Set(), meta: {}, niches: new Set() }
      acc.set(key, a)
    }
    a.weight += weight
    a.sources.add(source)
    const m = extra.meta
    if (m?.artist && !a.meta.artist) a.meta.artist = m.artist
    if (m?.genre && !a.meta.genre) a.meta.genre = m.genre
    if (m?.bpm && !a.meta.bpm) a.meta.bpm = m.bpm
    if (m?.key && !a.meta.key) a.meta.key = m.key
    if (m?.link && !a.meta.link) a.meta.link = m.link
    if (m?.tags?.length && !a.meta.tags?.length) a.meta.tags = m.tags.slice(0, 8)
    for (const n of extra.niches ?? []) a.niches.add(n)
    a.growth = maxOf(a.growth, extra.growth)
    a.climb = maxOf(a.climb, extra.climb)
    if (extra.stage && a.stage !== 'rising') a.stage = extra.stage
    const context = extra.context?.replace(/\s+/g, ' ').trim()
    if (context && weight > (a.context?.weight ?? 0))
      a.context = { text: context.slice(0, CONTEXT_CHARS), weight }
  }

  for (const { source, items, factor = 1 } of bySource) {
    const sw = (SOURCE_WEIGHT[source] ?? 0.7) * factor
    for (const item of items) {
      const w = Math.max(0, Math.min(1, item.weight)) * sw
      const velocity = { growth: item.growth, climb: item.climb ?? item.moved, stage: item.stage }
      if (item.kind === 'sound') {
        const meta: SignalMeta = {
          ...(item.meta?.artist ? { artist: item.meta.artist } : {}),
          ...(item.meta?.genre ? { genre: item.meta.genre } : {}),
          ...(item.meta?.bpm ? { bpm: item.meta.bpm } : {}),
          ...(item.meta?.key ? { key: item.meta.key } : {}),
          ...(item.meta?.link ? { link: item.meta.link } : {}),
          ...(item.meta?.tags?.length ? { tags: item.meta.tags } : {}),
        }
        add('sound', recordingKey(item.title), w, source, {
          meta,
          niches: ['music', ...nichesOf(item.meta?.genre ?? '')],
          ...velocity,
        })
        continue
      }
      // A music chart speaks for sounds only (its "videos" are not creator trends).
      if (SOUND_ONLY_SOURCES.has(source)) continue
      const raw = `${item.title} ${item.text ?? ''} ${(item.meta?.tags ?? []).map((t) => `#${t.replace(/\s+/g, '')}`).join(' ')}`
      const text = normalize(raw)
      // Instagram's curated Formats section uses video entries, including already
      // cached batches. Retain their named ideas and context alongside technique tags.
      const roundup = source === 'instagram-roundup' && item.kind === 'video'
      if (item.kind === 'topic' || roundup) {
        const verdict = classifyTopic(
          item.title,
          item.text ?? '',
          roundup ? 'creator-trend' : item.category,
          {
            requireCue: NEWS_PRONE_SOURCES.has(source),
          },
        )
        if (!verdict.reelable) {
          filtered.push({
            text: normalize(item.title),
            reason: verdict.reason ?? 'filtered',
            source,
          })
          continue
        }
        add('topic', normalize(item.title), w * verdict.factor, source, {
          niches: verdict.niches,
          ...velocity,
          context: item.text,
        })
      }
      // Hashtags pass the same filter as topics ("#hamas" is not a reel hashtag).
      for (const tag of hashtags(raw)) {
        // On X a hashtag is mostly a match (#ARSMCI) or a story: it needs a creator cue too.
        const blocked =
          blockReason(tag) ??
          (NEWS_PRONE_SOURCES.has(source) && !hasCreatorCue(tag) ? 'news-like' : undefined)
        if (blocked) filtered.push({ text: tag, reason: blocked, source })
        else add('hashtag', tag, w, source, { niches: nichesOf(tag), ...velocity })
      }
      const formatNiches = nichesOf(text, item.category)
      for (const f of lexiconHits(FORMATS, text))
        add('format', f, w, source, { stage: item.stage, niches: formatNiches })
      for (const f of lexiconHits(AESTHETICS, text)) add('aesthetic', f, w, source)
      for (const f of lexiconHits(CAPTION_CUES, text)) add('caption', f, w * 0.8, source)
    }
  }
  for (const moment of SEASONAL[now.getMonth()] ?? []) {
    add('topic', moment, SOURCE_WEIGHT.calendar ?? 0.5, 'calendar', { niches: nichesOf(moment) })
    for (const a of lexiconHits(AESTHETICS, moment)) add('aesthetic', a, 0.5, 'calendar')
  }

  // One source's context condemns the topic everywhere: a roundup's description or an X
  // trend's context says why a bare name is talked about today (an obituary).
  // Sports is a down-weight, not a block, so it never lands in `filtered`.
  for (const f of filtered) {
    const a = acc.get(`topic:${f.text}`)
    if (!a) continue
    acc.delete(`topic:${f.text}`)
    for (const s of a.sources) filtered.push({ text: f.text, reason: f.reason, source: s })
  }

  const genreOf = genreBook(bySource)
  for (const a of acc.values()) {
    if (a.kind !== 'sound' || a.meta.genre || !a.meta.artist) continue
    const genre = genreOf(a.text, a.meta.artist)
    if (genre) a.meta.genre = genre
  }

  // A topic that is a charting artist ("duran duran" on X) is music.
  const artists = new Set(
    [...acc.values()]
      .filter((a) => a.kind === 'sound' && a.meta.artist)
      .flatMap((a) => artistsOf(a.meta.artist!)),
  )
  for (const a of acc.values()) if (a.kind === 'topic' && artists.has(a.text)) a.niches.add('music')

  const max = new Map<SignalKind, number>()
  for (const a of acc.values()) max.set(a.kind, Math.max(max.get(a.kind) ?? 0, a.weight))
  const signals = [...acc.values()]
    .map((a) => {
      const s: TrendSignal = {
        kind: a.kind,
        text: a.text,
        weight: Math.round((a.weight / (max.get(a.kind) || 1)) * 1000) / 1000,
        sources: [...a.sources].sort(),
      }
      if (Object.keys(a.meta).length) s.meta = a.meta
      if (a.niches.size) s.niches = NICHES.filter((n) => a.niches.has(n))
      if (a.growth !== undefined) s.growth = a.growth
      if (a.climb !== undefined) s.climb = a.climb
      if (a.stage) s.stage = a.stage
      if (a.context) s.context = a.context.text
      const platforms = platformsOf(a.sources)
      if (platforms.length) s.platforms = platforms
      return s
    })
    .sort(
      (x, y) => y.weight - x.weight || x.kind.localeCompare(y.kind) || x.text.localeCompare(y.text),
    )
  return { signals, filtered }
}

/** Signals only (see `extractDetailed`). */
export const extractSignals = (bySource: readonly SourceBatch[], now: Date): TrendSignal[] =>
  extractDetailed(bySource, now).signals

/** The top `n` signals of a kind. */
export const topOf = (
  signals: readonly TrendSignal[],
  kind: SignalKind,
  n: number,
): TrendSignal[] => signals.filter((s) => s.kind === kind).slice(0, n)
