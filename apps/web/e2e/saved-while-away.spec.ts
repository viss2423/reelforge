/**
 * The app is closed while a video is saved, and the host starts anew in the middle of it. Whoever
 * comes back sees how far it is, then the finished video, and it is made once; after a change of
 * the reel a new one is made. With a host of its own, which can be stopped.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import type { Page } from '@playwright/test'
import type { Job } from '@reelforge/core'
import { E2E_DIR, E2E_PAIR_CODE, E2E_WEB_DIST, HTTPS_PORT, HTTP_PORT } from './env.ts'
import { expect, pairContext, test } from './fixtures.ts'
import { photos } from './photos.ts'

const PORT = HTTPS_PORT + 20
test.use({ serviceWorkers: 'block', baseURL: `https://localhost:${PORT}` })
test.beforeEach(({ page: _ }, info) => test.skip(info.project.name !== 'iPhone 16', 'one phone'))

let host: ChildProcess | undefined
const start = async (page: Page) => {
  host = spawn(process.execPath, ['../server/src/index.ts'], {
    stdio: 'ignore',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      REELFORGE_DATA: path.join(E2E_DIR, 'data-away'),
      REELFORGE_HTTPS_PORT: String(PORT),
      REELFORGE_HTTP_PORT: String(HTTP_PORT + 20),
      REELFORGE_WEB_DIST: E2E_WEB_DIST,
      REELFORGE_TEST_PAIR_CODE: E2E_PAIR_CODE,
      REELFORGE_PACKS_SYNC: 'off',
    },
  })
  const up = () =>
    page.request.get('/api/health').then(
      (r) => r.ok(),
      () => false,
    )
  await expect.poll(up, { timeout: 60_000 }).toBe(true)
}
const stop = async () => {
  if (!host || host.exitCode !== null || host.signalCode !== null) return
  const gone = once(host, 'exit')
  host.kill()
  await gone
}
test.afterEach(stop)

const shot = async (page: Page, name: string) => {
  if (process.env.RF_SHOTS) await page.screenshot({ path: `${process.env.RF_SHOTS}/${name}.png` })
}

test('closed while the video is saved: it is there again, and made once', async ({
  page: first,
}) => {
  test.setTimeout(420_000)
  const context = first.context()
  const { request } = context
  await start(first)
  await pairContext(first)
  await first.goto('/')
  await first.getByTestId('auto-edit').click()
  await first.getByTestId('autoedit-clips').setInputFiles(await photos(first, 6, 'saved-away'))
  await first.getByRole('radio', { name: '10 s', exact: true }).click()
  await first.getByTestId('autoedit-start').click()
  await expect(first.getByTestId('autoedit-result')).toBeVisible({ timeout: 150_000 })
  const url = first.url()
  const id = /\/p\/([^/?#]+)/.exec(url)![1]!
  const exports = async () =>
    ((await (await request.get(`/api/jobs?projectId=${id}`)).json()) as Job[]).filter(
      (j) => j.kind === 'export',
    )

  await first.getByTestId('export-open').click()
  // Large, so that it takes a while.
  await first.getByRole('radio', { name: '2K', exact: true }).click()
  await first.getByRole('radio', { name: '60', exact: true }).click()
  await first.getByTestId('export-start').click()
  await expect.poll(async () => (await exports())[0]?.status).toBe('running')
  await first.close()
  await stop()

  const second = await context.newPage()
  await start(second)
  await second.goto(url)
  const bar = second.getByTestId('video-bar')
  await expect(bar).toContainText(/Saving your video · [1-9]\d*%/, { timeout: 60_000 })
  await expect(bar).toContainText('left', { timeout: 60_000 })
  await shot(second, 'back-while-saving')
  await bar.getByRole('button', { name: 'Show' }).click()
  await expect(second.getByRole('progressbar', { name: 'Export progress' })).toBeVisible()
  await shot(second, 'back-while-saving-sheet')
  await second.close()

  await expect.poll(async () => (await exports())[0]?.status, { timeout: 240_000 }).toBe('done')
  const page = await context.newPage()
  await page.goto(url)
  await expect(page.getByText('Your video is ready')).toBeVisible()
  await shot(page, 'back-when-saved')
  await page.getByTestId('video-bar').getByRole('button', { name: 'Save video' }).click()
  const done = page.getByTestId('export-done')
  await expect(done).toBeVisible()
  await shot(page, 'back-when-saved-sheet')
  // The same settings once more: the same video, at once.
  await page.getByRole('button', { name: 'New export' }).click()
  await page.getByTestId('export-start').click()
  await expect(done).toBeVisible({ timeout: 5_000 })
  expect(await exports()).toHaveLength(1)
  await page.getByTestId('export-back-to-edit').click()
  await expect(page.getByTestId('video-bar')).toBeHidden()

  // A real change: what is there is no longer this reel.
  await page.getByTestId('chat-input').fill('make it 5 seconds')
  await page.getByTestId('chat-send').click()
  await expect(page.getByText('Length 10 s → 5 s')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('export-open').click()
  await page.getByTestId('export-start').click()
  await expect.poll(async () => (await exports()).length).toBe(2)
  await expect(done).toBeVisible({ timeout: 150_000 })
})
