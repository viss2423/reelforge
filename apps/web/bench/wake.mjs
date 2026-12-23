/**
 * How long until the app is live again after the phone changed network (its open connections
 * are dead, new ones work): `node bench/wake.mjs --server 9543 [--runs 5]`.
 */
import { parseArgs } from 'node:util'
import { chromium, devices } from 'playwright'
import { pair } from './seed.mjs'
import { slowLink } from './slow-link.mjs'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const { values: o } = parseArgs({
  options: { server: { type: 'string', default: '9543' }, runs: { type: 'string', default: '5' } },
})
const session = await pair(`https://localhost:${o.server}`)
const link = await slowLink({ target: Number(o.server), oneWayMs: 60, bitsPerSecond: 5e6 })
const url = `https://localhost:${link.port}`
const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] })
const times = []
for (let run = 0; run < Number(o.runs); run++) {
  const ctx = await browser.newContext({
    ...devices['Pixel 9'],
    ignoreHTTPSErrors: true,
    baseURL: url,
    serviceWorkers: 'block',
  })
  await ctx.addCookies([{ name: 'rf_token', value: session.token, url, httpOnly: true }])
  await ctx.addInitScript(
    ([token, deviceId]) => {
      localStorage.setItem('rf.token', token)
      localStorage.setItem('rf.deviceId', deviceId)
    },
    [session.token, session.deviceId],
  )
  const page = await ctx.newPage()
  await page.goto('/')
  await page.waitForTimeout(6_000)
  link.freeze()
  const began = Date.now()
  // Live again: a list asked for after the change has arrived.
  const list = page
    .waitForResponse((r) => new URL(r.url()).pathname === '/api/projects', { timeout: 60_000 })
    .then((r) => r.finished())
    .catch(() => undefined)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await list
  times.push(Date.now() - began)
  await ctx.close()
}
await browser.close()
await link.close()
console.log(`live again: ${times.toSorted((a, b) => a - b)[times.length >> 1]} ms`, times)
