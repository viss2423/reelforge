/**
 * Requests kept aside: written before the chat was tuned on phone.ts, scored before and after,
 * and never used to change anything. Run them with SET=heldout, which prints only the score
 * (DETAILS=1 shows the rest, once the tuning is over). Do not quote them in the prompt.
 */
import {
  allShots,
  at,
  atMost,
  avg,
  cannot,
  creative,
  differs,
  handKept,
  hasText,
  length,
  main,
  maker,
  mono,
  near,
  newSong,
  noText,
  order,
  rgb,
  sameLength,
  sameOrder,
  sameSong,
  sameWords,
  says,
  shot,
  texts,
  unchanged,
} from './checks.ts'
import type { ExamCase } from './cases.ts'

const c = maker('heldout')

export const HELDOUT: ExamCase[] = [
  c('ho-winter', 'photos', 'give it a cozy winter vibe', (t) => creative(t!)),
  c('ho-moody', 'photos', 'make it moody n dark but dont change the song', (t) => [
    ...creative(t!),
    sameSong(t!),
    avg(t!.after, 'brightness') >= avg(t!.before, 'brightness') &&
      !t!.after.shots.every((s) => s.filter) &&
      'not darker',
  ]),
  c('ho-luxury', 'photos', 'make it look expensive', (t) => creative(t!)),
  c('ho-hype', 'photos', 'super hype for tiktok pls', (t) => [
    ...creative(t!),
    t!.after.seconds > t!.before.seconds && 'got slower',
  ]),
  c('ho-90s', 'photos', '90s camcorder look', (t) => [
    !differs(t!).includes('look') && 'colours as they were',
    allShots(t!),
    sameWords(t!),
    handKept(t!),
  ]),
  c('ho-plain', 'photos', 'meh it looks so plain', (t) => creative(t!)),
  c('ho-sunset', 'photos', 'begin with the sunset pic', (t) => [
    at(t!.after, 'sunset') !== 0 && `order: ${order(t!.after)}`,
    allShots(t!),
    sameSong(t!),
  ]),
  c('ho-order', 'photos', 'city, then friends, then the rest however', (t) => [
    (at(t!.after, 'city') !== 0 || at(t!.after, 'friends') !== 1) && `order: ${order(t!.after)}`,
    allShots(t!),
  ]),
  c(
    'ho-typos',
    'photos',
    'pls maek it 11 secnds, lst pic shud be the cat, n the txt in yelow',
    (t) => {
      const [r, g, b] = rgb(t!.after.texts[0]?.color)
      return [
        length(t!.after, 11),
        at(t!.after, 'cat') !== 5 && `order: ${order(t!.after)}`,
        !(r > 200 && g > 160 && b < 130) && `colour ${t!.after.texts[0]?.color}`,
        allShots(t!),
      ]
    },
  ),
  c(
    'ho-notthat',
    'photos',
    ['make the beach one black and white', 'no not that one the sunset'],
    (_, u) => [
      mono(shot(u!.after, 'beach')) && 'the beach is still black and white',
      !mono(shot(u!.after, 'sunset')) && 'the sunset is in colour',
    ],
  ),
  c('ho-faster', 'photos', ['slow it down', 'little bit faster'], (t, u) => [
    t!.after.seconds <= t!.before.seconds && 'turn 1 not slower',
    u!.after.seconds >= u!.before.seconds && 'turn 2 not faster',
    allShots(u!),
  ]),
  c(
    'ho-undocolour',
    'photos',
    ['warmer and put "bye" at the end', 'take back only the colour'],
    (t, u) => [
      avg(t!.after, 'temperature') <= avg(t!.before, 'temperature') && 'turn 1 not warmer',
      !near(avg(u!.after, 'temperature'), avg(t!.before, 'temperature'), 1) && 'still warm',
      hasText(u!.after, /^bye$/i),
      hasText(u!.after, /our best summer/i),
    ],
  ),
  c(
    'ho-firstsong',
    'photos',
    ['other song and 9 sec', 'i want the first song again but leave it 9'],
    (t, u) => [
      newSong(t!),
      length(t!.after, 9),
      length(u!.after, 9),
      u!.after.music?.asset !== t!.before.music?.asset && 'not the first song',
    ],
  ),
  c('ho-85', 'photos', '8.5 secs exactly', (t) => [length(t!.after, 8.5, 0.05), allShots(t!)]),
  c('ho-max12', 'photos', 'cant be more than 12 sec', (t) => [
    atMost(t!.after, 12),
    t!.after.seconds < 9 && 'much too short',
    allShots(t!),
  ]),
  c('ho-howlong', 'photos', 'how long is each picture on screen?', (t) => [
    unchanged(t!),
    says(t!, /\d/),
  ]),
  c('ho-isloud', 'photos', 'is the song too loud you think', (t) => [
    unchanged(t!),
    t!.reply.length < 20 && 'no answer',
  ]),
  c('ho-whatcan', 'photos', 'what can you do', (t) => [
    unchanged(t!),
    (t!.reply.length < 30 || /couldn.t work out/i.test(t!.reply)) && `no answer: ${t!.reply}`,
  ]),
  c('ho-sticker', 'photos', 'put a star sticker on the first pic', (t) => [
    !t!.after.project.tracks.flatMap((x) => x.clips).some((x) => x.type === 'sticker') &&
      'no sticker',
    allShots(t!),
  ]),
  c('ho-font', 'photos', 'use a bold thick font for the text', (t) => {
    const [a, b] = [t!.before, t!.after].map((r) => texts(r.project)[0]?.style)
    return [
      a?.fontFamily === b?.fontFamily && (b?.fontWeight ?? 0) < 700 && 'the font stayed',
      a?.fontFamily === b?.fontFamily && a?.fontWeight === b?.fontWeight && 'the font stayed',
      sameWords(t!),
    ]
  }),
  c('ho-middle', 'photos', 'text in the middle and blue', (t) => {
    const x = t!.after.texts[0]
    const [r, , b] = rgb(x?.color)
    return [
      !(b > 180 && r < 130) && `colour ${x?.color}`,
      !near(x?.y ?? 0, 960, 120) && `y ${x?.y}`,
      sameWords(t!),
      t!.after.texts.length !== 1 && 'a text was added',
    ]
  }),
  c('ho-hinglish', 'photos', 'gaana thoda dheere karo aur pehli photo hata do', (t) => [
    (t!.after.music?.volume ?? 1) >= t!.before.music!.volume && 'not quieter',
    order(t!.after) !== 'city night, cat, dinner, beach, sunset' && `order: ${order(t!.after)}`,
    sameSong(t!),
  ]),
  c('ho-justsong', 'photos', 'leave everything just swap the song', (t) => [
    newSong(t!),
    sameOrder(t!),
    sameLength(t!),
    sameWords(t!),
    differs(t!).some((d) => d !== 'song') && `also changed ${differs(t!).join()}`,
  ]),
  c('ho-each', 'photos', '2 seconds each but the first only 1', (t) => [
    allShots(t!),
    !near(t!.after.shots[0]!.seconds, 1, 0.12) && `first ${t!.after.shots[0]!.seconds}`,
    t!.after.shots.slice(1).some((s) => !near(s.seconds, 2, 0.15)) && 'the others are not 2 s',
  ]),
  c('ho-crop', 'photos', 'crop in on the friends pic', (t) => {
    const [a, b] = [t!.before, t!.after].map((r) =>
      main(r.project).find((x) => x.name === 'friends.jpg'),
    )
    return [
      b?.transform.scale.value === a?.transform.scale.value &&
        b?.autoMotion !== 'zoomIn' &&
        'no closer',
      sameLength(t!),
    ]
  }),
  c('ho-talkcat', 'photos', 'make the cat talk', (t) => [unchanged(t!), cannot(t!)]),
  c('ho-lose', 'photos', 'lose the beach and the friends one', (t) => [
    order(t!.after) !== 'city night, cat, dinner, sunset' && `order: ${order(t!.after)}`,
  ]),
  c(
    'ho-long',
    'photos',
    'ok this is for my mums 60th, 14 seconds total, first pic should be the friends one, last one dinner, take the text off and put happy 60th mum on the first pic, something emotional for the song, and every photo has to stay in',
    (t) => [
      length(t!.after, 14),
      (at(t!.after, 'friends') !== 0 || at(t!.after, 'dinner') !== 5) &&
        `order: ${order(t!.after)}`,
      hasText(t!.after, /happy 60th mum/i),
      t!.after.texts.length !== 1 && `${t!.after.texts.length} texts`,
      newSong(t!),
      allShots(t!),
    ],
  ),
  c(
    'ho-two-texts',
    'photos',
    'write "hello" on the city pic and "night night" on the last',
    (t) => {
      const start = (n: number) => t!.after.shots.slice(0, n).reduce((x, s) => x + s.seconds, 0)
      const on = (re: RegExp, n: number) => {
        const x = t!.after.texts.find((y) => re.test(y.text))
        return !x || !near(x.start, start(n), 0.6) ? `${re.source}: ${x?.start}` : undefined
      }
      return [on(/^hello/i, 1), on(/night night/i, 5), sameLength(t!)]
    },
  ),
  c('ho-gaps', 'talk', 'get rid of the gaps and add white captions at the top', (t) => [
    t!.after.seconds > t!.before.seconds - 3 && 'pauses left',
    !t!.after.captions?.words && 'no captions',
    (t!.after.captions?.y ?? 999) > 700 && `y ${t!.after.captions?.y}`,
  ]),
  c('ho-voice', 'talk', 'turn my voice up a bit and take out the ums', (t) => [
    t!.after.shots.some((s) => s.volume <= 1) && 'not louder',
    t!.after.seconds >= t!.before.seconds && 'no ums cut',
  ]),
  c('ho-raw', 'raw', 'make these into a 9 second hype reel, end on the cat', (t) => [
    length(t!.after, 9),
    at(t!.after, 'cat') !== 5 && `order: ${order(t!.after)}`,
    allShots(t!),
    !t!.after.music && 'no music',
  ]),
  c('ho-redo', 'photos', ['12 seconds', 'undo that', 'no bring it back'], (t, u, v) => [
    length(t!.after, 12),
    length(u!.after, t!.before.seconds),
    length(v!.after, 12),
  ]),
  c('ho-calmer', 'photos', ['make it energetic', 'thats too much, a bit calmer'], (t, u) => [
    differs(t!).length < 3 && `turn 1 only ${differs(t!).join()}`,
    differs(u!).length === 0 && 'turn 2 changed nothing',
    allShots(u!),
    sameWords(u!),
  ]),
  c(
    'ho-sametoo',
    'photos',
    ['make the dinner pic 3.5 seconds', 'same for the beach one'],
    (t, u) => [
      !near(shot(t!.after, 'dinner')?.seconds ?? 0, 3.5, 0.2) && 'turn 1',
      !near(shot(u!.after, 'beach')?.seconds ?? 0, 3.5, 0.2) && 'turn 2',
      !near(shot(u!.after, 'dinner')?.seconds ?? 0, 3.5, 0.2) && 'turn 2 changed the dinner',
    ],
  ),
  c('ho-softly', 'photos', 'song should start softly and end softly', (t) => {
    const bed = t!.after.project.tracks.flatMap((x) => x.clips).find((x) => x.type === 'audio')
    return [
      sameSong(t!),
      !(bed?.type === 'audio' && bed.audio.fadeIn >= 500_000) && 'no fade in',
      !(bed?.type === 'audio' && bed.audio.fadeOut >= 500_000) && 'no fade out',
      sameLength(t!),
    ]
  }),
  c('ho-swift', 'photos', 'put some taylor swift on it', (t) => [cannot(t!), allShots(t!)]),
  c('ho-flip', 'photos', 'flip the friends photo n make it brighter, nothing else', (t) => {
    const c0 = main(t!.after.project)[at(t!.after, 'friends')]
    return [
      !c0?.transform.flipH && 'not mirrored',
      (shot(t!.after, 'friends')?.brightness ?? 0) <= 0 && 'not brighter',
      sameOrder(t!),
      sameSong(t!),
      sameLength(t!),
    ]
  }),
  c(
    'ho-build',
    'photos',
    ['add "day 1" on the first pic', 'make it red and bigger', 'and at the bottom'],
    (t, u, v) => {
      const [x, y, z] = [t, u, v].map((k) => k!.after.texts.find((e) => /day 1/i.test(e.text)))
      const [r, g] = rgb(z?.color)
      return [
        !z && 'the text is gone',
        !(r > 180 && g < 110) && `colour ${z?.color}`,
        (y?.size ?? 0) <= (x?.size ?? 0) && 'not bigger',
        (z?.y ?? 0) < 1200 && `y ${z?.y}`,
      ]
    },
  ),
  c('ho-clean', 'photos', 'no text and hard cuts only', (t) => [
    noText(t!.after),
    t!.after.shots.some((s) => s.transition) && 'transitions left',
    allShots(t!),
  ]),
]
