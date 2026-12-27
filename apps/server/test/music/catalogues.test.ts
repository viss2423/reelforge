/** The sources with their own lists: rows as their servers send them, no network. */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { MusicService } from '../../src/music/index.ts'
import { RateGate } from '../../src/music/net.ts'
import { ArchiveSource, chooseReleases, mapRelease } from '../../src/music/sources/archive.ts'
import { mapAudius } from '../../src/music/sources/audius.ts'
import { CommonsSource, mapCommons } from '../../src/music/sources/commons.ts'
import { HANDPICKED, HandpickedSource } from '../../src/music/sources/handpicked.ts'
import { mapOpenAudio, OpenAudioSource } from '../../src/music/sources/openaudio.ts'
import { cleanTitle, creditsAnother, stylesIn, unfit } from '../../src/music/sources/screen.ts'
import { ScottBuckleySource } from '../../src/music/sources/scottbuckley.ts'
import { searchCatalogue } from '../../src/music/sources/catalogue.ts'
import { tokens, type MusicSource } from '../../src/music/types.ts'
import { FakeSource, scriptedFetch, sourceTrack } from './helpers.ts'

const gate = () => new RateGate(0)
const address = (input: string | URL | Request): string =>
  input instanceof Request ? input.url : input.toString()
const BY = 'https://creativecommons.org/licenses/by/4.0'

const commons = (over: Record<string, string | undefined> = {}, file: object = {}) => {
  const meta = {
    Artist: '<a href="https://x.org">Nctrnm</a>',
    LicenseUrl: BY,
    Categories:
      'License review needed (audio)|Electronic music from Free Music Archive|' +
      'Trip hop music from Free Music Archive|Drum and bass music from Free Music Archive',
    ObjectName: 'Nctrnm - 05 - Operator',
    DateTimeOriginal: 'Uploaded on Free Music Archive : 2017-12-09',
    Credit: '<a href="https://freemusicarchive.org/music/Nctrnm/Until_Now/02_Operator">x</a>',
    ...over,
  }
  return {
    pageid: 77,
    title: 'File:Nctrnm - 05 - Operator.ogg',
    imageinfo: [
      {
        url: 'https://upload.wikimedia.org/wikipedia/commons/1/1e/Nctrnm.ogg?utm_source=x',
        descriptionurl: 'https://commons.wikimedia.org/wiki/File:Nctrnm.ogg',
        mime: 'application/ogg',
        size: 3_840_336,
        duration: 188.04,
        extmetadata: Object.fromEntries(
          Object.entries(meta).flatMap(([k, value]) =>
            value === undefined ? [] : [[k, { value }]],
          ),
        ),
        ...file,
      },
    ],
  }
}
const raga = {
  Artist: 'NCERT OFFICIAL',
  ObjectName: 'Rag Des - NCERT',
  LicenseUrl: 'https://creativecommons.org/licenses/by/3.0',
  Categories: 'Files from external sources with reviewed licenses|Raga',
  Credit: 'a video',
}

