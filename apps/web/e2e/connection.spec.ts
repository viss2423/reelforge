/**
 * Remote diagnostics: the Connection check (healthy and over a simulated 300 ms link),
 * what the host shows in Settings → Devices, the plain-HTTP pairing page's certificate
 * step, and the app start over a slow link.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { HTTP_PORT } from './env.ts'

/** Adds `latencyMs` to every request (Chromium: CDP; elsewhere the spec is skipped). */
const slowLink = async (page: Page, latencyMs: number): Promise<void> => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: latencyMs,
    // ~2 Mb/s down, 1 Mb/s up: a relayed Tailscale path on mobile data.
    downloadThroughput: (2 * 1024 * 1024) / 8,
    uploadThroughput: (1 * 1024 * 1024) / 8,
  })
}

const status = (page: Page, id: string) => page.getByTestId(`check-${id}`)

test('the connection check runs every test, pinpoints the untrusted certificate and copies a report', async ({
  pairedPage: page,
  browserName,
}) => {
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
  await expect(page).toHaveURL(/\/connection$/)
  const headline = page.getByTestId('check-headline')
  await expect(headline).not.toHaveText(/Checking/, { timeout: 60_000 })
  for (const id of ['secure', 'paired', 'live', 'version', 'path'])
    await expect(status(page, id), id).toHaveAttribute('data-status', 'ok')
  // WebKit on Windows answers slowly even on loopback: only "not broken" is portable.
  await expect(status(page, 'api')).not.toHaveAttribute('data-status', 'fail')
  // The host sees this browser on loopback.
  await expect(status(page, 'path')).toContainText('This computer')
  await expect(status(page, 'upload')).toContainText('Mb/s')
  await expect(status(page, 'download')).toContainText('Mb/s')
  if (browserName === 'chromium') {
    // The test browser skips the certificate warning (ignoreHTTPSErrors) without trusting
    // the CA: exactly the phone that tapped "Proceed". Chrome then refuses the service
    // worker with an SSL error, and the check says so, with the fix.
    await expect(status(page, 'certificate')).toHaveAttribute('data-status', 'fail')
    await expect(status(page, 'certificate')).toContainText('How to fix')
    await expect(status(page, 'certificate')).toContainText('Open the pairing page')
    await expect(status(page, 'offline')).toHaveAttribute('data-status', 'fail')
  }

  await page.getByText('Show report').click()
  const report = page.getByLabel('Connection report')
  await expect(report).toHaveValue(/ReelForge connection check/)
  await expect(report).toHaveValue(/\[OK\] Live updates: Connected in \d+ ms\./)
})

test('Settings → Devices shows presence and how each device connects', async ({
  pairedPage: page,
}) => {
  // In-app navigation keeps the live connection of the app start open.
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible()
  await page.getByRole('link', { name: 'Settings' }).first().click()
  const mine = page.getByTestId('device-status').filter({ hasText: 'This device' }).first()
  await expect(mine).toContainText('Online now')
  await expect(mine).toContainText('This computer')
})

test('a slow link is reported as slow, with the fix', async ({ pairedPage: page, browserName }) => {
  test.skip(browserName !== 'chromium', 'network emulation needs CDP')
  await page.goto('/connection')
  await slowLink(page, 300)
  await page.getByRole('button', { name: 'Run again' }).click()
  await expect(page.getByTestId('check-headline')).not.toHaveText(/Checking/, { timeout: 90_000 })
  const api = status(page, 'api')
  await expect(api).toHaveAttribute('data-status', 'warn')
  await expect(api).toContainText(/Answers, but slowly: \d{3,} ms per request/)
  await expect(api).toContainText('How to fix')
})

test('the app starts from cache over a 300 ms link', async ({ pairedPage: page, browserName }) => {
  test.skip(browserName !== 'chromium', 'network emulation needs CDP')
  // Warm: service worker, precache and the persisted query cache.
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible()
  await slowLink(page, 300)
  const api: string[] = []
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (u.pathname.startsWith('/api/')) api.push(u.pathname)
  })
  const started = Date.now()
  await page.reload()
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible()
  const ms = Date.now() - started
  test.info().annotations.push({
    type: 'start over 300 ms link',
    description: `${ms} ms; ${api.join(', ')}`,
  })
  // The shell comes from the service worker and Home from the persisted cache: no API
  // round trip is on the critical path (several would be > 1.2 s here).
  expect(ms).toBeLessThan(3_000)
})

test('the pairing screen warns a browser that tapped past the certificate warning', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium refuses the service worker over untrusted TLS')
  // Behave like a phone: no loopback pairing.
  await page.route('**/api/pair/local', (route) =>
    route.fulfill({ status: 403, json: { error: 'loopback pairing disabled in this test' } }),
  )
  await page.goto('/pair')
  const warning = page.getByTestId('pair-cert-warning')
  await expect(warning).toContainText("This device doesn't trust ReelForge yet")
  await expect(warning.getByRole('link', { name: 'Open the pairing page' })).toHaveAttribute(
    'href',
    `http://localhost:${HTTP_PORT}/`,
  )
})

test('the pairing page puts the certificate step first on Android and checks trust', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'Pixel 9', 'Android user agent only')
  await page.goto(`http://localhost:${HTTP_PORT}/`)
  await expect(
    page.getByRole('heading', { name: '1 · Trust this computer (once per device)' }),
  ).toBeVisible()
  await expect(page.locator('details[data-platform="android"]')).toHaveAttribute('open', '')
  await expect(page.getByText('Install a certificate')).toBeVisible()
  // The test browser accepts the host's certificate, so the live check passes.
  await expect(page.locator('#cert-status')).toHaveAttribute('data-state', 'ok')
})
