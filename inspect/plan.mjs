// The reels to make. `node plan.mjs` writes one file of cases per app version and prints the jobs.
import fs from 'node:fs'
const NOW = process.env.NOW_REF || 'main'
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
  c('fourteen-15-handmade', 14, 15, ['wedding', 'beach'], { words: 'handmade collage', people: true }),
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
const known = [
  c('known-date', 14, 15, ['beach', 'food'], { words: 'handmade collage' }),
  c('known-glide', 14, 10, ['wedding', 'beach'], { words: 'handmade collage', people: true, resolution: '1080p', fps: 60 }),
  c('known-date-5', 5, 10, ['food', 'pets'], { words: 'handmade collage' }),
]
const plans = JSON.parse(process.env.PLANS || 'null') ?? [
  { id: 'now', ref: NOW, shards: 5, cases: coarse },
  { id: 'known', ref: '71ff3abdbe73db235531cdaec520badaf18f1ff2', shards: 1, cases: known },
]
fs.mkdirSync('cases', { recursive: true })
for (const p of plans) fs.writeFileSync(`cases/${p.id}.json`, JSON.stringify({ cases: p.cases }, null, 1))
console.log('jobs=' + JSON.stringify(plans.flatMap((p) => Array.from({ length: p.shards }, (_, i) => ({ plan: p.id, ref: p.ref, shard: i, shards: p.shards })))))
