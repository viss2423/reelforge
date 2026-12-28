// The reels to make. `node plan.mjs` writes one file of cases per app version and prints the jobs.
import fs from 'node:fs'
const NOW = process.env.NOW_REF || 'work/keep-colour'
const S = ['beach', 'food', 'pets', 'wedding', 'hike', 'night']
const c = (name, n, target, sets, more = {}) => ({ name, n, target, sets, ...more })
const coarse = [
  c('one-5', 1, 5, ['pets']),
  c('two-5', 2, 5, ['beach'], { people: true }),
  c('three-10', 3, 10, ['food']),
  c('five-5-upright', 5, 5, S, { shape: 'up' }),
  c('eight-10-mixed', 8, 10, ['beach', 'hike'], { shape: 'mixed' }),
  c('fourteen-10-people', 14, 10, ['wedding', 'beach'], { people: true }),
  c('fifteen-5', 15, 5, ['beach', 'night']),
  c('twentyone-15', 21, 15, ['hike'], { people: false }),
  c('forty-30', 40, 30, ['beach', 'food', 'night', 'pets']),
  c('forty-10', 40, 10, S),
  c('eight-15-handmade', 8, 15, ['pets'], { words: 'handmade collage' }),
  c('fourteen-15-handmade', 14, 15, ['wedding', 'beach'], {
    words: 'handmade collage',
    people: true,
  }),
  c('five-5-handmade', 5, 5, ['food'], { words: 'handmade collage' }),
  c('eight-10-colours', 8, 10, ['food', 'beach'], { words: 'colours' }),
  c('eight-10-closer', 8, 10, ['food'], { words: 'details' }),
  c('eight-10-match', 8, 10, ['pets'], { words: 'match cut, same frame' }),
  c('fourteen-10-pulse', 14, 10, ['night'], { words: 'rhythm' }),
  c('fourteen-15-story', 14, 15, ['wedding'], { words: 'the story of our day' }),
  c('eight-10-sunset', 8, 10, ['beach'], { words: 'sunset' }),
  c('eight-10-again', 8, 10, ['beach', 'food'], { times: 3 }),
  c('eight-10-more', 8, 10, ['hike', 'pets'], { times: 3, more: true }),
  c('fourteen-10-hd', 14, 10, ['beach', 'food'], { resolution: '1080p', fps: 60 }),
]
/** Made with the app as it was before faults that are known: the checks have to find them. */
// (Photos in three rows; a title of two lines in a narrow face.)
const known = [
  c('known-date', 14, 15, ['beach', 'food'], { words: 'handmade collage' }),
  c('known-glide', 14, 10, ['wedding', 'beach'], {
    words: 'handmade collage',
    people: true,
    resolution: '1080p',
    fps: 60,
  }),
  c('known-date-5', 5, 10, ['food', 'pets'], { words: 'handmade collage' }),
]
/** Every number of photos with every length, then every look by name, videos, and the same wish again. */
const wide = []
const NUMBERS = [1, 2, 3, 5, 8, 14, 21, 40]
const LENGTHS = [5, 10, 15, 30]
const DAYS = ['2026:12:27', '2026:09:14', '2026:05:03', '2025:11:30']
for (const [i, n] of NUMBERS.entries())
  for (const [j, t] of LENGTHS.entries()) {
    const k = i + j
    const sets =
      n >= 14
        ? [S[k % 6], S[(k + 2) % 6], S[(k + 4) % 6]]
        : [S[k % 6], ...(k % 2 ? [S[(k + 1) % 6]] : [])]
    // No photos of the same rows everywhere, and now and then no date.
    wide.push(
      c(`n${n}-${t}s`, n, t, sets, {
        from: n <= 8 ? j * 3 : 0,
        day: k % 5 === 4 ? '' : DAYS[k % 4],
        ...(k % 3 === 2 && n <= 8 ? { shape: 'mixed' } : {}),
      }),
    )
  }
const LOOKS = {
  chapters: 'the story of our day',
  daylight: 'sunset',
  colours: 'colours',
  closer: 'details',
  match: 'match cut, same frame',
  pulse: 'rhythm',
  collage: 'handmade collage',
}
for (const [i, [id, words]] of Object.entries(LOOKS).entries())
  for (const [j, n] of [5, 8, 14, 21].entries())
    wide.push(
      c(`${id}-${n}`, n, [5, 10, 15, 30][(i + j) % 4], [S[(i + j) % 6], S[(i + j + 3) % 6]], {
        words,
        day: DAYS[(i + j) % 4],
        from: j,
        ...(j === 1 ? { people: true } : {}),
      }),
    )
