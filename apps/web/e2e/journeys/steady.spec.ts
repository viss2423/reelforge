/** Does the reel go on playing while something else happens? By its own frames, three times each. */
import { readFileSync } from 'node:fs'
import { test as base, expect, type Page } from '@playwright/test'
import { BASE, Line, pair, stock, Watch } from './kit.ts'

const test = base.extend<{ w: Watch }>({
  w: async ({ page, context }, use) => {
    const line = new Line()
    await pair(context, page)
    await use(new Watch('6', page))
    line.close()
  },
})
test.use({ video: 'off' })
const TIMES = Number(process.env.RF_STEADY_TIMES ?? 3)
const idOf = (page: Page) => /\/p\/([^/?#]+)/.exec(page.url())![1]!
const get = async (page: Page, path: string) =>
  (await (await page.request.get(`${BASE}/api${path}`)).json()) as any
const headers = async (page: Page) => ({
  authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('rf.token'))}`,
})
const play = (page: Page) => page.getByTestId('play-toggle').first()
const isPlaying = async (page: Page) => (await play(page).getAttribute('aria-label')) !== 'Play'

/** Every frame of the page, with where the reel was and whether it waited. */
const record = (page: Page) =>
  page.evaluate(() => {
    const g = globalThis as any
    g.__rows = []
    g.__stop = false
    const row = () => {
      const s = g.__rfPreviewStats
      g.__rows.push([performance.now(), s?.time ?? -1, s?.waiting ? 1 : 0, s?.qualityLevel ?? 0])
      if (!g.__stop) requestAnimationFrame(row)
    }
    requestAnimationFrame(row)
  })
const mark = (page: Page) => page.evaluate(() => performance.now())

const read = async (page: Page, from: number) => {
  const rows = (await page.evaluate(() => {
    const g = globalThis as any
    g.__stop = true
    return g.__rows
  })) as [number, number, number, number][]
  let page_ = 0
  let still = 0
  let since = rows[0]![0]
  let stillAt = 0
  let pageAt = 0
  let reelAt = 0
  let waits = 0
  let stops = 0
  let jumps = 0
  for (let i = 1; i < rows.length; i++) {
    const [t, at, w] = rows[i]!
    const [t0, at0, w0] = rows[i - 1]!
    if (t - t0 > page_) [page_, pageAt, reelAt] = [t - t0, t0 - from, at0 / 1e6]
    if (at !== at0) {
      if (t - since > 150) stops++
      if (Math.abs(at - at0) > (t - t0) * 1000 + 300_000) jumps++
      since = t
    } else if (t - since > still) [still, stillAt] = [t - since, since - from]
    if (w0 || w) waits += t - t0
  }
  const f = (n: number) => (n / 1000).toFixed(2)
  const slow = (await page.evaluate(() => (globalThis as any).__slow?.splice(0) ?? [])) as [
    number,
    number,
    string,
  ][]
  const said = slow
    .filter(([t]) => t > rows[0]![0])
    .map(([t, ms, what]) => `${what} ${ms.toFixed(0)} ms at ${f(t - from)}`)
  return `SLOW [${said.join('; ')}] reel still at most ${f(still)} s (from ${f(stillAt)}), stops over 0.15 s: ${stops}, page still at most ${f(page_)} s (from ${f(pageAt)}, reel at ${reelAt.toFixed(2)}), waited ${f(waits)} s, jumps ${jumps}, ${rows.length} frames in ${f(rows.at(-1)![0] - rows[0]![0])} s, quality ${rows.at(-1)![3]}, at the end ${(rows.at(-1)![1] / 1e6).toFixed(1)} s`
}

/** Plays from the start, does `what` after 2.5 s, and looks for `ms` more. */
const while_ = async (
  page: Page,
  w: Watch,
  name: string,
  what: () => Promise<unknown>,
  ms = 5000,
) => {
  if (await isPlaying(page)) await play(page).click()
  await page.waitForTimeout(1500)
  await page.keyboard.press('Home').catch(() => undefined)
  await play(page).click()
  await page.waitForTimeout(1500)
  await record(page)
  await page.waitForTimeout(1000)
  const from = await mark(page)
  await what()
  await page.waitForTimeout(ms)
  const goes = await isPlaying(page)
  w.log(`${name}: ${await read(page, from)}${goes ? '' : ', not playing any more'}`)
}

const upload = async (page: Page, file: string) => {
  const bytes = readFileSync(file)
  const at = `${BASE}/api/uploads`
  const h = await headers(page)
  const res = await page.request.post(at, {
    headers: h,
    data: { name: `late-${Date.now()}.jpg`, size: bytes.length, mime: 'image/jpeg' },
  })
  const { uploadId, chunkSize } = (await res.json()) as { uploadId: string; chunkSize: number }
  for (let i = 0; i * chunkSize < bytes.length; i++)
    await page.request.put(`${at}/${uploadId}/chunks/${i}`, {
      headers: { ...h, 'content-type': 'application/octet-stream' },
      data: bytes.subarray(i * chunkSize, (i + 1) * chunkSize),
    })
  const done = await page.request.post(`${at}/${uploadId}/complete`, { headers: h, data: {} })
  if (!done.ok()) throw new Error(`upload ${done.status()} ${await done.text()}`)
}

const ask = async (page: Page, words: string) => {
  const chat = page.getByTestId('reel-chat')
  if (!(await chat.isVisible()))
    await page.getByRole('toolbar', { name: 'Tools' }).locator('[data-tool="ai"]').click()
  const before = await page.getByTestId('chat-reply').count()
  await page.getByTestId('chat-input').fill(words)
  await page.getByTestId('chat-send').click()
  await expect
    .poll(() => page.getByTestId('chat-reply').count(), { timeout: 120_000 })
    .toBeGreaterThan(before)
}

/** Which call holds the page up: every graphics call and frame callback over 60 ms. */
const spy = (page: Page) =>
  page.addInitScript(() => {
    const g = globalThis as any
    g.__slow = []
    const timed = (name: string, f: any) =>
      function (this: any, ...a: any[]) {
        const t = performance.now()
        try {
          return f.apply(this, a)
        } finally {
          const ms = performance.now() - t
          if (ms > 60) {
            const big = a.find((x) => x?.width > 1)
            g.__slow.push([t, ms, big ? `${name} ${big.width}x${big.height}` : name])
          }
        }
      }
    const P = WebGL2RenderingContext.prototype as any
    for (const k of Object.getOwnPropertyNames(P)) {
      const d = Object.getOwnPropertyDescriptor(P, k)!
      if (typeof d.value === 'function' && d.writable) P[k] = timed(k, d.value)
    }
    const raf = g.requestAnimationFrame.bind(g)
    g.requestAnimationFrame = (cb: any) => raf(timed('frame', cb))
  })

test('journey 6: the reel goes on playing', async ({ page, w }) => {
  await spy(page)
  await page.goto(BASE + '/')
  await page.getByTestId('auto-edit').click()
  await page.getByTestId('autoedit-clips').setInputFiles(stock(12))
  await page.waitForTimeout(700)
  await page.getByRole('radio', { name: '15 s', exact: true }).click()
  await page.getByTestId('autoedit-start').click()
  await expect
    .poll(async () => (await get(page, `/projects/${idOf(page)}/make`)).state, { timeout: 300_000 })
    .toBe('ready')
    .catch(() => undefined)
  await expect(play(page)).toBeEnabled({ timeout: 60_000 })
  await page.waitForTimeout(4000)
  const id = idOf(page)
  const versions = [await get(page, `/projects/${id}`)]
  const lateOnes = stock(20).slice(12)
  const told = (versions[0].project ?? versions[0]).tracks
    .flatMap((t: any) => t.clips.map((c: any) => [t.kind, c] as const))
    .map(
      ([k, c]: any) =>
        `${k} ${c.type} ${(c.start / 1e6).toFixed(2)}+${(c.duration / 1e6).toFixed(2)}${c.transitionIn ? ` ${c.transitionIn.type}` : ''}${(c.effects ?? []).length ? ` [${c.effects.map((e: any) => e.type ?? e.ref ?? e.id).join()}]` : ''}`,
    )
  w.log(told.join(' | '))

  await while_(page, w, 'first time played', async () => undefined)
  for (let i = 0; i < TIMES; i++) await while_(page, w, 'only played', async () => undefined)
  for (let i = 0; i < TIMES; i++)
    await while_(page, w, 'a photo comes into the library', () =>
      upload(page, lateOnes[i % lateOnes.length]!),
    )
  for (let i = 0; i < TIMES; i++) {
    await while_(
      page,
      w,
      'asked "more creative"',
      () => ask(page, i % 2 ? 'another song' : 'more creative'),
      4000,
    )
    await page.waitForTimeout(3000)
    versions.push(await get(page, `/projects/${id}`))
  }
  for (let i = 0; i < TIMES; i++) {
    const old = versions[i]!
    const p = old.project ?? old
    await while_(page, w, 'another version takes its place', async () => {
      const now = await get(page, `/projects/${id}`)
      const { revision } = now.project ?? now
      const res = await page.request.put(`${BASE}/api/projects/${id}`, {
        headers: await headers(page),
        data: { project: { ...p, revision }, expectedRevision: revision, deviceId: 'host' },
      })
      if (!res.ok()) w.log(`not taken: ${res.status()} ${(await res.text()).slice(0, 200)}`)
    })
  }
})

test('journey 8: a late photo comes while the finished reel is played', async ({ page, w }) => {
  await spy(page)
  const files = stock(13)
  const late = files[12]!
  const hold = late.split(/[\\/]/).at(-1)!
  for (let i = 0; i < TIMES; i++) {
    await page.route(/\/api\/uploads$/, async (route) => {
      const { name } = route.request().postDataJSON() as { name: string }
      if (name !== hold) await route.continue()
    })
    await page.goto(BASE + '/')
    await page.getByTestId('auto-edit').click()
    await page.getByTestId('autoedit-clips').setInputFiles(files)
    await page.waitForTimeout(700)
    await page.getByRole('radio', { name: '15 s', exact: true }).click()
    await page.getByTestId('autoedit-start').click()
    await page.waitForTimeout(12_000)
    const url = page.url()
    const id = idOf(page)
    await page.goto('about:blank')
    await page.waitForTimeout(100_000)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.goto(url)
    await expect(play(page)).toBeEnabled({ timeout: 60_000 })
    // The slow first dissolves of software graphics are over then.
    for (let n = 0; n < 3; n++) {
      await play(page).click()
      await expect
        .poll(() => isPlaying(page), { timeout: 40_000, intervals: [500] })
        .toBe(false)
      await page.waitForTimeout(500)
    }
    const revision = (await get(page, `/projects/${id}`)).revision
    await play(page).click()
    await page.waitForTimeout(1000)
    await record(page)
    await page.waitForTimeout(500)
    const from = await mark(page)
    const h = await headers(page)
    const bytes = readFileSync(late)
    const at = `${BASE}/api/uploads`
    const res = await page.request.post(at, {
      headers: h,
      data: {
        name: hold,
        size: bytes.length,
        mime: 'image/jpeg',
        reel: { projectId: id, slot: 12 },
      },
    })
    const { uploadId, chunkSize } = (await res.json()) as { uploadId: string; chunkSize: number }
    for (let c = 0; c * chunkSize < bytes.length; c++)
      await page.request.put(`${at}/${uploadId}/chunks/${c}`, {
        headers: { ...h, 'content-type': 'application/octet-stream' },
        data: bytes.subarray(c * chunkSize, (c + 1) * chunkSize),
      })
    const steps: string[] = []
    const t0 = Date.now()
    let was = ''
    while (Date.now() - t0 < 14_500) {
      const now = await page.evaluate(() => {
        const said = document.querySelector('[data-testid="preview-working"]')?.textContent ?? ''
        const s = (globalThis as any).__rfPreviewStats
        const b = document.querySelector('[data-testid="play-toggle"]')
        return `${b?.getAttribute('aria-label') === 'Play' ? 'stands' : 'plays'}${said ? ` "${said.slice(0, 50)}"` : ''}|${((s?.time ?? 0) / 1e6).toFixed(1)}`
      })
      const [state, reel] = now.split('|')
      if (state !== was)
        steps.push(`${((Date.now() - t0) / 1000).toFixed(1)} s (reel ${reel}): ${state}`)
      was = state!
      await page.waitForTimeout(100)
    }
    w.log(`late photo ${i + 1}: ${await read(page, from)}`)
    w.log(`late photo ${i + 1}: ${steps.join(' -> ')}`)
    await expect
      .poll(async () => (await get(page, `/projects/${id}/make`)).state, { timeout: 120_000 })
      .toBe('ready')
    const now = await get(page, `/projects/${id}`)
    await page.waitForTimeout(2000)
    w.log(
      `late photo ${i + 1}: version ${revision} -> ${now.revision}, pictures ${new Set(now.tracks.flatMap((t: any) => t.clips.map((c: any) => c.assetId))).size}, Play ${(await play(page).isEnabled()) ? 'can be tapped' : 'is off'}`,
    )
    await w.shot(`late-${i + 1}`)
    // The next time it is played it is the version with the photo.
    await play(page).click()
    await page.waitForTimeout(2500)
    w.log(`late photo ${i + 1}: played again it ${(await isPlaying(page)) ? 'plays' : 'STANDS'}`)
  }
})

test('journey 9: a change is asked for while the reel is played', async ({ page, w }) => {
  await spy(page)
  await page.goto(BASE + '/')
  await page.getByTestId('auto-edit').click()
  await page.getByTestId('autoedit-clips').setInputFiles(stock(12))
  await page.waitForTimeout(700)
  await page.getByRole('radio', { name: '15 s', exact: true }).click()
  await page.getByTestId('autoedit-start').click()
  await expect(play(page)).toBeEnabled({ timeout: 300_000 })
  await page.waitForTimeout(6000)
  const id = idOf(page)
  const at = () =>
    page.evaluate(() => ((globalThis as any).__rfPreviewStats?.time ?? -1) / 1e6) as Promise<number>
  for (const [words, long] of [
    ['make it 5 seconds', 5],
    ['make it 15 seconds', 15],
    ['make it 5 seconds', 5],
  ] as const) {
    await play(page).click()
    const wait = long === 5 ? 7 : 3
    await expect.poll(at, { timeout: 60_000, intervals: [100] }).toBeGreaterThan(wait)
    const before = (await get(page, `/projects/${id}`)).revision
    const asked = Date.now()
    await ask(page, words)
    const done = Date.now()
    // Nothing is touched: does the picture belong to the new version?
    await page.waitForTimeout(700)
    const shown = await at()
    const plays = await isPlaying(page)
    const p = await get(page, `/projects/${id}`)
    const picture = page.locator('canvas').first()
    const now = await picture.screenshot()
    await w.shot(`asked-${long}`)
    // From the start to its end: as long as the new version.
    await page.keyboard.press('Home').catch(() => undefined)
    await play(page).click()
    let most = 0
    const t0 = Date.now()
    while (Date.now() - t0 < 30_000) {
      most = Math.max(most, await at())
      if (Date.now() - t0 > 1500 && !(await isPlaying(page))) break
      await page.waitForTimeout(100)
    }
    w.log(
      `"${words}" at ${wait} s: answered after ${((done - asked) / 1000).toFixed(1)} s, version ${before} -> ${p.revision}, 0.7 s later the picture is at ${shown.toFixed(2)} s and ${plays ? 'PLAYS' : 'stands'}; played from the start it ends at ${most.toFixed(2)} s (picture ${now.length} bytes)`,
    )
    await page.keyboard.press('Home').catch(() => undefined)
    await page.waitForTimeout(1000)
  }
})
