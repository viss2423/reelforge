/**
 * A new build reaches an open app by itself: the host starts serving another service worker,
 * Home reloads into it untouched, the editor keeps the page until the user goes back Home.
 * Chromium only: the updating is the browser's own service-worker machinery.
 */
import { appendFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { E2E_WEB_DIST, softwareGl } from './env.ts'
import { createProject, expect, test } from './fixtures.ts'

type Marked = typeof globalThis & { rfSamePage?: boolean }

/** What a deploy does to the installed app: `sw.js` is no longer the same file. */
const deploy = () => appendFile(path.join(E2E_WEB_DIST, 'sw.js'), `\n// deploy ${Date.now()}\n`)

const controlled = (page: Page) =>
  page.waitForFunction(() => !!navigator.serviceWorker?.controller, undefined, { timeout: 30_000 })

const mark = (page: Page) =>
  page.evaluate(() => {
    ;(globalThis as Marked).rfSamePage = true
  })
const samePage = (page: Page) => page.evaluate(() => (globalThis as Marked).rfSamePage === true)

/** The app looks for a new build whenever it comes back to the foreground. */
const foreground = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

// `ignoreHTTPSErrors` does not cover service-worker scripts; the browser flag does.
test.use({
  launchOptions: async ({ browserName }, use) => {
    const args = softwareGl.launchOptions?.args ?? []
    await use(browserName === 'chromium' ? { args: [...args, '--ignore-certificate-errors'] } : {})
  },
})

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'exercises the service worker in Chromium')
})

test('Home moves to a new build without a tap', async ({ pairedPage: page }) => {
  await page.goto('/')
  await controlled(page)
  await mark(page)
  await deploy()
  await foreground(page)
  await expect.poll(() => samePage(page).catch(() => true), { timeout: 40_000 }).toBe(false)
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible()
  await controlled(page)
})

test('the editor is never reloaded; the update applies back on Home', async ({
  pairedPage: page,
}) => {
  await createProject(page)
  await controlled(page)
  await mark(page)
  await deploy()
  await foreground(page)
  await expect(page.getByText('Update available')).toBeVisible({ timeout: 30_000 })
  // Longer than the quiet time after which Home would reload.
  await page.waitForTimeout(8_000)
  expect(await samePage(page)).toBe(true)
  await expect(page.getByTestId('editor')).toBeVisible()

  await page.evaluate(() => {
    history.pushState(null, '', '/')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible()
  await page.keyboard.press('Shift')
  await expect.poll(() => samePage(page).catch(() => true), { timeout: 40_000 }).toBe(false)
})

test('Reload works in the session that installed the app', async ({ pairedPage: page }) => {
  await createProject(page)
  await controlled(page)
  await mark(page)
  await deploy()
  await foreground(page)
  await page.getByRole('button', { name: 'Reload' }).click({ timeout: 30_000 })
  await expect.poll(() => samePage(page).catch(() => true), { timeout: 20_000 }).toBe(false)
  await expect(page.getByTestId('editor')).toBeVisible()
})
