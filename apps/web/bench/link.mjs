/**
 * Start and open times over a slow link, against a running test server:
 *
 *   node bench/link.mjs --server 9543 [--browser webkit|chromium] [--runs 5] [--label after]
 *
 * The server must run with REELFORGE_TEST_PAIR_CODE=246810 and its own REELFORGE_DATA (it is
 * filled with generated clips when empty). Each run is one phone: a first visit, opening a
 * project from it, then the installed app started again and a project opened from that.
 */
import { createHash, X509Certificate } from 'node:crypto'
import tls from 'node:tls'
import { parseArgs } from 'node:util'
import { chromium, devices, webkit } from 'playwright'
import { client, pair, seed } from './seed.mjs'
import { slowLink } from './slow-link.mjs'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const { values: o } = parseArgs({
  options: {
    server: { type: 'string', default: '9543' },
    browser: { type: 'string', default: 'webkit' },
    runs: { type: 'string', default: '5' },
    delay: { type: 'string', default: '60' },
    mbps: { type: 'string', default: '5' },
    label: { type: 'string', default: '' },
    trace: { type: 'boolean', default: false },
  },
})
const base = `https://localhost:${o.server}`
const session = await pair(base)
if (!(await client(base, session.token)('GET', '/api/assets')).length)
  await seed(base, session.token)

const link = await slowLink({
  target: Number(o.server),
  oneWayMs: Number(o.delay),
  bitsPerSecond: Number(o.mbps) * 1e6,
})
const url = `https://localhost:${link.port}`
/** The key of the server's certificate: a certificate that is merely ignored disables the cache. */
const spki = () =>
  new Promise((resolve, reject) => {
    const s = tls.connect({ port: Number(o.server), rejectUnauthorized: false }, () => {
      const { publicKey } = new X509Certificate(s.getPeerCertificate().raw)
      s.destroy()
      const der = publicKey.export({ type: 'spki', format: 'der' })
      resolve(createHash('sha256').update(der).digest('base64'))
    })
    s.on('error', reject)
  })

const isWebkit = o.browser === 'webkit'
const browser = await (isWebkit ? webkit : chromium).launch(
  isWebkit ? {} : { args: [`--ignore-certificate-errors-spki-list=${await spki()}`] },
)

/** Marks what a person sees: project cards, their picture, the editor, a still, a video frame. */
const watch = () => {
  const seen = (window.rfSeen = {})
  const at = (name) => (seen[name] ??= performance.timeOrigin + performance.now())
  const look = () => {
    if (document.querySelector('[data-testid=project-card]')) at('home')
    const img = document.querySelector('[data-testid=project-card] img')
    if (img?.complete && img.naturalWidth) at('poster')
    if (document.querySelector('[data-testid=editor]')) at('editor')
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
  const P = WebGL2RenderingContext.prototype
  for (const name of ['texImage2D', 'texSubImage2D']) {
    const real = P[name]
    P[name] = function (...args) {
      const src = args.at(-1)
      // Not a glyph sheet or a lookup table: something with a picture's size.
      const w = src?.displayWidth ?? src?.videoWidth ?? src?.width ?? 0
      if (w > 64 && !ArrayBuffer.isView(src)) {
        const kind = src instanceof HTMLVideoElement || 'displayWidth' in src ? 'frame' : 'still'
        // On the screen once the GPU is through with it (its first picture compiles shaders).
        if (!seen[kind])
          requestAnimationFrame(() => {
            const done = this.fenceSync(this.SYNC_GPU_COMMANDS_COMPLETE, 0)
            this.flush()
            const poll = () => {
              if (this.getSyncParameter(done, this.SYNC_STATUS) !== this.SIGNALED)
                return requestAnimationFrame(poll)
              at(kind)
              at('still')
            }
            poll()
          })
      }
      return real.apply(this, args)
    }
  }
}

const seen = async (page, name, since, timeout = 60_000) => {
  const t = await page
    .waitForFunction((n) => window.rfSeen?.[n], name, { timeout, polling: 20 })
    .then((h) => h.jsonValue())
    .catch(() => NaN)
  return Math.round(t - since)
}

const results = {}
const note = (name, v) => (results[name] ??= []).push(v)

for (let run = 0; run < Number(o.runs); run++) {
  const ctx = await browser.newContext({
    ...devices[o.browser === 'webkit' ? 'iPhone 16' : 'Pixel 9'],
    ignoreHTTPSErrors: isWebkit,
    baseURL: url,
  })
  await ctx.addCookies([{ name: 'rf_token', value: session.token, url, httpOnly: true }])
  await ctx.addInitScript(
    ([token, deviceId]) => {
      localStorage.setItem('rf.token', token)
      localStorage.setItem('rf.deviceId', deviceId)
    },
    [session.token, session.deviceId],
  )
  await ctx.addInitScript(watch)

  const visit = async (kind) => {
    const page = await ctx.newPage()
    let began = Date.now()
    const requests = []
    page.on('request', (r) => {
      requests.push(r)
      const u = new URL(r.url())
      if (o.trace && run === 0)
        r.response()
          .then((res) =>
            console.log(
              `${kind} +${String(Math.round(r.timing().startTime - began)).padStart(5)} ` +
                `${String(Math.round(r.timing().responseEnd)).padStart(5)} ms ` +
                `${res?.fromServiceWorker() ? 'sw ' : '   '}${u.pathname.slice(0, 80)}`,
            ),
          )
          .catch(() => undefined)
    })
    link.reset()
    began = Date.now()
    await page.goto('/', { waitUntil: 'commit' })
    note(`${kind}: Home`, await seen(page, 'home', began))
    note(`${kind}: first picture`, await seen(page, 'poster', began))
    note(`${kind}: Home KB`, Math.round(link.stats().down / 1024))
    // A person looks for a moment before they tap.
    await page.waitForTimeout(2_500)
    requests.length = 0
    link.reset()
    began = Date.now()
    await page.getByTestId('project-card').nth(1).getByRole('link').click({ noWaitAfter: true })
    note(`${kind}: editor`, await seen(page, 'editor', began))
    note(`${kind}: any picture`, await seen(page, 'still', began, 30_000))
    note(`${kind}: video frame`, await seen(page, 'frame', began, 30_000))
    note(`${kind}: editor KB`, Math.round(link.stats().down / 1024))
    return page
  }
  const first = await visit('first visit')
  // Installed: the service worker has everything and has taken over.
  await first
    .waitForFunction(() => navigator.serviceWorker?.controller, undefined, { timeout: 45_000 })
    .catch(() => console.log('no service worker'))
  await first.goto('/')
  await first.waitForTimeout(3_000)
  await first.close()
  await (await visit('installed')).close()
  await ctx.close()
}
await browser.close()
await link.close()

const median = (a) => a.toSorted((x, y) => x - y)[a.length >> 1]
console.log(
  `${o.label} ${o.browser}, ${o.runs} runs, ${2 * o.delay} ms round trip, ${o.mbps} Mbit/s`,
)
for (const [name, v] of Object.entries(results))
  console.log(name.padEnd(28), String(median(v)).padStart(6), `  [${v.join(', ')}]`)
