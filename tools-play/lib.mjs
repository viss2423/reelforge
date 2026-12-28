/* THE RULE, fixed on Monday 28 Dec before anything was measured:
 * Page 440x956, DPR 2, Pixel 9 (touch), headed Chromium on the laptop's graphics chip, a fresh browser for every run.
 * Open the reel, wait until its picture is there and 5 s more, tap Play, let it play to the end (FIRST play), 2 s rest,
 * Play again from the start (SECOND play). Base = e9c178c0. Ten pairs, turned: AB BA AB ...
 * Reel frame = page frame in which the player composed a new picture while playing and not waiting. A reel has 30 a second: 33.3 ms.
 *   LATE    share of the playing time (%) in which a picture stood longer than it should: sum(max(0, gap-41.7 ms))/time   <- first number, evenness
 *   UNEVEN  share of the gaps (%) not within 33.3 +- 8.4 ms
 *   FPS     reel frames per second
 *   WORST   longest gap (ms);  STOPS gaps over 100 ms
 *   START   tap on Play -> the first reel frame after which the reel moves (ms);  STILL longest standing in the 3 s after that
 * Better  = the median of LATE (playing) or START (first play) better by a fifth at least AND better in 8 of 10 pairs,
 * Peak memory of the graphics chip (gpuMB) and of decoded photos (photoMB) may not rise by more than a tenth.
 *           and none of the other numbers worse by more than a tenth in the median. Anything else is "no difference".
 * At the laptop's own speed, and with the processor slowed 4 times (stands for a weak phone). */
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, rmSync, symlinkSync, readFileSync, writeFileSync } from 'node:fs'
export const WT = process.env.PL_WT
export const HERE = process.env.PL_HERE
export const RIG = process.env.PL_RIG
export const BASE = 'https://localhost:9851'
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const require = createRequire(WT + '/apps/web/package.json')
export const { chromium, webkit, devices } = require('playwright')
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** The web build served: a junction turned between runs, while no page is open. */
export const web = (name) => {
  rmSync(RIG + '/web', { force: true, recursive: false })
  symlinkSync(`${RIG}/web-${name}`, RIG + '/web', 'junction')
}
export const serve = async (first = 'base') => {
  if (existsSync(RIG + '/web')) rmSync(RIG + '/web', { recursive: false })
  web(first)
  const p = spawn(process.execPath, ['src/index.ts'], {
    cwd: WT + '/apps/server',
    env: { ...process.env, NODE_ENV: 'test', REELFORGE_DATA: RIG + '/data', REELFORGE_HTTPS_PORT: '9851', REELFORGE_HTTP_PORT: '9891', REELFORGE_WEB_DIST: RIG + '/web', REELFORGE_TEST_PAIR_CODE: '246810', REELFORGE_PACKS_SYNC: 'off', REELFORGE_TEST_PUSH_ORIGIN: 'http://127.0.0.1:9859' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  p.stdout.on('data', (d) => (log = (log + d).slice(-4000)))
  p.stderr.on('data', (d) => (log = (log + d).slice(-4000)))
  for (let i = 0; i < 240; i++) {
    if (p.exitCode !== null) throw new Error('server ended: ' + log)
    if (await fetch(BASE + '/api/health').then((r) => r.ok, () => false)) break
    await sleep(500)
  }
  const { token } = await (await fetch(BASE + '/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: '246810', deviceName: 'Phone' }) })).json()
  const json = async (method, url, body) => {
    const r = await fetch(BASE + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const t = await r.text()
    if (!r.ok) throw new Error(`${method} ${url} ${r.status} ${t.slice(0, 300)}`)
    return t ? JSON.parse(t) : undefined
  }
  return { token, json, stop: () => p.kill(), log: () => log }
}
export const phone = async (token, slow = 1) => {
  const ios = process.env.PL_WEBKIT
  const browser = ios ? await webkit.launch({ headless: false }) : await chromium.launch({ headless: false, args: ['--ignore-gpu-blocklist', '--window-position=50,50'] })
  const context = await browser.newContext({ ...devices[ios ? 'iPhone 16' : 'Pixel 9'], viewport: { width: 440, height: 956 }, screen: { width: 440, height: 956 }, deviceScaleFactor: 2, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
  // The cookie comes with it: pictures and sound are asked for without the token.
  const got = await (await context.request.post(BASE + '/api/pair', { data: { code: '246810', deviceName: 'Phone' } })).json()
  await context.addInitScript((t) => localStorage.setItem('rf.token', t), got.token)
  const page = await context.newPage()
  if (slow > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slow })
  return { browser, context, page }
}
export const cooling = () => { try { return execFileSync('typeperf', ['\\Processor Information(_Total)\\% Processor Performance', '-sc', '1'], { encoding: 'utf8' }).split('\n')[2]?.split(',')[1]?.replace(/"/g, '').trim().slice(0, 5) } catch { return '?' } }
