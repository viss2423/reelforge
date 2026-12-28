/** From the first tap to the video in the share sheet, and the same with bad luck. */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test as base, expect, type Page } from '@playwright/test'
import { BASE, clip, Line, OUT, pair, stock, Watch } from './kit.ts'

const test = base.extend<{ line: Line; w: Watch }>({
  // oxlint-disable-next-line no-empty-pattern
  line: async ({}, use) => {
    const l = new Line()
    await use(l)
    l.close()
  },
  w: async ({ page, context, line: _ }, use, info) => {
    const w = new Watch(/^journey (\w+)/.exec(info.title)![1]!, page)
    await pair(context, page)
    await w.start()
    await use(w)
    w.log(`${w.faults} faults`)
  },
})

const idOf = (page: Page) => /\/p\/([^/?#]+)/.exec(page.url())?.[1]
const api = async (page: Page, path: string) =>
  (await page.request.get(`${BASE}/api${path}`)).json()
const reel = async (page: Page) => (await api(page, `/projects/${idOf(page)}`)) as any
const made = async (page: Page) =>
  (await api(page, `/projects/${idOf(page)}/make`).catch(() => ({}))) as any
const facts = async (page: Page) => {
  const p = await reel(page)
  const main = p.tracks.find((t: any) => t.kind === 'main')?.clips ?? []
  // Transitions overlap: a clip begins that much before the end of the one before it.
  const length = main.reduce(
    (n: number, c: any, i: number) => n + c.duration - (i ? (c.transitionIn?.duration ?? 0) : 0),
    0,
  )
  const all = p.tracks.flatMap((t: any) => t.clips)
  const last = (l: any[]) => Math.max(0, ...l.map((c: any) => c.start + c.duration))
  const songs = all
    .filter((c: any) => c.type === 'audio' && c.role === 'music')
    .map((c: any) => c.name)
  const long = p.tracks
    .filter((t: any) => t.clips.some((c: any) => c.start + c.duration > last(main) + 1000))
    .map((t: any) => `${t.kind} ${(last(t.clips) / 1e6).toFixed(2)}`)
  if (long.length) console.log(`longer than the pictures: ${long.join()}`)
  return `${(length / 1e6).toFixed(2)} s${long.length ? ` (${long.join()})` : ''}, ${main.length} clips on the main track, ${new Set(all.flatMap((c: any) => (c.type === 'image' || c.type === 'video' ? [c.assetId] : []))).size} different pictures, ${p.tracks.length} tracks, song ${songs.join() || 'none'}`
}
const play = (page: Page) => page.getByTestId('play-toggle').first()

/** Home → Auto edit → photos → length → Start. */
const begin = async (page: Page, w: Watch, files: string[], length = '10 s') => {
  await w.step('open the app', async () => {
    await page.goto(BASE + '/')
    await expect(page.getByTestId('auto-edit')).toBeVisible()
  })
  await page.waitForTimeout(800)
  await w.shot('home')
  await w.layout('home')
  await w.step('choose photos', async () => {
    await page.getByTestId('auto-edit').click()
    await page.getByTestId('autoedit-clips').setInputFiles(files)
    await page.waitForTimeout(700)
  })
  await w.shot('chosen')
  await w.layout('auto edit sheet')
  await w.step('length and start', async () => {
    await page.getByRole('radio', { name: length, exact: true }).click()
    await page.getByTestId('autoedit-start').click()
    await expect(
      page.getByTestId('preview-working').or(page.getByTestId('autoedit-result')).first(),
    ).toBeVisible()
  })
  await page.waitForTimeout(500)
  await w.shot('started')
}

// (`there`: a finished reel that takes in a late photo may be played.)
const untilReady = (page: Page, w: Watch, ms = 600_000, there = false) =>
  w.step('until the reel is ready', async () => {
    const from = Date.now()
    let early = there
    while (Date.now() - from < ms) {
      const state = ((await api(page, `/projects/${idOf(page)}/make`).catch(() => ({}))) as any)
        .state
      const can = await play(page)
        .isEnabled({ timeout: 300 })
        .catch(() => false)
      if (can && (state === 'waiting' || state === 'working') && !early) {
        early = true
        await page.waitForTimeout(400)
        const still = ((await api(page, `/projects/${idOf(page)}/make`).catch(() => ({}))) as any)
          .state
        if (still === state) w.fault(`Play can be tapped while the reel is ${state}`)
      }
      if (can && state !== 'waiting' && state !== 'working') return
      await page.waitForTimeout(250)
    }
    throw new Error('not ready')
  })

const watchIt = async (page: Page, w: Watch) => {
  w.log(`reel: ${await facts(page)}`)
  await w.shot('ready')
  await w.layout('editor')
  await w.step('play', async () => {
    const clock = page.getByTestId('timecode').first()
    const before = await clock.textContent()
    await play(page).click()
    await expect.poll(() => clock.textContent(), { timeout: 20_000 }).not.toBe(before)
    await page.waitForTimeout(1500)
    await w.shot('playing')
    await page.waitForTimeout(2500)
    await w.shot('playing-later')
    if ((await play(page).getAttribute('aria-label')) !== 'Play') await play(page).click()
  })
}

const save = async (page: Page, w: Watch, name = 'saved') => {
  await w.step('open the save sheet', async () => {
    await page.getByTestId('export-open').click()
    await expect(page.getByTestId('export-start')).toBeVisible()
  })
  await page.waitForTimeout(600)
  await w.shot(`${name}-sheet`)
  await w.layout('save sheet')
  await w.step('save', async () => {
    await page.getByTestId('export-start').click()
    await page.waitForTimeout(2500)
    await w.shot(`${name}-running`)
    await expect(
      page.getByTestId('export-done').or(page.getByTestId('export-failed')).first(),
    ).toBeVisible({ timeout: 900_000 })
    if (await page.getByTestId('export-failed').isVisible()) throw new Error('the save failed')
  })
  await page.waitForTimeout(600)
  await w.shot(`${name}-done`)
  await w.layout('after saving')
}

const share = (page: Page, w: Watch) =>
  w.step('share', async () => {
    const b = page.getByTestId('export-share').first()
    await expect(b).not.toContainText('%', { timeout: 300_000 })
    await b.click()
    await expect
      .poll(() => page.evaluate(() => (window as any).__shared.length), { timeout: 60_000 })
      .toBeGreaterThan(0)
    await page.waitForTimeout(500)
    await w.shot('shared')
  })

/** Like leaving the app and iOS closing it. */
const closeApp = async (page: Page, w: Watch, ms: number) => {
  const url = page.url()
  w.log(`the app is closed for ${ms / 1000} s`)
  await page.goto('about:blank')
  await page.waitForTimeout(ms)
  w.log('the app is opened again')
  await page.goto(url)
}

const files14 = () => [...stock(14), clip()]

test('journey 1a: a new reel from 14 photos and a clip', async ({ page, w }) => {
  await begin(page, w, files14())
  await untilReady(page, w)
  await watchIt(page, w)
  await save(page, w)
  await share(page, w)
})

test('journey 1b: the app is closed while photos are sent, and opened after 3 minutes', async ({
  page,
  w,
  line,
}) => {
  line.bits = 6e6
  await begin(page, w, files14())
  await page.waitForTimeout(9000)
  await w.shot('sending')
  await closeApp(page, w, 180_000)
  line.bits = 1e9
  await page.waitForTimeout(3000)
  w.log(`made meanwhile: ${await facts(page)}, ${JSON.stringify((await made(page)).clips)}`)
  await w.shot('back')
  await w.layout('back in the reel')
  const again = page.getByTestId('import-again')
  if (await again.count())
    await w.step('pick the missing ones again', () => again.setInputFiles(files14()))
  await untilReady(page, w)
  await watchIt(page, w)
  await save(page, w)
  await share(page, w)
})

/** A photo the closed app gets through all by itself. */
const trickle = async (page: Page, w: Watch, slot: number, file: string) => {
  const bytes = readFileSync(file)
  const at = `${BASE}/api/uploads`
  const headers = {
    authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('rf.token'))}`,
  }
  const res = await page.request.post(at, {
    headers,
    data: {
      name: file.split(/[\\/]/).at(-1),
      size: bytes.length,
      mime: 'image/jpeg',
      reel: { projectId: idOf(page), slot },
    },
  })
  const { uploadId, chunkSize } = (await res.json()) as { uploadId: string; chunkSize: number }
  for (let i = 0; i * chunkSize < bytes.length; i++)
    await page.request.put(`${at}/${uploadId}/chunks/${i}`, {
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      data: bytes.subarray(i * chunkSize, (i + 1) * chunkSize),
    })
  w.log(`the photo for place ${slot} has arrived`)
}

test('journey 1e: two photos arrive one by one, long after the others', async ({ page, w }) => {
  const files = stock(14)
  // (The last ones: two are sent at a time, and these two hang.)
  const held = [files[12]!, files[13]!].map((f) => f.split(/[\\/]/).at(-1)!)
  const hold = /\/api\/uploads$/
  await page.route(hold, async (route) => {
    const { name } = route.request().postDataJSON() as { name: string }
    if (!held.includes(name)) await route.continue()
  })
  await begin(page, w, files)
  await page.waitForTimeout(12_000)
  await closeApp(page, w, 100_000)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.waitForTimeout(3000)
  w.log(`made meanwhile: ${await facts(page)}, ${JSON.stringify((await made(page)).clips)}`)
  await w.shot('back')
  await w.layout('made without two')
  await w.step('a photo arrives while the reel is played', async () => {
    await play(page).click()
    await trickle(page, w, 12, files[12]!)
    for (const n of [1, 2, 3]) {
      await page.waitForTimeout(1500)
      await w.shot(`adding-${n}`)
      w.log(`the reel meanwhile: ${await facts(page)}`)
    }
  })
  await untilReady(page, w, 600_000, true)
  w.log(`with 13: ${await facts(page)}`)
  await w.shot('with-13')
  await w.step('a photo arrives while the reel is saved', async () => {
    await page.getByTestId('export-open').click()
    await page.getByTestId('export-start').click()
    await page.waitForTimeout(3000)
    await trickle(page, w, 13, files[13]!)
    await page.waitForTimeout(3000)
    await w.shot('saving-and-adding')
    await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 900_000 })
    await page.waitForTimeout(1000)
    await w.shot('saved')
  })
  await share(page, w)
  await untilReady(page, w, 600_000, true)
  w.log(`with 14: ${await facts(page)}`)
  await page.goto(page.url())
  await page.waitForTimeout(3000)
  await w.shot('with-14')
})

test('journey 1c: no connection for 30 seconds while photos are sent', async ({
  page,
  w,
  line,
}) => {
  line.bits = 10e6
  await begin(page, w, files14())
  await page.waitForTimeout(7000)
  line.cut(true)
  w.log('the line is cut')
  await page.waitForTimeout(12_000)
  await w.shot('no-line')
  await page.waitForTimeout(18_000)
  line.cut(false)
  w.log('the line is back')
  await untilReady(page, w)
  await watchIt(page, w)
  await w.step('save without a line in the middle', async () => {
    await page.getByTestId('export-open').click()
    await page.getByTestId('export-start').click()
    await page.waitForTimeout(4000)
    line.cut(true)
    w.log('the line is cut')
    await page.waitForTimeout(12_000)
    await w.shot('save-no-line')
    await page.waitForTimeout(18_000)
    line.cut(false)
    w.log('the line is back')
    await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 900_000 })
  })
  await share(page, w)
})

test('journey 1d: everything over a slow line of 2 Mbit/s', async ({ page, w, line }) => {
  line.bits = 2e6
  await begin(page, w, files14())
  await page.waitForTimeout(20_000)
  await w.shot('sending')
  await untilReady(page, w, 1_200_000)
  await watchIt(page, w)
  await save(page, w)
  await share(page, w)
})

const ask = async (page: Page, w: Watch, words: string, meanwhile?: () => Promise<unknown>) => {
  await w.step(`ask "${words}"`, async () => {
    const chat = page.getByTestId('reel-chat')
    if (!(await chat.isVisible()))
      await page.getByRole('toolbar', { name: 'Tools' }).locator('[data-tool="ai"]').click()
    const before = await page.getByTestId('chat-reply').count()
    const was = JSON.stringify((await reel(page)).tracks)
    w.log(`before: ${await facts(page)}`)
    await page.getByTestId('chat-input').fill(words)
    await page.getByTestId('chat-send').click()
    await meanwhile?.()
    await expect
      .poll(() => page.getByTestId('chat-reply').count(), { timeout: 240_000 })
      .toBeGreaterThan(before)
    await expect(page.getByTestId('chat-busy')).toBeHidden({ timeout: 240_000 })
    await page.waitForTimeout(2500)
    w.log(
      `answer: ${(await page.getByTestId('chat-reply').last().innerText()).replace(/\s*\n\s*/g, ' | ')}`,
    )
    w.log(`after: ${await facts(page)}`)
    if (JSON.stringify((await reel(page)).tracks) === was) w.fault(`"${words}" changed nothing`)
    if (!(await play(page).isEnabled())) w.fault('Play cannot be tapped after the answer')
  })
  await w.shot(words.replace(/\W+/g, '-'))
}

test('journey 2: the reel is ready, and changes are asked for', async ({ page, w }) => {
  await begin(page, w, files14())
  await untilReady(page, w)
  await watchIt(page, w)
  const asks = ['more creative', 'another song', 'make it 5 seconds', 'remove the third photo']
  for (const a of asks) await ask(page, w, a)
  await w.step('undo', async () => {
    const was = await facts(page)
    await page.getByRole('button', { name: /^Undo/ }).first().click()
    await page.waitForTimeout(3000)
    w.log(`undone: ${await facts(page)}`)
    if ((await facts(page)) === was) w.fault('undo changed nothing')
  })
  await w.shot('undone')
  // Each once more while something else goes on.
  for (const a of asks)
    await ask(page, w, a, async () => {
      await play(page)
        .click({ timeout: 2000 })
        .catch(() => undefined)
      await page
        .getByTestId('chat-input')
        .fill('warmer')
        .catch(() => undefined)
      await page
        .getByTestId('chat-send')
        .click({ timeout: 2000 })
        .catch(() => undefined)
    })
  await ask(page, w, 'make it 15 seconds', async () => {
    await page.waitForTimeout(300)
    await closeApp(page, w, 5000)
  })
  await watchIt(page, w)
  await save(page, w)
  await share(page, w)
})

test('journey 3: save, leave, come back, change, save again', async ({ page, w }) => {
  await begin(page, w, stock(10))
  await untilReady(page, w)
  const id = idOf(page)!
  await w.step('save and close the sheet at once', async () => {
    await page.getByTestId('export-open').click()
    await page.getByTestId('export-start').click()
    await page.waitForTimeout(1500)
    await page.mouse.click(220, 90)
    await expect(page.getByRole('dialog')).toBeHidden()
    await page.waitForTimeout(1200)
    await w.shot('sheet-closed')
  })
  await w.step('go home and wait for the word that it is ready', async () => {
    await page.goto(BASE + '/')
    await page.waitForTimeout(1500)
    await w.shot('home-while-saving')
    await w.layout('home while saving')
    await expect
      .poll(
        async () =>
          ((await api(page, '/jobs')) as any).jobs?.find?.((j: any) => j.kind === 'export')
            ?.status ??
          ((await api(page, '/jobs')) as any).find?.((j: any) => j.kind === 'export')?.status,
        { timeout: 600_000 },
      )
      .toBe('done')
    await page.waitForTimeout(1500)
    await w.shot('home-saved')
  })
  await w.step('come back by the notification', async () => {
    await page.goto(`${BASE}/p/${id}`)
    await page.waitForTimeout(3000)
    await w.shot('from-notification')
  })
  await w.step('come back by the list', async () => {
    await page.goto(`${BASE}/exports`)
    await expect(page.getByTestId('exports')).toBeVisible()
    await page.waitForTimeout(1500)
    await w.shot('list')
    await w.layout('list of videos')
  })
  await share(page, w)
  await page.goto(`${BASE}/p/${id}`)
  await expect(page.getByTestId('editor')).toBeVisible()
  await ask(page, w, 'make it 5 seconds')
  await w.step('save, cancel, and save at once again', async () => {
    await page.getByTestId('export-open').click()
    await page.getByTestId('export-start').click()
    await page.waitForTimeout(3000)
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
    await page.waitForTimeout(400)
    await w.shot('cancelled')
    await page.getByTestId('export-start').click()
    await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 600_000 })
    await w.shot('saved-again')
  })
  await share(page, w)
})

test('journey 4: home, old reels, deleting, and the computer away', async ({ page, w, line }) => {
  await begin(page, w, stock(5), '5 s')
  await untilReady(page, w)
  await begin(page, w, stock(6, 6), '5 s')
  await untilReady(page, w)
  const cards = page.getByTestId('project-card')
  await w.step('continue the last reel', async () => {
    await page.goto(BASE + '/')
    await expect(cards.first()).toBeVisible()
    await w.shot('two-reels')
    await cards.first().getByRole('link').click()
    await expect(play(page)).toBeEnabled({ timeout: 60_000 })
    await w.shot('last')
  })
  await w.step('back to home by the button', async () => {
    await page
      .getByRole('link', { name: /home|back|projects/i })
      .or(page.getByRole('button', { name: /home|back|projects/i }))
      .first()
      .click()
    await expect(cards.first()).toBeVisible()
  })
  await w.step('open an old one', async () => {
    await cards.last().getByRole('link').click()
    await expect(play(page)).toBeEnabled({ timeout: 60_000 })
    w.log(await facts(page))
    await w.shot('old')
  })
  await w.step('delete one', async () => {
    await page.goto(BASE + '/')
    await expect(cards.first()).toBeVisible()
    const n = await cards.count()
    await cards
      .last()
      .getByRole('button', { name: /Options for/ })
      .click()
    await page.waitForTimeout(500)
    await w.shot('options')
    await w.layout('options of a reel')
    await page.getByRole('button', { name: 'Delete…' }).click()
    await page.waitForTimeout(500)
    await w.shot('delete')
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Delete/ })
      .last()
      .click()
    await expect(cards).toHaveCount(n - 1)
    await page.waitForTimeout(800)
    await w.shot('deleted')
  })
  await w.step('the computer goes away and comes back', async () => {
    line.cut(true)
    await page.waitForTimeout(15_000)
    await w.shot('away')
    await w.layout('away')
    await cards.first().getByRole('link').click()
    await page.waitForTimeout(6000)
    await w.shot('opened-while-away')
    line.cut(false)
    w.log('it is back')
    await expect(play(page)).toBeEnabled({ timeout: 60_000 })
    await w.shot('back')
  })
  await w.step('the app is opened while the computer is away', async () => {
    // (The page itself comes from the phone's store then; here it is there already.)
    line.cut(true)
    await page.waitForTimeout(1000)
    const ok = await page.reload({ timeout: 15_000 }).then(
      () => true,
      () => false,
    )
    w.log(ok ? 'page there' : 'no page without the worker: cannot be looked at here')
    line.cut(false)
  })
})

/** Every button of a page once, each on a fresh page. */
const sweep = async (page: Page, w: Watch, where: string, open: () => Promise<unknown>) => {
  await open()
  await page.waitForTimeout(1500)
  await w.shot(where)
  await w.layout(where)
  const list = () =>
    page.evaluate(() => {
      const out: string[] = []
      const all = [
        ...document.querySelectorAll<HTMLElement>(
          'button, a[href], [role=button], [role=radio], [role=tab], [role=switch], input[type=checkbox], select',
        ),
      ]
      const count = new Map<string, number>()
      for (const e of all) {
        const r = e.getBoundingClientRect()
        const s = getComputedStyle(e)
        if (
          !r.width ||
          !r.height ||
          s.visibility === 'hidden' ||
          (e as HTMLButtonElement).disabled ||
          e.closest('[aria-hidden=true], [inert]')
        )
          continue
        // Behind a sheet: not for a finger.
        const sheet = [...document.querySelectorAll('[role=dialog]')].at(-1)
        if (sheet && !sheet.contains(e)) continue
        const name = (
          e.getAttribute('aria-label') ||
          e.innerText ||
          e.getAttribute('data-testid') ||
          e.tagName
        )
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 60)
        const n = count.get(name) ?? 0
        count.set(name, n + 1)
        e.dataset.journey = `${name}#${n}`
        // Of a row of the same things two are enough.
        if (n < 2) out.push(`${name}#${n}`)
      }
      return out
    })
  const names = (await list()).slice(0, 70)
  w.log(`${where}: ${names.length} buttons`)
  for (const name of names) {
    await open()
    await page.waitForTimeout(900)
    await list()
    const b = page.locator(`[data-journey=${JSON.stringify(name)}]`)
    if (!(await b.count())) {
      w.log(`${where}: ${name} is not there any more`)
      continue
    }
    let chooser = false
    page.once('filechooser', () => (chooser = true))
    let asked = 0
    const count = () => asked++
    page.on('request', count)
    const url = page.url()
    await page.evaluate(() => {
      const x = window as any
      x.__changes = 0
      x.__m?.disconnect()
      x.__m = new MutationObserver((l) => (x.__changes += l.length))
      x.__m.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      })
    })
    const from = Date.now()
    const ok = await b
      .first()
      .click({ timeout: 6000 })
      .then(
        () => true,
        (e: Error) => {
          w.fault(
            `${where}: ${name} cannot be tapped: ${
              e.message
                .split('\n')
                .find((l) => /intercepts|outside|not stable|not visible/.test(l))
                ?.trim() ?? 'time is up'
            }`,
          )
          return false
        },
      )
    await page.waitForTimeout(900)
    const changes = await page.evaluate(() => (window as any).__changes ?? 1).catch(() => 1)
    if (ok && !chooser && page.url() === url && !changes && !asked) {
      const on = await b
        .first()
        .getAttribute('aria-checked')
        .catch(() => null)
      if (on !== 'true') w.fault(`${where}: ${name} does nothing`)
    }
    page.off('request', count)
    if (Date.now() - from > 5000) w.log(`${where}: ${name} took ${Date.now() - from} ms`)
    const empty = await page.evaluate(() => !document.body.innerText.trim()).catch(() => false)
    if (empty) w.fault(`${where}: the page is empty after ${name}`)
    if (page.url() !== url || changes > 5) await w.layout(`${where} after ${name}`)
  }
}

