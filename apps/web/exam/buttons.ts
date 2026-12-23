/**
 * Presses every button. Opens every screen, and a reel in AI and Pro mode, on two phones and
 * a desktop, taps each
 * control it finds and then each control that appeared because of it, every time from a
 * fresh page, and reports crashes, failed requests, taps that could not land, pages wider
 * than the screen and labels that do not fit. Nothing is saved: project writes are answered
 * by the test itself.
 *
 *   PROJECT=p_… BASE=https://localhost:19444 node exam/buttons.ts [ai|pro|app] ["iPhone 17 Pro Max"]
 *
 * Without PROJECT it takes the newest reel.
 */
import process from 'node:process'
import { chromium, devices, webkit, type Browser, type Page } from '@playwright/test'

const BASE = process.env.BASE ?? 'https://localhost:19444'
let PROJECT = process.env.PROJECT ?? ''
/** Where each crawl starts: a reel, or the app's own screens. */
const SCREENS = ['/', '/trending', '/exports', '/settings']
const CODE = process.env.PAIR_CODE ?? '246810'
const [onlyMode, onlyDevice] = process.argv.slice(2)
/** The iPhone runs in WebKit, like the real one. */
const PHONE = 'iPhone 17 Pro Max'
const PARALLEL = Number(process.env.PARALLEL ?? 4)

/** Leaves the page, starts real work on the host or needs a system dialog. */
const SKIP =
  /^(back to projects|export start|start export|delete project|record|upload|choose files?|listen to|open in|forget|remove (?:t|buttons|exam|playwright)\b|check for updates|restart|refresh trends|check now|delete)/i

interface Control {
  key: string
  name: string
}

/** Every control that can be pressed now, by role and name (the nth of the same name). */
const controls = (page: Page): Promise<Control[]> =>
  page.evaluate(() => {
    const seen = new Map<string, number>()
    const out: { key: string; name: string }[] = []
    const all = document.querySelectorAll<HTMLElement>(
      'button, [role=button], [role=radio], [role=tab], [role=switch], [role=menuitem], summary',
    )
    for (const el of all) {
      if (el.matches(':disabled, [aria-disabled=true]') || !el.checkVisibility()) continue
      if (el.closest('[aria-hidden=true], [inert]')) continue
      const r = el.getBoundingClientRect()
      // On screen but under an open sheet or menu: nobody can press it now.
      const x = r.left + r.width / 2
      const y = r.top + r.height / 2
      const hit = document.elementFromPoint(x, y)
      if (hit && !el.contains(hit) && !hit.contains(el)) {
        const over = hit.closest('[role=dialog], [role=menu], [aria-modal=true]')
        if (over ? !over.contains(el) : hit.matches('[data-state=open], [class*=overlay i]'))
          continue
      }
      if (r.width < 2 || r.height < 2) continue
      const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 60)
      const id = el.dataset.testid ?? ''
      const base = `${el.getAttribute('role') ?? 'button'}|${id}|${name}`
      const n = seen.get(base) ?? 0
      seen.set(base, n + 1)
      el.dataset.pressKey = `${base}|${n}`
      // Long lists of alike things (songs, filters, effects): the first two stand for the rest.
      if (id !== '' && out.filter((c) => c.key.split('|')[1] === id).length >= 2) continue
      out.push({ key: `${base}|${n}`, name: name || id })
    }
    return out
  })

const layout = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const out: string[] = []
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page wider than screen')
    for (const el of document.querySelectorAll<HTMLElement>('button, [role=tab], [role=radio]')) {
      if (!el.checkVisibility() || !el.textContent?.trim()) continue
      const cut = [el, ...el.querySelectorAll<HTMLElement>('.truncate')].some(
        (x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflowX !== 'visible',
      )
      const r = el.getBoundingClientRect()
      // Names of songs and files may be cut; what a control does may not.
      if (cut && r.width > 0 && !el.closest('li, [data-testid*=track], [data-asset-id]'))
        out.push(`label cut: ${el.textContent.trim().slice(0, 40)}`)
    }
    return [...new Set(out)]
  })

let browser: Browser
const problems = new Map<string, string>()
let pressed = 0

