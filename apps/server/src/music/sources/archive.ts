/**
 * Netlabels on the Internet Archive (https://archive.org/details/netlabels): records that small
 * labels released for free, house, techno, hip hop, dub, downtempo and so on. The collection is
 * run by the labels themselves, unlike the open upload area next to it, which is not used. The
 * Archive's terms leave Creative Commons material to its licence ("you may use the content
 * according to the terms and conditions of the applicable license") and its developer pages
 * describe automated downloads; requests are spaced, identified and answered from a list that is
 * read once a week.
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { creditLine, licenceFromUrl } from '../licence.ts'
import { type FetchLike, getJson, RateGate } from '../net.ts'
import type { SourceTrack } from '../types.ts'
import { CatalogueSource, moodTags, type CatalogueOptions } from './catalogue.ts'
import { cleanTitle, creditsAnother, stylesIn, unfit } from './screen.ts'

const HOST = 'https://archive.org'
const QUERY =
  'mediatype:audio AND collection:netlabels AND ' +
  'licenseurl:(*licenses\\/by\\/* OR *publicdomain\\/zero* OR *publicdomain\\/mark*)'
const FIELDS = 'identifier,title,creator,subject,licenseurl,date,publicdate,downloads'
const MIN_SECONDS = 40
const MAX_SECONDS = 600
const PER_RELEASE = 12
/**
 * Twenty years of small labels hold as much sound art as music. A record is taken when it is
 * filed under a style with a beat or a tune, under none of the difficult ones, and enough people
 * have fetched it.
 */
const MIN_DOWNLOADS = 500
const WANTED =
  /^(house|techhouse|techno|dance|club|edm|electro|breakbeat|breaks|dnb|jungle|dubstep|dub|hiphop|rap|beats|lofi|trap|triphop|downtempo|chill|lounge|funk|disco|soul|rnb|jazz|nujazz|pop|synthpop|indiepop|electropop|synthwave|latin|cumbia|reggae|dancehall|swing|bossanova|world|chiptune|indian)$/
const DIFFICULT =
  /experimental|abstract|industrial|punk|horror|witch|harsh|goth|metal|hardcore|weird|random|found sound|collage|poet/i
/** Names saved in the wrong alphabet: "Âèêòîð Ýé÷èí". */
const GARBLED = /[\u00c0-\u00ff\u00f7]{4,}|\ufffd/

const Text = z
  .union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))])
  .nullish()
  .transform((v) => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]).map(String))
const Release = z.object({
  identifier: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/),
  title: Text,
  creator: Text,
  subject: Text,
  licenseurl: Text,
  date: Text,
  publicdate: Text,
  downloads: z.number().nullish(),
})
export type Release = z.infer<typeof Release>
const Results = z.object({ items: z.array(z.unknown()) })
const File = z.object({
  name: z.string(),
  format: z.string().nullish(),
  title: z.string().nullish(),
  creator: z.string().nullish(),
  artist: z.string().nullish(),
  genre: z.string().nullish(),
  length: z.string().nullish(),
  size: z.string().nullish(),
  private: z.union([z.string(), z.boolean()]).nullish(),
})
const Item = z.object({
  is_dark: z.boolean().nullish(),
  metadata: z.object({ licenseurl: Text }).nullish(),
  files: z.array(z.unknown()).nullish(),
})

const labelsOf = (r: Release): string[] =>
  r.subject.flatMap((s) => s.split(/[;,]/)).flatMap((s) => (s.trim() ? [s.trim()] : []))

/** The releases that sound like something to put under a reel. */
export const chooseReleases = (rows: readonly unknown[]): Release[] => {
  const all = rows.flatMap((row) => {
    const r = Release.safeParse(row)
    return r.success ? [r.data] : []
  })
  /** Who has put out generated music there: nothing of theirs is taken. */
  const generated = new Set<string>()
  const why = new Map<Release, string | undefined>()
  for (const r of all) {
    const reason = unfit({
      title: r.title.join(' '),
      artist: r.creator.join(' '),
      tags: labelsOf(r),
    })
    why.set(r, reason)
    if (reason === 'generated') for (const c of r.creator) generated.add(c.toLowerCase())
  }
  return all.filter(
    (r) =>
      !why.get(r) &&
      !r.creator.some((c) => generated.has(c.toLowerCase())) &&
      licenceFromUrl(r.licenseurl[0]) &&
      (r.downloads ?? 0) >= MIN_DOWNLOADS &&
      !labelsOf(r).some((x) => DIFFICULT.test(x)) &&
      stylesIn(labelsOf(r)).styles.some((s) => WANTED.test(s)),
  )
}

/** "3:29", "00:03:29" or "209.53" in seconds. */
const secondsOf = (s: string | null | undefined): number =>
  (s ?? '').split(':').reduce((n, part) => n * 60 + (Number(part) || 0), 0)

