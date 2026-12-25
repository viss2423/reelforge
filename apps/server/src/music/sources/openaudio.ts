/**
 * Open Audio (https://open.audio): the public server of the Funkwhale project. What is uploaded
 * there "must be permissively licensed", its rules exclude AI music ("No AI content, even
 * included in mixes"), and it carries a mirror of the Free Music Archive. The API is documented
 * and answers without a key, 10,000 list requests and 10,000 downloads a day. Only songs that
 * live on that server are used: its rules do not reach the servers it is connected to.
 */
import { z } from 'zod'
import { creditLine, licenceFromCode } from '../licence.ts'
import { type FetchLike, getJson, RateGate } from '../net.ts'
import type { SourceTrack } from '../types.ts'
import { CatalogueSource, moodTags, type CatalogueOptions } from './catalogue.ts'
import { cleanTitle, creditsAnother, stylesIn, unfit } from './screen.ts'

const HOST = 'https://open.audio'
const LICENCES = ['cc-by-4.0', 'cc0-1.0', 'cc-by-3.0'] as const
const PAGE = 50
/** Far more pages than there are; stops a list that never ends. */
const MAX_PAGES = 200
const MIN_SECONDS = 40
const MAX_SECONDS = 600

const Credit = z.object({ credit: z.string().nullish(), joinphrase: z.string().nullish() })
const Track = z.object({
  id: z.number(),
  fid: z.string(),
  title: z.string(),
  artist_credit: z.array(Credit).nullish(),
  album: z.object({ release_date: z.string().nullish() }).nullish(),
  uploads: z
    .array(
      z.object({
        duration: z.number().nullish(),
        size: z.number().nullish(),
        mimetype: z.string().nullish(),
        is_local: z.boolean().nullish(),
      }),
    )
    .nullish(),
  tags: z.array(z.string()).nullish(),
  license: z.string().nullish(),
  description: z.object({ text: z.string().nullish() }).nullish(),
  creation_date: z.string().nullish(),
  is_playable: z.boolean().nullish(),
  content_category: z.string().nullish(),
  downloads_count: z.number().nullish(),
})
const List = z.object({ next: z.string().nullish(), results: z.array(z.unknown()) })

export const mapOpenAudio = (raw: unknown): SourceTrack | undefined => {
  const r = Track.safeParse(raw)
  if (!r.success) return undefined
  const t = r.data
  const m = /^cc-?(by|0)-(\d\.\d)$/.exec(t.license ?? '')
  const licence = m ? licenceFromCode(m[1] === 'by' ? 'by' : 'cc0', m[2]) : undefined
  const file = t.uploads?.[0]
  const uuid = /\/tracks\/([0-9a-f-]{36})$/.exec(t.fid)?.[1]
  if (!licence || !uuid || !file?.is_local || t.is_playable === false) return undefined
  if (t.content_category && t.content_category !== 'music') return undefined
  if (!file.duration || file.duration < MIN_SECONDS || file.duration > MAX_SECONDS) return undefined
  if (file.mimetype && !file.mimetype.startsWith('audio/')) return undefined
  const artist = (t.artist_credit ?? [])
    .map((c) => (c.credit ?? '') + (c.joinphrase ?? ''))
    .join('')
    .trim()
    .slice(0, 200)
  const title = cleanTitle(t.title, artist).slice(0, 200)
  const labels = t.tags ?? []
  const { styles, moods } = stylesIn(labels)
  // Untagged uploads are field recordings, exercises and albums of one-minute sketches.
  if (!styles.length || !artist) return undefined
  if (unfit({ title, artist, tags: labels, note: t.description?.text?.slice(0, 600) }))
    return undefined
  if (creditsAnother(title, artist)) return undefined
  const pageUrl = `${HOST}/library/tracks/${t.id}`
  const released = [t.album?.release_date, t.creation_date].find(
    (d) => d && d >= '1950' && Date.parse(d) <= Date.now(),
  )
  return {
    id: `openaudio:${uuid}`,
    source: 'openaudio',
    title,
    artist,
    licence,
    ...(licence.attributionRequired
      ? { attribution: creditLine({ title, artist, pageUrl, licence }) }
      : {}),
    pageUrl,
    duration: Math.round(file.duration * 1_000_000),
    tags: [...new Set([...labels.map((x) => x.toLowerCase()), ...moodTags(moods)])].slice(0, 40),
    genres: styles,
    ...(labels.some((x) => /^instrumental$/i.test(x)) ? { instrumental: true } : {}),
    ...(released ? { releasedAt: released } : {}),
    popularity: Math.min(1, Math.round(Math.log10(1 + (t.downloads_count ?? 0)) * 33) / 100),
    cached: false,
    analyzed: false,
    audioUrl: `${HOST}/api/v2/listen/${uuid}/`,
  }
}

export class OpenAudioSource extends CatalogueSource {
  readonly id = 'openaudio'
  readonly name = 'Open Audio'
  readonly homepage = HOST
  protected override readonly refreshMs = 7 * 86_400_000
  readonly #fetch: FetchLike
  readonly #gate: RateGate

  constructor(opts: CatalogueOptions & { fetch?: FetchLike; gate?: RateGate } = {}) {
    super(opts)
    this.#fetch = opts.fetch ?? fetch
    this.#gate = opts.gate ?? new RateGate(1_500)
  }

  override unavailable(): string | undefined {
    return this.#gate.coolingMs > 0 ? 'rate limited' : undefined
  }

  protected async load(signal?: AbortSignal): Promise<SourceTrack[]> {
    const out = new Map(this.known.map((t) => [t.id, t]))
    const seen = new Set<string>()
    let whole = true
    for (const licence of LICENCES)
      try {
        for (let page = 1; page <= MAX_PAGES; page++) {
          const body = List.parse(
            // eslint-disable-next-line no-await-in-loop -- one page after the other, politely
            await getJson(
              this.#fetch,
              this.#gate,
              `${HOST}/api/v2/tracks?playable=true&license=${licence}&page_size=${PAGE}&page=${page}`,
              { timeoutMs: 30_000, ...(signal ? { signal } : {}) },
            ),
          )
          for (const row of body.results) {
            const t = mapOpenAudio(row)
            if (!t) continue
            seen.add(t.id)
            out.set(t.id, t)
          }
          this.partial([...out.values()])
          if (!body.next) break
        }
      } catch (err) {
        if (signal?.aborted || !out.size) throw err
        whole = false
      }
    // Songs taken down there are dropped here, but only after a complete reading.
    return whole ? [...out.values()].filter((t) => seen.has(t.id)) : [...out.values()]
  }
}