test('journey 5: every button once', async ({ page, w }) => {
  await begin(page, w, stock(6), '5 s')
  await untilReady(page, w)
  const url = page.url()
  await sweep(page, w, 'home', () => page.goto(BASE + '/'))
  await sweep(page, w, 'editor', () => page.goto(url))
  await sweep(page, w, 'save sheet', async () => {
    await page.goto(url)
    await page.getByTestId('export-open').click()
  })
  await sweep(page, w, 'new reel sheet', async () => {
    await page.goto(BASE + '/')
    await page.getByTestId('auto-edit').click()
    await page.getByTestId('autoedit-clips').setInputFiles(stock(3))
  })
  await sweep(page, w, 'trending', () => page.goto(BASE + '/trending'))
  await sweep(page, w, 'videos', () => page.goto(BASE + '/exports'))
  await sweep(page, w, 'settings', () => page.goto(BASE + '/settings'))
})

/** The saved video itself, to be looked at afterwards. */
const keep = async (page: Page, w: Watch, name: string) => {
  const jobs = (await api(page, `/jobs?projectId=${idOf(page)}`)) as any
  const list = (jobs.jobs ?? jobs) as any[]
  const job = list.filter((j) => j.kind === 'export' && j.status === 'done').at(-1)
  if (!job) return w.fault('no saved video to look at')
  const res = await page.request.get(`${BASE}/api/exports/${job.id}/file`)
  writeFileSync(path.join(OUT, `${name}.mp4`), await res.body())
  w.log(`saved video: ${res.status()}, ${((await res.body()).length / 1e6).toFixed(1)} MB`)
}

