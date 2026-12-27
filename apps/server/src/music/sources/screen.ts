/**
 * What every source leaves out, whatever licence the uploader ticked: music that is not the
 * uploader's to give away (remixes, covers, songs credited to somebody else), generated music
 * (owner rule), and recordings that are not songs (sample packs, talk, noise).
 */
import type { MusicMood } from '@reelforge/core'
import { tokens } from '../types.ts'

/** Sample packs, acapellas, mixes and talk are not a soundtrack. */
const NOT_A_SONG =
  /\b(sample|samples|pack|acapella|acappella|vocals? only|stems?|(dj[\s_-]?)?(set|mix) (at|from|for)|dj[\s_-]?(set|mix)|mixtape|megamix|podcast|episode|interview|radio show|snippet|loop kit|drum kit|audio ?book|spoken ?word|speech|poetry|lecture|sound ?effects?|sfx|ringtone)\b/i
/**
 * Uploaders tick CC BY on remixes and covers of songs that are not theirs to license. Those
 * get a reel muted or claimed, so anything built on somebody else's song is left out.
 */
const SOMEONE_ELSES =
  /\b(remix(es|ed)?|rmx|bootleg|flip|mash-?ups?|cover(ed|s)?|rework(ed)?|re-?edit|vip edit|sped up|slowed|nightcore|unreleased|leak(ed)?|type beat|tribute|karaoke|plunderphonics?|prod\.? for)\b/i
/** "Song-(SomeMusic.in)": the name of the site it was copied from. */
export const COPIED = /\b[a-z\d-]{3,}\.(in|com|net|org|me|mobi|info|pk|cc|biz)\b/i
/** No generated music (owner rule). */
const GENERATED =
  /\b(suno|udio|a\.?i\.?[\s_-]?(music|generated|song|cover|assisted|artist|creator|producer|powered)|(made|generated|created)[\s_-](with|by|using)[\s_-]a\.?i|(high|minimal|low)-output ai|human-mastered ai|algorithmic noise|remastered[\s_-]?x\d)\b/i
/** The numbered name a song generator gives to a version; people write "(Remastered)". */
export const GENERATOR_LABEL = /\bremastered[\s_-]?x\d+\b/i
/** An uploader or album named after the tool or saying it: "AI-EmeraldApple", "Artist (AI)". */
const GENERATED_BY = /^ai[\s_-]|[([]\s*a\.?i\.?\s*[)\]]/i
/** Tagged so by the uploader. */
const GENERATED_TAG =
  /^\s*(a\.?i\.?|ai[\s_-].*|.*[\s_-]ai|suno.*|udio.*|aimusic|generative ai)\s*$/i
