/**
 * Scott Buckley (https://www.scottbuckley.com.au/library): one composer's library of cinematic,
 * piano and ambient pieces, all CC BY 4.0, "free for use in any project (including commercial)"
 * with credit, and a new one every month. Read through the site's own JSON interface: six
 * requests a day at most.
 */
import type { MusicMood } from '@reelforge/core'
import { z } from 'zod'
import { creditLine, licenceFromUrl } from '../licence.ts'
import {
  assertPublicHttps,
  type FetchLike,
  getJson,
  RateGate,
  SourceUnavailableError,
  USER_AGENT,
} from '../net.ts'
import type { SourceTrack } from '../types.ts'
import { CatalogueSource, moodTags, type CatalogueOptions } from './catalogue.ts'
import { unfit } from './screen.ts'

const SITE = 'https://www.scottbuckley.com.au/library'
const API = `${SITE}/wp-json/wp/v2`
const ARTIST = 'Scott Buckley'
const PAGE = 100
const MAX_PAGES = 10
/** All his MP3 files are 320 kbit/s. */
const BITRATE = 320_000

const Post = z.object({
  id: z.number(),
  date: z.string().nullish(),
  link: z.string(),
  title: z.object({ rendered: z.string() }),
  content: z.object({ rendered: z.string() }),
})
const Media = z.object({
  post: z.number().nullish(),
  source_url: z.string(),
  media_details: z.object({ length: z.number().nullish() }).nullish(),
})

/** Words of his descriptions and the moods they mean. */
const FEEL: ReadonlyArray<[RegExp, MusicMood]> = [
  [/epic|heroic|cinematic|orchestral|hybrid|soaring|trailer|adventur/i, 'cinematic'],
  [/uplifting|inspir|hopeful|triumph|optimis/i, 'inspiring'],
  [/dark|ominous|tense|tension|sinister|haunting|eerie|suspens/i, 'dark'],
  [/calm|ambient|dreamy|ethereal|peaceful|contemplative|meditat|soft|gentle|relax/i, 'chill'],
  [/emotional|nostalgic|sad|melanchol|bittersweet|tender|poignant|piano/i, 'emotional'],
  [/romantic|love|intimate|warm/i, 'romantic'],
  [/driving|energetic|pulsing|action|pounding/i, 'energetic'],
  [/playful|quirky|whimsical|comed|polka/i, 'funny'],
  [/joyful|cheerful|upbeat|bright|happy/i, 'upbeat'],
]
const GENRES =
  /\b(orchestral|piano|ambient|electronic|synth|jazz\w*|chamber|strings|choir|christmas|celtic|folk|acoustic|guitar|cello|violin|polka|hybrid|drums?|lo-?fi)\b/gi

