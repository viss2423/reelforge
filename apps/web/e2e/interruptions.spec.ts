/**
 * What happens to a reel on a phone when life gets in the way: the app closed while photos
 * are being sent, and a second song picked for a reel that already has one.
 */
import type { Page } from '@playwright/test'
import { Project } from '@reelforge/core'
import { FLOW_MEDIA } from './env.ts'
import { createProject, expect, isDesktop, test } from './fixtures.ts'
import { mp4Fixture } from './media-fixture.ts'

test.use({ serviceWorkers: 'block' })
test.beforeEach(({ page }) => test.skip(isDesktop(page), 'phones'))

/** `n` different photos, drawn by the browser itself. */
const photos = async (page: Page, n: number, tag: string) => {
  const urls = await page.evaluate(
    ([count, seed]) => {
      const c = document.createElement('canvas')
      c.width = 360
      c.height = 480
      const g = c.getContext('2d')!
      return Array.from({ length: count }, (_, i) => {
        g.fillStyle = `hsl(${(i * 47 + seed) % 360} 70% 45%)`
        g.fillRect(0, 0, c.width, c.height)
        g.fillStyle = '#fff'
        g.font = '200px sans-serif'
        g.fillText(String(i + 1), 60, 310)
        return c.toDataURL('image/jpeg', 0.9)
      })
    },
    [n, tag.length * 13 + Math.floor(Math.random() * 300)] as const,
  )
  return urls.map((u, i) => ({
    name: `${tag}-${i + 1}.jpg`,
    mimeType: 'image/jpeg',
    buffer: Buffer.from(u.slice(u.indexOf(',') + 1), 'base64'),
  }))
}

const saved = async (page: Page) => {
  const id = /\/p\/([^/?#]+)/.exec(page.url())![1]
  return Project.parse(await (await page.request.get(`/api/projects/${id}`)).json())
}
const pictures = (p: Project) => p.tracks.find((t) => t.kind === 'main')!.clips.length

test('closing the app while photos are sent loses neither the photos nor the edit', async ({
  pairedPage: page,
}) => {
  await page.goto('/')
  // The first three get through, then the connection crawls.
  let sent = 0
  await page.route(/\/api\/uploads\/[^/]+\/chunks\//, async (route) => {
    if (++sent > 3) return
    await route.continue()
  })
  await page.getByTestId('auto-edit').click()
  const all = await photos(page, 6, 'cut-short')
  await page.getByTestId('autoedit-clips').setInputFiles(all)
  await page.getByRole('radio', { name: '5 s', exact: true }).click()
  await page.getByTestId('autoedit-start').click()
  const bar = page.getByTestId('import-bar')
  await expect(bar).toContainText('3 of 6', { timeout: 30_000 })
  await expect(page.getByTestId('chat-importing')).toBeVisible()

  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.reload()
  await expect(bar).toContainText('3 clips did not arrive')
  await expect.poll(async () => pictures(await saved(page))).toBe(3)
  await expect(page.getByTestId('autoedit-result')).toBeHidden()
  await page.getByTestId('import-again').setInputFiles(all.slice(3))
  await expect(page.getByTestId('autoedit-result')).toBeVisible({ timeout: 60_000 })
  await expect(bar).toBeHidden()
  const p = await saved(page)
  const used = p.tracks
    .find((t) => t.kind === 'main')!
    .clips.map((c) => 'assetId' in c && c.assetId)
  expect(new Set(used).size).toBe(6)
})

test('photos added in the chat go into the reel', async ({ pairedPage: page }) => {
  await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await page.getByTestId('chat-add-first').click()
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
