/**
 * A reel is ready or it says what it waits for: nothing plays half made or without its song,
 * leaving in the middle loses nothing, and a missing song comes when it is asked for.
 */
import type { Page } from '@playwright/test'
import { Asset, LibraryTrack, Project, reelLength, sec } from '@reelforge/core'
import { FLOW_MEDIA } from './env.ts'
import { openAiChat } from './dock.ts'
import { createProject, expect, isDesktop, test } from './fixtures.ts'
import { mp4Fixture } from './media-fixture.ts'
import { editsHere, photos } from './photos.ts'

test.use({ serviceWorkers: 'block' })
test.beforeEach(({ page }) => test.skip(isDesktop(page), 'phones'))

const idOf = (page: Page) => /\/p\/([^/?#]+)/.exec(page.url())![1]!
const saved = async (page: Page, id = idOf(page)) =>
  Project.parse(await (await page.request.get(`/api/projects/${id}`)).json())
const songs = (p: Project) =>
  p.tracks.flatMap((t) => t.clips.filter((c) => c.type === 'audio' && c.role === 'music'))
const pictures = (p: Project) => p.tracks.find((t) => t.kind === 'main')!.clips.length
const play = (page: Page) => page.getByTestId('play-toggle').first()
const clock = async (page: Page) => (await page.getByTestId('timecode').first().textContent()) ?? ''

/** A project with 4 photos and a whole song, made by hand. */
const withSong = async (page: Page, tag: string) => {
  const id = await createProject(page)
  // Nothing in the reel, nothing to play.
  await expect(play(page)).toBeDisabled()
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await page.getByRole('button', { name: 'Add clips' }).last().click()
  await page.getByTestId('library-upload').setInputFiles(await photos(page, 4, tag))
  await expect.poll(async () => pictures(await saved(page)), { timeout: 30_000 }).toBe(4)
  await page.getByRole('radio', { name: 'Pro', exact: true }).click()
  // The photo added last is selected: its tools make way for the reel's.
  const tools = page.getByRole('toolbar', { name: 'Tools' })
  await tools.getByRole('button', { name: 'Done' }).click()
  await tools.locator('[data-tool="audio"]').click()
  await page.getByRole('tab', { name: 'Mine' }).click()
  const name = `${tag}-${test.info().project.name}-${test.info().retry}.mp3`
  await page
    .getByTestId('upload-music')
    .setInputFiles(await mp4Fixture(FLOW_MEDIA.song, name, 'audio/mpeg'))
  await expect.poll(async () => songs(await saved(page)).length, { timeout: 60_000 }).toBe(1)
  const song = songs(await saved(page))[0]!
  const assetId = 'assetId' in song ? song.assetId! : ''
  const asset = async () =>
    Asset.parse(await (await page.request.get(`/api/assets/${assetId}`)).json())
  // The light version of a song this long.
  await expect.poll(async () => (await asset()).proxy, { timeout: 60_000 }).toBe('ready')
  return { id, assetId, asset }
}
/** WebKit for Windows has no sound at all; on Linux and on phones it does. */
const needsSound = async (page: Page) => {
  await page.goto('/')
  test.skip(await page.evaluate(() => typeof AudioContext === 'undefined'), 'no sound here')
}
/** Song requests of the preview go through `f`. */
const onSong = (page: Page, id: string, f: Parameters<Page['route']>[1]) =>
  page.route(new RegExp(`/api/assets/${id}/(original|proxy)`), f)

/** The host's library has one song to give: `asset`. */
const library = async (page: Page, asset: Asset, wait?: Promise<void>) => {
  const beats = Array.from({ length: 480 }, (_, i) => i * 500_000)
  const track = LibraryTrack.parse({
    id: 'test:one',
    source: 'test',
    title: 'Steady clicks',
    artist: 'Nobody',
    licence: { code: 'cc0', name: 'CC0', attributionRequired: false },
    duration: sec(240),
    bpm: 120,
    cached: true,
    analyzed: true,
  })
  await page.route('**/api/music/suggest', async (route) => {
    await wait
    const tracks = [{ ...track, score: 1, reasons: [] }]
    await route.fulfill({ json: { tracks, terms: '', warnings: [], tookMs: 1 } })
  })
  await page.route('**/api/music/import', (route) =>
    route.fulfill({
      json: {
        asset: { ...asset, beats },
        bpm: 120,
        beats,
        downbeats: beats.filter((_, i) => i % 4 === 0),
        section: { start: sec(60), end: sec(90) },
      },
    }),
  )
}

test('a reel waits for its song, says so, and plays on when it is there', async ({
  pairedPage: page,
}) => {
  await needsSound(page)
  const { assetId } = await withSong(page, 'slow-song')
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  let bytes = 0
  page.on('response', (r) => {
    if (r.url().includes(assetId)) bytes += Number(r.headers()['content-length'] ?? 0)
  })
  await onSong(page, assetId, async (route) => {
    await held
    await route.continue().catch(() => undefined)
  })
  await page.reload()
  await expect(page.getByTestId('editor')).toBeVisible()
  const start = await clock(page)
  await play(page).click()
  await expect(page.getByText('Loading the song')).toBeVisible()
  await page.waitForTimeout(1500)
  expect(await clock(page)).toBe(start)
  release()
  await expect(page.getByText('Loading the song')).toBeHidden()
  await expect.poll(() => clock(page)).not.toBe(start)
  // The piece it needs, not the whole song.
  expect(bytes).toBeLessThan(1_500_000)
})

test('a song that never comes is said, and Play tries again', async ({ pairedPage: page }) => {
  await needsSound(page)
  const { assetId } = await withSong(page, 'no-song')
  await onSong(page, assetId, (route) => route.abort())
  await page.reload()
  await expect(page.getByTestId('editor')).toBeVisible()
  await play(page).click()
  const lost = page.getByText('The song did not load. Press Play to try again.')
  await expect(lost).toBeVisible({ timeout: 40_000 })
  if ((await play(page).getAttribute('aria-label')) !== 'Play') await play(page).click()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await play(page).click()
  await expect(lost).toBeHidden()
})

test('a song without a light version plays in pieces, and a late piece is waited for', async ({
  pairedPage: page,
}) => {
  await needsSound(page)
  const { assetId } = await withSong(page, 'in-pieces')
  // As it is while the host still makes the light version.
  const unmade = (a: { id: string }) => (a.id === assetId ? { ...a, proxy: 'processing' } : a)
  await page.route(/\/api\/assets$/, async (route) => {
    const res = await route.fetch()
    await route.fulfill({
      response: res,
      json: ((await res.json()) as { id: string }[]).map(unmade),
    })
  })
  const whole: string[] = []
  await onSong(page, assetId, async (route) => {
    whole.push(route.request().url())
    await route.abort()
  })
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  const asked: number[] = []
  await page.route(new RegExp(`/api/assets/${assetId}/sound/`), async (route) => {
    asked.push(Number(route.request().url().split('/').at(-1)))
    // The one after the first does not come in time.
    if (asked.at(-1) !== asked[0]) await held
    await route.continue().catch(() => undefined)
  })
  await page.reload()
  await expect(page.getByTestId('editor')).toBeVisible()
  const start = await clock(page)
  await play(page).click()
  await expect.poll(() => clock(page), { timeout: 30_000 }).not.toBe(start)
  // Where the next piece begins the reel stands still and says why.
  await expect(page.getByText('Loading the song')).toBeVisible({ timeout: 30_000 })
  const stands = await clock(page)
  await page.waitForTimeout(1500)
  expect(await clock(page)).toBe(stands)
  release()
  await expect(page.getByText('Loading the song')).toBeHidden({ timeout: 30_000 })
  await expect.poll(() => clock(page)).not.toBe(stands)
  expect(whole).toEqual([])
  expect(asked[1]).toBe(asked[0]! + 1)
})

// (Where the host cannot make it: away.spec.ts has the other.)
test('left in the middle of the edit, the reel says so on Home and is finished when opened', async ({
  pairedPage: page,
}) => {
  const { asset } = await withSong(page, 'song-for-later')
  let release = () => {}
  await library(page, await asset(), new Promise<void>((r) => (release = r)))
  await editsHere(page)
  await page.goto('/')
  await page.getByTestId('auto-edit').click()
  await page.getByTestId('autoedit-clips').setInputFiles(await photos(page, 6, 'left-early'))
  await page.getByRole('radio', { name: '5 s', exact: true }).click()
  await page.getByTestId('autoedit-start').click()
  await expect(page.getByTestId('editor')).toBeVisible()
  await expect.poll(async () => pictures(await saved(page)), { timeout: 60_000 }).toBe(6)
  // While it is being made: said over the picture, and not to be played.
  const working = page.getByTestId('preview-working')
  await expect(working).toBeVisible()
  await expect(play(page)).toBeDisabled()
  const id = idOf(page)

  await page.goto('/')
  const card = page.getByTestId('project-card').first()
  await expect(card).toContainText('Tap to finish')
  release()
  await card.getByRole('link').or(card.getByRole('button')).first().click()
  await expect(page.getByTestId('editor')).toBeVisible()
  await expect
    .poll(async () => songs(await saved(page, id)).length, { timeout: 90_000 })
    .toBeGreaterThan(0)
  await expect(working).toBeHidden()
  await expect(play(page)).toBeEnabled()
  const done = await saved(page, id)
  expect([pictures(done), reelLength(done)]).toEqual([6, sec(5)])

  // Left at once and opened again: it is there, and it is not edited a second time.
  await page.goto('/')
  await expect(card).not.toContainText('Tap to finish')
  await card.getByRole('link').or(card.getByRole('button')).first().click()
  await expect(page.getByTestId('editor')).toBeVisible()
  await expect(play(page)).toBeEnabled()
  await expect(page.getByTestId('empty-stage')).toBeHidden()
  expect(pictures(await saved(page, id))).toBe(6)
})

test('"where is the music?" puts a song in the reel', async ({ pairedPage: page }) => {
  const { asset } = await withSong(page, 'ask-for-song')
  await library(page, await asset())
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await openAiChat(page)
  const ask = async (text: string) => {
    await page.getByTestId('chat-input').fill(text)
    await page.getByTestId('chat-send').click()
  }
  await ask('remove the music')
  await expect.poll(async () => songs(await saved(page)).length, { timeout: 30_000 }).toBe(0)
  await ask('where is the music?')
  await expect.poll(async () => songs(await saved(page)).length, { timeout: 30_000 }).toBe(1)
  await expect(page.getByTestId('chat-reply').last()).not.toContainText(/access|cannot|can't/i)
})