test('journey 10: the app is closed while the edit is made', async ({ page, w }) => {
  await begin(page, w, files14())
  await w.step('all is sent and the edit has begun', () =>
    expect
      .poll(async () => (await made(page)).state, { timeout: 120_000, intervals: [100] })
      .toBe('working'),
  )
  await closeApp(page, w, 60_000)
  const now = await made(page)
  w.log(`the reel is ${now.state} as the app is opened: ${await facts(page)}`)
  if (now.state !== 'ready') w.fault('it was not made while the app was closed')
  await untilReady(page, w)
  await watchIt(page, w)
  await save(page, w)
  await share(page, w)
})

test('journey 11: a handmade look with a video', async ({ page, w }) => {
  await begin(page, w, [...stock(9), clip()], '15 s')
  await untilReady(page, w)
  w.log(`reel: ${await facts(page)}`)
  await ask(page, w, 'a handmade reel')
  await page.waitForTimeout(3000)
  const p = await reel(page)
  const clips = p.tracks.flatMap((t: any) => t.clips.map((c: any) => [t.kind, c] as const))
  w.log(
    `video in it: ${
      clips
        .filter(([, c]: any) => c.type === 'video')
        .map(
          ([k, c]: any) =>
            `${k} ${(c.start / 1e6).toFixed(2)}+${(c.duration / 1e6).toFixed(2)}`,
        )
        .join() || 'NONE'
    }`,
  )
  await page.keyboard.press('Home').catch(() => undefined)
  await play(page).click()
  for (let i = 1; i <= 7; i++) {
    await page.waitForTimeout(1900)
    await w.shot(`handmade-${i}`)
  }
  await page.waitForTimeout(4000)
  await save(page, w)
  await share(page, w)
  await keep(page, w, 'handmade')
})