const text = (html: string): string =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#8217;|&#8216;|&#0?39;/g, "'")
    .replace(/&#8211;|&#8212;/g, '-')
    .replace(/&#822[01];|&quot;/g, '"')
    .replace(/&amp;|&#0?38;/g, '&')
    .replace(/&[a-z]+;|&#\d+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const audioOf = (raw: unknown): string | undefined =>
  /href="(https?:\/\/www\.scottbuckley\.com\.au\/[^"]+\.mp3)"/i
    .exec(Post.safeParse(raw).data?.content.rendered ?? '')?.[1]
    ?.replace(/^http:/i, 'https:')

export const mapBuckley = (
  raw: unknown,
  seconds: ReadonlyMap<string, number>,
): SourceTrack | undefined => {
  const p = Post.safeParse(raw).data
  if (!p) return undefined
  const html = p.content.rendered
  const audioUrl = audioOf(raw)
  // The licence of this piece, not a promise about all of them: some are arrangements of others'.
  const licence = licenceFromUrl(
    /https?:\/\/creativecommons\.org\/licenses\/[^"]+/i.exec(html)?.[0],
  )
  const length = audioUrl ? seconds.get(audioUrl) : undefined
  if (!audioUrl || !licence || !length || length < 30 || length > 600) return undefined
  const title = text(p.title.rendered).slice(0, 200)
  const about = text(html.split(/<!--more-->|<table/i)[0] ?? '').slice(0, 600)
  if (!title || unfit({ title, artist: ARTIST, note: about })) return undefined
  const words = `${title} ${about}`
  const moods = FEEL.filter(([re]) => re.test(words)).map(([, m]) => m)
  const genres = [...new Set([...about.matchAll(GENRES)].map((m) => m[0].toLowerCase()))]
  return {
    id: `scottbuckley:${p.id}`,
    source: 'scottbuckley',
    title,
    artist: ARTIST,
    licence,
    attribution: creditLine({ title, artist: ARTIST, pageUrl: p.link, licence }),
    pageUrl: p.link,
    duration: Math.round(length * 1_000_000),
    tags: [...new Set([...genres, ...moodTags(moods.length ? moods : ['cinematic'])])],
    genres: genres.length ? genres : ['orchestral'],
    ...(/\b(vocal|voice|sung|singer|lyrics)/i.test(about) ? {} : { instrumental: true }),
    ...(p.date ? { releasedAt: p.date } : {}),
    cached: false,
    analyzed: false,
    audioUrl,
  }
}

export class ScottBuckleySource extends CatalogueSource {
  protected override readonly artistLimit = 8
  protected override readonly refreshMs = 86_400_000
  readonly id = 'scottbuckley'
  readonly name = 'Scott Buckley'
  readonly homepage = SITE
  readonly #fetch: FetchLike
  readonly #gate: RateGate

  constructor(opts: CatalogueOptions & { fetch?: FetchLike; gate?: RateGate } = {}) {
    super(opts)
    this.#fetch = opts.fetch ?? fetch
    this.#gate = opts.gate ?? new RateGate(1_500)
  }

  /** The site does not know the length of its older files: worked out from their size. */
  async #lengthOf(url: string, signal?: AbortSignal): Promise<number | undefined> {
    await this.#gate.acquire(signal)
    try {
      const res = await this.#fetch(assertPublicHttps(url), {
        method: 'HEAD',
        headers: { 'user-agent': USER_AGENT },
        signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]),
      })
      const bytes = res.ok ? Number(res.headers.get('content-length')) : 0
      return bytes > 0 ? (bytes * 8) / BITRATE : undefined
    } catch (err) {
      if (signal?.aborted) throw err
      return undefined
    }
  }

  async #pages(path: string, signal?: AbortSignal): Promise<unknown[]> {
    const rows: unknown[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      let body: unknown
      try {
        // eslint-disable-next-line no-await-in-loop -- one page after the other
        body = await getJson(
          this.#fetch,
          this.#gate,
          `${API}/${path}&per_page=${PAGE}&page=${page}`,
          { timeoutMs: 30_000, ...(signal ? { signal } : {}) },
        )
      } catch (err) {
        // A last page that is exactly full: asking for the one after it is a "bad request".
        if (page > 1 && err instanceof SourceUnavailableError && err.message === 'HTTP 400') break
        throw err
      }
      if (!Array.isArray(body)) break
      rows.push(...(body as unknown[]))
      if (body.length < PAGE) break
    }
    return rows
  }

  protected async load(signal?: AbortSignal): Promise<SourceTrack[]> {
    const seconds = new Map<string, number>()
    const media = await this.#pages(
      'media?media_type=audio&_fields=post,source_url,media_details',
      signal,
    )
    for (const row of media) {
      const m = Media.safeParse(row).data
      if (m?.media_details?.length)
        seconds.set(m.source_url.replace(/^http:/i, 'https:'), m.media_details.length)
    }
    const posts = await this.#pages('posts?_fields=id,date,link,title,content', signal)
    for (const t of this.known)
      if (!seconds.has(t.audioUrl)) seconds.set(t.audioUrl, t.duration / 1e6)
    for (const p of posts) {
      const url = audioOf(p)
      if (!url || seconds.has(url)) continue
      // eslint-disable-next-line no-await-in-loop -- one at a time, and only once for each song
      const length = await this.#lengthOf(url, signal)
      if (length) seconds.set(url, length)
    }
    return posts.map((p) => mapBuckley(p, seconds)).filter((t) => t !== undefined)
  }
}
