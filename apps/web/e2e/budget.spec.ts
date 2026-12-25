/**
 * What the app may cost a phone, in things that come out the same on every computer: bytes of
 * script and requests, not seconds. A limit is about a fifth above what it takes today; when one
 * is hit, look for what came along before raising it.
 */
import type { Page } from '@playwright/test'
import { createProject, expect, test } from './fixtures.ts'

// It would answer for the app's files (and hide them from the test).
test.use({ serviceWorkers: 'block' })

const KB = 1024
const HOME_KB = 1
const HOME_REQUESTS = 1
const EDITOR_KB = 1

/** Scripts (KB, unpacked: what the phone has to read) and requests to the host from here on. */
const count = (page: Page) => {
  const scripts: Promise<number>[] = []
  const api: string[] = []
  page.on('response', (res) => {
    const { pathname } = new URL(res.url())
    if (pathname.endsWith('.js') && res.status() === 200)
      scripts.push(res.body().then((b) => b.length / KB))
    else if (/^\/api\/(?!packs\/files|assets\/.)/.test(pathname)) api.push(pathname)
  })
  return {
    api,
    scriptKb: async () => {
      const sizes = await Promise.all(scripts)
      return Math.round(sizes.reduce((a, b) => a + b, 0))
    },
  }
}

test('Home and the editor stay within their budget', async ({ pairedPage: page }) => {
  await createProject(page)
  const cost = count(page)
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  const home = await cost.scriptKb()
  console.log('HOME', home, cost.api)
  expect(home, 'KB of script for Home').toBeGreaterThan(100)
  expect.soft(home, 'KB of script for Home').toBeLessThan(HOME_KB)
  expect.soft(cost.api.length, cost.api.join(' ')).toBeLessThanOrEqual(HOME_REQUESTS)
  // The list of all media is for whoever opens it.
  expect.soft(cost.api).not.toContain('/api/assets')

  await page.getByRole('button', { name: 'New project' }).click()
  await expect(page.getByTestId('editor')).toBeVisible()
  await page.waitForLoadState('networkidle')
  console.log('EDITOR', (await cost.scriptKb()) - home)
  expect((await cost.scriptKb()) - home, 'KB of script for the editor').toBeLessThan(EDITOR_KB)
})
