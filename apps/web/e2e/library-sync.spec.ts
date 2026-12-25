/** The list of all media is megabytes after a year: a device downloads it once. */
import { expect, test } from './fixtures.ts'

test('the library is sent once, then only what changed in it', async ({ pairedPage: page }) => {
  await page.goto('/')
  const list = () => page.waitForResponse((r) => new URL(r.url()).pathname === '/api/assets')
  const first = list()
  await page.getByTestId('home-library').click()
  expect(Array.isArray(await (await first).json())).toBe(true)
  // The app is put away: what it knows is written down.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(500)

  await page.reload()
  const again = list()
  await page.getByTestId('home-library').click()
  const answer = (await (await again).json()) as { changed: unknown[]; removed: unknown[] }
  expect(answer.changed).toEqual([])
  expect(answer.removed).toEqual([])
})
