/**
 * What the app costs a phone, step by step, on a library somebody has used for a year:
 *
 *   node bench/library.mjs --data <empty folder> --media <media folder of a test server>
 *   (test server on that folder with REELFORGE_TEST_PAIR_CODE=246810)
 *   node bench/app.mjs --server 9543 [--runs 5] [--photos <folder of jpegs>] [--json out.json]
 *
 * Chromium with a phone's screen and a quarter of this computer's speed, over a link of 150 ms
 * and 10 Mbit/s that carries everything (sockets and the service worker too). Per step: time,
 * bytes, requests to the host, and the main thread's long tasks.
 */
import { createHash, randomBytes, X509Certificate } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { client, pair } from './seed.mjs'
import { slowLink } from './slow-link.mjs'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const { values: o } = parseArgs({
  options: {
    server: { type: 'string', default: '9543' },
    runs: { type: 'string', default: '5' },
    delay: { type: 'string', default: '75' },
    mbps: { type: 'string', default: '10' },
    cpu: { type: 'string', default: '4' },
    label: { type: 'string', default: '' },
    photos: { type: 'string', default: '' },
    json: { type: 'string', default: '' },
    trace: { type: 'boolean', default: false },
  },
})
const base = `https://localhost:${o.server}`
const session = await pair(base)
const call = client(base, session.token)
const link = await slowLink({
  target: Number(o.server),
  oneWayMs: Number(o.delay),
  bitsPerSecond: Number(o.mbps) * 1e6,
})
const url = `https://localhost:${link.port}`
const spki = await new Promise((resolve, reject) => {
  const s = tls.connect({ port: Number(o.server), rejectUnauthorized: false }, () => {
    const { publicKey } = new X509Certificate(s.getPeerCertificate().raw)
    s.destroy()
    const der = publicKey.export({ type: 'spki', format: 'der' })
    resolve(createHash('sha256').update(der).digest('base64'))
  })
  s.on('error', reject)
})
const browser = await chromium.launch({
  channel: 'chromium',
  args: [`--ignore-certificate-errors-spki-list=${spki}`, '--use-angle=d3d11', '--enable-gpu'],
})

const watch = () => {
  window.rfLong = []
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) window.rfLong.push(e.duration)
  }).observe({ type: 'longtask', buffered: true })
}

const tmp = await mkdtemp(path.join(tmpdir(), 'rf-bench-'))
const results = {}
const note = (step, what, v) => ((results[step] ??= {})[what] ??= []).push(Math.round(v))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
/** Nothing on the link for a moment. */
const settled = async (quiet = 1_200, limit = 60_000) => {
  let last = link.stats().down
  let since = Date.now()
  const until = Date.now() + limit
  while (Date.now() - since < quiet && Date.now() < until) {
    await wait(100)
    const now = link.stats().down
    if (now !== last) [last, since] = [now, Date.now()]
  }
}

/** Runs a step: `act`, then `seen` says when a person has what they asked for. */
const step = async (page, name, act, seen, { settle = true, rest } = {}) => {
  const asked = []
  const on = (r) => {
    if (r.url().startsWith(url)) asked.push(new URL(r.url()).pathname)
  }
  page.on('request', on)
  await page.evaluate(() => void (window.rfLong = [])).catch(() => undefined)
  link.reset()
  const began = performance.now()
  await act()
  await seen()
  note(name, 'ms', performance.now() - began)
  if (settle) await settled()
  const { down, up } = link.stats()
  note(name, 'KB down', down / 1024)
  if (up > 200 * 1024) note(name, 'KB up', up / 1024)
  note(name, 'requests', asked.length)
  const long = await page.evaluate(() => window.rfLong ?? []).catch(() => [])
  note(name, 'long tasks', long.length)
  note(
    name,
    'blocked ms',
    long.reduce((n, d) => n + d - 50, 0),
  )
  if (o.trace) console.log(name, asked)
  page.off('request', on)
  if (rest) await wait(rest)
}

const projects = await call('GET', '/api/projects')
const [firstProject] = projects
const files = o.photos
  ? await Promise.all(
      (await readdir(o.photos)).slice(0, 20).map((f) => readFile(path.join(o.photos, f))),
    )
  : []