const texts = async (page: Page) =>
  (await reel(page)).tracks
    .flatMap((t: any) => t.clips)
    .filter((c: any) => c.type === 'text')
    .map((c: any) => c.text)
/** One message, and the answer to it; nothing is a fault by itself here: it is read afterwards. */
const say = async (page: Page, w: Watch, words: string, wait = true) => {
  await w.step(`say "${words}"`, async () => {
    const before = await page.getByTestId('chat-reply').count()
    const was = JSON.stringify((await reel(page)).tracks)
    await page.getByTestId('chat-input').fill(words)
    await page.getByTestId('chat-send').click()
    if (!wait) return
    await expect
      .poll(() => page.getByTestId('chat-reply').count(), { timeout: 240_000 })
      .toBeGreaterThan(before)
    await expect(page.getByTestId('chat-busy')).toBeHidden({ timeout: 240_000 })
    await page.waitForTimeout(2000)
    const now = JSON.stringify((await reel(page)).tracks)
    w.log(
      `ANSWER "${words}" => ${(await page.getByTestId('chat-reply').last().innerText()).replace(/\s*\n\s*/g, ' | ')}`,
    )
    w.log(
      `REEL ${now === was ? 'UNCHANGED' : 'changed'}: ${await facts(page)}; texts ${JSON.stringify(await texts(page))}`,
    )
    if (!(await play(page).isEnabled())) w.fault('Play cannot be tapped after the answer')
  })
  await w.shot(words.replace(/\W+/g, '-').slice(0, 30))
}

