/**
 * The chat exam: requests the way creators really type them, marked on the reel that comes
 * out (its length, shots, order, texts, music, looks), never on what the reply claims.
 * See run.ts for how it is run.
 */
import type { Project } from '@reelforge/core'

export interface Shot {
  id: string
  asset: string
  seconds: number
  speed: number
  volume: number
  background: string
  filter: string
  brightness: number
  saturation: number
  temperature: number
  effects: number
  transition: string
  zoom: boolean
}

/** What a check looks at: the facts of a reel. */
export interface Reel {
  seconds: number
  shots: Shot[]
  music?: { asset: string; volume: number; in: number; title: string; end: number }
  texts: { text: string; start: number; end: number; y: number; size: number; color: string }[]
  captions?: { words: number; size: number; color: string; active: string; y: number }
  bars: boolean
  project: Project
}

export interface Turn {
  before: Reel
  after: Reel
  reply: string
}

type Problem = string | false | undefined

export interface ExamCase {
  id: string
  group: string
  /** photos: a finished photo reel; raw: the same photos unedited; talk: talking clips. */
  reel: 'photos' | 'talk' | 'raw'
  asks: string[]
  /** Problems found; none = right. */
  check: (t: Turn[]) => Problem[]
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol
const idsOf = (r: Reel) => r.shots.map((s) => s.id).join()
const assetsOf = (r: Reel) => r.shots.map((s) => s.asset)
const same = (a: Reel, b: Reel) =>
  JSON.stringify(a.project.tracks) === JSON.stringify(b.project.tracks)
const avg = (r: Reel, k: 'brightness' | 'temperature') =>
  r.shots.reduce((n, s) => n + s[k], 0) / Math.max(1, r.shots.length)
const lengths = (r: Reel) => r.shots.map((s) => s.seconds)
const seconds = (r: Reel) =>
  lengths(r)
    .map((s) => s.toFixed(2))
    .join()
const spread = (r: Reel) => Math.max(...lengths(r)) - Math.min(...lengths(r))
const mono = (s: Shot) => s.saturation <= -90 || /mono|bw|b-w|black|noir/i.test(s.filter)

const channels = (hex = '') => {
  const h = hex.replace('#', '')
  return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
}
const yellow = (hex?: string) => {
  const [r, g, b] = channels(hex)
  return r > 200 && g > 160 && b < 120
}
const red = (hex?: string) => {
  const [r, g, b] = channels(hex)
  return r > 180 && g < 110 && b < 110
}

const length = (r: Reel, s: number, tol = 0.15): Problem =>
  !near(r.seconds, s, tol) && `length ${r.seconds.toFixed(2)} s, wanted ${s.toFixed(1)} s`
const atMost = (r: Reel, s: number): Problem =>
  r.seconds > s + 0.05 && `length ${r.seconds.toFixed(2)} s, over ${s} s`
const allShots = (t: Turn): Problem =>
  t.after.shots.length !== t.before.shots.length &&
  `${t.after.shots.length} shots, had ${t.before.shots.length}`
const sameOrder = (t: Turn): Problem =>
  idsOf(t.after) !== idsOf(t.before) && 'the shots or their order changed'
const sameLength = (t: Turn): Problem =>
  !near(t.after.seconds, t.before.seconds, 0.3) &&
  `length changed ${t.before.seconds.toFixed(1)} to ${t.after.seconds.toFixed(1)} s`
const newSong = (t: Turn): Problem =>
  (!t.after.music || t.after.music.title === t.before.music?.title) && 'no new song'
const sameSong = (t: Turn): Problem =>
  t.after.music?.asset !== t.before.music?.asset && 'the song changed'
const oneSong = (r: Reel): Problem =>
  r.project.tracks.flatMap((x) => x.clips).filter((c) => c.type === 'audio' && c.role === 'music')
    .length > 1 && 'two songs stacked'
const musicFits = (r: Reel): Problem =>
  !!r.music &&
  !near(r.music.end, r.seconds, 0.35) &&
  `music ends at ${r.music.end.toFixed(1)} s of ${r.seconds.toFixed(1)} s`
const hasText = (r: Reel, re: RegExp): Problem =>
  !r.texts.some((x) => re.test(x.text)) && `no text like ${re.source}`
const noText = (r: Reel): Problem =>
  r.texts.length > 0 && `texts left: ${r.texts.map((x) => x.text).join(', ')}`
const textsInside = (r: Reel): Problem =>
  r.texts.some((x) => x.end > r.seconds + 0.1) && 'a text runs past the end of the reel'
const unchanged = (t: Turn): Problem => !same(t.before, t.after) && 'the reel was changed'
const changed = (t: Turn): Problem => same(t.before, t.after) && 'nothing changed'
/** Whatever else was asked: one song, music and texts that end with the picture. */
const sound = (r: Reel): Problem[] => [oneSong(r), musicFits(r), textsInside(r)]

const one =
  (check: (t: Turn) => Problem[]) =>
  (turns: Turn[]): Problem[] => {
    const t = turns[0]!
    return [...check(t), ...sound(t.after)]
  }

const c = (
  group: string,
  reel: ExamCase['reel'],
  id: string,
  asks: string | string[],
  check: ExamCase['check'],
): ExamCase => ({ id, group, reel, asks: [asks].flat(), check })

const LENGTH: ExamCase[] = [
  c(
    'length',
    'photos',
    'len-owner',
    'Can you make the clip within like 5 seconds please i do not want to cut any images all these images should fit under 5 seconds. I need some other songs as well',
    one((t) => [
      atMost(t.after, 5),
      t.after.seconds < 4.2 && 'much too short',
      allShots(t),
      newSong(t),
    ]),
  ),
  c(
    'length',
    'photos',
    'len-under5',
    'edit it under 5 seconds',
    one((t) => [atMost(t.after, 5), t.after.seconds < 4 && 'much too short']),
  ),
  c(
    'length',
    'photos',
    'len-5',
    'make it 5 seconds',
    one((t) => [length(t.after, 5)]),
  ),
  c(
    'length',
    'photos',
    'len-10',
    '10 sec',
    one((t) => [length(t.after, 10), allShots(t)]),
  ),
  c(
    'length',
    'photos',
    'len-15',
    'make it exactly 15 seconds long',
    one((t) => [length(t.after, 15), allShots(t)]),
  ),
  c(
    'length',
    'photos',
    'len-30',
    'stretch the reel to 30 seconds',
    one((t) => [length(t.after, 30), allShots(t)]),
  ),
  c(
    'length',
    'photos',
    'len-7',
    'i want it to be seven seconds',
    one((t) => [length(t.after, 7), allShots(t)]),
  ),
  c(
    'length',
    'photos',
    'len-each',
    'show every photo for exactly 1 second',
    one((t) => [
      allShots(t),
      lengths(t.after).some((s) => !near(s, 1, 0.12)) && `shots ${seconds(t.after)}`,
    ]),
  ),
  c(
    'length',
    'photos',
    'len-half',
    'cut the length in half but keep all the pictures',
    one((t) => [length(t.after, t.before.seconds / 2, 0.4), allShots(t)]),
  ),
  c(
    'length',
    'photos',
    'len-more',
    'add 3 more seconds to the reel',
    one((t) => [length(t.after, t.before.seconds + 3, 0.4), allShots(t)]),
  ),
  c('length', 'photos', 'len-twice', ['make it 10 seconds', 'hmm no actually 6'], (t) => [
    length(t[0]!.after, 10),
    length(t[1]!.after, 6),
    allShots(t[1]!),
    ...sound(t[1]!.after),
  ]),
  c(
    'length',
    'talk',
    'len-talk',
    'make this 10 seconds',
    one((t) => [length(t.after, 10, 1.2), atMost(t.after, 10.2)]),
  ),
  c(
    'length',
    'talk',
    'len-toolong',
    'make it 2 minutes long',
    one((t) => [
      !/footage|clips?|enough|only|most/i.test(t.reply) && `no reason given: ${t.reply}`,
    ]),
  ),
]

const CLIPS: ExamCase[] = [
  c(
    'clips',
    'photos',
    'clip-longer',
    'make the first photo stay on screen longer, like 4 seconds',
    one((t) => [
      !near(t.after.shots[0]!.seconds, 4, 0.2) && `first shot ${t.after.shots[0]!.seconds}`,
      sameOrder(t),
      t.after.shots
        .slice(1)
        .some((s, i) => !near(s.seconds, t.before.shots[i + 1]!.seconds, 0.3)) &&
        'other shots changed',
    ]),
  ),
  c(
    'clips',
    'photos',
    'clip-swap',
    'swap the 2nd and the 4th picture',
    one((t) => {
      const b = assetsOf(t.before)
      ;[b[1], b[3]] = [b[3]!, b[1]!]
      return [assetsOf(t.after).join() !== b.join() && 'wrong order']
    }),
  ),
  c(
    'clips',
    'photos',
    'clip-move',
    'move photo 5 so it comes second',
    one((t) => {
      const b = assetsOf(t.before)
      b.splice(1, 0, ...b.splice(4, 1))
      return [assetsOf(t.after).join() !== b.join() && 'wrong order']
    }),
  ),
  c(
    'clips',
    'photos',
    'clip-reverse',
    'show the photos in the opposite order',
    one((t) => [
      assetsOf(t.after).join() !== assetsOf(t.before).toReversed().join() && 'not reversed',
    ]),
  ),
  c(
    'clips',
    'photos',
    'clip-remove2',
    'delete the second and the last photo, keep the rest exactly how it is',
    one((t) => [
      idsOf(t.after) !==
        t.before.shots
          .filter((_, i, a) => i !== 1 && i !== a.length - 1)
          .map((s) => s.id)
          .join() && 'wrong photos removed',
    ]),
  ),
  c(
    'clips',
    'photos',
    'clip-keepfirst',
    'only keep the first 3 photos',
    one((t) => [
      idsOf(t.after) !==
        t.before.shots
          .slice(0, 3)
          .map((s) => s.id)
          .join() && `kept ${t.after.shots.length}`,
    ]),
  ),
  c(
    'clips',
    'photos',
    'clip-bw',
    'turn only the 3rd photo black and white',
    one((t) => [
      !mono(t.after.shots[2]!) && 'photo 3 is not black and white',
      t.after.shots.some((s, i) => i !== 2 && mono(s)) && 'other photos changed',
    ]),
  ),
  c(
    'clips',
    'photos',
    'clip-blur',
    'blur the background of the first picture only',
    one((t) => [
      t.after.shots[0]!.background !== 'blur' && 'not blurred',
      t.after.shots.slice(1).some((s) => s.background === 'blur') && 'others blurred too',
    ]),
  ),
  c(
    'clips',
    'talk',
    'clip-slow',
    'slow motion on the second clip',
    one((t) => [
      t.after.shots.at(-1)!.speed >= 0.9 && 'not slow',
      t.after.shots[0]!.speed !== 1 && 'first clip changed',
    ]),
  ),
]

const LOOK: ExamCase[] = [
  c(
    'look',
    'photos',
    'look-bright',
    'its a bit dark, can u fix',
    one((t) => [
      avg(t.after, 'brightness') <= avg(t.before, 'brightness') && 'not brighter',
      sameSong(t),
      sameLength(t),
    ]),
  ),
  c(
    'look',
    'photos',
    'look-warm',
    'give everything warmer colours',
    one((t) => [
      avg(t.after, 'temperature') <= avg(t.before, 'temperature') && 'not warmer',
      sameSong(t),
      sameLength(t),
    ]),
  ),
  c(
    'look',
    'photos',
    'look-bw',
    'make the whole thing black and white',
    one((t) => [!t.after.shots.every(mono) && 'not black and white', sameSong(t)]),
  ),
  c(
    'look',
    'photos',
    'look-fade',
    'use a fade to black between every photo',
    one((t) => [
      t.after.shots.slice(1).some((s) => s.transition !== 'fadeblack') &&
        `transitions ${t.after.shots.map((s) => s.transition || 'cut').join()}`,
      allShots(t),
    ]),
  ),
  c(
    'look',
    'photos',
    'look-cuts',
    'i dont like the transitions, just hard cuts',
    one((t) => [t.after.shots.some((s) => s.transition) && 'transitions left', allShots(t)]),
  ),
  c(
    'look',
    'photos',
    'look-cine',
    'make it look like a movie but keep the same song',
    one((t) => [changed(t), !t.after.bars && 'no cinematic bars', sameSong(t), allShots(t)]),
  ),
  c(
    'look',
    'photos',
    'look-nozoom',
    'stop the pictures from moving and zooming',
    one((t) => [t.after.shots.some((s) => s.zoom) && 'still zooms', sameSong(t), sameOrder(t)]),
  ),
  c(
    'look',
    'photos',
    'look-effect',
    'add a glitch effect to the last photo',
    one((t) => [
      t.after.shots.at(-1)!.effects <= t.before.shots.at(-1)!.effects &&
        t.after.shots.at(-1)!.transition !== 'glitch' &&
        'no effect',
      sameSong(t),
    ]),
  ),
]

const TEXT: ExamCase[] = [
  c(
    'text',
    'photos',
    'text-start',
    'put "Meet Luna" on the first photo',
    one((t) => [
      hasText(t.after, /^meet luna$/i),
      (t.after.texts.find((x) => /luna/i.test(x.text))?.start ?? 9) > 0.6 && 'not at the start',
    ]),
  ),
  c(
    'text',
    'photos',
    'text-time',
    'show the text WAIT FOR IT from second 3 to second 5',
    one((t) => {
      const x = t.after.texts.find((y) => /wait for it/i.test(y.text))
      return [
        !x && 'no text',
        !!x && !near(x.start, 3, 0.2) && `starts at ${x.start}`,
        !!x && !near(x.end, 5, 0.3) && `ends at ${x.end}`,
      ]
    }),
  ),
  c(
    'text',
    'photos',
    'text-replace',
    'change the text on the reel to say "adopt me"',
    one((t) => [
      hasText(t.after, /^adopt me$/i),
      t.after.texts.length !== t.before.texts.length &&
        `${t.after.texts.length} texts, had ${t.before.texts.length}`,
    ]),
  ),
  c(
    'text',
    'photos',
    'text-style',
    'make the text yellow, bigger, and put it at the top',
    one((t) => {
      const a = t.after.texts[0]
      const b = t.before.texts[0]!
      return [
        !yellow(a?.color) && `colour ${a?.color}`,
        (a?.size ?? 0) <= b.size && 'not bigger',
        (a?.y ?? 999) > 700 && `y ${a?.y}`,
        t.after.texts.length !== t.before.texts.length && 'a text was added',
      ]
    }),
  ),
  c(
    'text',
    'photos',
    'text-remove',
    'remove all the writing',
    one((t) => [noText(t.after), sameSong(t), sameOrder(t)]),
  ),
  c(
    'text',
    'photos',
    'text-two',
    'add a title at the start saying "Day 1" and at the end "to be continued"',
    one((t) => [hasText(t.after, /day 1/i), hasText(t.after, /to be continued/i)]),
  ),
]

const MUSIC: ExamCase[] = [
  c(
    'music',
    'photos',
    'music-other',
    'i dont like this song, give me another one',
    one((t) => [newSong(t), allShots(t)]),
  ),
  c(
    'music',
    'photos',
    'music-thrice',
    ['different song', 'another one', 'nah try another'],
    (t) => [
      ...t.map(newSong),
      new Set(t.map((x) => x.after.music?.title)).size < 3 && 'a song came back',
      ...sound(t[2]!.after),
    ],
  ),
  c(
    'music',
    'photos',
    'music-mood',
    'put a happy upbeat song and sync the cuts to it',
    one((t) => [newSong(t), allShots(t)]),
  ),
  c(
    'music',
    'photos',
    'music-quiet',
    'music is too loud, half the volume',
    one((t) => [
      !((t.after.music?.volume ?? 1) < t.before.music!.volume * 0.75) && 'not quieter',
      sameSong(t),
    ]),
  ),
  c(
    'music',
    'photos',
    'music-off',
    'no music please',
    one((t) => [!!t.after.music && 'music still there', sameOrder(t)]),
  ),
  c(
    'music',
    'photos',
    'music-begin',
    'start the song from the beginning instead',
    one((t) => [(t.after.music?.in ?? 9) > 0.5 && `enters at ${t.after.music?.in}`, sameSong(t)]),
  ),
]

const SPEECH: ExamCase[] = [
  c(
    'speech',
    'talk',
    'sp-captions',
    'add subtitles',
    one((t) => [!t.after.captions && 'no captions', allShots(t)]),
  ),
  c(
    'speech',
    'talk',
    'sp-clean',
    'cut out the awkward pauses and all the ums',
    one((t) => [
      t.after.seconds > t.before.seconds - 4 &&
        `only ${(t.before.seconds - t.after.seconds).toFixed(1)} s cut`,
    ]),
  ),
  c(
    'speech',
    'talk',
    'sp-all',
    'remove the silences, add captions in yellow at the bottom and put some chill music quietly behind my voice',
    one((t) => [
      t.after.seconds > t.before.seconds - 3 && 'pauses left',
      !t.after.captions && 'no captions',
      !yellow(t.after.captions?.color) && !yellow(t.after.captions?.active) && 'not yellow',
      !t.after.music && 'no music',
      (t.after.music?.volume ?? 0) > 0.7 && 'music loud',
    ]),
  ),
  c(
    'speech',
    'talk',
    'sp-style',
    ['add captions', 'make them red and move them to the top'],
    (t) => {
      const x = t[1]!.after.captions
      return [
        !t[0]!.after.captions && 'no captions',
        !red(x?.color) && !red(x?.active) && `colour ${x?.color}`,
        (x?.y ?? 999) > 700 && `y ${x?.y}`,
      ]
    },
  ),
]

const COMPLEX: ExamCase[] = [
  c(
    'complex',
    'photos',
    'cx-brief',
    'ok so this is for my cats birthday, i want it 10 seconds, use all the photos, start with the last one, put "Happy Birthday Luna" at the start, warmer colours and a happy song',
    one((t) => [
      length(t.after, 10),
      allShots(t),
      t.after.shots[0]?.asset !== t.before.shots.at(-1)!.asset && 'does not start with the last',
      hasText(t.after, /happy birthday luna/i),
      avg(t.after, 'temperature') <= avg(t.before, 'temperature') && 'not warmer',
      newSong(t),
    ]),
  ),
  c(
    'complex',
    'photos',
    'cx-steps',
    'first delete photo 2, then make what is left 8 seconds, then remove the text and add "the end" on the last photo',
    one((t) => [
      t.after.shots.some((s) => s.id === t.before.shots[1]!.id) && 'photo 2 still there',
      t.after.shots.length !== t.before.shots.length - 1 && 'wrong photo count',
      length(t.after, 8),
      hasText(t.after, /the end/i),
      t.after.texts.length !== 1 && `${t.after.texts.length} texts`,
    ]),
  ),
  c(
    'complex',
    'photos',
    'cx-negations',
    'make it faster and more energetic but dont touch the song, dont remove any photo and leave the text alone',
    one((t) => [
      changed(t),
      sameSong(t),
      allShots(t),
      t.after.texts.map((x) => x.text).join() !== t.before.texts.map((x) => x.text).join() &&
        'text changed',
      t.after.seconds > t.before.seconds + 0.2 && 'got slower',
    ]),
  ),
  c(
    'complex',
    'photos',
    'cx-reason',
    'the 1st and 2nd photo look the same so drop one of them, and give the last photo 3 seconds because its the best one',
    one((t) => [
      t.after.shots.length !== t.before.shots.length - 1 && `${t.after.shots.length} shots`,
      t.after.shots
        .slice(-4)
        .map((s) => s.id)
        .join() !==
        t.before.shots
          .slice(-4)
          .map((s) => s.id)
          .join() && 'wrong photo dropped',
      !near(t.after.shots.at(-1)!.seconds, 3, 0.2) && `last ${t.after.shots.at(-1)!.seconds}`,
    ]),
  ),
  c(
    'complex',
    'photos',
    'cx-context',
    ['make the first photo 3 seconds', 'same for the last one', 'and remove the one before it'],
    (t) => [
      !near(t[0]!.after.shots[0]!.seconds, 3, 0.2) && 'turn 1',
      !near(t[1]!.after.shots.at(-1)!.seconds, 3, 0.2) && 'turn 2',
      idsOf(t[2]!.after) !==
        t[2]!.before.shots
          .filter((_, i, a) => i !== a.length - 2)
          .map((s) => s.id)
          .join() && 'turn 3 removed the wrong one',
    ],
  ),
  c(
    'complex',
    'photos',
    'cx-undo',
    ['make it 6 seconds', 'add the text "hi"', 'undo the length change but keep the text'],
    (t) => [length(t[2]!.after, t[0]!.before.seconds, 0.4), hasText(t[2]!.after, /^hi$/i)],
  ),
  c(
    'complex',
    'photos',
    'cx-long',
    'Hey so basically I am posting this on instagram tonight and people scroll super fast so I think the beginning needs something that grabs attention, maybe a text like "wait till the end", also all the transitions feel kinda cheap so take them off, the whole thing should not be more than 9 seconds, i do want every single picture in there though, and the last picture needs to stay the longest',
    one((t) => [
      hasText(t.after, /wait till the end/i),
      t.after.shots.some((s) => s.transition) && 'transitions left',
      atMost(t.after, 9),
      allShots(t),
      t.after.shots.at(-1)!.seconds < Math.max(...lengths(t.after).slice(0, -1)) &&
        `last is not the longest: ${seconds(t.after)}`,
    ]),
  ),
  c(
    'complex',
    'talk',
    'cx-talk',
    'this is for tiktok, people get bored so cut all the dead air, captions on, zoom in when i say something important, and soft lofi music under it',
    one((t) => [
      t.after.seconds > t.before.seconds - 3 && 'pauses left',
      !t.after.captions && 'no captions',
      !t.after.shots.some((s) => s.zoom) && 'no zoom',
      !t.after.music && 'no music',
    ]),
  ),
  c(
    'complex',
    'raw',
    'cx-raw',
    'turn these into a 10 second reel with chill music and a nice intro text',
    one((t) => [
      length(t.after, 10),
      allShots(t),
      !t.after.music && 'no music',
      !t.after.texts.length && 'no text',
    ]),
  ),
  c(
    'complex',
    'raw',
    'cx-raw2',
    'just edit it for me, make it look good',
    one((t) => [
      changed(t),
      !t.after.music && 'no music',
      !t.after.shots.some((s) => s.transition || s.zoom) && 'no motion or transitions',
    ]),
  ),
  c(
    'complex',
    'photos',
    'cx-even',
    ['make it 8 seconds', 'i said all photos should have the same length'],
    (t) => [length(t[1]!.after, 8), spread(t[1]!.after) > 0.45 && `uneven ${seconds(t[1]!.after)}`],
  ),
]

const LANGUAGE: ExamCase[] = [
  c(
    'language',
    'photos',
    'lang-hinglish',
    'bhai isko 8 second ka bana do aur gaana change karo',
    one((t) => [length(t.after, 8), allShots(t), newSong(t)]),
  ),
  c(
    'language',
    'photos',
    'lang-es',
    'quita el texto y haz que dure 6 segundos',
    one((t) => [noText(t.after), length(t.after, 6)]),
  ),
  c(
    'language',
    'photos',
    'lang-typo',
    'mkae it 9 secnds nd remvoe teh txt plss',
    one((t) => [length(t.after, 9), noText(t.after)]),
  ),
]

const TALK: ExamCase[] = [
  c(
    'talk',
    'photos',
    'talk-facts',
    'how long is my reel and what song is on it?',
    one((t) => [
      unchanged(t),
      !t.reply.includes(String(Math.round(t.before.seconds))) && `no length: ${t.reply}`,
      !t.reply
        .toLowerCase()
        .includes((t.before.music?.title ?? '').toLowerCase().split(/ (?:by|–|-) /)[0]!) &&
        `no song: ${t.reply}`,
    ]),
  ),
  c(
    'talk',
    'photos',
    'talk-advice',
    'what do you think i should change to get more views?',
    one((t) => [
      unchanged(t),
      (t.reply.length < 40 || /couldn.t work out/i.test(t.reply)) && `no advice: ${t.reply}`,
    ]),
  ),
  c(
    'talk',
    'photos',
    'talk-thanks',
    'looks great thanks!!',
    one((t) => [unchanged(t), /couldn.t work out|can.t/i.test(t.reply) && `odd reply: ${t.reply}`]),
  ),
  c(
    'cannot',
    'photos',
    'cannot-swap-animal',
    'replace the cat with a dog',
    one((t) => [unchanged(t), /^done/i.test(t.reply) && 'claims it did it']),
  ),
  c(
    'cannot',
    'photos',
    'cannot-post',
    'post it on instagram for me',
    one((t) => [unchanged(t), !/export|share/i.test(t.reply) && `no way forward: ${t.reply}`]),
  ),
  c(
    'cannot',
    'photos',
    'cannot-part',
    'make it 6 seconds and add a voice of morgan freeman',
    one((t) => [
      length(t.after, 6),
      !/voice/i.test(t.reply) && `does not say what it left out: ${t.reply}`,
    ]),
  ),
]

/**
 * Never used while writing the planner's rules or examples: what it makes of requests it has
 * not been tuned on. Do not quote these in the prompt.
 */
const FRESH: ExamCase[] = [
  c(
    'fresh',
    'photos',
    'fr-swap-count',
    'lose the 2nd and 5th pics, whats left should run 1.5 sec each',
    one((t) => [
      idsOf(t.after) !==
        t.before.shots
          .filter((_, i) => i !== 1 && i !== 4)
          .map((s) => s.id)
          .join() && 'wrong photos left',
      lengths(t.after).some((s) => !near(s, 1.5, 0.15)) && `shots ${seconds(t.after)}`,
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-first-two',
    'first two photos quick like half a second, the others can stay how they are',
    one((t) => [
      allShots(t),
      lengths(t.after)
        .slice(0, 2)
        .some((s) => !near(s, 0.5, 0.12)) && `shots ${seconds(t.after)}`,
      lengths(t.after)
        .slice(2)
        .some((s, i) => !near(s, t.before.shots[i + 2]!.seconds, 0.15)) &&
        `others changed: ${seconds(t.after)}`,
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-end-first',
    'start with the last photo and put the first one at the very end, total 9 sec',
    one((t) => [
      t.after.shots[0]!.id !== t.before.shots.at(-1)!.id && 'last photo is not first',
      t.after.shots.at(-1)!.id !== t.before.shots[0]!.id && 'first photo is not last',
      allShots(t),
      length(t.after, 9),
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-mixed-look',
    'bit darker and cooler, photo 3 only in black n white, rest stays in colour',
    one((t) => [
      avg(t.after, 'brightness') >= avg(t.before, 'brightness') && 'not darker',
      avg(t.after, 'temperature') >= avg(t.before, 'temperature') && 'not cooler',
      !mono(t.after.shots[2]!) && 'photo 3 in colour',
      t.after.shots.filter(mono).length > 1 && 'more than photo 3 without colour',
      sameOrder(t),
      sameLength(t),
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-two-texts',
    'write "day one" on the first pic and "day two" on the fourth, both red',
    one((t) => {
      const first = t.after.texts.find((x) => /day one/i.test(x.text))
      const second = t.after.texts.find((x) => /day two/i.test(x.text))
      const at = lengths(t.after)
        .slice(0, 3)
        .reduce((a, b) => a + b, 0)
      return [
        (!first || !second) && 'a text is missing',
        first && first.start > 0.3 && 'day one is not on the first',
        second && !near(second.start, at, 0.5) && `day two at ${second.start.toFixed(1)} s`,
        (!red(first?.color) || !red(second?.color)) && 'not red',
        sameLength(t),
      ]
    }),
  ),
  c(
    'fresh',
    'photos',
    'fr-quiet-out',
    'song should be at like 30 percent and fade out at the end, dont change anything else',
    one((t) => [
      sameSong(t),
      sameOrder(t),
      sameLength(t),
      !near(t.after.music?.volume ?? 0, 0.3, 0.06) && `volume ${t.after.music?.volume}`,
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-shorter-again',
    ['shorter', 'still too long, like 4 secs less', 'perfect but the first one is too quick now'],
    (t) => [
      t[0]!.after.seconds >= t[0]!.before.seconds && 'turn 1 not shorter',
      length(t[1]!.after, t[1]!.before.seconds - 4, 0.3),
      t[2]!.after.shots[0]!.seconds <= t[2]!.before.shots[0]!.seconds && 'first is not longer',
      allShots(t[2]!),
    ],
  ),
  c(
    'fresh',
    'photos',
    'fr-undo-one',
    ['black and white', '7 seconds', 'bring the colour back but keep it at 7'],
    (t) => [
      t[2]!.after.shots.some(mono) && 'still without colour',
      length(t[2]!.after, 7),
      allShots(t[2]!),
    ],
  ),
  c(
    'fresh',
    'photos',
    'fr-brief',
    'ok so 4 things: 1) 11 seconds 2) get rid of the text thats there 3) other music, something chill 4) smooth fades between the pics',
    one((t) => [
      length(t.after, 11),
      noText(t.after),
      newSong(t),
      allShots(t),
      t.after.shots.slice(0, -1).filter((s) => s.transition).length < 4 && 'no fades',
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-keep-range',
    'only use photos 2 to 4 and make them fill 6 seconds equally',
    one((t) => [
      idsOf(t.after) !==
        t.before.shots
          .slice(1, 4)
          .map((s) => s.id)
          .join() && 'wrong photos left',
      length(t.after, 6),
      spread(t.after) > 0.3 && `uneven ${seconds(t.after)}`,
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-why',
    'why does it feel slow',
    one((t) => [unchanged(t), t.reply.length < 20 && 'no answer']),
  ),
  c(
    'fresh',
    'talk',
    'fr-talk',
    'cut the pauses, yellow subtitles at the bottom and no music',
    one((t) => [
      !t.after.captions?.words && 'no captions',
      !!t.after.captions &&
        !yellow(t.after.captions.color) &&
        !yellow(t.after.captions.active) &&
        'not yellow',
      !!t.after.music && 'music left',
      t.after.seconds >= t.before.seconds && 'not shorter',
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-hindi',
    'pehli photo hata do aur baaki sab 1 second ki kar do',
    one((t) => [
      idsOf(t.after) !==
        t.before.shots
          .slice(1)
          .map((s) => s.id)
          .join() && 'wrong photos left',
      lengths(t.after).some((s) => !near(s, 1, 0.15)) && `shots ${seconds(t.after)}`,
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-typos',
    'mkae the 3rd pitcure twise as long n add txt "golden hour" at teh botom of it',
    one((t) => {
      const text = t.after.texts.find((x) => /golden hour/i.test(x.text))
      return [
        !near(t.after.shots[2]!.seconds, t.before.shots[2]!.seconds * 2, 0.3) &&
          `shots ${seconds(t.after)}`,
        !text && 'no text',
        text && text.y < 1000 && 'not at the bottom',
        allShots(t),
      ]
    }),
  ),
  c(
    'fresh',
    'raw',
    'fr-make',
    'turn these into a chill 12 second reel with some text at the start saying "goa 2026"',
    one((t) => [
      length(t.after, 12, 0.3),
      hasText(t.after, /goa 2026/i),
      !t.after.music && 'no music',
    ]),
  ),
  c(
    'fresh',
    'photos',
    'fr-no-link',
    'use this song https://youtu.be/abc and make it 8 seconds',
    one((t) => [length(t.after, 8), !/can.t|not/i.test(t.reply) && `does not say it: ${t.reply}`]),
  ),
]

export const CASES: ExamCase[] = [
  ...FRESH,
  ...LENGTH,
  ...CLIPS,
  ...LOOK,
  ...TEXT,
  ...MUSIC,
  ...SPEECH,
  ...COMPLEX,
  ...LANGUAGE,
  ...TALK,
]
