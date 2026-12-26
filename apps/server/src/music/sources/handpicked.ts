/**
 * Songs from artists' own sites that have too few to need a reader of their own. Every one was
 * looked up by hand: the artist wrote and performed it, its page names the licence, and the site
 * does not forbid programs.
 *
 * Abhishek Chaudhary (https://abhishekchaudhary.com/license): Hindi and Urdu songs, CC BY 4.0,
 * "Instagram Reels" named among the uses. Only his own recordings: the site has 23 more, marked
 * "reimagined", whose singing and arrangement are generated, and those are never offered.
 *
 * Found by searching, never chosen by the app: the same recordings are sold on streaming services,
 * and he writes that those "sit inside Content ID". The licence allows the use, but a platform may
 * ask about it by itself, so the list says so (`mayClaim`) before one is taken.
 */
import { creditLine, licenceFromCode } from '../licence.ts'
import type { MusicSource, SourceQuery, SourceTrack } from '../types.ts'
import { searchCatalogue } from './catalogue.ts'

const SITE = 'https://abhishekchaudhary.com'
const ARTIST = 'Abhishek Chaudhary'

/** Page name, title, year, seconds, and the words he files it under. */
const SONGS: ReadonlyArray<readonly [string, string, number, number, readonly string[]]> = [
  ['tu', 'Tu', 2021, 247, ['lofi', 'romantic', 'hope']],
  ['aaj-se', 'Aaj Se', 2020, 199, ['acoustic', 'romantic', 'love']],
  ['chal', 'Chal', 2022, 223, ['acoustic', 'introspective', 'hope']],
  ['beparvah', 'Beparvah', 2021, 207, ['rock', 'ballad', 'guitar', 'hope']],
  ['3am-hai-koi-nahin', '3AM // Hai Koi Nahin', 2023, 180, ['indie', 'melancholic', 'sad']],
  ['kya-mila-tere-pyaar-mein', 'Kya Mila (Tere Pyaar Mein)', 2022, 260, ['acoustic', 'melancholic', 'sad']], // prettier-ignore
  ['main-kabhi-bhi', 'Main Kabhi Bhi', 2021, 272, ['alternative', 'sad']],
  ['deewanapan-hai', 'Deewanapan Hai', 2020, 269, ['acoustic', 'melancholic', 'sad']],
]

const licence = licenceFromCode('by', '4.0')!

/**
 * The only bhangra with a beat among all free catalogues: two pieces of MumBai Mafia, CC BY 3.0.
 * Openverse lists them, but is asked only when the other lists have next to nothing.
 */
const BHANGRA: readonly SourceTrack[] =
  ([
    ['1469399', '35e6e2c1-47a0-4384-86c8-c7db3cf7fe8c', 'Reaggeton Bhangra', 110, ['bhangra', 'reggaeton']],
    ['1469394', '18fdc6de-aa18-4e5f-9cb8-faa44cc797f3', 'Drunk Desi Dub', 100, ['desi', 'dub', 'indianfusion']],
  ] as const) // prettier-ignore
    .map(([track, id, title, s, styles]) => {
      const by = licenceFromCode('by', '3.0')!
      const artist = 'MumBai Mafia'
      const pageUrl = `https://www.jamendo.com/track/${track}`
      return {
        // The name it has when Openverse finds it: never twice in one list.
        id: `openverse:${id}`,
        source: 'openverse',
        provider: 'jamendo',
        title,
        artist,
        licence: by,
        attribution: creditLine({ title, artist, pageUrl, licence: by }),
        pageUrl,
        duration: s * 1_000_000,
        tags: [...styles, 'indian', 'upbeat', 'happy', 'instrumental'],
        genres: [...styles],
        instrumental: true,
        cached: false,
        analyzed: false,
        audioUrl: `https://prod-1.storage.jamendo.com/?trackid=${track}&format=mp32`,
      }
    })

const HINDI: readonly SourceTrack[] = SONGS.map(([page, title, year, s, words]) => {
  const pageUrl = `${SITE}/music/${page}`
  return {
    id: `handpicked:${page}`,
    source: 'handpicked',
    title,
    artist: ARTIST,
    licence,
    attribution: creditLine({ title, artist: ARTIST, pageUrl, licence }),
    pageUrl,
    duration: s * 1_000_000,
    tags: ['hindi', 'urdu', 'indian', 'vocal', ...words],
    genres: ['hindi', words[0]!],
    instrumental: false,
    releasedAt: `${year}-01-01`,
    cached: false,
    analyzed: false,
    audioUrl: `${SITE}/media/audio/${page}.mp3`,
  }
})

export const HANDPICKED: readonly SourceTrack[] = [...BHANGRA, ...HINDI]

const ids = new Set(HANDPICKED.map((t) => t.id))
export const mayClaim = (id: string): boolean => ids.has(id)

export class HandpickedSource implements MusicSource {
  readonly id = 'handpicked'
  readonly name = "Artists' own sites"
  readonly homepage = SITE
  readonly searchTtlMs = 0
  readonly onRequestOnly = true

  unavailable(): undefined {
    return undefined
  }

  async search(q: SourceQuery): Promise<SourceTrack[]> {
    return searchCatalogue(HANDPICKED, q, Date.now(), HANDPICKED.length)
  }

  async all(): Promise<readonly SourceTrack[]> {
    return HANDPICKED
  }
}
