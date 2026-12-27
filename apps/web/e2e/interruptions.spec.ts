/**
 * What happens to a reel on a phone when life gets in the way: the app closed while photos
 * are being sent, and a second song picked for a reel that already has one.
 */
import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { Project, reelLength, sec } from '@reelforge/core'
import { FLOW_MEDIA } from './env.ts'
import { addFirstClips } from './dock.ts'
import { createProject, expect, isDesktop, test } from './fixtures.ts'
import { mp4Fixture } from './media-fixture.ts'
import { photos } from './photos.ts'

test.use({ serviceWorkers: 'block' })
test.beforeEach(({ page }) => test.skip(isDesktop(page), 'phones'))

const saved = async (page: Page) => {
  const id = /\/p\/([^/?#]+)/.exec(page.url())![1]
  return Project.parse(await (await page.request.get(`/api/projects/${id}`)).json())
}
const pictures = (p: Project) => p.tracks.find((t) => t.kind === 'main')!.clips.length
/** [clips, different photos] of the reel on the host. */
const kept = async (page: Page) => {
  const { clips } = (await saved(page)).tracks.find((t) => t.kind === 'main')!
  return [clips.length, new Set(clips.map((c) => 'assetId' in c && c.assetId)).size]
}

/** Auto edit of 6 photos, the app closed when 3 are in, and the other 3 picked again. */
const cutShort = async (page: Page, tag: string) => {
  await page.goto('/')
  // Photos 1 to 3 get through, the others hang. By name: two are sent side by side.
  const through = new Set<string>()
  await page.route(/\/api\/uploads$/, async (route) => {
    const res = await route.fetch()
    const { name } = route.request().postDataJSON() as { name: string }
    const { uploadId } = (await res.json()) as { uploadId?: string }
    if (uploadId && /-[123]\.jpg$/.test(name)) through.add(uploadId)
    await route.fulfill({ response: res })
  })
  await page.route(/\/api\/uploads\/[^/]+\/chunks\//, async (route) => {
    const id = /uploads\/([^/]+)/.exec(route.request().url())![1]!
    if (through.has(id)) await route.continue()
  })
  await page.getByTestId('auto-edit').click()
  const all = await photos(page, 6, tag)
  await page.getByTestId('autoedit-clips').setInputFiles(all)
  await page.getByRole('radio', { name: '5 s', exact: true }).click()
  await page.getByTestId('autoedit-start').click()
  const bar = page.getByTestId('import-bar')
  const working = page.getByTestId('preview-working')
  await expect(working).toContainText('Keep the app open')
  await expect(working).toContainText('Sending 4 of 6', { timeout: 60_000 })
  await expect(page.getByTestId('chat-importing')).toBeVisible()

  // Held until the page is gone: letting go first would send the others after all.
  await page.reload()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await expect(bar).toContainText('3 clips did not arrive')
  await expect.poll(async () => pictures(await saved(page))).toBe(3)
  await expect(page.getByTestId('autoedit-result')).toBeHidden()
  // A slow line: the edit has to wait for the last photo.
  await page.route(/\/api\/uploads\/[^/]+\/chunks\//, async (route) => {
    await new Promise((r) => setTimeout(r, 700))
    await route.continue()
  })
  await page.getByTestId('import-again').setInputFiles(all.slice(3))
}

test('closing the app while photos are sent loses neither the photos nor the edit', async ({
  pairedPage: page,
}) => {
  await cutShort(page, 'cut-short')
  await expect(page.getByTestId('autoedit-result')).toBeVisible({ timeout: 150_000 })
  await expect(page.getByTestId('import-bar')).toBeHidden()
  // The result shows at once; the save follows half a second later.
  await expect.poll(() => kept(page), { timeout: 30_000 }).toEqual([6, 6])
})

test('closing the app again as soon as the photos are sent keeps every photo once', async ({
  pairedPage: page,
}) => {
  await cutShort(page, 'closed-twice')
  await expect(page.getByText('You can close the app')).toBeVisible({ timeout: 60_000 })
  const url = page.url()
  await page.goto('about:blank')
  await page.goto(url)
  await expect.poll(() => kept(page), { timeout: 30_000 }).toEqual([6, 6])
  await expect(page.getByTestId('import-bar')).toBeHidden()
  // The edit itself is back too, not only its photos.
  await expect.poll(async () => reelLength(await saved(page)), { timeout: 150_000 }).toBe(sec(5))
})

test('photos added in the chat go into the reel', async ({ pairedPage: page }) => {
  await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await addFirstClips(page)
  await page.getByTestId('library-upload').setInputFiles(await photos(page, 4, 'into-reel'))
  await expect.poll(async () => pictures(await saved(page)), { timeout: 30_000 }).toBe(4)
  await expect(page.getByRole('region', { name: 'Media' })).toBeHidden()
})

test('choosing another of my songs changes the song', async ({ pairedPage: page }) => {
  await createProject(page)
  const music = async () =>
    (await saved(page)).tracks.flatMap((t) => t.clips.filter((c) => c.type === 'audio'))
  await page.getByRole('toolbar', { name: 'Tools' }).locator('[data-tool="audio"]').click()
  await page.getByRole('tab', { name: 'Mine' }).click()
  const upload = page.getByTestId('upload-music')
  await upload.setInputFiles(await mp4Fixture(FLOW_MEDIA.music, 'one.m4a', 'audio/mp4'))
  await expect.poll(async () => (await music()).length, { timeout: 30_000 }).toBe(1)
  const [first] = await music()
  await upload.setInputFiles(await mp4Fixture(FLOW_MEDIA.music, 'two.m4a', 'audio/mp4'))
  await expect
    .poll(async () => (await music()).map((c) => c.name), { timeout: 30_000 })
    .toEqual(['two.m4a'])
  expect((await music())[0]!.id).not.toBe(first!.id)
})