for (let run = 0; run < Number(o.runs); run++) {
  const ctx = await browser.newContext({
    viewport: { width: 440, height: 956 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    baseURL: url,
    storageState: {
      cookies: [],
      origins: [{ origin: url, localStorage: [{ name: 'rf.editorMode', value: 'pro' }] }],
    },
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
  const open = async () => {
    const page = await ctx.newPage()
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(o.cpu) })
    await cdp.send('Performance.enable')
    page.heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      const { metrics } = await cdp.send('Performance.getMetrics')
      return metrics.find((m) => m.name === 'JSHeapUsedSize').value / 1024 / 1024
    }
    return page
  }
  const card = (page) => page.getByTestId('project-card').first()
  const home = async (page) => {
    await card(page).waitFor()
  }

  let page = await open()
  await step(
    page,
    'first visit',
    () => page.goto('/', { waitUntil: 'commit' }),
    () => home(page),
  )
  await page
    .waitForFunction(() => navigator.serviceWorker?.controller, undefined, { timeout: 90_000 })
    .catch(() => console.log('no service worker'))
  await settled(3_000)
  await page.close()

  page = await open()
  await step(
    page,
    'start',
    () => page.goto('/', { waitUntil: 'commit' }),
    () => home(page),
  )
  // Ahead of the next tap.
  await settled(3_000)
  note('start', 'heap MB', await page.heap())
  const play = page.getByTestId('play-toggle')
  await step(
    page,
    'open a reel',
    () => card(page).getByRole('link').click({ noWaitAfter: true }),
    async () => {
      await page.getByTestId('editor').waitFor()
      await play.waitFor()
      await page.waitForFunction(
        () => !document.querySelector('[data-testid=preview-buffering]'),
        undefined,
        { polling: 50 },
      )
    },
  )
  note('open a reel', 'heap MB', await page.heap())
  await step(
    page,
    'media library',
    () =>
      page
        .getByTestId('add-media')
        .or(page.getByRole('button', { name: /^Add (media|clips)/ }))
        .first()
        .click(),
    () => page.getByTestId('media-item').first().waitFor(),
  )
  await page.keyboard.press('Escape')
  await wait(800)
  for (const tool of ['audio', 'filters', 'stickers', 'ai']) {
    await step(
      page,
      `panel ${tool}`,
      () => page.locator(`[role=toolbar] [data-tool="${tool}"]`).click(),
      () => page.getByRole('button', { name: /^Close (panel|chat)$/ }).waitFor(),
      { settle: tool !== 'filters' },
    )
    if (tool === 'filters') {
      // From here on: every look in view on the clip's own picture, then one of them chosen.
      const tiles = page.locator('canvas[data-drawn]')
      await step(
        page,
        'looks on my picture',
        async () => undefined,
        () =>
          page.waitForFunction(
            () => {
              const seen = [...document.querySelectorAll('canvas[data-drawn]')].filter((c) => {
                const r = c.getBoundingClientRect()
                return r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight
              })
              return seen.length && seen.every((c) => c.dataset.drawn === 'true')
            },
            undefined,
            { polling: 50 },
          ),
      )
      await step(
        page,
        'choose a look',
        () => tiles.nth(2).click(),
        async () => {
          await wait(50)
          await page.waitForFunction(
            () => window.__rfPreviewStats?.frameExact !== false,
            undefined,
            {
              polling: 25,
            },
          )
        },
      )
    }
    await page.getByRole('button', { name: /^Close (panel|chat)$/ }).click()
    await wait(500)
  }

  await page.goto('/')
  await home(page)
  await settled(3_000)
  // The phone was put away long enough to lose its connections: nothing happened meanwhile;
  // one reel was saved on another device; the same, and the connections died without a word.
  for (const back of ['nothing changed', 'something changed', 'connections dead']) {
    const changed = back !== 'nothing changed'
    const dead = back === 'connections dead'
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    if (dead) link.freeze()
    else link.drop()
    await wait(dead ? 11_000 : 700)
    if (changed) {
      const p = await call('GET', `/api/projects/${firstProject.id}`)
      await call('PUT', `/api/projects/${p.id}`, {
        project: { ...p, name: `Seen ${run} ${dead}` },
        expectedRevision: p.revision,
        deviceId: 'other',
      })
    }
    const list = changed ? page.getByText(`Seen ${run} ${dead}`).first() : undefined
    await step(
      page,
      `back, ${back}`,
      () =>
        page.evaluate(() => {
          delete document.visibilityState
          document.dispatchEvent(new Event('visibilitychange'))
        }),
      () => (list ? list.waitFor() : settled(700)),
    )
  }

  if (files.length) {
    // One photo came in from another device since this phone last had the list.
    const extra = Buffer.concat([files[0], randomBytes(16)])
    const up = await call('POST', '/api/uploads', {
      name: 'extra.jpg',
      size: extra.length,
      mime: 'image/jpeg',
    })
    for (let c = 0; c * up.chunkSize < extra.length; c++)
      await call(
        'PUT',
        `/api/uploads/${up.uploadId}/chunks/${c}`,
        extra.subarray(c * up.chunkSize, (c + 1) * up.chunkSize),
      )
    await page.close()
    await call('POST', `/api/uploads/${up.uploadId}/complete`)
    await wait(8_000)
    page = await open()
    await page.goto('/')
    await home(page)
    await settled(3_000)
    await step(
      page,
      'open a reel, library changed',
      () => card(page).getByRole('link').click({ noWaitAfter: true }),
      async () => {
        await page.getByTestId('play-toggle').waitFor()
        await settled(700)
      },
    )
    await page.goto('/')
    await home(page)
    await settled(2_000)
    // Never the same bytes twice: the host does not take a photo it already has.
    const payload = await Promise.all(
      files.map(async (f, i) => {
        const file = path.join(tmp, `up-${run}-${i}.jpg`)
        await writeFile(file, Buffer.concat([f, randomBytes(Math.max(16, 5_000_000 - f.length))]))
        return file
      }),
    )
    const done = []
    page.on('response', (r) => {
      if (/\/complete$/.test(new URL(r.url()).pathname)) done.push(r.status())
    })
    await step(
      page,
      `${files.length} photos of 5 MB`,
      async () => page.getByTestId('import-media').setInputFiles(payload),
      async () => {
        while (done.length < files.length) await wait(50)
      },
    )
  }
  await ctx.close()
}
await browser.close()
await link.close()
await rm(tmp, { recursive: true, force: true })

const median = (a) => a.toSorted((x, y) => x - y)[a.length >> 1]
console.log(
  `${o.label}: ${o.runs} runs, ${2 * o.delay} ms round trip, ${o.mbps} Mbit/s, CPU / ${o.cpu}`,
)
for (const [name, whats] of Object.entries(results)) {
  console.log(name)
  for (const [what, v] of Object.entries(whats))
    console.log(
      `  ${what.padEnd(12)}${String(median(v)).padStart(8)}   ${Math.min(...v)} … ${Math.max(...v)}`,
    )
}
if (o.json) await writeFile(o.json, JSON.stringify(results, null, 1))