test('journey 12: the changes a person asks for', async ({ page, w }) => {
  await begin(page, w, files14())
  await untilReady(page, w)
  w.log(`reel: ${await facts(page)}; texts ${JSON.stringify(await texts(page))}`)
  for (const a of [
    'make it 5 seconds',
    'undo that',
    'another song',
    'more creative',
    'remove the text',
    'add a title that says Summer in Rome',
    'remove the text',
    'remove the music',
    'add music',
    'make it longer',
    'make it 15 seconds',
    'faster',
    'slower',
    'make it brighter',
    'black and white',
    'undo that',
    'put the video first',
    'a calmer song',
    'more creative',
    'no text please and a new song',
    'I do not like it, try something else',
    'give me something completely different',
    'can you make the photos stay longer',
    'use a collage style',
    'remove the last photo',
    'undo everything',
  ])
    await say(page, w, a)
  await watchIt(page, w)
  await save(page, w)
  await share(page, w)
  await keep(page, w, 'talked')
})

test('journey 13: two reels at once', async ({ page, w }) => {
  await begin(page, w, files14())
  const one = page.url()
  await page.waitForTimeout(1500)
  await begin(page, w, stock(8, 6), '5 s')
  const two = page.url()
  if (one === two) w.fault('the second one took the place of the first')
  await page.waitForTimeout(1500)
  await page.goto(BASE + '/')
  await page.waitForTimeout(1500)
  await w.shot('home-two-at-once')
  await w.layout('home, two at once')
  await page.goto(two)
  await untilReady(page, w)
  w.log(`second: ${await facts(page)}`)
  await w.shot('second')
  await w.step('save the second while the first is made', async () => {
    await page.getByTestId('export-open').click()
    await page.getByTestId('export-start').click()
    await page.waitForTimeout(1500)
  })
  await page.goto(one)
  await untilReady(page, w)
  w.log(`first: ${await facts(page)}`)
  await w.shot('first')
  await save(page, w, 'first-saved')
  await page.goto(BASE + '/exports')
  await page.waitForTimeout(2500)
  await w.shot('both-saved')
  await w.layout('videos, two of them')
  // A saved reel is deleted, and one that is being made.
  await begin(page, w, stock(10, 3), '15 s')
  await page.goto(BASE + '/')
  await page.waitForTimeout(1500)
  const cards = page.getByTestId('project-card')
  await w.shot('before-delete')
  await w.step('delete the one that is being made', async () => {
    const n = await cards.count()
    await cards
      .first()
      .getByRole('button', { name: /Options for/ })
      .click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: 'Delete…' }).click()
    await page.waitForTimeout(400)
    await w.shot('delete-asked')
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Delete/ })
      .last()
      .click()
    await expect(cards).toHaveCount(n - 1)
    await page.waitForTimeout(12_000)
    await w.shot('delete-later')
    if ((await cards.count()) !== n - 1) w.fault('the deleted reel is there again')
    await page.goto(BASE + '/exports')
    await page.waitForTimeout(1500)
    await w.shot('videos-after-delete')
  })
})

