/**
 * Wikimedia Commons (https://commons.wikimedia.org): holds a mirror of the freely licensed part of
 * the Free Music Archive, sorted by genre, and the largest set of openly licensed Indian music
 * found anywhere: NCERT's raga recordings, Rabindra Sangeet, dhol, veena and Carnatic violin.
 * Reuse is what it is for ("Reuse of content that we host is welcome"); the API is asked one
 * request at a time, and the files are fetched at most two at once, as its robot policy asks.
 *
 * Whose licence is believed: files that name their page on the Free Music Archive (artists set the
 * licence there themselves), the uploader's own work, and files whose licence was reviewed. Others
 * still waiting for a review are mostly fans' uploads of famous recordings and are left out.
 */
import { z } from 'zod'
import { creditLine, licenceFromUrl } from '../licence.ts'
import { type FetchLike, getJson, RateGate, SourceUnavailableError } from '../net.ts'
import type { SourceTrack } from '../types.ts'
import { CatalogueSource, moodTags, type CatalogueOptions } from './catalogue.ts'
import { cleanTitle, creditsAnother, stylesIn, unfit } from './screen.ts'

const HOST = 'https://commons.wikimedia.org'
const API = `${HOST}/w/api.php`
const ARCHIVE = ' from Free Music Archive'
/** Genres a reel can use; a file in several is listed once. */
const GENRES = [
  'Hip hop music',
  'Hip hop music beats',
  'Alternative hip hop music',
  'Abstract hip hop music',
  'House music',
  'Techno music',
  'Dance music',
  'Drum and bass music',
  'Dubstep music',
  'Jungle music',
  'Breakbeat music',
  'Big beat music',
  'Trip hop music',
  'Downtempo music',
  'Chill-out music',
  'Lo-fi music',
  'Lounge music',
  'Synth-pop music',
  'Vaporwave music',
  'Electropunk music',
  'Chiptune music',
  'IDM music',
  'Pop music',
  'Experimental pop music',
  'Power pop music',
  'Disco music',
  'Funk music',
  'Soul and R&B music',
  'Jazz music',
  'Nu jazz music',
  'Blues music',
  'Big band/swing music',
  'Easy listening music',
  'Rock music',
  'Indie rock music',
  'Post-rock music',
  'Surf music',
  'Folk music',
  'Singer-songwriter music',
  'Americana music',
  'Latin music',
  'Cumbia music',
  'International music',
  'Indian music',
  'South Indian traditional music',
  'Asian music',
  'African music',
  'Turkish music',
  'Middle Eastern music',
  'French music',
  'Christmas music',
  'Piano music',
  'Electronic music',
  'Instrumental music',
  'Soundtrack music',
  'Ambient music',
] as const
/**
 * A composer who gave his 1,800 instrumentals away (his announcement is linked on every page).
 * They come without genre; those whose title says they are Indian are what the lists lack most:
 * sitar and tabla over a beat.
 */
const FUSION = 'Audio files by Antti Luode'
const FUSION_YEAR = '2019-12-07'
const FUSION_TITLE = /sitar|tabla|sarod|veena|shenai|\bindia\b|\bindian\b|ganges|bombay|delhi/i
const FUSION_LABELS = ['indianfusion', 'indian', 'instrumental']
/** Indian music from other places, with the words it is asked for by. */
const INDIAN: Readonly<Record<string, readonly string[]>> = {
  // Not "classical": that is filed as sad piano music.
  Raga: ['raga', 'hindustani', 'indian'],
  'Audio files of Rabindra Sangeet': ['rabindra', 'bengali', 'indian'],
  Dhol: ['dhol', 'punjabi', 'indian'],
  'Audio files of Carnatic music': ['carnatic', 'indian'],
  [FUSION]: FUSION_LABELS,
}
const MIN_SECONDS = 40
const MAX_SECONDS = 600
/** A raga takes its time; a reel uses its best half minute. */
const MAX_RAGA_SECONDS = 960
/** Their songs come from the composer's own site (see incompetech.ts). */
const ELSEWHERE = /^kevin mac ?leod$/i