describe('Wikimedia Commons', () => {
  it('reads a song of the Free Music Archive mirror', () => {
    const t = mapCommons(commons())!
    expect(t).toMatchObject({
      id: 'commons:77',
      title: 'Operator',
      artist: 'Nctrnm',
      licence: { code: 'by', attributionRequired: true },
      duration: 188_040_000,
      releasedAt: '2017-12-09',
      audioUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/1e/Nctrnm.ogg',
    })
    expect(t.genres).toEqual(expect.arrayContaining(['electronic', 'triphop', 'dnb']))
    expect(t.attribution).toContain('commons.wikimedia.org/wiki/File:Nctrnm.ogg')
  })

  it('believes a licence nobody reviewed only when the artist set it on the archive', () => {
    const waiting = 'License review needed (audio)|Raga'
    expect(mapCommons(commons({ ...raga }), ['raga', 'indian'])?.title).toBe('Rag Des')
    expect(
      mapCommons(commons({ ...raga, Categories: waiting }), ['raga', 'indian']),
    ).toBeUndefined()
    expect(mapCommons(commons({ Credit: 'Own work' }))).toBeUndefined()
  })

  it('takes the sitar pieces of a composer with 1,800, dated by the day he gave them away', () => {
    const his = (name: string) =>
      commons({
        ObjectName: `${name} (Antti Luode)`,
        Artist: '<a href="https://twitter.com/aluode">Antti Luode</a>',
        Categories: 'Audio files by Antti Luode',
        LicenseUrl: 'https://creativecommons.org/licenses/by/3.0',
        Credit: '<a href="https://drive.google.com/open?id=1">[1]</a>',
        DateTimeOriginal: undefined,
      })
    const labels = ['indianfusion', 'indian', 'instrumental']
    const t = mapCommons(his('Upbeat Sitar'), labels)!
    expect(t).toMatchObject({
      title: 'Upbeat Sitar',
      artist: 'Antti Luode',
      releasedAt: '2019-12-07',
      instrumental: true,
      licence: { code: 'by', attributionRequired: true },
    })
    expect(t.tags).toEqual(expect.arrayContaining(['indianfusion', 'upbeat']))
    // Nothing says what the others are.
    expect(mapCommons(his('Hologram'), labels)).toBeUndefined()
  })

  it('leaves out other licences, unknown artists, films, field recordings and noise', () => {
    for (const row of [
      commons({ LicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0' }),
      commons({ LicenseUrl: undefined }),
      commons({ Artist: 'Unknown author' }),
      commons({ Artist: 'Kevin MacLeod' }),
      commons({}, { mime: 'video/webm' }),
      commons({}, { duration: 12 }),
      commons({ Categories: 'Electronic music from Free Music Archive|Noise music from Free Music Archive' }), // prettier-ignore
      commons({ Categories: 'Indian music from Free Music Archive|Field Recordings music from Free Music Archive' }), // prettier-ignore
      commons({ Categories: 'Electronic music from Free Music Archive|Experimental music from Free Music Archive' }), // prettier-ignore
    ])
      expect(mapCommons(row)).toBeUndefined()
  })

  it('turns the pages, waits when the server is busy, and keeps songs of a half-read list', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'rf-commons-')), 'commons.json')
    let busy = 1
    const calls: string[] = []
    const fetch = (async (input: string | URL | Request) => {
      const url = new URL(address(input))
      calls.push(url.toString())
      const json = (v: unknown) =>
        new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } })
      if (busy-- > 0) return json({ error: { code: 'maxlag' } })
      const name = url.searchParams.get('gcmtitle')
      if (name === 'Category:House music from Free Music Archive')
        return json({ nonsense: 1, query: 5 })
      if (name !== 'Category:Hip hop music from Free Music Archive') return json({})
      const more = url.searchParams.get('gcmcontinue')
      return json({
        query: { pages: { a: { ...commons(), pageid: more ? 2 : 1 } } },
        ...(more ? {} : { continue: { gcmcontinue: 'p2', continue: '-||' } }),
      })
    }) as typeof globalThis.fetch
    const src = new CommonsSource({ fetch, gate: gate(), retryMs: 1, file })
    await src.refresh()
    expect(src.size).toBe(2)
    expect(calls.every((u) => u.includes('maxlag=5'))).toBe(true)
    // The unreadable category did not cost the others, and the list is on the disk.
    expect((JSON.parse(readFileSync(file, 'utf8')) as { tracks: unknown[] }).tracks).toHaveLength(2)
  })
})

const funkwhale = (over: object = {}) => ({
  id: 5,
  fid: 'https://open.audio/federation/music/tracks/06d39ebb-7571-4b57-ac88-1f451e032a4d',
  title: 'Phonkish',
  artist_credit: [{ credit: 'PastThePixels', joinphrase: '' }],
  album: { release_date: '2023-05-02' },
  uploads: [{ duration: 111, size: 1, mimetype: 'audio/mpeg', is_local: true }],
  tags: ['phonk'],
  license: 'cc-by-4.0',
  creation_date: '2023-05-03T10:00:00Z',
  is_playable: true,
  content_category: 'music',
  ...over,
})