const LOOP =
  /^\s*(loop|beat|untitled|track|test)\s*[#_-]?\d*\s*$|^\d{2,4}[-._/]\d\d?[-._/]\d{2,4}$/i
/** Titles nobody wants to find in their song list, or in the credit of their reel. */
const OFFENSIVE =
  /\b(n[i1]gg\w*|cunts?|porn\w*|rap(e|ist)|fagg?ots?|nazis?|hitler|whores?|sluts?|sex|fuck\w*|motherfuck\w*|bitch\w*|cocks?|dicks?|puss(y|ies)|homos?|shit\w*|kkk|ass|assh\w*|spank\w*|horny|blow ?jobs?|cum(ming|shot)?|boobs?|tits|titties|orgasm\w*|(talk|talking) dirty)\b|долбо[её]б|хуй|пизд/i
/** Sound collages their uploaders file under "electronic": nothing a reel can be cut to. */
const COLLAGES = /^(salakapakka sound system|ars sonor.*|groundwalker|m\.? ?nomized)$/i
/** Songs everybody knows, uploaded again and again by people who only play them. */
const FAMOUS =
  /^(dance monkey|blinding lights|shape of you|old town road|bad guy|levitating|watermelon sugar|heat waves|as it was|flowers|espresso|someone you loved|perfect|havana|senorita|closer|faded|despacito|calm down|unholy|snowman|let her go|believer|counting stars|see you again|uptown funk|rolling in the deep|hallelujah|all of me|a thousand years|kesariya|tum hi ho|raataan lambiyan|channa mereya|apna bana le|pasoori|excuses|brown munde|heeriye|sajni|tera ban jaunga|santa tell me|all i want for christmas is you|last christmas|jingle bell rock)$/i
/** Named in a tag, it is their song somebody has worked on. Squeezed: "Ariana Grande", "#arianagrande". */
const STARS = new Set(
  (
    'arianagrande beyonce rihanna drake kanyewest kanye travisscott taylorswift billieeilish ' +
    'theweeknd justinbieber dualipa edsheeran sza eminem kendricklamar tylerthecreator adele ' +
    'childishgambino gorillaz skepta dannybrown bustarhymes frankocean postmalone brunomars ' +
    'ladygaga mileycyrus selenagomez oliviarodrigo sabrinacarpenter badbunny coldplay daftpunk ' +
    'michaeljackson britneyspears nickiminaj cardib megantheestallion futurama strangerthings ' +
    'arijitsingh diljitdosanjh karanaujla apdhillon sidhumoosewala badshah shreyaghoshal'
  ).split(' '),
)
/** Letters of another alphabet read with the wrong table: "Âèêòîð". */
const GARBLED = /[\u00c0-\u00ff]{4,}|\ufffd/
/** Free catalogues hold a lot of art that is not meant to be danced to. */
const UNPLEASANT =
  /\b(noise(core)?|harsh|hnw|drones?|field ?recordings?|phonography|musique ?concr[eè]te|sound ?art|silence|gore\w*|grind(core|noise)?|(black|death|doom) ?metal|speedcore|breakcore|avant[\s_-]?garde|free improv\w*|power electronics|lobit|electro-?acoustic|acousmatic|csound|supercollider|algorave)\b/i

const EXPERIMENT = /\b(experimental(?! pop)|glitch|industrial|minimalism)\b/i
const BROAD =
  /^(electronic|electronica|ambient|instrumental|soundtrack|international|world|idm|classical)$/

/** What may follow a dash or stand before "version" in the title of one's own song. */
const OWN_VERSION =
  /^(the )?(official|original|extended|instrumental|acoustic|radio|short|long|full|album|single|demo|live|alternate|alternative|piano|orchestral|remaster(ed)?|re-?recorded|pt|part|vol|volume|chapter|act|intro|outro|interlude|prelude|theme|main|day|night|morning|evening|slow|fast|soft|dark|chill|lo-?fi|club|dance|edit|mix|ep|no|bonus)\b|^[\divx]+\b/i

const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/**
 * A title that credits somebody else: "Song - Singer" from an uploader who is neither, "(Singer
 * Version)", "(From Film)". Such uploads are film and chart songs ticked CC BY by a fan.
 */
export const creditsAnother = (title: string, uploader: string): boolean => {
  if (/[([]\s*from\b/i.test(title)) return true
  const version = /[([]\s*([^)\]]+?)\s+version\s*[)\]]/i.exec(title)?.[1]
  if (version && !OWN_VERSION.test(version)) return true
  const parts = title.split(/\s+[-–—]\s+/)
  if (parts.length < 2) return false
  const me = plain(uploader)
  // "Singer - Song (My Edit)": mine is only the edit.
  const edit = /[([]\s*([^)\]]+?)\s+(edit|version|mix|blend|re-?work|flip)\s*[)\]]/i.exec(
    title,
  )?.[1]
  if (edit && me && plain(edit).includes(me) && !plain(parts[0]!).includes(me)) return true
  if (me && parts.some((p) => plain(p).includes(me) || (plain(p) && me.includes(plain(p)))))
    return false
  const last = parts.at(-1)!.trim()
  return !OWN_VERSION.test(last)
}

export interface Screened {
  title: string
  artist?: string | undefined
  tags?: readonly string[] | undefined
  /** What the catalogue says about it beyond the tags. */
  note?: string | undefined
}