const V = ['up-water.mp4', 'wide-bikes.mp4', 'wide-hills.mp4', 'wide-valley.mp4']
wide.push(
  c('video-1-5', 0, 5, S, { videos: V.slice(1, 2) }),
  c('video-2-10', 0, 10, S, { videos: V.slice(0, 2) }),
  c('video-4-15', 0, 15, S, { videos: V }),
  c('both-4-10', 3, 10, ['hike'], { videos: V.slice(0, 1) }),
  c('both-10-15', 8, 15, ['hike', 'beach'], { videos: V.slice(0, 2) }),
  c('both-14-15-handmade', 10, 15, ['hike', 'beach'], { videos: V, words: 'handmade collage' }),
  c('both-18-10', 14, 10, ['hike', 'beach'], { videos: V }),
  c('again-5', 5, 10, ['wedding'], { times: 3 }),
  c('again-14', 14, 15, ['food', 'night'], { times: 3 }),
  c('more-3', 3, 10, ['pets'], { times: 3, more: true }),
  c('more-14', 14, 15, ['beach', 'wedding'], { times: 4, more: true }),
  c('hd-8', 8, 10, ['beach', 'hike'], { resolution: '1080p', fps: 60 }),
  c('hd-14-handmade', 14, 15, ['beach', 'wedding'], {
    resolution: '1080p',
    fps: 60,
    words: 'handmade collage',
  }),
  c('hd-21', 21, 10, ['night', 'food'], { resolution: '1080p', fps: 60 }),
)
/** Main before the grey effect went: the colour check has to find it. */
const grey = [
  c('one-5', 1, 5, ['pets']),
  c('two-5', 2, 5, ['beach'], { people: true }),
  c('three-10', 3, 10, ['food']),
]
/** The reels whose titles and openings were faulty, on the version before and on each repair. */
const OF = [
  'fourteen-10-people',
  'eight-10-sunset',
  'forty-30',
  'fourteen-10-hd',
  'five-5-upright',
  'twentyone-15',
]
const faulty = coarse.filter((x) => OF.includes(x.name))
/** Before #153 a long word in narrow capitals was torn: "27 / DECEMBE / R". */
const torn = {
  id: 'torn',
  ref: '71ff3abdbe73db235531cdaec520badaf18f1ff2',
  shards: 1,
  cases: [
    c('torn-pulse', 14, 10, ['night'], { words: 'rhythm' }),
    c('torn-pulse-8', 8, 10, ['beach', 'hike'], { words: 'rhythm' }),
    c('torn-closer', 8, 10, ['hike', 'pets'], { words: 'details' }),
  ],
}
/** One, two and three photos, as large as a phone takes them and small. */
const [DOG, MAN, LAND] = [
  ['big-corgi', 'big-dog', 'big-bulldog'],
  ['big-pipe', 'big-scarf', 'big-man'],
  ['big-lake', 'big-valley', 'big-bay'],
]
const few = []
for (const t of [5, 10, 15]) {
  for (const [name, set] of Object.entries({ dog: DOG, man: MAN, land: LAND }))
    few.push(c(`f1-${name}-${t}`, 1, t, [], { ids: [set[(t / 5) % 3]] }))
  few.push(
    c(`f2-dog-${t}`, 2, t, [], { ids: [DOG[t === 10 ? 2 : 0], DOG[1]] }),
    c(`f2-both-${t}`, 2, t, [], { ids: [MAN[t === 5 ? 1 : 0], LAND[(t / 5) % 3]] }),
    c(`f3-land-${t}`, 3, t, [], { ids: LAND }),
    c(`f3-all-${t}`, 3, t, [], { ids: [DOG[(t / 5) % 3], MAN[(t / 5) % 3], LAND[0]] }),
  )
}
few.push(
  c('m1-dog', 1, 10, [], { ids: ['big-dog'], times: 7, more: true }),
  c('m2-both', 2, 10, [], { ids: ['big-man', 'big-lake'], times: 5, more: true }),
  c('m3-all', 3, 10, [], { ids: ['big-corgi', 'big-scarf', 'big-bay'], times: 5, more: true }),
  c('s1-pets', 1, 10, ['pets']),
  c('s2-beach', 2, 10, ['beach'], { people: true }),
  c('s3-food', 3, 10, ['food']),
)
/** The last look at what is live: every look once, few and many photos, short and long, videos. */
const last = [
  ...Object.entries(LOOKS).map(([id, words], i) =>
    c(`${id}-8`, 8, [10, 15, 10, 15, 10, 5, 10][i], [S[i % 6], S[(i + 2) % 6]], {
      words,
      day: DAYS[i % 4],
      ...(i % 3 === 1 ? { people: true } : {}),
    }),
  ),
  c('one-5', 1, 5, [], { ids: ['big-dog'] }),
  c('one-15', 1, 15, [], { ids: ['big-valley'] }),
  c('three-10', 3, 10, [], { ids: ['big-corgi', 'big-man', 'big-lake'] }),
  c('eight-30', 8, 30, ['hike', 'food']),
  c('fourteen-5', 14, 5, ['wedding', 'beach']),
  c('fourteen-15-hd', 14, 15, ['wedding', 'night'], { resolution: '1080p', fps: 60 }),
  c('forty-10', 40, 10, S),
  c('forty-30', 40, 30, ['beach', 'food', 'night', 'pets']),
  c('video-2-10', 0, 10, S, { videos: V.slice(0, 2) }),
  c('both-10-15', 8, 15, ['hike', 'beach'], { videos: V.slice(0, 2) }),
  c('more-14', 14, 10, ['pets', 'food'], { times: 4, more: true }),
]
/** Eight photos in half a minute: does anything stand still? On the version before and after. */
const half = [
  c('chapters-30', 8, 30, ['beach', 'pets'], { words: 'the story of our day' }),
  c('colours-30', 8, 30, ['hike', 'food'], { words: 'colours' }),
  c('daylight-30', 8, 30, ['wedding', 'pets'], { words: 'sunset', people: true }),
  c('pulse-30', 8, 30, ['wedding', 'beach'], { words: 'rhythm', people: true }),
]