describe('Open Audio', () => {
  it('reads a song with its licence, date and address', () => {
    expect(mapOpenAudio(funkwhale())).toMatchObject({
      id: 'openaudio:06d39ebb-7571-4b57-ac88-1f451e032a4d',
      title: 'Phonkish',
      artist: 'PastThePixels',
      licence: { code: 'by', name: 'CC BY 4.0' },
      genres: ['phonk'],
      releasedAt: '2023-05-02',
      audioUrl: 'https://open.audio/api/v2/listen/06d39ebb-7571-4b57-ac88-1f451e032a4d/',
    })
  })

  it('leaves out songs of other servers, other licences, podcasts and untagged uploads', () => {
    for (const over of [
      { license: 'cc-by-sa-4.0' },
      { license: null },
      { uploads: [{ duration: 111, mimetype: 'audio/mpeg', is_local: false }] },
      { content_category: 'podcast' },
      { tags: [] },
      { tags: ['ai', 'soul'] },
      { is_playable: false },
    ])
      expect(mapOpenAudio(funkwhale(over))).toBeUndefined()
  })

  it('drops a song that was taken down, but not when a page could not be read', async () => {
    let down = false
    let rows = [funkwhale(), funkwhale({ title: 'Second', fid: funkwhale().fid.replace('06d', '07d') })] // prettier-ignore
    const fetch = (async (input: string | URL | Request) =>
      down && address(input).includes('cc0')
        ? new Response('no', { status: 500 })
        : new Response(
            JSON.stringify({ next: null, results: address(input).includes('by-4') ? rows : [] }),
          )) as typeof globalThis.fetch
    const src = new OpenAudioSource({ fetch, gate: gate() })
    await src.refresh()
    expect(src.size).toBe(2)
    rows = rows.slice(0, 1)
    down = true
    await src.refresh()
    expect(src.size).toBe(2)
    down = false
    await src.refresh()
    expect(src.size).toBe(1)
  })
})

const release = (over: object = {}) => ({
  identifier: 'lab042',
  title: '[lab042] Night EP',
  creator: 'Bist & Domino',
  subject: ['house', 'tech-house; deep'],
  licenseurl: 'http://creativecommons.org/licenses/by/3.0/',
  date: '2010-12-06T00:00:00Z',
  downloads: 900,
  ...over,
})
const item = {
  metadata: { licenseurl: 'http://creativecommons.org/licenses/by/3.0/' },
  files: [
    { name: '02 A Clown.mp3', format: 'VBR MP3', title: '02 A Clown', length: '07:39' },
    { name: '02 A Clown_64kb.mp3', format: '64Kbps MP3', title: '02 A Clown', length: '459.1' },
    { name: '03 Theirs.mp3', format: 'VBR MP3', title: 'Theirs (Someone Remix)', length: '300' },
    { name: '04 Short.mp3', format: 'VBR MP3', title: 'Short', length: '12.5' },
    { name: 'cover.jpg', format: 'JPEG' },
  ],
}

describe('netlabels on the Internet Archive', () => {
  it('takes records in styles a reel can use, and nobody who releases generated music', () => {
    const rows = [
      release(),
      release({ identifier: 'ai1', creator: 'Label X', title: 'Dream (AI)', subject: 'house' }),
      release({ identifier: 'ai2', creator: 'Label X', title: 'Earlier', subject: 'house' }),
      release({ identifier: 'drone', subject: 'electronic; drone' }),
      release({ identifier: 'none', subject: 'poems' }),
      release({ identifier: 'nc', licenseurl: 'http://creativecommons.org/licenses/by-nc/3.0/' }),
      release({ identifier: 'unheard', downloads: 12 }),
      release({ identifier: 'odd', subject: 'house; found sound' }),
      release({ identifier: '../x' }),
    ]
    expect(chooseReleases(rows).map((r) => r.identifier)).toEqual(['lab042'])
  })

  it('reads the songs of a record once each', () => {
    const [r] = chooseReleases([release()])
    const songs = mapRelease(r!, item)
    expect(songs).toHaveLength(1)
    expect(songs[0]).toMatchObject({
      title: 'A Clown',
      artist: 'Bist & Domino',
      duration: 459_000_000,
      licence: { code: 'by' },
      audioUrl: 'https://archive.org/download/lab042/02%20A%20Clown.mp3',
    })
    expect(songs[0]!.id).toMatch(/^archive:lab042\.[0-9a-f]{10}$/)
    expect(mapRelease(r!, { ...item, is_dark: true })).toEqual([])
    expect(
      mapRelease(r!, { ...item, metadata: { licenseurl: 'https://example.org/mine' } }),
    ).toEqual([])
  })

  it('asks about each record once, however often the list is refreshed', async () => {
    const f = scriptedFetch({
      'https://archive.org/services/search': { items: [release()] },
      'https://archive.org/metadata/lab042': item,
    })
    const src = new ArchiveSource({ fetch: f.fetch, gate: gate() })
    await src.refresh()
    await src.refresh()
    expect(src.size).toBe(1)
    expect(f.calls.filter((u) => u.includes('/metadata/'))).toHaveLength(1)
  })
})