const Meta = z.object({ value: z.union([z.string(), z.number()]).transform(String) }).optional()
const Page = z.object({
  pageid: z.number(),
  title: z.string(),
  imageinfo: z
    .array(
      z.object({
        url: z.string(),
        descriptionurl: z.string().optional(),
        mime: z.string(),
        size: z.number(),
        duration: z.number().optional(),
        extmetadata: z.object({
          Artist: Meta,
          LicenseUrl: Meta,
          Categories: Meta,
          ObjectName: Meta,
          DateTimeOriginal: Meta,
          Credit: Meta,
        }),
      }),
    )
    .min(1),
})
const Answer = z.object({
  error: z.object({ code: z.string() }).optional(),
  continue: z.record(z.string(), z.unknown()).optional(),
  query: z.object({ pages: z.record(z.string(), z.unknown()) }).optional(),
})

const plainText = (html: string | undefined): string =>
  (html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()

export const mapCommons = (
  raw: unknown,
  extra: readonly string[] = [],
): SourceTrack | undefined => {
  const p = Page.safeParse(raw).data
  if (!p) return undefined
  const f = p.imageinfo[0]!
  if (!/^audio\/|^application\/ogg$/.test(f.mime) || f.mime.includes('midi')) return undefined
  const m = f.extmetadata
  const licence = licenceFromUrl(m.LicenseUrl?.value)
  if (!licence) return undefined
  const categories = (m.Categories?.value ?? '').split('|')
  const archived = categories.filter((c) => c.endsWith(ARCHIVE))
  const credit = m.Credit?.value ?? ''
  const fromArchive = archived.length > 0 && /freemusicarchive\.org\/music\//i.test(credit)
  if (!fromArchive && categories.some((c) => /review needed/i.test(c))) return undefined
  const seconds = f.duration ?? 0
  if (seconds < MIN_SECONDS || seconds > (extra.length ? MAX_RAGA_SECONDS : MAX_SECONDS))
    return undefined
  const artist = plainText(m.Artist?.value).slice(0, 200)
  if (!artist || /unknown author|^(various|unknown|anonymous)$/i.test(artist)) return undefined
  if (ELSEWHERE.test(artist)) return undefined
  const name = plainText(m.ObjectName?.value) || p.title.replace(/^File:/, '')
  const title = cleanTitle(name, artist)
    .replace(/\s+-\s+NCERT$/i, '')
    .replace(/\s*\(Antti Luode\)$/i, '')
    .slice(0, 200)
  const labels = [
    ...archived.map((c) => c.slice(0, -ARCHIVE.length).replace(/ music(?= beats$|$)/, '')),
    ...extra,
  ]
  const { styles, moods } = stylesIn(labels)
  if (!styles.length || unfit({ title, artist, tags: labels })) return undefined
  // A performance names the composer in its title; the archive's songs are by the artist.
  if (fromArchive && creditsAnother(title, artist)) return undefined
  const url = new URL(f.url)
  url.search = ''
  const pageUrl = f.descriptionurl ?? `${HOST}/?curid=${p.pageid}`
  const ofFusion = categories.includes(FUSION)
  if (ofFusion && !FUSION_TITLE.test(title)) return undefined
  const released =
    /\b(19[5-9]\d|20\d\d)(-\d\d-\d\d)?\b/.exec(m.DateTimeOriginal?.value ?? '')?.[0] ??
    (ofFusion ? FUSION_YEAR : undefined)
  return {
    id: `commons:${p.pageid}`,
    source: 'commons',
    title,
    artist,
    licence,
    ...(licence.attributionRequired
      ? { attribution: creditLine({ title, artist, pageUrl, licence }) }
      : {}),
    pageUrl,
    duration: Math.round(seconds * 1_000_000),
    tags: [...new Set([...labels.map((x) => x.toLowerCase()), ...moodTags(moods)])].slice(0, 40),
    genres: styles,
    ...(labels.some((x) => /^instrumental$/i.test(x)) ? { instrumental: true } : {}),
    ...(released ? { releasedAt: released } : {}),
    cached: false,
    analyzed: false,
    audioUrl: url.toString(),
  }
}

export class CommonsSource extends CatalogueSource {
  readonly id = 'commons'
  readonly name = 'Wikimedia Commons'
  readonly homepage = HOST
  protected override readonly refreshMs = 7 * 86_400_000
  readonly #fetch: FetchLike
  readonly #gate: RateGate
  readonly #retryMs: number

  constructor(
    opts: CatalogueOptions & { fetch?: FetchLike; gate?: RateGate; retryMs?: number } = {},
  ) {
    super(opts)
    this.#fetch = opts.fetch ?? fetch
    this.#gate = opts.gate ?? new RateGate(1_000)
    this.#retryMs = opts.retryMs ?? 5_000
  }

  override unavailable(): string | undefined {
    return this.#gate.coolingMs > 0 ? 'rate limited' : undefined
  }

  /** One page of a category. "Too busy" and "servers lag" are answers that ask for patience. */
  async #ask(
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof Answer>> {
    for (let attempt = 1; ; attempt++) {
      const query = new URLSearchParams({ format: 'json', maxlag: '5', ...params }).toString()
      // eslint-disable-next-line no-await-in-loop -- one request at a time (robot policy)
      const body = Answer.parse(
        // eslint-disable-next-line no-await-in-loop -- see above
        await getJson(this.#fetch, this.#gate, `${API}?${query}`, {
          timeoutMs: 45_000,
          ...(signal ? { signal } : {}),
        }),
      )
      if (!body.error) return body
      if (attempt >= 4) throw new SourceUnavailableError(body.error.code)
      // eslint-disable-next-line no-await-in-loop -- see above
      await new Promise((r) => setTimeout(r, this.#retryMs * attempt))
      signal?.throwIfAborted()
    }
  }

  async *#category(name: string, signal?: AbortSignal): AsyncGenerator<unknown> {
    let next: Record<string, string> = {}
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- each page names the next one
      const body = await this.#ask(
        {
          action: 'query',
          generator: 'categorymembers',
          gcmtitle: `Category:${name}`,
          gcmtype: 'file',
          gcmlimit: '50',
          prop: 'imageinfo',
          iiprop: 'url|size|mime|extmetadata',
          iiextmetadatafilter: 'Artist|LicenseUrl|Categories|ObjectName|DateTimeOriginal|Credit',
          ...next,
        },
        signal,
      )
      yield* Object.values(body.query?.pages ?? {})
      if (!body.continue) return
      next = Object.fromEntries(Object.entries(body.continue).map(([k, v]) => [k, String(v)]))
    }
  }

  protected async load(signal?: AbortSignal): Promise<SourceTrack[]> {
    const out = new Map(this.known.map((t) => [t.id, t]))
    const seen = new Set<string>()
    let failures = 0
    // Indian music first: it is what the other lists have least of.
    const lists = [
      ...Object.entries(INDIAN).map(([name, extra]) => ({ name, extra })),
      ...GENRES.map((g) => ({ name: g + ARCHIVE, extra: [] as readonly string[] })),
    ]
    for (const { name, extra } of lists)
      try {
        // eslint-disable-next-line no-await-in-loop -- one request at a time (robot policy)
        for await (const row of this.#category(name, signal)) {
          const t = mapCommons(row, extra)
          if (!t || seen.has(t.id)) continue
          seen.add(t.id)
          out.set(t.id, t)
        }
        this.partial([...out.values()])
      } catch (err) {
        // The rest comes with the next reading.
        if (signal?.aborted) throw err
        if (++failures < 3) continue
        if (!out.size) throw err
        break
      }
    // Files deleted there go here too, but only after a complete reading.
    return failures ? [...out.values()] : [...out.values()].filter((t) => seen.has(t.id))
  }
}
