/**
 * What a start costs over a slow link, counted in round trips instead of seconds: requests are
 * held, and the test checks what is on the screen, or already asked for, without their answers.
 */
import type { Page, Route } from '@playwright/test'
import { createProject, expect, test } from './fixtures.ts'

// The service worker would answer for the app's files (and hide them from the test).
test.use({ serviceWorkers: 'block' })

/** Holds every request whose path matches until `release`; `asked` lists them as they come. */
const hold = async (page: Page, pattern: RegExp) => {
  const asked: string[] = []
  const held: Route[] = []
  let open = false
  const matches = (url: URL) => pattern.test(url.pathname)
  await page.route(matches, async (route) => {
    asked.push(new URL(route.request().url()).pathname)
    if (open) await route.continue()
    else held.push(route)
  })
  return {
    asked,
    release: async () => {
      open = true
      await Promise.all(held.splice(0).map((r) => r.continue().catch(() => undefined)))
    },
  }
}

const cacheKeys = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('reelforge')
        open.onerror = () => reject(open.error ?? new Error('open failed'))
        open.onsuccess = () => {
          const all = open.result.transaction('cache').objectStore('cache').getAllKeys()
          all.onsuccess = () => {
            open.result.close()
            resolve(all.result.map(String))
          }
        }
      }),
  )

/** The project's card on Home; an empty project waits behind "Show all". */
const cardOf = async (page: Page, id: string) => {
  const card = page.locator(`a[href="/p/${id}"]`).first()
  const all = page.getByRole('button', { name: /^Show all/ })
  await expect(card.or(all).first()).toBeVisible()
  if (!(await card.isVisible())) await all.click()
  await expect(card).toBeVisible()
  return card
}

test('Home and the list of projects are asked for in the same round trip', async ({
  pairedPage: page,
}) => {
  const home = await hold(page, /\/assets\/HomeScreen-/)
  const api = await hold(page, /^\/api\/projects$/)
  await page.goto('/', { waitUntil: 'commit' })
  await expect.poll(() => home.asked.length).toBeGreaterThan(0)
  await expect.poll(() => api.asked).toEqual(['/api/projects'])
  await home.release()
  await api.release()
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible()
})

test('a known project opens without waiting for the host, then follows it', async ({
  pairedPage: page,
}) => {
  const id = await createProject(page)
  await expect.poll(() => cacheKeys(page)).toContain(`project:${id}`)
  await page.goto('/')
  await cardOf(page, id)
  // The list on this device has the project (written with a short delay).
  await expect.poll(() => page.evaluate(() => localStorage.getItem('rf.home') ?? '')).toContain(id)
  await page.waitForTimeout(1_500)

  // No answer to anything from here on: Home, then the editor.
  const api = await hold(page, /^\/api\//)
  // Not for its `load`: the reels are there so early that their pictures belong to it.
  await page.reload({ waitUntil: 'commit' })
  await (await cardOf(page, id)).click()
  await expect(page.getByTestId('editor')).toBeVisible()
  expect(api.asked.filter((p) => p === `/api/projects/${id}`)).toHaveLength(1)

  // Meanwhile it was deleted on another device.
  await page.request.delete(`/api/projects/${id}`)
  await api.release()
  await expect(page.getByText('This reel is gone')).toBeVisible()
})

test('a tap asks for the project and the editor at once', async ({ pairedPage: page }) => {
  const id = await createProject(page)
  await page.goto('/')
  const card = await cardOf(page, id)
  const project = await hold(page, new RegExp(`^/api/projects/${id}$`))
  await card.click()
  await expect.poll(() => project.asked).toHaveLength(1)
  await project.release()
  await expect(page.getByTestId('editor')).toBeVisible()
  // The answer to the tap is the one the editor uses.
  expect(project.asked).toHaveLength(1)
})

test('an unpaired device keeps nothing of the host', async ({ pairedPage: page }) => {
  const id = await createProject(page)
  await expect.poll(() => cacheKeys(page)).toContain(`project:${id}`)
  await page.route('**/api/pair/local', (r) => r.fulfill({ status: 403, json: {} }))
  await page.route('**/api/projects', (r) => r.fulfill({ status: 401, json: {} }))
  await page.goto('/')
  await expect(page).toHaveURL(/\/pair/)
  await expect.poll(() => cacheKeys(page)).toEqual([])
})