describe('Scott Buckley', () => {
  const post = (id: number, licence: string, title = 'Phoenix') => ({
    id,
    date: '2026-03-11T00:00:00',
    link: `https://www.scottbuckley.com.au/library/${id}/`,
    title: { rendered: title },
    content: {
      rendered: `<p>Dreamy piano &#8211; soaring strings.</p><a href="http://www.scottbuckley.com.au/library/${id}.mp3">MP3</a><a href="${licence}">l</a>`,
    },
  })
  it('reads each piece with the licence on its own page', async () => {
    const f = scriptedFetch({
      'https://www.scottbuckley.com.au/library/wp-json/wp/v2/media': [
        { post: 1, source_url: 'https://www.scottbuckley.com.au/library/1.mp3', media_details: { length: 282 } }, // prettier-ignore
      ],
      'https://www.scottbuckley.com.au/library/wp-json/wp/v2/posts': [
        post(1, 'https://creativecommons.org/licenses/by/4.0/'),
        post(2, 'https://creativecommons.org/licenses/by-nc/4.0/'),
        post(3, 'https://creativecommons.org/licenses/by/4.0/'),
      ],
      // The site does not know how long this one is: 320 kbit/s tells.
      'https://www.scottbuckley.com.au/library/3.mp3': () =>
        new Response(null, { headers: { 'content-length': String(40_000 * 120) } }),
    })
    const src = new ScottBuckleySource({ fetch: f.fetch, gate: gate() })
    await src.refresh()
    const all = await src.all()
    expect(all.map((t) => [t.id, t.duration])).toEqual([
      ['scottbuckley:1', 282_000_000],
      ['scottbuckley:3', 120_000_000],
    ])
    expect(all[0]).toMatchObject({ artist: 'Scott Buckley', instrumental: true })
    expect(all[0]!.genres).toEqual(expect.arrayContaining(['piano', 'strings']))
    expect(all[0]!.audioUrl).toMatch(/^https:/)
  })
})

describe('what no source offers', () => {
  it('generated music, songs built on others, and what is not a song', () => {
    expect(unfit({ title: 'Cheap Sinner (Remastered x2)' })).toBe('generated')
    expect(unfit({ title: 'Song', tags: ['suno'] })).toBe('generated')
    expect(unfit({ title: 'Song', artist: 'Artist (AI)' })).toBe('generated')
    expect(unfit({ title: 'Song', note: 'Made with AI' })).toBe('generated')
    expect(unfit({ title: 'Levels (Kid Remix)' })).toBe('built on another song')
    expect(unfit({ title: 'Dance Monkey' })).toBe('built on another song')
    expect(unfit({ title: 'Somebody - Santa Tell Me' })).toBe('built on another song')
    expect(unfit({ title: 'Mood', tags: ['#arianagrande'] })).toBe('built on another song')
    expect(unfit({ title: 'Mood', artist: 'Âèêòîð' })).toBe('unreadable name')
    expect(unfit({ title: 'Déjà vu', artist: 'Zoé Über' })).toBeUndefined()
    expect(unfit({ title: '2025-10-26' })).toBe('not a song')
    // The title goes into the credit line of the reel.
    expect(unfit({ title: 'Oh Shit (Radio)' })).toBe('offensive')
    expect(unfit({ title: 'Spank that ass' })).toBe('offensive')
    expect(unfit({ title: 'Classic Passion' })).toBeUndefined()
    expect(unfit({ title: 'Cocktail Hour in Essex' })).toBeUndefined()
    expect(unfit({ title: 'Hum', tags: ['drone', 'ambient'] })).toBe('noise')
    for (const title of ['Said It Again', 'Maiden Voyage', 'Rain', 'Recover', 'Undercover'])
      expect(unfit({ title, artist: 'Kai Aikawa', tags: ['lofi'] })).toBeUndefined()
  })

  it('an edit of somebody else’s song, but not the artist’s own', () => {
    expect(creditsAnother('G & S - Theme (Kid Kite Edit)', 'Kid Kite')).toBe(true)
    expect(creditsAnother('Kid Kite - Theme (Kid Kite Edit)', 'Kid Kite')).toBe(false)
  })

  it('uploads the network itself marks as AI, covers or copies of a video', () => {
    const song = { id: 'a', title: 'Night', user: { name: 'K' }, duration: 120, license: 'Attribution CC BY' } // prettier-ignore
    expect(mapAudius(song)).toBeDefined()
    for (const over of [
      { is_ai_generated: true },
      { is_ai_labeled: true },
      { cover_original_artist: 'Somebody' },
      { allowed_api_keys: ['x'] },
      { orig_filename: 'YTDown.com_YouTube_Night.mp3' },
      { user: { name: 'K', bio: 'Songwriter and AI-Assisted Music Content Creator.' } },
    ])
      expect(mapAudius({ ...song, ...over })).toBeUndefined()
    const byHand = { description: 'Made by human hands, no AI.', user: { name: 'K', bio: 'DJ' } }
    expect(mapAudius({ ...song, ...byHand })).toBeDefined()
  })
})