/** The round of 28 December: every number with every length, and photos that are difficult. */
const ids = (kind, n, from = 0) => Array.from({ length: n }, (_, i) => `${kind}-${i + from}`)
const full = []
for (const [i, n] of [1, 3, 8, 14, 40].entries())
  for (const [j, t] of [5, 10, 15, 30, 60].entries())
    full.push(
      c(`n${n}-${t}s`, n, t, n > 8 ? [S[(i + j) % 6], S[(i + j + 2) % 6], S[(i + j + 3) % 6]] : [S[(i + j) % 6], S[(i + j + 3) % 6]], {
        from: n <= 8 ? (j * 2) % 5 : 0,
        day: j === 3 ? '' : DAYS[(i + j) % 4],
      }),
    )
full.push(
  c('video-1-5', 0, 5, S, { videos: V.slice(1, 2) }),
  c('video-2-10', 0, 10, S, { videos: V.slice(0, 2) }),
  c('video-4-15', 0, 15, S, { videos: V }),
  c('video-4-30', 0, 30, S, { videos: V }),
  c('video-2-60', 0, 60, S, { videos: V.slice(0, 2) }),
  c('both-4-10', 3, 10, ['hike'], { videos: V.slice(0, 1) }),
  c('both-10-15', 8, 15, ['pets', 'food'], { videos: V.slice(0, 2) }),
  c('both-14-5', 10, 5, ['hike', 'beach'], { videos: V }),
  c('both-14-30', 10, 30, ['wedding', 'hike'], { videos: V }),
  c('dark-8-10', 8, 10, [], { ids: ids('dark', 8) }),
  c('dark-3-15', 3, 15, [], { ids: ids('dark', 3, 7) }),
  c('bright-8-10', 8, 10, [], { ids: ids('bright', 8) }),
  c('bright-3-5', 3, 5, [], { ids: ids('bright', 3, 7) }),
  c('shot-8-10', 8, 10, [], { ids: ids('shot', 8) }),
  c('shot-1-5', 1, 5, [], { ids: ids('shot', 1, 1) }),
  c('shot-3-15', 3, 15, [], { ids: ids('shot', 3, 7) }),
  c('pano-8-15', 8, 15, [], { ids: ids('pano', 8) }),
  c('pano-3-5', 3, 5, [], { ids: ids('pano', 3) }),
  c('pano-1-10', 1, 10, [], { ids: ids('pano', 1, 1) }),
  c('edge-8-10', 8, 10, [], { ids: ids('edge', 8) }),
  c('edge-14-15', 14, 15, [], { ids: ids('edge', 14) }),
  c('odd-14-15', 14, 15, [], { ids: [...ids('edge', 3, 3), ...ids('pano', 3), ...ids('shot', 3), ...ids('dark', 3), ...ids('bright', 2)] }),
  c('more-3', 3, 10, ['pets', 'food'], { times: 5, more: true }),
  c('more-8', 8, 10, ['wedding', 'hike'], { times: 5, more: true }),
  c('more-14', 14, 15, ['beach', 'food'], { times: 5, more: true }),
  c('more-40', 40, 15, S, { times: 5, more: true }),
  c('more-both', 6, 10, ['pets', 'beach'], { times: 5, more: true, videos: V.slice(0, 2) }),
  ...Object.entries(LOOKS).flatMap(([id, words], i) => [
    c(`${id}-8`, 8, [10, 5, 15][i % 3], [S[i % 6], S[(i + 1) % 6]], { words, day: DAYS[i % 4], from: 1, ...(i % 2 ? { people: true } : {}) }),
    c(`${id}-14`, 14, [30, 10, 5][i % 3], [S[(i + 3) % 6], S[(i + 4) % 6], S[(i + 5) % 6]], { words, day: DAYS[(i + 1) % 4] }),
  ]),
)
/** Those that take longest first, so that no machine waits for another. */
const heavy = (x) => (x.target + x.n / 2 + 8) * (x.times ?? 1)
full.sort((a, b) => heavy(b) - heavy(a))
const longFew = [
  c('l3-land-60', 3, 60, [], { ids: LAND }),
  c('l3-all-60', 3, 60, [], { ids: [DOG[0], MAN[1], LAND[0]] }),
  c('l3-dog-30', 3, 30, [], { ids: DOG }),
  c('l2-both-60', 2, 60, [], { ids: [MAN[2], LAND[2]] }),
  c('l1-land-60', 1, 60, [], { ids: [LAND[1]] }),
  c('l1-dog-30', 1, 30, [], { ids: [DOG[1]] }),
  full.find((x) => x.name === 'n3-60s'),
  full.find((x) => x.name === 'n1-60s'),
  full.find((x) => x.name === 'pano-3-5'),
  full.find((x) => x.name === 'pano-1-10'),
  full.find((x) => x.name === 'pano-8-15'),
  c('colours-15-5a', 15, 5, ['beach', 'food', 'night'], { words: 'colours' }),
  c('colours-15-5b', 15, 5, ['hike', 'pets', 'wedding'], { words: 'colours', people: true }),
]
const ROUNDS = {
  longfew: [{ id: 'full', ref: process.env.APP_REF ?? '1b9be6197adeba58346a4c41aa1bbdde49f872f3', shards: 4, cases: longFew }],
  full: [{ id: 'full', ref: process.env.APP_REF ?? 'e9c178c07ebb60e07c645c48b73f9dd0a50a636d', shards: 5, cases: full }],
  try: [
    { id: 'after', ref: '7f8f873994d46f068788029ecc418fe726b46cad', shards: 4, cases: half },
  ],
last: [{ id: 'last', ref: 'e15eb832168ca2dcf7ad6c1a64474036e6fdd82b', shards: 1, cases: last.filter((x) => x.name === 'more-14') }],
  few: [
    { id: 'few', ref: 'work/few-views', shards: 4, cases: few },
  ],
  repairs: [
    ...['main', 'work/titles-clear', 'work/closer-faces'].map((ref) => ({
      id: ref.replace(/.*\//, ''),
      ref,
      shards: 1,
      cases: faulty,
    })),
    torn,
  ],
}
const plans = ROUNDS[process.env.ROUND] ??
  JSON.parse(process.env.PLANS || 'null') ?? [
    { id: 'wide', ref: NOW, shards: 6, cases: wide },
    { id: 'known', ref: '71ff3abdbe73db235531cdaec520badaf18f1ff2', shards: 1, cases: known },
    { id: 'grey', ref: 'c355ee45926cfe08a46494cc8ecd03a60ae281fd', shards: 1, cases: grey },
  ]
fs.mkdirSync('cases', { recursive: true })
for (const p of plans)
  fs.writeFileSync(`cases/${p.id}.json`, JSON.stringify({ cases: p.cases }, null, 1))
console.log(
  'jobs=' +
    JSON.stringify(
      plans.flatMap((p) =>
        Array.from({ length: p.shards }, (_, i) => ({
          plan: p.id,
          ref: p.ref,
          shard: i,
          shards: p.shards,
        })),
      ),
    ),
)