test('journey 14: the app is closed at every step', async ({ page, w }) => {
  await w.step('photos chosen, not started', async () => {
    await page.goto(BASE + '/')
    await page.getByTestId('auto-edit').click()
    await page.getByTestId('autoedit-clips').setInputFiles(stock(8))
    await page.waitForTimeout(1500)
    await closeApp(page, w, 4000)
    await page.waitForTimeout(3000)
    await w.shot('chosen-back')
    await w.layout('chosen, back')
  })
  await begin(page, w, stock(10), '10 s')
  await closeApp(page, w, 3000)
  await page.waitForTimeout(3000)
  await w.shot('started-back')
  await w.layout('started, back')
  w.log(JSON.stringify(await made(page)).slice(0, 600))
  const again = page.getByTestId('import-again')
  if (await again.count())
    await w.step('pick the missing ones again', () => again.setInputFiles(stock(10)))
  await untilReady(page, w)
  w.log(`reel: ${await facts(page)}`)
  for (const [words, ms] of [
    ['more creative', 400],
    ['another song', 1500],
    ['make it 5 seconds', 100],
  ] as const) {
    const replies = await page.getByTestId('chat-reply').count()
    await say(page, w, words, false)
    await page.waitForTimeout(ms)
    await closeApp(page, w, 5000)
    await w.step(`"${words}" is answered after all`, async () => {
      await expect
        .poll(() => page.getByTestId('chat-reply').count(), { timeout: 60_000 })
        .toBeGreaterThan(replies)
      await page.waitForTimeout(1500)
      w.log(
        `ANSWER ${(await page.getByTestId('chat-reply').last().innerText()).replace(/\s*\n\s*/g, ' | ')}`,
      )
      w.log(`reel: ${await facts(page)}`)
    })
    await w.shot(`closed-in-${words.replace(/\W+/g, '-')}`)
  }
  await w.step('closed while it is saved', async () => {
    await page.getByTestId('export-open').click()
    await page.getByTestId('export-start').click()
    await page.waitForTimeout(1500)
    await closeApp(page, w, 5000)
    await page.waitForTimeout(3000)
    await w.shot('saving-back')
    await w.layout('saving, back')
    await page.waitForTimeout(25_000)
    await w.shot('saved-back')
    await page.getByTestId('export-open').click()
    await page.waitForTimeout(1500)
    await w.shot('saved-sheet')
    await w.layout('saved, the sheet')
  })
  await page.goto(BASE + '/exports')
  await page.waitForTimeout(1500)
  await w.shot('videos')
})