describe('one name for one thing', () => {
  it('cleans the file names people upload', () => {
    expect(cleanTitle('Nctrnm - 05 - Operator.ogg', 'Nctrnm')).toBe('Operator')
    expect(cleanTitle('[lab042] 03. My_Song.mp3')).toBe('My Song')
    expect(cleanTitle('03 Masks')).toBe('Masks')
    expect(cleanTitle('99 Problems')).toBe('99 Problems')
    expect(cleanTitle('Up - Down', 'Someone')).toBe('Up - Down')
  })

  it('knows a genre however it is written', () => {
    for (const s of ['Hip-Hop', 'hip hop', 'HipHop', 'hip_hop'])
      expect(tokens(s)).toEqual(['hiphop'])
    for (const s of ['Drum & Bass', 'drum and bass', 'DnB', 'd&b'])
      expect(tokens(s)).toEqual(['dnb'])
    expect(stylesIn(['Lo-Fi', 'Soul and R&B']).styles).toEqual(
      expect.arrayContaining(['lofi', 'soul', 'rnb']),
    )
    const songs = [
      sourceTrack({ id: 'x:1', tags: [], genres: ['hiphop'] }),
      sourceTrack({ id: 'x:2', tags: ['folk'], genres: [] }),
    ]
    expect(
      searchCatalogue(songs, { terms: 'Hip-Hop', tags: ['hip-hop'], limit: 9 }, 0).map((t) => t.id),
    ).toEqual(['x:1'])
  })
})

it('goes on with the list of the version before, and reads it again soon', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rf-seed-'))
  const seed = path.join(dir, 'commons.json')
  const old = mapCommons(commons())!
  writeFileSync(seed, JSON.stringify({ at: Date.now(), tracks: [old] }))
  const src = new CommonsSource({ gate: gate(), file: path.join(dir, 'commons-2.json'), seed })
  expect((await src.all()).map((t) => t.id)).toEqual([old.id])
  expect(src.updatedAt).toBe(0)
})

