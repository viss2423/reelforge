/** node run.mjs <out.jsonl> <reel,reel> <slow> <pairs> <A> <B>   (A alone: only that one) */
import { appendFileSync, readFileSync } from 'node:fs'
import { serve, phone, web, BASE, HERE, sleep, cooling } from './lib.mjs'
const [out, reels, slow, pairs, A, B] = process.argv.slice(2)
const ids = JSON.parse(readFileSync(HERE + '/reels.json', 'utf8'))
export const record = (page) => page.evaluate(() => {
  const g = globalThis
  g.__rows = []; g.__stop = false
  const row = (now) => { const s = g.__rfPreviewStats; g.__rows.push([now, s?.time ?? -1, s?.framesComposited ?? 0, s?.waiting ? 1 : 0, s?.qualityLevel ?? 0, s?.gpuBytes ?? 0, s?.imageBytes ?? 0]); if (!g.__stop) requestAnimationFrame(row) }
  requestAnimationFrame(row)
  g.__long ??= []
})
export const read = async (page, tap) => {
  const rows = await page.evaluate(() => { globalThis.__stop = true; return globalThis.__rows })
  const from = rows[0][1]
  // Frames in which the reel moved.
  const f = []
  for (let i = 1; i < rows.length; i++) if (rows[i][2] !== rows[i - 1][2] && rows[i][1] !== rows[i - 1][1] && rows[i][0] >= tap) f.push(rows[i][0])
  if (f.length < 20) return { broken: f.length }
  const gaps = f.slice(1).map((t, i) => t - f[i]), time = f.at(-1) - f[0]
  const pageGaps = rows.slice(1).map((r, i) => r[0] - rows[i][0]).sort((a, b) => a - b)
  const r = (x, d = 1) => +x.toFixed(d)
  return {
    late: r((100 * gaps.reduce((a, g) => a + Math.max(0, g - 41.7), 0)) / time, 2),
    uneven: r((100 * gaps.filter((g) => Math.abs(g - 33.33) > 8.4).length) / gaps.length),
    fps: r((1000 * gaps.length) / time), worst: r(Math.max(...gaps), 0), stops: gaps.filter((g) => g > 100).length,
    start: r(f[0] - tap, 0), still: r(Math.max(...gaps.filter((_, i) => f[i] < f[0] + 3000)), 0),
    waited: r(rows.slice(1).reduce((a, x, i) => a + (x[3] ? x[0] - rows[i][0] : 0), 0), 0),
    whole: r((100 * rows.filter((x) => Number.isInteger(x[0])).length) / rows.length, 0), quality: Math.max(...rows.map((x) => x[4])), refresh: r(pageGaps[pageGaps.length >> 1]), pageWorst: r(pageGaps.at(-1), 0), reelEnd: r(rows.at(-1)[1] / 1e6), gpuMB: r(Math.max(...rows.map((x) => x[5])) / 2 ** 20, 0), photoMB: r(Math.max(...rows.map((x) => x[6])) / 2 ** 20, 0),
  }
}
export const open = async (page, id) => {
  await page.goto(`${BASE}/p/${id}`)
  await page.waitForFunction(() => globalThis.__rfPreviewStats?.frameExact, null, { timeout: 90_000, polling: 250 })
  await sleep(5000)
}
export const once = async (page) => {
  const b = page.getByTestId('play-toggle').first()
  await record(page)
  await sleep(150)
  const box = await b.boundingBox()
  // The moment of the tap by the page's own clock.
  await page.evaluate(() => addEventListener('pointerdown', (e) => (globalThis.__tap = e.timeStamp), { capture: true, once: true }))
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  await sleep(1500)
  await page.waitForFunction(() => document.querySelector('[data-testid=play-toggle]')?.getAttribute('aria-label') === 'Play', null, { timeout: 90_000, polling: 300 })
  return read(page, await page.evaluate(() => globalThis.__tap))
}
if (process.argv[1].replaceAll('\\','/').endsWith('/run.mjs')) {
  const s = await serve(A)
  process.on('exit', () => s.stop())
  try {
    for (const reel of reels.split(','))
      for (let i = 0; i < +pairs; i++)
        for (const w of B ? (i % 2 ? [B, A] : [A, B]) : [A]) {
          web(w)
          const { browser, page } = await phone(s.token, +slow)
          try {
            await open(page, ids[reel])
            const first = await once(page)
            await sleep(2000)
            const second = await once(page)
            const line = { reel, slow: +slow, pair: i, w, cool: cooling(), first, second }
            appendFileSync(out, JSON.stringify(line) + '\n')
            console.log(JSON.stringify(line))
          } catch (e) { console.log(reel, i, w, 'FAILED', String(e).slice(0, 300)); await page.screenshot({ path: `${HERE}/failed.png` }).catch(() => {}) }
          await browser.close()
        }
  } finally { s.stop() }
  process.exit(0)
}