/** Why this recording is not offered, or undefined when it may be. */
export const unfit = (t: Screened): string | undefined => {
  const tags = (t.tags ?? []).join(' | ')
  const about = `${t.title} | ${tags}`
  if (GENERATED.test(`${about} | ${t.artist ?? ''} | ${t.note ?? ''}`)) return 'generated'
  if (GENERATED_BY.test(t.title) || GENERATED_BY.test(t.artist ?? '')) return 'generated'
  if (t.tags?.some((x) => GENERATED_TAG.test(x))) return 'generated'
  if (SOMEONE_ELSES.test(about)) return 'built on another song'
  if (COPIED.test(t.title)) return 'copied from a site'
  if (NOT_A_SONG.test(about) || LOOP.test(t.title)) return 'not a song'
  if (OFFENSIVE.test(`${t.title} ${t.artist ?? ''}`)) return 'offensive'
  const names = t.title.replace(/\s*[([].*$/, '').split(/\s+[-–—]\s+/)
  if (names.some((x) => FAMOUS.test(x.trim()))) return 'built on another song'
  if (t.tags?.some((x) => STARS.has(plain(x)))) return 'built on another song'
  if (GARBLED.test(t.title) || GARBLED.test(t.artist ?? '')) return 'unreadable name'
  if (UNPLEASANT.test(tags) || COLLAGES.test(t.artist ?? '')) return 'noise'
  // "Experimental" beside nothing but "electronic" or "ambient" is seldom music with a pulse.
  if (EXPERIMENT.test(tags)) {
    const { styles } = stylesIn(t.tags ?? [])
    if (styles.length && styles.every((s) => BROAD.test(s))) return 'noise'
  }
  return undefined
}

/** The file names people upload: "01_-_My_Song.mp3", "[lab042] 03. Artist - My Song". */
export const cleanTitle = (raw: string, artist = ''): string => {
  let s = raw
    .replace(/\.(mp3|ogg|oga|opus|wav|flac|m4a)$/i, '')
    .replace(/_/g, ' ')
    .replace(/^\s*[[(][^\])]{1,24}[\])]\s*[-–—]?\s*/, '')
    .replace(/^\s*\d{1,3}\s*[.)\-–—]+\s*/, '')
    .replace(/^\s*0\d\s+(?=\p{L})/u, '')
    .replace(/\s*\b(64|128|192|256|320)\s*kb(ps|it)?\b\s*/i, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const parts = s.split(/\s*[-–—]\s+/)
  // "Artist - Title", "Artist - 03 - Title": the artist has a line of their own.
  if (artist && parts.length > 1 && plain(parts[0]!) === plain(artist)) {
    parts.shift()
    if (parts.length > 1 && /^\d{1,3}$/.test(parts[0]!)) parts.shift()
    s = parts.join(' - ')
  }
  return s.replace(/^\s*\d{1,3}\s*[.)\-–—]+\s*/, '').trim() || raw.trim()
}

/** Styles a reel can use, with the moods they suggest (moods are how songs are asked for). */
const STYLES: ReadonlyArray<[RegExp, readonly MusicMood[]]> = [
  [/^(house|techhouse|techno|edm|dance|club|electro|trance|bigbeat|dnb|jungle|dubstep|breakbeat|breaks|rave|acid)$/, ['energetic']],
  [/^(rock|punk|garage|metal|alternative|alternativerock|indierock|surf|powerpop|postrock|hardrock)$/, ['energetic']],
  [/^(phonk|trap|drill)$/, ['energetic', 'dark']],
  [/^(rap|hiphop|boombap|turntablism|abstracthiphop)$/, ['energetic']],
  [/^(hiphopbeats|beats|lofi|jazzhop)$/, ['lofi', 'chill']],
  [/^(pop|electropop|synthpop|indiepop|funk|disco|swing|electroswing|ska|kpop|jpop|afrobeat|afro|latin|cumbia|salsa|reggaeton|reggae|dancehall|dhol|bhangra|bollywood|indianfusion)$/, ['upbeat']],
  [/^(chill|downtempo|triphop|lounge|ambient|easylistening|bossanova|dub|chillwave|vaporwave|dreampop|psychill)$/, ['chill']],
  [/^(synthwave|retrowave|electronic|electronica|idm|triphop)$/, ['chill']],
  [/^(jazz|nujazz|blues|soul|rnb|neosoul)$/, ['chill', 'romantic']],
  [/^(piano|classical|contemporaryclassical|strings)$/, ['emotional']],
  [/^(folk|acoustic|singersongwriter|songwriter|guitar|country|americana)$/, ['romantic', 'emotional']],
  [/^(soundtrack|cinematic|orchestral|film|filmmusic|score|epic)$/, ['cinematic']],
  [/^(chiptune|8bit|videogame|videogames|gamemusic)$/, ['funny', 'upbeat']],
  [/^(world|worldmusic|international|african|indian|raga|hindustani|carnatic|rabindra|turkish|celtic|middleeastern|asian)$/, []],
  [/^(instrumental|christmas|holiday|french|spanish)$/, []],
] // prettier-ignore

/** The moods of the styles among these words, and whether any of them is a style at all. */
export const stylesIn = (labels: readonly string[]): { styles: string[]; moods: MusicMood[] } => {
  const styles = new Set<string>()
  const moods = new Set<MusicMood>()
  for (const label of labels) {
    // "Hip-Hop Beats" is a style of its own and also hip hop.
    const squeezed = label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
    for (const word of new Set([squeezed, ...tokens(label)]))
      for (const [re, m] of STYLES)
        if (re.test(word)) {
          styles.add(word)
          for (const x of m) moods.add(x)
        }
  }
  return { styles: [...styles], moods: [...moods] }
}
