/**
 * The phone is put away as soon as the photos are sent: the host finishes the reel. What it is
 * doing is said the same on Home and in the editor, and the reel plays once all of it is there.
 */
import type { Page } from '@playwright/test'
import { Project, reelLength, sec } from '@reelforge/core'
import { FLOW_MEDIA } from './env.ts'
import { expect, isDesktop, test } from './fixtures.ts'
import { mp4Fixture } from './media-fixture.ts'
import { photos } from './photos.ts'

test.use({ serviceWorkers: 'block' })
test.beforeEach(({ page }) => test.skip(isDesktop(page), 'phones'))

const shot = async (page: Page, name: string) => {
  if (process.env.RF_SHOTS) await page.screenshot({ path: `${process.env.RF_SHOTS}/${name}.png` })
}

test('fifteen photos and a song, and the app closed: the reel is there', async ({
  pairedPage: page,
}) => {
  const { request } = page.context()
  await page.goto('/')
  await page.getByTestId('auto-edit').click()
  await page.getByTestId('autoedit-clips').setInputFiles(await photos(page, 15, 'away'))
  await page.getByRole('radio', { name: '5 s', exact: true }).click()
  await page.getByRole('button', { name: /Song & topic/ }).click()
  await page
    .getByTestId('autoedit-music')
    .setInputFiles(await mp4Fixture(FLOW_MEDIA.music, 'away.m4a', 'audio/mp4'))
  // A slow line, so that there is something to see.
  await page.route(/\/api\/uploads\/[^/]+\/chunks\//, async (route) => {
    await new Promise((r) => setTimeout(r, 300))
    await route.continue()
  })
  await page.getByTestId('autoedit-start').click()
  const working = page.getByTestId('preview-working')
  await expect(working).toContainText('Keep the app open')
  await expect(working).toContainText(/Sending \d+ of 16/)
  await expect(page.getByTestId('play-toggle').first()).toBeDisabled()
  await shot(page, 'sending')
  await expect(working).toContainText('You can close the app', { timeout: 60_000 })
  await shot(page, 'working')
  const id = /\/p\/([^/?#]+)/.exec(page.url())![1]!
  // Gone: nothing of the app runs any more.
  await page.goto('about:blank')

  const reel = async () =>
    (await (await request.get(`/api/projects/${id}/make`)).json()) as { state: string }
  await expect.poll(async () => (await reel()).state, { timeout: 120_000 }).toBe('ready')
  const p = Project.parse(await (await request.get(`/api/projects/${id}`)).json())
  expect(reelLength(p)).toBe(sec(5))
  const clips = p.tracks.flatMap((t) => t.clips)
  const shown = clips.flatMap((c) => (c.type === 'image' ? [c.assetId] : []))
  expect(new Set(shown).size).toBeGreaterThanOrEqual(15)
  expect(clips.filter((c) => c.type === 'audio' && c.role === 'music')).toHaveLength(1)

  // Opened again: finished, to be played, and Undo takes the whole edit back.
  await page.goto('/')
  await expect(page.getByTestId('project-card').first()).toContainText('0:05')
  await page.goto(`/p/${id}`)
  await expect(page.getByTestId('editor')).toBeVisible()
  await expect(page.getByTestId('play-toggle').first()).toBeEnabled()
  await expect(working).toBeHidden()
  await expect(page.getByTestId('autoedit-result')).toBeVisible()
  await shot(page, 'ready')
})

test('photos the host has already: finished before the editor is open, and shown all the same', async ({
  pairedPage: page,
}) => {
  const { request } = page.context()
  await page.goto('/')
  const card = page
    .getByTestId('template-carousel')
    .getByRole('button', { name: /^Use template / })
    .first()
  await card.click()
  await page.getByTestId('template-clips').setInputFiles(await photos(page, 4, 'known'))
  const autoEdit = page.getByTestId('template-autoedit')
  await expect(autoEdit).toContainText('4', { timeout: 60_000 })
  await expect(page.getByTestId('template-manual')).toBeEnabled()
  await autoEdit.click()
  await page.getByRole('radio', { name: '5 s', exact: true }).click()

  // Nothing has to be sent: it is done before its first answer is read.
  await page.route(/\/api\/projects\/[^/]+\/make$/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const response = await route.fetch()
    const state = async () =>
      ((await (await request.get(route.request().url())).json()) as { state: string }).state
    await expect.poll(state, { timeout: 120_000 }).toBe('ready')
    await route.fulfill({ response })
  })
  await page.getByTestId('autoedit-start').click()
  await expect(page.getByTestId('play-toggle').first()).toBeEnabled({ timeout: 150_000 })
  await expect(page.getByTestId('timecode')).toContainText('0:05')
})