test('several items of the media sheet are added together, and back closes the sheet', async ({
  page,
}) => {
  await createProject(page)
  const sheet = page.getByRole('dialog', { name: 'Media' })
  const openMedia = async () => {
    await page.getByTestId('add-media').click()
    await expect(sheet).toBeVisible()
  }
  await openMedia()
  // The library is shared by every reel on the host.
  const tag = `several-${randomUUID().slice(0, 8)}`
  const files = await photos(page, 3, tag)
  await page.getByTestId('library-upload').setInputFiles(files)
  // Back closes the sheet, not the reel.
  await page.goBack()
  await expect(sheet).toBeHidden()
  await expect(page.getByTestId('editor')).toBeVisible()

  await openMedia()
  const tile = (n: number) => sheet.locator(`[aria-label*="${tag}-${n}.jpg"][data-ready=true]`)
  for (const n of [1, 2, 3]) await expect(tile(n)).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('library-select').click()
  for (const n of [3, 1, 2]) await tile(n).click()
  const add = page.getByTestId('library-add-picked')
  // In reach without scrolling the sheet.
  await expect(add).toBeInViewport({ ratio: 1 })
  await add.click()
  await expect(sheet).toBeHidden()
  await expect.poll(() => kept(page)).toEqual([3, 3])
})

test('an edit made without a signal is one Undo away when the host finished meanwhile', async ({
  pairedPage: page,
  context,
}) => {
  await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await addFirstClips(page)
  await page.getByTestId('library-upload').setInputFiles(await photos(page, 5, 'no-signal'))
  await expect.poll(async () => pictures(await saved(page)), { timeout: 30_000 }).toBe(5)
  await page.getByRole('radio', { name: 'Pro', exact: true }).click()
  const first = page.getByRole('button', { name: /no-signal-1\.jpg/ })
  const make = page.url().replace('/p/', '/api/projects/') + '/make'

  await context.setOffline(true)
  await first.click()
  await page.getByRole('toolbar', { name: 'Tools' }).locator('[data-tool="delete"]').click()
  await expect(first).toBeHidden()
  // (Asked past the page, which has no signal.)
  await page.request.post(make, { data: { options: { target: 5, vibe: 'natural', by: 'ai' } } })
  await expect
    .poll(async () => ((await (await page.request.get(make)).json()) as { state: string }).state, {
      timeout: 150_000,
    })
    .toBe('ready')
  // Nothing is in the way of going on with it.
  await expect(page.getByTestId('preview-working')).toBeHidden()

  await context.setOffline(false)
  await expect(page.getByText('Undo brings your version back')).toBeVisible({ timeout: 60_000 })
  await expect.poll(async () => reelLength(await saved(page))).toBe(sec(5))
  await page.getByRole('button', { name: /^Undo/ }).first().click()
  await expect.poll(async () => pictures(await saved(page)), { timeout: 30_000 }).toBe(4)
  await expect(first).toBeHidden()
})

test('no signal while photos are sent: it says so, and goes on by itself', async ({
  pairedPage: page,
  context,
}) => {
  await page.goto('/')
  await page.route(/\/api\/uploads\/[^/]+\/chunks\//, async (route) => {
    await new Promise((r) => setTimeout(r, 400))
    await route.continue().catch(() => undefined)
  })
  await page.getByTestId('auto-edit').click()
  await page.getByTestId('autoedit-clips').setInputFiles(await photos(page, 8, 'lift'))
  await page.getByRole('radio', { name: '5 s', exact: true }).click()
  await page.getByTestId('autoedit-start').click()
  await expect(page.getByText(/Sending [3-6] of 8/)).toBeVisible({ timeout: 60_000 })
  await context.setOffline(true)
  const working = page.getByTestId('preview-working')
  await expect(working).toContainText('No connection', { timeout: 15_000 })
  if (process.env.RF_SHOTS)
    await page.screenshot({
      path: `${process.env.RF_SHOTS}/no-signal-${test.info().project.name}.png`,
    })
  await page.waitForTimeout(75_000)
  await expect(working).toContainText('No connection')
  await context.setOffline(false)
  await expect(page.getByText('You can close the app')).toBeVisible({ timeout: 45_000 })
  await expect(page.getByTestId('autoedit-result')).toBeVisible({ timeout: 150_000 })
  expect(await kept(page)).toEqual([8, 8])
})

test('a reel opened while the computer is away shows its picture when it is back', async ({
  pairedPage: page,
  context,
}) => {
  await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await addFirstClips(page)
  await page.getByTestId('library-upload').setInputFiles(await photos(page, 3, 'came-back'))
  await expect.poll(async () => pictures(await saved(page)), { timeout: 30_000 }).toBe(3)
  const id = /\/p\/([^/?#]+)/.exec(page.url())![1]
  await page.goto('/')
  const card = page.getByTestId('project-card').filter({ has: page.locator(`a[href="/p/${id}"]`) })
  await expect(card).toBeVisible()
  // (Also what the browser itself kept of the photos.)
  const files = /\/api\/assets\/[^/]+\/(original|photo\?)/
  await page.route(files, (route) => route.abort())
  await context.setOffline(true)
  await card.getByRole('link').click()
  const lost = page.getByText('Picture unavailable')
  await expect(lost).toBeVisible({ timeout: 30_000 })
  await page.unroute(files)
  await context.setOffline(false)
  // Without a tap on Play.
  await expect(lost).toBeHidden({ timeout: 30_000 })
})
