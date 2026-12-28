/** node sum.mjs <out.jsonl> : medians old/new, pairs won */
import { readFileSync } from 'node:fs'
const L = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(JSON.parse)
const med = (a) => { a = a.filter((x) => x !== undefined).sort((x, y) => x - y); return a.length ? (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 : NaN }
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length
for (const k of new Set(L.map((l) => `${l.reel} ${l.slow}`))) for (const play of ['first', 'second']) {
  const G = L.filter((l) => `${l.reel} ${l.slow}` === k), names = [...new Set(L.map((l) => l.w))], [A, B] = names
  console.log(`\n${k}x slower, ${play} play`, names.join(' -> '), 'pairs', G.filter((l) => l.w === A).length)
  for (const m of ['late', 'uneven', 'fps', 'worst', 'stops', 'start', 'still', 'waited', 'quality', 'pageWorst', 'gpuMB', 'photoMB']) {
    const a = G.filter((l) => l.w === A).sort((x, y) => x.pair - y.pair), row = names.map((n) => { const v = G.filter((l) => l.w === n && !l[play].broken).map((l) => l[play][m]); return `${med(v).toFixed(1)} (avg ${avg(v).toFixed(1)})` })
    let won = 0, lost = 0
    for (const x of a) { const y = G.find((l) => l.w === B && l.pair === x.pair); if (!y || x[play].broken || y[play].broken) continue; const d = (y[play][m] - x[play][m]) * (m === 'fps' ? -1 : 1); if (d < 0) won++; if (d > 0) lost++ }
    console.log(m.padEnd(10), row.join('  ->  ').padEnd(48), `better ${won}, worse ${lost}`)
  }
}
