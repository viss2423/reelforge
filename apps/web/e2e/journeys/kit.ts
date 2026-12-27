/** What a person sees, written down while a journey goes on: words, times, pictures and faults. */
import { appendFileSync, mkdirSync, readdirSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type { BrowserContext, Page } from '@playwright/test'
import { E2E_PAIR_CODE, HTTPS_PORT } from '../env.ts'

export const OUT = path.resolve(process.env.RF_JOURNEY_OUT ?? 'journey-out')
export const STOCK = path.resolve(process.env.RF_JOURNEY_PHOTOS ?? 'journey-photos')
export const PROXY_PORT = 19443
export const BASE = `https://localhost:${PROXY_PORT}`
mkdirSync(OUT, { recursive: true })

/** The line between phone and computer: so many bits a second, for everything together. */
export class Line {
  bits = 1e9
  #cut = false
  #open = new Set<net.Socket>()
  #budget = { up: 0, down: 0 }
  #server: net.Server
  #timer: NodeJS.Timeout

  constructor() {
    this.#timer = setInterval(() => {
      const more = this.bits / 8 / 20
      for (const k of ['up', 'down'] as const)
        this.#budget[k] = Math.min(more * 2, this.#budget[k] + more)
    }, 50)
    this.#server = net.createServer((c) => {
      if (this.#cut) return c.destroy()
      const u = net.connect(HTTPS_PORT, 'localhost')
      this.#open.add(c)
      const end = () => {
        this.#open.delete(c)
        c.destroy()
        u.destroy()
      }
      c.on('close', end).on('error', end)
      u.on('close', end).on('error', end)
      void this.#pass(c, u, 'up')
      void this.#pass(u, c, 'down')
    })
    this.#server.listen(PROXY_PORT)
  }

  async #pass(from: net.Socket, to: net.Socket, way: 'up' | 'down') {
    try {
      for await (const b of from as AsyncIterable<Buffer>)
        for (let i = 0; i < b.length; i += 16384) {
          while (this.#budget[way] <= 0) await new Promise((r) => setTimeout(r, 15))
          const part = b.subarray(i, i + 16384)
          this.#budget[way] -= part.length
          if (!to.write(part)) await new Promise((r) => to.once('drain', r).once('close', r))
        }
      to.end()
    } catch {
      to.destroy()
    }
  }

  cut(on: boolean) {
    this.#cut = on
    if (on) for (const c of this.#open) c.destroy()
  }

  close() {
    clearInterval(this.#timer)
    this.cut(true)
    this.#server.close()
  }
}

/** Words of the workshop, not of the app. */
const TECH =
  /\b(undefined|null|NaN|\[object|ffmpeg|ECONN\w*|ENO\w+|HTTP ?\d|status \d{3}|JSON|TypeError|\w+Error\b|revision|payload|encoder|chunk|proxy|server|timeout|fetch|endpoint|NotAllowed\w*|asset|uuid|localhost)\b/i

export class Watch {
  readonly name: string
  readonly page: Page
  #t0 = Date.now()
  #n = 0
  faults = 0

  constructor(name: string, page: Page) {
    this.name = name
    this.page = page
  }

  now = () => ((Date.now() - this.#t0) / 1000).toFixed(1)

  log(s: string) {
    const line = `${this.name} ${this.now().padStart(6)}  ${s}`
    console.log(line)
    appendFileSync(path.join(OUT, `${this.name}.txt`), line + '\n')
  }

  fault(s: string) {
    this.faults++
    this.log(`FAULT ${s}`)
  }

  async shot(what: string) {
    const file = `${this.name}-${String(++this.#n).padStart(2, '0')}-${what}.png`
    await this.page
      .screenshot({ path: path.join(OUT, file), timeout: 20_000 })
      .catch((e: Error) => this.log(`no picture ${file}: ${e.message.slice(0, 80)}`))
    this.log(`picture ${file}`)
  }

  /** One part of the way. A fault in it is written down, and the way goes on. */
  async step(what: string, f: () => Promise<unknown>): Promise<boolean> {
    const from = Date.now()
    this.log(`> ${what}`)
    try {
      await f()
      this.log(`< ${what}: ${((Date.now() - from) / 1000).toFixed(1)} s`)
      return true
    } catch (e) {
      const text = String((e as Error).message).replace(/\u001b\[\d+m/g, '')
      this.fault(`${what}: ${text.split('\n').slice(0, 4).join(' / ').slice(0, 400)}`)
      await this.shot('fault')
      return false
    }
  }

  async start() {
    const { page } = this
    page.on(
      'pageerror',
      (e) =>
        /ResizeObserver|operation is insecure|access control/.test(e.message) ||
        this.fault(`error on the page: ${e.message.slice(0, 200)}`),
    )
    page.on('console', (m) => {
      if (m.type() !== 'error' && m.type() !== 'warning') return
      if (/interactive-widget|preloaded using|Service Worker|refused/.test(m.text())) return
      const at = m
        .location()
        .url.replace(/^https?:\/\/[^/]+/, '')
        .replace(/\?.*/, '')
      this.log(`CONSOLE ${m.type()}: ${m.text().slice(0, 200)} ${at}`)
    })
    page.on('response', (r) => {
      if (r.status() < 400) return
      const u = new URL(r.url())
      this.log(`ANSWER ${r.status()} ${r.request().method()} ${u.pathname}`)
    })
    page.on('dialog', (d) => {
      // (An app on the Home Screen is closed without a question.)
      if (d.type() === 'beforeunload') return void d.accept().catch(() => undefined)
      this.fault(`a box of the browser: ${d.message()}`)
      void d.dismiss().catch(() => undefined)
    })
    await page.exposeBinding('__said', (_s, what: string) => {
      this.log(what)
      if (TECH.test(what)) this.fault(`workshop word in: ${what}`)
    })
    await page.addInitScript(observe)
  }

  /** What is cut off, under the home bar or too small to hit. */
  async layout(where: string) {
    const found = await this.page
      .evaluate(measure)
      .catch((e: Error) => [`cannot look: ${e.message}`])
    for (const f of found) this.fault(`${where}: ${f}`)
    const words = await this.page.evaluate(() => document.body.innerText).catch(() => '')
    for (const l of words.split('\n'))
      if (TECH.test(l)) this.fault(`${where}: workshop word in "${l.slice(0, 120)}"`)
  }
}

/** Runs in the page: tells every change of what is said, and when the page is empty. */
const observe = () => {
  const w = window as unknown as { __said?: (s: string) => void; __shared: unknown[] }
  w.__shared = []
  // The share sheet of the phone.
  Object.assign(navigator, {
    canShare: () => true,
    share: async (d: { files?: File[]; text?: string }) => {
      if (!navigator.userActivation?.isActive) throw new DOMException('no tap', 'NotAllowedError')
      w.__shared.push((d.files ?? []).map((f) => [f.name, f.type, f.size]))
      w.__said?.(
        `SHARED ${(d.files ?? []).map((f) => `${f.type} ${(f.size / 1e6).toFixed(1)} MB`).join()}`,
      )
    },
  })
  const seen = (e: Element | null): e is HTMLElement => {
    if (!(e instanceof HTMLElement)) return false
    const r = e.getBoundingClientRect()
    const s = getComputedStyle(e)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.opacity !== '0'
  }
  const text = (e: Element) =>
    (e as HTMLElement).innerText?.replace(/\s*\n\s*/g, ' | ').slice(0, 220)
  const WATCHED = {
    PICTURE: '[data-testid=preview-working]',
    BAR: '[data-testid=import-bar]',
    NOTICE: '[role=status], [role=alert], [data-testid=notice], [data-testid=sync]',
    CHAT: '[data-testid=chat-busy], [data-testid=chat-importing]',
    SHEET: '[role=dialog]',
    LOADING: '[data-testid=preview-buffering]',
  }
  const last: Record<string, string> = {}
  let empty = 0
  let play = ''
  let lastTick = performance.now()
  setInterval(() => {
    const now = performance.now()
    if (now - lastTick > 1500)
      w.__said?.(`STOOD STILL for ${((now - lastTick) / 1000).toFixed(1)} s`)
    lastTick = now
    for (const [k, sel] of Object.entries(WATCHED)) {
      const t = [...document.querySelectorAll(sel)]
        .filter(seen)
        .map(text)
        .filter(Boolean)
        .join(' || ')
      // Numbers run: only every tenth of a percentage is worth a line.
      const key = t.replace(/\d(?=(\.\d+)? ?%)/g, '')
      if (last[k] !== undefined ? last[k] !== key : key) w.__said?.(`${k}: ${t || '(gone)'}`)
      last[k] = key
    }
    const b = document.querySelector('[data-testid=play-toggle]')
    const p = seen(b)
      ? (b as HTMLButtonElement).disabled
        ? 'cannot be tapped'
        : (b.getAttribute('aria-label') ?? '')
      : 'not there'
    if (p !== play) w.__said?.(`PLAY: ${p}`)
    play = p
    const nothing =
      !document.body?.innerText.trim() &&
      ![...document.querySelectorAll('img, canvas, video, svg')].some(seen)
    empty = nothing ? empty + 1 : 0
    if (empty === 2) w.__said?.('FAULT the page is empty')
    if (empty > 2 && empty % 8 === 0) w.__said?.(`FAULT the page is empty for ${empty / 4} s`)
  }, 250)
  // As on the phone, opened from the Home Screen.
  const safe = () => {
    const s = document.createElement('style')
    s.textContent = ':root{--rf-safe-top:62px !important;--rf-safe-bottom:34px !important}'
    document.head?.append(s)
  }
  if (document.head) safe()
  else document.addEventListener('DOMContentLoaded', safe)
}

const measure = () => {
  const out: string[] = []
  const W = innerWidth
  const H = innerHeight
  const top = (e: Element, x: number, y: number) => {
    const t = document.elementFromPoint(x, y)
    return !!t && (e.contains(t) || t.contains(e))
  }
  const name = (e: Element) =>
    `"${(e.getAttribute('aria-label') || (e as HTMLElement).innerText || e.getAttribute('data-testid') || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 50)}"`
  const scrolls = (e: Element | null): boolean => {
    for (let p = e?.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p)
      if (
        /(auto|scroll)/.test(s.overflowX + s.overflowY) &&
        (p.scrollHeight > p.clientHeight + 2 || p.scrollWidth > p.clientWidth + 2)
      )
        return true
    }
    return false
  }
  for (const e of document.querySelectorAll(
    'button, a[href], input:not([type=file]), [role=button], [role=radio], [role=tab]',
  )) {
    const r = e.getBoundingClientRect()
    if (!r.width || !r.height || r.bottom < 0 || r.top > H) continue
    const x = Math.min(W - 1, Math.max(0, r.left + r.width / 2))
    const y = Math.min(H - 1, Math.max(0, r.top + r.height / 2))
    if (!top(e, x, y)) continue
    if (scrolls(e)) continue
    if (r.left < -1 || r.right > W + 1) out.push(`${name(e)} is cut off at the side`)
    if (r.top + r.height / 2 > H - 20) out.push(`${name(e)} is under the home bar`)
    if (r.top + r.height / 2 < 50) out.push(`${name(e)} is under the clock`)
    if (r.bottom > H + 1) out.push(`${name(e)} is cut off below`)
  }
  for (const e of document.querySelectorAll('button, h1, h2, h3, p, span')) {
    if (e.children.length || !(e as HTMLElement).innerText?.trim()) continue
    const r = e.getBoundingClientRect()
    if (r.width < 3 || r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) continue
    if (!top(e, r.left + r.width / 2, r.top + r.height / 2)) continue
    const s = getComputedStyle(e)
    if (e.scrollWidth > e.clientWidth + 1 && s.overflow === 'hidden' && s.display !== 'inline')
      out.push(`the words ${name(e)} are cut short`)
  }
  if (document.documentElement.scrollWidth > W + 1) out.push('the page can be moved sideways')
  return [...new Set(out)]
}

export const pair = async (context: BrowserContext, page: Page) => {
  const res = await page.request.post(`${BASE}/api/pair`, {
    data: { code: E2E_PAIR_CODE, deviceName: 'iPhone' },
  })
  const s = (await res.json()) as { token: string; deviceId: string }
  await context.addInitScript((x: { token: string; deviceId: string }) => {
    localStorage.setItem('rf.token', x.token)
    localStorage.setItem('rf.deviceId', x.deviceId)
  }, s)
}

export const stock = (n: number, from = 0) =>
  readdirSync(STOCK)
    .filter((f) => f.endsWith('.jpg'))
    .toSorted()
    .slice(from, from + n)
    .map((f) => path.join(STOCK, f))
export const clip = () => path.join(STOCK, 'clip.mp4')