export const mapRelease = (r: Release, raw: unknown): SourceTrack[] => {
  const item = Item.safeParse(raw)
  if (!item.success || item.data.is_dark) return []
  const licence = licenceFromUrl(item.data.metadata?.licenseurl[0] ?? r.licenseurl[0])
  // "Public domain" on a label's own record is a guess about somebody's rights.
  if (!licence || licence.code === 'pdm') return []
  const labels = labelsOf(r)
  const pageUrl = `${HOST}/details/${r.identifier}`
  const by = r.creator.join(', ')
  const released = [r.date[0], r.publicdate[0]].find(
    (d) => d && d >= '1970' && Date.parse(d) <= Date.now(),
  )
  const songs = new Map<string, SourceTrack>()
  for (const row of item.data.files ?? []) {
    const f = File.safeParse(row).data
    if (!f || f.private || !/mp3/i.test(f.format ?? '') || !/\.mp3$/i.test(f.name)) continue
    const seconds = secondsOf(f.length)
    if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) continue
    const artist = (f.creator || f.artist || by).trim().slice(0, 200)
    if (!artist || /^(various|various artists|v\/?a|unknown|an[oó]nimo|anonymous)$/i.test(artist))
      continue
    const title = cleanTitle(f.title || f.name.split('/').at(-1)!, artist).slice(0, 200)
    if (GARBLED.test(title) || GARBLED.test(artist)) continue
    const tags = [...labels, ...(f.genre ? [f.genre] : [])]
    if (unfit({ title, artist, tags }) || creditsAnother(title, artist)) continue
    const { styles, moods } = stylesIn(tags)
    // The same song in two sizes: the first is the one the Archive lists as its MP3.
    const key = title.toLowerCase()
    if (songs.has(key) || songs.size >= PER_RELEASE) continue
    const hash = createHash('sha1').update(f.name).digest('hex').slice(0, 10)
    songs.set(key, {
      id: `archive:${r.identifier}.${hash}`,
      source: 'archive',
      title,
      artist,
      licence,
      ...(licence.attributionRequired
        ? { attribution: creditLine({ title, artist, pageUrl, licence }) }
        : {}),
      pageUrl,
      duration: Math.round(seconds * 1_000_000),
      tags: [...new Set([...tags.map((x) => x.toLowerCase()), ...moodTags(moods)])].slice(0, 40),
      genres: styles,
      ...(labels.some((x) => /^instrumental$/i.test(x)) ? { instrumental: true } : {}),
      ...(released ? { releasedAt: released } : {}),
      popularity: Math.min(1, Math.round(Math.log10(1 + (r.downloads ?? 0)) * 17) / 100),
      cached: false,
      analyzed: false,
      audioUrl: `${HOST}/download/${r.identifier}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
    })
  }
  return [...songs.values()]
}

const releaseOf = (t: SourceTrack): string => t.pageUrl?.split('/').at(-1) ?? ''

export class ArchiveSource extends CatalogueSource {
  readonly id = 'archive'
  readonly name = 'Netlabels (Internet Archive)'
  readonly homepage = `${HOST}/details/netlabels`
  protected override readonly refreshMs = 7 * 86_400_000
  readonly #fetch: FetchLike
  readonly #gate: RateGate

  constructor(opts: CatalogueOptions & { fetch?: FetchLike; gate?: RateGate } = {}) {
    super(opts)
    this.#fetch = opts.fetch ?? fetch
    this.#gate = opts.gate ?? new RateGate(1_000)
  }

  override unavailable(): string | undefined {
    return this.#gate.coolingMs > 0 ? 'rate limited' : undefined
  }

  protected async load(signal?: AbortSignal): Promise<SourceTrack[]> {
    const opts = { timeoutMs: 45_000, ...(signal ? { signal } : {}) }
    const params = new URLSearchParams({ q: QUERY, fields: FIELDS, count: '10000' })
    const body = Results.parse(
      await getJson(
        this.#fetch,
        this.#gate,
        `${HOST}/services/search/v1/scrape?${params.toString()}`,
        opts,
      ),
    )
    const releases = chooseReleases(body.items)
    const still = new Set(releases.map((r) => r.identifier))
    // What a record holds does not change: only new records are asked about.
    const out = this.known.filter((t) => still.has(releaseOf(t)))
    const have = new Set(out.map(releaseOf))
    let failures = 0
    for (const r of releases) {
      if (have.has(r.identifier)) continue
      try {
        const item = await getJson(
          this.#fetch,
          this.#gate,
          `${HOST}/metadata/${encodeURIComponent(r.identifier)}`,
          opts,
        )
        out.push(...mapRelease(r, item))
        this.partial(out)
        failures = 0
      } catch (err) {
        if (signal?.aborted) throw err
        // The rest comes with the next reading.
        if (++failures >= 5) break
      }
    }
    return out
  }
}