describe('songs from artists’ own sites', () => {
  it('finds sung Hindi songs, with the credit the artist asks for', async () => {
    const src = new HandpickedSource()
    const all = await src.search({ terms: 'hindi', tags: ['hindi'], limit: 20 })
    const found = all.filter((t) => t.tags.includes('hindi'))
    expect(found).toHaveLength(8)
    expect(all.slice(0, 8)).toEqual(found)
    for (const t of found) {
      expect(t.attribution).toContain('abhishekchaudhary.com/music/')
      expect(t.licence).toMatchObject({ code: 'by', attributionRequired: true })
      expect(t.instrumental).toBe(false)
      expect(unfit(t)).toBeUndefined()
    }
    const love = await src.search({
      terms: 'hindi romantic',
      tags: ['hindi', 'romantic'],
      limit: 2,
    })
    expect(love.map((t) => t.title).toSorted()).toEqual(['Aaj Se', 'Tu'])
    // Not for the ear of somebody who asked for no singing.
    const calm = await src.search({
      terms: 'hindi',
      tags: ['hindi'],
      instrumental: true,
      limit: 20,
    })
    expect(calm.some((t) => t.tags.includes('vocal'))).toBe(false)
  })

  it('has bhangra for a wedding, under the name Openverse gives it', async () => {
    const [first] = await new HandpickedSource().search({ terms: 'bhangra', tags: ['bhangra'], limit: 3 }) // prettier-ignore
    expect(first).toMatchObject({ title: 'Reaggeton Bhangra', source: 'openverse' })
    expect(first!.id).toMatch(/^openverse:[0-9a-f-]{36}$/)
  })

  it('says that a post may be claimed, and never chooses such a song by itself', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rf-claim-'))
    const own = sourceTrack({ id: 'fake:1', title: 'Hindi beat', tags: ['hindi', 'romantic'] })
    const service = (sources: MusicSource[]) =>
      new MusicService({ dir, ffmpeg: 'unused', sources, fetch: scriptedFetch({}).fetch })
    const both = service([
      new HandpickedSource(),
      Object.assign(new FakeSource('fake', [own]), { searchTtlMs: 0 }),
    ])
    const found = await both.search({ q: 'hindi', limit: 20 })
    expect(found.tracks.filter((t) => t.mayClaim)).toHaveLength(HANDPICKED.length)
    expect(found.tracks.find((t) => t.id === own.id)!.mayClaim).toBeUndefined()
    const ask = { vibe: 'hindi romantic', duration: 15_000_000, limit: 10, analyze: 0 }
    expect((await both.suggest(ask)).tracks.map((t) => t.id)).toEqual([own.id])
    expect((await service([new HandpickedSource()]).suggest(ask)).tracks).toEqual([])
  })

  it('answers a wish for a kind of song with one, or says what the song is not', async () => {
    const all = [
      sourceTrack({ id: 'fake:raga', title: 'Evening', tags: ['raga', 'indian', 'classical'] }),
      sourceTrack({ id: 'fake:rap', title: 'Block', tags: ['tabla', 'rap'] }),
      sourceTrack({ id: 'fake:sitar', title: 'Morning', tags: ['sitar', 'indian'] }),
      sourceTrack({ id: 'fake:guitar', title: 'Porch', tags: ['guitar', 'folk'] }),
      sourceTrack({ id: 'fake:sad', title: 'Rain', tags: ['guitar', 'sad'] }),
    ]
    const service = (sources: MusicSource[]) =>
      new MusicService({
        dir: mkdtempSync(path.join(tmpdir(), 'rf-asked-')),
        ffmpeg: 'unused',
        sources,
        fetch: scriptedFetch({}).fetch,
        trendSounds: () => [
          { title: 'Kesariya (From "Film")', artist: 'Somebody', mood: 'romantic' },
        ],
      })
    const mine = service([
      new HandpickedSource(),
      Object.assign(new FakeSource('fake', all), { searchTtlMs: 0 }),
    ])
    const ask = async (vibe: string, asked: 'words' | 'like' = 'words', exclude: string[] = []) =>
      (
        await mine.suggest({
          vibe,
          asked,
          exclude,
          duration: 15_000_000,
          limit: 5,
          analyze: 0,
          // From pictures of a beach: they do not forbid what somebody asks for.
          styles: [['house'], ['happy']],
          not: ['sad'],
          ...(vibe.startsWith('sad') ? { mood: 'emotional' as const } : {}),
        })
      ).tracks.map(({ id, misses, held }) => ({ id, misses, held }))

    expect((await ask('sitar song'))[0]).toEqual({ id: 'fake:sitar' })
    // The one that is all of it, not just any with a guitar.
    expect((await ask('sad guitar'))[0]).toEqual({ id: 'fake:sad' })
    // Those in Hindi may bring a claim: the nearest one, and it is said. Not an evening raga, and
    // not whatever has a tabla in it.
    expect((await ask('a hindi song'))[0]).toEqual({
      id: 'fake:sitar',
      misses: ['hindi'],
      held: true,
    })
    const none = await ask('harp')
    expect(none.length).toBeGreaterThan(0)
    expect(none.every((t) => t.misses?.[0] === 'harp' && !t.held)).toBe(true)
    // A song from the charts is known by its sound, others are not.
    expect((await ask('kesariya', 'like'))[0]!.misses).toBeUndefined()
    expect((await ask('nobody knows this', 'like'))[0]!.misses).toEqual(['nobody knows this'])
    // Asked again: another one, never the same.
    expect((await ask('guitar', 'words', ['fake:sad'])).map((t) => t.id)).toEqual(['fake:guitar'])
  })

  it('is never fetched ahead, not even when a shelf has nothing else', async () => {
    const { fetch, calls } = scriptedFetch({})
    const run = async (sources: MusicSource[]) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'rf-ahead-'))
      await new MusicService({ dir, ffmpeg: 'unused', sources, fetch }).stock()
    }
    await run([new HandpickedSource()])
    expect(calls).toEqual([])
    // The same songs from a source without the mark are what the shelves would take.
    await run([new FakeSource('fake', HANDPICKED.map((t) => ({ ...t })))]) // prettier-ignore
    expect(calls.length).toBeGreaterThan(0)
  })

  it('never has the generated versions of the same songs', () => {
    expect(HANDPICKED.some((t) => /reimagined/i.test(t.audioUrl + t.title))).toBe(false)
  })
})
