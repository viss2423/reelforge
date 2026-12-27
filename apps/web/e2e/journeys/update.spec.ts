/** An update of the app while a reel is being saved: what the phone says, and what comes of it. */
import { test as base, expect, type Page } from '@playwright/test'
import { HTTPS_PORT } from '../env.ts'
import { BASE, Line, pair, stock, Watch } from './kit.ts'

const test = base.extend<{ w: Watch }>({
  w: async ({ page, context }, use) => {
    const line = new Line()
    const w = new Watch('7', page)
    await pair(context, page)
    await w.start()
    await use(w)
    line.close()
  },
})
const HOST = `https://localhost:${HTTPS_PORT}`
const get = async (page: Page, path: string) =>
  (await (await page.request.get(`${HOST}/api${path}`, { timeout: 5000 })).json()) as any

/** Which process answers, and for how long none did. */
const watchHost = (page: Page, w: Watch) => {
  let pid = 0
  let gone = 0
  let on = true
  void (async () => {
    while (on) {
      const s = await get(page, '/admin/status').catch(() => undefined)
      if (!s) gone ||= Date.now()
      else {
        if (gone) w.log(`HOST away for ${((Date.now() - gone) / 1000).toFixed(1)} s`)
        if (pid && s.pid !== pid) w.log('HOST the new version answers')
        pid = s.pid
        gone = 0
      }
      await new Promise((r) => setTimeout(r, 100))
    }
  })()
  return () => (on = false)
}
const update = async (page: Page, w: Watch, ifIdle: boolean) => {
  const res = await page.request.post(`${HOST}/api/admin/restart`, { data: { ifIdle } })
  w.log(`UPDATE asked for (${ifIdle ? 'when nothing runs' : 'at once'}): ${res.status()}`)
}

/** `quality` differs each time: a save of the same is there already. */
const save = async (page: Page, w: Watch, quality: string, during: () => Promise<unknown>) => {
  await page.getByTestId('export-open').click()
  const again = page.getByRole('button', { name: 'New export' })
  await page.waitForTimeout(800)
  if (await again.isVisible()) await again.click()
  await page.getByRole('radio', { name: quality, exact: true }).click()
  await page.getByRole('radio', { name: '60', exact: true }).click()
  await page.getByTestId('export-start').click()
  await during()
  const from = Date.now()
  await expect(
    page.getByTestId('export-done').or(page.getByTestId('export-failed')).first(),
  ).toBeVisible({ timeout: 600_000 })
  w.log(
    `${(await page.getByTestId('export-failed').isVisible()) ? 'FAILED' : 'SAVED'} ${((Date.now() - from) / 1000).toFixed(1)} s after`,
  )
  await page.keyboard.press('Escape')
  await page.waitForTimeout(3000)
}

test('journey 7: the app is updated while a reel is saved', async ({ page, w }) => {
  await page.goto(BASE + '/')
  await page.getByTestId('auto-edit').click()
  await page.getByTestId('autoedit-clips').setInputFiles(stock(12))
  await page.waitForTimeout(700)
  await page.getByRole('radio', { name: '15 s', exact: true }).click()
  await page.getByTestId('autoedit-start').click()
  await expect(page.getByTestId('play-toggle').first()).toBeEnabled({ timeout: 300_000 })
  await page.waitForTimeout(6000)
  const stop = watchHost(page, w)
  const before = await get(page, '/admin/status')
  await update(page, w, true)
  await expect
    .poll(async () => (await get(page, '/admin/status').catch(() => before)).pid, { timeout: 120_000 })
    .not.toBe(before.pid)
  w.log('KEEPER changes versions when nothing runs')
  await page.waitForTimeout(8000)
  const part = async (name: string, f: () => Promise<unknown>) => {
    w.log(`==== ${name}`)
    await w.step(name, f)
    await page.waitForTimeout(8000)
  }
  await part('an update as it comes: it waits for the save', () =>
    save(page, w, '1080p', async () => {
      await page.waitForTimeout(3000)
      await update(page, w, true)
    }),
  )
  await part('an update that does not wait', () =>
    save(page, w, '2K', async () => {
      await page.waitForTimeout(4000)
      await update(page, w, false)
    }),
  )
  await part('two updates that do not wait', () =>
    save(page, w, '4K', async () => {
      await page.waitForTimeout(3000)
      await update(page, w, false)
      await page.waitForTimeout(15_000)
      await update(page, w, false)
    }),
  )
  await part('Export is tapped while the new version takes over', async () => {
    await page.getByTestId('export-open').click()
    await page.waitForTimeout(800)
    const again = page.getByRole('button', { name: 'New export' })
    if (await again.isVisible()) await again.click()
    await page.getByRole('radio', { name: '720p', exact: true }).click()
    await update(page, w, false)
    // The moment nobody answers.
    for (let i = 0; i < 600; i++) {
      if (!(await get(page, '/admin/status').catch(() => undefined))) break
      await page.waitForTimeout(20)
    }
    w.log('TAPPED')
    await page.getByTestId('export-start').click()
    await expect(
      page.getByTestId('export-done').or(page.getByTestId('export-failed')).first(),
    ).toBeVisible({ timeout: 120_000 })
    await w.shot('tapped')
  })
  stop()
})