test('journey 15: no connection at every step', async ({ page, w, line }) => {
  await begin(page, w, stock(8), '10 s')
  await untilReady(page, w)
  await w.step('a wish without a connection', async () => {
    line.cut(true)
    await page.waitForTimeout(3000)
    await page.getByTestId('chat-input').fill('more creative')
    await page.getByTestId('chat-send').click()
    await page.waitForTimeout(12_000)
    await w.shot('wish-no-line')
    await w.layout('wish, no line')
    line.cut(false)
    await page.waitForTimeout(12_000)
    await w.shot('wish-line-back')
    w.log(
      `ANSWER ${(await page.getByTestId('chat-reply').allInnerTexts()).join(' || ').replace(/\s*\n\s*/g, ' | ')}`,
    )
    w.log(`reel: ${await facts(page)}`)
  })
  await w.step('saving begun without a connection', async () => {
    line.cut(true)
    await page.waitForTimeout(3000)
    await page.getByTestId('export-open').click()
    await page.waitForTimeout(800)
    await w.shot('sheet-no-line')
    await page
      .getByTestId('export-start')
      .click({ timeout: 4000 })
      .catch(() => w.log('Export cannot be tapped'))
    await page.waitForTimeout(8000)
    await w.shot('saving-no-line')
    await w.layout('saving, no line')
    line.cut(false)
    await page.waitForTimeout(10_000)
    await w.shot('saving-line-back')
  })
  await page.goto(BASE + '/')
  await page.waitForTimeout(2000)
  await w.step('a new reel without a connection', async () => {
    line.cut(true)
    await page.waitForTimeout(3000)
    await w.shot('home-no-line')
    await page.getByTestId('auto-edit').click()
    await page.getByTestId('autoedit-clips').setInputFiles(stock(6, 8))
    await page.waitForTimeout(1500)
    await w.shot('chosen-no-line')
    await page
      .getByTestId('autoedit-start')
      .click({ timeout: 4000 })
      .catch(() => w.log('Start cannot be tapped'))
    await page.waitForTimeout(8000)
    await w.shot('started-no-line')
    await w.layout('started, no line')
    line.cut(false)
    await page.waitForTimeout(8000)
    await w.shot('started-line-back')
    w.log(page.url())
  })
  if (idOf(page)) await untilReady(page, w)
  await page.goto(BASE + '/')
  await page.waitForTimeout(1500)
  await w.step('delete without a connection', async () => {
    const cards = page.getByTestId('project-card')
    line.cut(true)
    await page.waitForTimeout(3000)
    await cards
      .first()
      .getByRole('button', { name: /Options for/ })
      .click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: 'Delete…' }).click()
    await page.waitForTimeout(400)
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Delete/ })
      .last()
      .click()
    await page.waitForTimeout(5000)
    await w.shot('delete-no-line')
    line.cut(false)
    await page.waitForTimeout(6000)
    await w.shot('delete-line-back')
  })
})
