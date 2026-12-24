/** Requests typed on a phone, used while tuning the chat. The ones kept aside: heldout.ts. */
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

const c = maker('phone')

export const PHONE: ExamCase[] = [
  c('ph-summer', 'photos', 'make it feel like summer', (t) => [
    ...creative(t!),
    avg(t!.after, 'temperature') <= avg(t!.before, 'temperature') && 'not warmer',
  ]),
  c('ph-cine', 'photos', 'more cinematic but keep my song', (t) => [...creative(t!), sameSong(t!)]),
  c('ph-dreamy', 'photos', 'can u make it dreamy', (t) => creative(t!)),
  c('ph-party', 'photos', 'its for my bffs bday party, make it fun n crazy', (t) => [
    ...creative(t!),
    t!.after.seconds > t!.before.seconds && 'got slower',
  ]),
  c('ph-homevid', 'photos', 'i want it to look like an old home video', (t) => [
    ...creative(t!, 3),
    t!.after.shots.some((s) => s.saturation >= 0 && !s.filter) && 'colours as they were',
  ]),
  c('ph-sad', 'photos', 'make it sad and slow', (t) => [
    ...creative(t!),
    t!.after.seconds <= t!.before.seconds && 'not slower',
  ]),
  c('ph-boring', 'photos', 'hmm idk its kinda boring', (t) => creative(t!)),
  c('ph-beach', 'photos', 'start with the beach one', (t) => [
    at(t!.after, 'beach') !== 0 && `order: ${order(t!.after)}`,
    allShots(t!),
    sameSong(t!),
    sameWords(t!),
  ]),
  c('ph-order', 'photos', 'beach first then the cat n end on the friends pic', (t) => [
    (at(t!.after, 'beach') !== 0 || at(t!.after, 'cat') !== 1 || at(t!.after, 'friends') !== 5) &&
      `order: ${order(t!.after)}`,
    allShots(t!),
  ]),
  c(
    'ph-typos',
    'photos',
    'cn u mkae it 12 sec n put teh city pic last, also teh txt is too small',
    (t) => [
      length(t!.after, 12),
      at(t!.after, 'city') !== 5 && `order: ${order(t!.after)}`,
      allShots(t!),
      (t!.after.texts[0]?.size ?? 0) <= t!.before.texts[0]!.size && 'text not bigger',
    ],
  ),
  c('ph-other', 'photos', ['remove the city pic', 'no the other one, the dinner'], (_, u) => [
    at(u!.after, 'city') < 0 && 'the city did not come back',
    at(u!.after, 'dinner') >= 0 && 'the dinner is still there',
    u!.after.shots.length !== 5 && `${u!.after.shots.length} clips`,
  ]),
  c('ph-slower', 'photos', ['make it faster', 'a bit slower'], (t, u) => [
    t!.after.seconds >= t!.before.seconds && 'turn 1 not faster',
    u!.after.seconds <= u!.before.seconds && 'turn 2 not slower',
    allShots(u!),
  ]),
  c(
    'ph-undotext',
    'photos',
    ['put "miss u" at the end and make it warmer', 'undo just the text'],
    (t, u) => [
      hasText(t!.after, /miss u/i),
      !hasText(u!.after, /miss u/i) && 'the text is still there',
      hasText(u!.after, /our best summer/i),
      avg(u!.after, 'temperature') <= avg(t!.before, 'temperature') && 'the warmth went too',
    ],
  ),
  c(
    'ph-oldsong',
    'photos',
    ['new song and make it 8 secs', 'keep the length but give me my old song back'],
    (t, u) => [
      newSong(t!),
      length(t!.after, 8),
      length(u!.after, 8),
      u!.after.music?.asset !== t!.before.music?.asset && 'not the old song',
    ],
  ),
  c('ph-125', 'photos', 'exactly 12.5 seconds pls', (t) => [
    length(t!.after, 12.5, 0.05),
    allShots(t!),
  ]),
  c('ph-max15', 'photos', 'story max is 15 secs so keep it under that', (t) => [
    atMost(t!.after, 15),
    t!.after.seconds < 12 && 'much too short',
    allShots(t!),
  ]),
  c('ph-count', 'photos', 'how many pics are in there', (t) => [
    unchanged(t!),
    says(t!, /\b6\b|six/i),
  ]),
  c('ph-fits', 'photos', 'will this fit in an insta story?', (t) => [
    unchanged(t!),
    t!.reply.length < 25 && 'no answer',
  ]),
  c('ph-words', 'photos', 'what does the text say rn', (t) => [
    unchanged(t!),
    says(t!, /our best summer/i),
  ]),
  c('ph-sticker', 'photos', 'add a heart sticker on the cat', (t) => [
    !t!.after.project.tracks.flatMap((x) => x.clips).some((x) => x.type === 'sticker') &&
      'no sticker',
    allShots(t!),
  ]),
  c('ph-font', 'photos', 'change the font to something handwritten', (t) => [
    !/caveat|pacifico|marker/i.test(texts(t!.after.project)[0]?.style.fontFamily ?? '') &&
      `font ${texts(t!.after.project)[0]?.style.fontFamily}`,
    sameWords(t!),
    sameSong(t!),
  ]),
  c('ph-hinglish', 'photos', 'yaar thoda fast karo aur text bada', (t) => [
    t!.after.seconds >= t!.before.seconds && 'not faster',
    (t!.after.texts[0]?.size ?? 0) <= t!.before.texts[0]!.size && 'text not bigger',
    allShots(t!),
  ]),
  c('ph-moves', 'photos', 'dont change the order or the song just make the pics move more', (t) => [
    sameOrder(t!),
    sameSong(t!),
    !differs(t!).includes('moves') && 'nothing moves',
    sameLength(t!),
  ]),
  c('ph-each', 'photos', '1 sec each except the last one give that 3', (t) => [
    allShots(t!),
    t!.after.shots.slice(0, -1).some((s) => !near(s.seconds, 1, 0.12)) && 'not 1 s each',
    !near(t!.after.shots.at(-1)!.seconds, 3, 0.15) && `last ${t!.after.shots.at(-1)!.seconds}`,
  ]),
  c('ph-crop', 'photos', 'zoom in closer on the beach pic', (t) => {
    const [a, b] = [t!.before, t!.after].map((r) =>
      main(r.project).find((x) => x.name === 'beach.jpg'),
    )
    return [
      b?.transform.scale.value === a?.transform.scale.value &&
        b?.autoMotion !== 'zoomIn' &&
        'no closer',
      sameLength(t!),
    ]
  }),
  c('ph-voice', 'photos', 'can u add a voiceover saying welcome to goa', (t) => [
    unchanged(t!),
    cannot(t!),
  ]),
  c('ph-two-out', 'photos', 'take out the dinner one and the city one', (t) => [
    order(t!.after) !== 'friends, cat, beach, sunset' && `order: ${order(t!.after)}`,
  ]),
  c(
    'ph-long',
    'photos',
    'hey so can u make this 10 sec, beach first, sunset last, get rid of the text and write goa 26 instead on the first one, and a chill song pls dont loose any pics',
    (t) => [
      length(t!.after, 10),
      (at(t!.after, 'beach') !== 0 || at(t!.after, 'sunset') !== 5) && `order: ${order(t!.after)}`,
      hasText(t!.after, /goa 26/i),
      t!.after.texts.length !== 1 && `${t!.after.texts.length} texts`,
      newSong(t!),
      allShots(t!),
    ],
  ),
  c('ph-two-texts', 'photos', 'on the cat pic write "my boss" and on the dinner "yum"', (t) => {
    const start = (r: number) => t!.after.shots.slice(0, r).reduce((n, s) => n + s.seconds, 0)
    const on = (re: RegExp, name: string) => {
      const x = t!.after.texts.find((y) => re.test(y.text))
      return !x || !near(x.start, start(at(t!.after, name)), 0.6)
        ? `${re.source}: ${x?.start}`
        : undefined
    }
    return [on(/my boss/i, 'cat'), on(/yum/i, 'dinner'), sameWords(t!), sameLength(t!)]
  }),
  c('ph-silent', 'talk', 'cut the boring silent bits n put big captions', (t) => [
    t!.after.seconds > t!.before.seconds - 3 && 'pauses left',
    !t!.after.captions?.words && 'no captions',
  ]),
  c('ph-louder', 'talk', 'u cant hear me properly, make my voice louder', (t) => [
    t!.after.shots.some((s, i) => s.volume <= t!.before.shots[i]!.volume) && 'not louder',
    allShots(t!),
  ]),
  c('ph-raw', 'raw', 'make me a summery reel from these, 10 secs, start with the beach', (t) => [
    length(t!.after, 10),
    at(t!.after, 'beach') !== 0 && `order: ${order(t!.after)}`,
    allShots(t!),
    !t!.after.music && 'no music',
    differs(t!).length < 4 && `only ${differs(t!).join()}`,
  ]),
  c('ph-redo', 'photos', ['make it 8 seconds', 'undo', 'actually no put it back'], (t, u, v) => [
    length(t!.after, 8),
    length(u!.after, t!.before.seconds),
    length(v!.after, 8),
  ]),
  c('ph-toomuch', 'photos', ['more cinematic', 'too much, tone it down a bit'], (t, u) => [
    differs(t!).length < 3 && `turn 1 only ${differs(t!).join()}`,
    differs(u!).length === 0 && 'turn 2 changed nothing',
    differs({ ...u!, before: t!.before }).length < 1 && 'all of it was taken back',
    allShots(u!),
    sameWords(u!),
  ]),
  c(
    'ph-that-too',
    'photos',
    ['make the cat pic 4 seconds', 'and black n white that one too'],
    (t, u) => [
      !near(shot(t!.after, 'cat')?.seconds ?? 0, 4, 0.2) && 'turn 1',
      !mono(shot(u!.after, 'cat')) && 'the cat is in colour',
      u!.after.shots.filter(mono).length !== 1 && 'others lost colour',
    ],
  ),
  c('ph-fade', 'photos', 'music should fade out at the end n start from the good part', (t) => {
    const bed = t!.after.project.tracks.flatMap((x) => x.clips).find((x) => x.type === 'audio')
    return [
      sameSong(t!),
      !(bed?.type === 'audio' && bed.audio.fadeOut >= 900_000) && 'no fade out',
      sameOrder(t!),
      sameLength(t!),
    ]
  }),
  c('ph-chart', 'photos', 'use blinding lights by the weeknd', (t) => [
    cannot(t!),
    allShots(t!),
    handKept(t!),
  ]),
  c('ph-pink', 'photos', 'text pink n lower down', (t) => {
    const x = t!.after.texts[0]
    const [r, g, b] = rgb(x?.color)
    return [
      !(r > 200 && g < 170 && b > 110) && `colour ${x?.color}`,
      (x?.y ?? 0) <= t!.before.texts[0]!.y && 'not lower',
      sameWords(t!),
      sameSong(t!),
    ]
  }),
  c('ph-notext', 'photos', 'no words on it pls, and end with the cat', (t) => [
    noText(t!.after),
    at(t!.after, 'cat') !== 5 && `order: ${order(t!.after)}`,
    allShots(t!),
  ]),
]
