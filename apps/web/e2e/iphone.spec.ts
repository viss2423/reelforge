/**
 * The installed app on an iPhone 17 Pro Max (440×956 at 3x), against the real server.
 *
 * Playwright's WebKit has no on-screen keyboard, share sheet or safe areas, so the first two
 * are stood in for the way iOS reports them: the visual viewport shrinks while `innerHeight`
 * stays, and `navigator.share` refuses a tap that is too old.
 */
import type { Page } from '@playwright/test'
import { createProject, expect, test } from './fixtures.ts'
import { openTool } from './dock.ts'

test.use({ viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, serviceWorkers: 'block' })
test.skip(({ browserName, isMobile }) => browserName !== 'webkit' || !isMobile, 'iPhone only')

const KEYBOARD_TOP = 560

const fakeKeyboard = (page: Page) =>
  page.addInitScript(() => {
    const vv = Object.assign(new EventTarget(), { offsetTop: 0, scale: 1, height: innerHeight })
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
  })
const keyboard = (page: Page, height: number) =>
  page.evaluate((h) => {
    const vv = window.visualViewport as unknown as EventTarget & { height: number }
    vv.height = h
    vv.dispatchEvent(new Event('resize'))
  }, height)

const bottom = async (page: Page, testId: string) => {
  const b = await page.getByTestId(testId).boundingBox()
  return b ? b.y + b.height : Number.NaN
}

test('the keyboard leaves the field, the picture and the header in view', async ({
  pairedPage: page,
}) => {
  await fakeKeyboard(page)
  await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await page.getByTestId('chat-input').click()
  await keyboard(page, KEYBOARD_TOP)
  await expect.poll(() => bottom(page, 'chat-input')).toBeLessThanOrEqual(KEYBOARD_TOP)
  await expect(page.getByTestId('export-open')).toBeInViewport()
  expect((await page.getByTestId('preview-canvas').boundingBox())!.height).toBeGreaterThan(80)

  // Dismissed: the whole screen again, even if iOS still reports the old viewport.
  await page.getByTestId('chat-input').blur()
  await expect.poll(() => bottom(page, 'editor')).toBe(956)

  // A sheet's field and its actions stay above the keyboard too.
  await page.getByRole('radio', { name: 'Pro', exact: true }).click()
  await openTool(page, 'text')
  await page.getByRole('textbox').first().click()
  await keyboard(page, KEYBOARD_TOP)
  await expect.poll(() => bottom(page, 'dock-panel')).toBeLessThanOrEqual(KEYBOARD_TOP)
})

test('full screen covers the timeline controls', async ({ pairedPage: page }) => {
  await createProject(page)
  const options = page.getByTestId('timeline-options')
  const at = (await options.boundingBox())!
  await page.getByRole('button', { name: 'Full screen' }).click()
  await expect(page.getByRole('button', { name: 'Exit full screen' })).toBeVisible()
  expect(
    await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('[data-testid="timeline-options"]'),
      [at.x + at.width / 2, at.y + at.height / 2],
    ),
  ).toBe(false)
})

test('a slow export still reaches the share sheet, with one more tap', async ({
  pairedPage: page,
}) => {
  await page.addInitScript(() => {
    let tapped = 0
    const shared: string[] = []
    addEventListener('click', () => (tapped = performance.now()), true)
    Object.assign(globalThis, { __shared: shared })
    navigator.canShare = () => true
    navigator.share = async (data?: ShareData) => {
      if (performance.now() - tapped > 400) throw new DOMException('Expired', 'NotAllowedError')
      shared.push(data?.files?.[0]?.name ?? '')
    }
  })
  let downloads = 0
  await page.route('**/api/jobs*', (r) =>
    r.fulfill({
      json: [
        {
          id: 'j_slowexport',
          kind: 'export',
          status: 'done',
          progress: 1,
          createdAt: new Date().toISOString(),
          result: { size: 200 * 1024 * 1024, duration: 60_000_000 },
        },
      ],
    }),
  )
  await page.route('**/j_slowexport/file*', async (r) => {
    if (r.request().resourceType() !== 'fetch') return r.abort()
    downloads++
    await new Promise((done) => setTimeout(done, 900))
    await r.fulfill({ contentType: 'video/mp4', body: 'video' })
  })
  await page.goto('/exports')
  const share = page.getByTestId('export-share')
  await expect(share).toHaveText('Save or share')
  await share.click()
  await expect(share).toHaveText('Ready. Tap to open')
  await share.click()
  await expect
    .poll(() => page.evaluate(() => (globalThis as { __shared?: string[] }).__shared?.length))
    .toBe(1)
  expect(downloads).toBe(1)
})

test('fields are never small enough for iOS to zoom, and large ones stay large', async ({
  page,
}) => {
  const size = (selector: string) =>
    page.locator(selector).evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))
  // The browser runs on the host, which pairs without a code: take the phone's path.
  await page.route('**/api/pair/local', (r) => r.fulfill({ status: 403, json: { error: 'off' } }))
  await page.goto('/pair')
  expect(await size('#pair-code')).toBeGreaterThanOrEqual(24)
  // Every small text class, and a field with none.
  const small = await page.evaluate(() =>
    ['text-body', 'text-small', 'text-sm', 'text-xs', 'text-label', ''].map((c) => {
      const el = document.body.appendChild(document.createElement('input'))
      el.className = c
      const px = Number.parseFloat(getComputedStyle(el).fontSize)
      el.remove()
      return px
    }),
  )
  expect(Math.min(...small)).toBeGreaterThanOrEqual(16)
})
