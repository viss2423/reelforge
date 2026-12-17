/**
 * "I gave it 12 photos and the reel has 8": against the real server, with real pictures, every
 * photo put in is in the reel, at the length asked for, however tight. The same from a song
 * picked in Trending, edited by AI and laid out in Pro.
 */
import type { Page } from '@playwright/test'
import { mainTrackLayout, Project, reelLength } from '@reelforge/core'
import { expect, test } from './fixtures.ts'
import { FLOW_MEDIA } from './env.ts'
import { mp4Fixture } from './media-fixture.ts'

test.use({ serviceWorkers: 'block' })
test.setTimeout(300_000)

/** `n` different photos, drawn by the browser itself. */
const photos = async (page: Page, n: number) => {
  const urls = await page.evaluate((count) => {
    const c = document.createElement('canvas')
    c.width = 720
    c.height = 960
    const g = c.getContext('2d')!
    return Array.from({ length: count }, (_, i) => {
      g.fillStyle = `hsl(${(i * 47) % 360} 70% 45%)`
      g.fillRect(0, 0, c.width, c.height)
      g.fillStyle = '#fff'
      g.font = '400px sans-serif'
      g.fillText(String(i + 1), 120, 620)
      return c.toDataURL('image/jpeg', 0.9)
    })
  }, n)
  return urls.map((u, i) => ({
    name: `photo-${i + 1}.jpg`,
    mimeType: 'image/jpeg',
    buffer: Buffer.from(u.slice(u.indexOf(',') + 1), 'base64'),
  }))
}

const makeReel = async (
  page: Page,
  o: { n: number; seconds: number; by: 'AI' | 'Pro'; soundtrack?: boolean },
) => {
  await page.getByTestId('autoedit-clips').setInputFiles(await photos(page, o.n))
  await page
    .getByRole('radiogroup', { name: 'Who edits' })
    .getByRole('radio', { name: o.by })
    .click()
  await page.getByRole('radio', { name: `${o.seconds} s`, exact: true }).click()
  if (o.soundtrack) {
    await page.getByRole('button', { name: /Song & topic/ }).click()
    await page
      .getByTestId('autoedit-music')
      .setInputFiles(await mp4Fixture(FLOW_MEDIA.music, 'chosen-song.m4a', 'audio/mp4'))
  }
  await page.getByTestId('autoedit-start').click()
  await expect(page.getByText(new RegExp(`All ${o.n} clips`)).first()).toBeVisible({
    timeout: 200_000,
  })
  const id = /\/p\/([^/?#]+)/.exec(page.url())![1]
  const saved = async () =>
    Project.parse(await (await page.request.get(`/api/projects/${id}`)).json())
  const pictures = (p: Project) =>
    p.tracks
      .find((t) => t.kind === 'main')!
      .clips.flatMap((c) => (c.type === 'image' ? [c.assetId] : []))
  // The finished reel, not the plain row of photos it started from.
  await expect
    .poll(async () => Math.abs(reelLength(await saved()) / 1e6 - o.seconds), { timeout: 30_000 })
    .toBeLessThan(0.1)
  const p = await saved()
  expect(new Set(pictures(p)).size, 'every photo is in the reel').toBe(o.n)
  await expect(page.getByRole('radio', { name: 'Pro', exact: true })).toBeChecked({
    checked: o.by === 'Pro',
  })
  return p
}

for (const [n, seconds] of [
  [12, 10],
  [15, 5],
] as const)
  test(`AI edit of ${n} photos in ${seconds} s keeps every one`, async ({ pairedPage: page }) => {
    await page.goto('/')
    await page.getByTestId('auto-edit').click()
    await makeReel(page, { n, seconds, by: 'AI' })
  })

test('Pro keeps the chosen song under the pictures after shortening a reel', async ({
  pairedPage: page,
}) => {
  await page.goto('/')
  await page.getByTestId('auto-edit').click()
  const project = await makeReel(page, { n: 6, seconds: 5, by: 'Pro', soundtrack: true })
  const music = project.tracks.flatMap((t) =>
    t.clips.filter((c) => c.type === 'audio' && c.role === 'music'),
  )
  expect(music).toHaveLength(1)
  expect(music[0]).toMatchObject({ start: 0, duration: 5_000_000 })
})

const song = {
  title: 'Dracula',
  artist: 'Tame Impala',
  bpm: 120,
  weight: 1,
  sources: ['tiktok-songs'],
  platforms: ['tiktok'],
}

for (const by of ['AI', 'Pro'] as const)
  test(`A trending song becomes a reel, ${by}: 15 photos, 5 s, cut to the song`, async ({
    pairedPage: page,
  }) => {
    // The charts change daily: only the list itself is fixed here.
    await page.route(
      (u) => u.pathname === '/api/trends',
      async (route) => {
        const real = (await (await route.fetch()).json()) as object
        await route.fulfill({
          json: { ...real, generatedAt: new Date().toISOString(), sounds: [song] },
        })
      },
    )
    await page.goto('/trending')
    await page.getByRole('button', { name: /^Make a reel to Dracula/ }).click()
    await expect(page.getByTestId('autoedit-song')).toContainText('Dracula')
    await page.getByRole('radio', { name: 'Add in Instagram' }).click()
    const p = await makeReel(page, { n: 15, seconds: 5, by })
    // 120 BPM: a cut belongs on a beat or halfway to the next (every 0.25 s), give or take a frame.
    // On screen, that is: a transition is cut to the beat by its middle.
    const cuts = mainTrackLayout(p)
      .slice(1)
      .map((e) => (e.start + e.overlap / 2) / 1e6)
    const onBeat = cuts.filter((t) => Math.abs(t - Math.round(t * 4) / 4) < 0.04)
    expect(onBeat.length / cuts.length, `cuts ${cuts.join(' ')}`).toBeGreaterThan(0.75)
  })