const crawl = async (mode: 'ai' | 'pro' | 'app', device: string): Promise<void> => {
  const phone = device === PHONE
  browser = await (phone ? webkit : chromium).launch()
  const ctx = await browser.newContext({
    ...devices[phone ? 'iPhone 15 Pro' : device],
    ...(phone ? { viewport: { width: 440, height: 956 } } : {}),
    baseURL: BASE,
    ignoreHTTPSErrors: true,
    serviceWorkers: 'block',
    ...(phone ? {} : { permissions: ['clipboard-read', 'clipboard-write'] }),
  })
  const pair = await ctx.request.post('/api/pair', { data: { code: CODE, deviceName: 'buttons' } })
  const session = (await pair.json()) as { token: string; deviceId: string }
  await ctx.addInitScript(
    ([token, deviceId, m]) => {
      localStorage.setItem('rf.token', token!)
      localStorage.setItem('rf.deviceId', deviceId!)
      localStorage.setItem('rf.editorMode', m!)
    },
    [session.token, session.deviceId, mode === 'app' ? 'ai' : mode],
  )
  if (!PROJECT) {
    const list = (await (await ctx.request.get('/api/projects')).json()) as { id: string }[]
    PROJECT = list[0]?.id ?? ''
  }
  const label = `${mode} · ${device}`
  const known = new Set<string>()
  const queue: [Control[], string][] = []

  const visit = async (path: Control[], from: string): Promise<void> => {
    const page = await ctx.newPage()
    const trail = [from, ...path.map((c) => c.name)].join(' → ')
    const report = (what: string) => {
      const key = `${label}: ${what}`
      if (problems.has(key)) return
      problems.set(key, trail)
      console.log(`${pressed} pressed · ${key} (after ${trail})`)
    }
    page.on('pageerror', (e) => report(`crash: ${e.message.slice(0, 160)}`))
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Failed to load resource/.test(m.text()))
        report(`console: ${m.text().slice(0, 160)}`)
    })
    page.on('response', (r) => {
      // New jobs are refused by this test itself (below).
      const own = r.status() === 503 && new URL(r.url()).pathname === '/api/jobs'
      if (r.status() >= 500 && !own) report(`${r.status()} from ${new URL(r.url()).pathname}`)
    })
    let revision = 1000
    await page.route(/\/api\/projects\/[^/]+$/, (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({ json: { revision: ++revision } })
        : route.continue(),
    )
    await page.route(/\/api\/projects\/[^/]+\/chat/, (route) =>
      route.fulfill({ json: { messages: [] } }),
    )
    // Host work is answered as done with nothing found: the buttons are under test here.
    await page.route(/\/api\/jobs$/, (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 503, json: { error: 'Not in this test' } })
        : route.continue(),
    )
    try {
      await page.goto(from, { timeout: 90_000 })
      await page
        .locator(mode === 'app' ? 'h1' : '[data-testid=editor]')
        .first()
        .waitFor({ timeout: 60_000 })
      await page.waitForTimeout(1200)
      for (const step of path) {
        const now = await controls(page)
        if (!now.some((c) => c.key === step.key)) return
        const el = page.locator(`[data-press-key="${CSS_escape(step.key)}"]`).first()
        try {
          await el.click({ timeout: 15_000 })
        } catch (e) {
          report(`could not press “${step.name}”: ${String(e).split('\n')[0]!.slice(0, 90)}`)
          return
        }
        await page.waitForTimeout(450)
      }
      pressed++
      if (/something went wrong|unexpected application error/i.test(await page.innerText('body')))
        report('error screen')
      if (new URL(page.url()).pathname !== from) return
      for (const l of await layout(page)) report(l)
      if (path.length >= 2) return
      for (const c of await controls(page))
        if (!known.has(c.key) && !SKIP.test(c.name)) {
          known.add(c.key)
          queue.push([[...path, c], from])
        }
    } finally {
      await page.close()
    }
  }

  for (const from of mode === 'app' ? SCREENS : [`/p/${PROJECT}`]) {
    await visit([], from)
    while (queue.length)
      await Promise.all(queue.splice(0, PARALLEL).map(([path, at]) => visit(path, at)))
  }
  await browser.close()
  console.log(`${label}: ${known.size} controls`)
}

/** For an attribute selector in double quotes. */
function CSS_escape(s: string): string {
  return s.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\a ')
}

for (const device of ['Pixel 9', PHONE, 'Desktop Chrome'])
  for (const mode of ['app', 'ai', 'pro'] as const)
    if ((!onlyMode || onlyMode === mode) && (!onlyDevice || onlyDevice === device))
      await crawl(mode, device)
for (const [what, trail] of problems) console.log(`PROBLEM ${what}\n        after: ${trail}`)
console.log(`${pressed} presses, ${problems.size} problems`)
process.exit(problems.size ? 1 : 0)
