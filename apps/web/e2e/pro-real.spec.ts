/**
 * Pro features against the real server: cover picker (rendered by the host's export
 * pipeline), Auto zoom, transcript cutting and the export share step. The transcript is
 * seeded through the API (captions on the uploaded clip), so the run needs no speech model;
 * the cuts, the cover render and the export run for real.
 *
 * Steps share one project, so they run serially; each re-opens it by id.
 */
import { readFile } from 'node:fs/promises'
import type { Page, TestInfo } from '@playwright/test'
import type { MediaClip, Project, Word } from '@reelforge/core'
import { openTool } from './dock.ts'
import { SAMPLE_VIDEO } from './env.ts'
import { createProject, expect, openMediaLibrary, test } from './fixtures.ts'

test.describe.configure({ mode: 'serial' })

const name = (info: TestInfo) =>
  `pro-${info.project.name.replace(/\W+/g, '-').toLowerCase()}-r${info.retry}-${info.repeatEachIndex}.mp4`

const w = (text: string, start: number, end: number, extra: Partial<Word> = {}): Word => ({
  text,
  start,
  end,
  confidence: 1,
  filler: false,
  emphasis: false,
  ...extra,
})

let projectId = ''
let deviceId = ''

const getProject = async (page: Page): Promise<Project> =>
  (await (await page.request.get(`/api/projects/${projectId}`)).json()) as Project

const mainOf = (p: Project) => p.tracks.find((t) => t.kind === 'main')!.clips as MediaClip[]

test('set up: a clip on the timeline with a transcript', async ({ pairedPage: page }, info) => {
  test.slow()
  projectId = await createProject(page)
  deviceId = (await page.evaluate(() => localStorage.getItem('rf.deviceId'))) ?? 'e2e'
  const library = await openMediaLibrary(page)
  await library.getByTestId('library-upload').setInputFiles({
    name: name(info),
    mimeType: 'video/mp4',
    buffer: await readFile(SAMPLE_VIDEO),
  })
  const tile = library.getByRole('button', { name: `Add ${name(info)} to timeline` })
  await expect(tile).toHaveAttribute('data-ready', 'true', { timeout: 60_000 })
  await tile.click()
  await expect(page.getByTestId('timeline-clip')).toHaveCount(1)
  await expect(page.getByTestId('sync')).toHaveAttribute('data-status', 'saved')
  // Seed captions as the transcriber would (3 s clip): a filler, two key words, a pause.
  const p = await getProject(page)
  const words = [
    w('So', 0, 200_000),
    w('um', 300_000, 500_000, { filler: true }),
    w('this', 600_000, 800_000),
    w('is', 850_000, 1_000_000),
    w('HUGE', 1_050_000, 1_400_000, { emphasis: true }),
    w('right', 2_300_000, 2_600_000, { emphasis: true }),
  ]
  const res = await page.request.put(`/api/projects/${projectId}`, {
    data: {
      project: {
        ...p,
        captions: { enabled: true, language: 'en', words, style: { base: {} } },
      },
      expectedRevision: p.revision,
      deviceId,
    },
  })
  expect(res.ok()).toBe(true)
})

test('cover: pick a frame and a title; the host renders it', async ({ pairedPage: page }) => {
  test.slow()
  await page.goto(`/p/${projectId}`)
  await expect(page.getByTestId('timeline-clip')).toHaveCount(1)
  await openTool(page, 'cover')
  await page.getByTestId('cover-title').fill('Big news')
  await page.getByRole('radio', { name: 'Box' }).click()
  await page.getByTestId('cover-save').click()
  await expect(page.getByTestId('cover-image')).toBeVisible({ timeout: 60_000 })
  const img = await page.request.get(`/api/projects/${projectId}/cover.jpg`)
  expect(img.status()).toBe(200)
  expect(img.headers()['content-type']).toBe('image/jpeg')
  expect((await img.body()).subarray(0, 2).toString('hex')).toBe('ffd8')
  expect((await getProject(page)).cover).toMatchObject({ title: 'Big news', style: 'box' })
  const list = (await (await page.request.get('/api/projects')).json()) as Array<{
    id: string
    coverAt?: number
  }>
  expect(list.find((x) => x.id === projectId)?.coverAt).toBeGreaterThan(0)
})

test('auto zoom: punch-ins on the key words, saved to the host', async ({ pairedPage: page }) => {
  await page.goto(`/p/${projectId}`)
  await expect(page.getByTestId('timeline-clip')).toHaveCount(1)
  await openTool(page, 'ai')
  const tile = page.getByRole('button', { name: 'Auto zoom', exact: true })
  if (!(await tile.isVisible())) await page.getByRole('button', { name: 'More tools' }).click()
  await tile.click()
  await page.getByTestId('zoom-apply').click()
  await expect
    .poll(async () => mainOf(await getProject(page))[0]?.autoZoom, { timeout: 30_000 })
    .toEqual({ intensity: 0.5 })
  // The two key words are 1.25 s apart: thinned to one punch (in, peak, hold, out).
  expect(mainOf(await getProject(page))[0]!.transform.scale.keyframes.length).toBe(4)
})

test('transcript: remove the filler and delete words (ripple cut)', async ({
  pairedPage: page,
}) => {
  await page.goto(`/p/${projectId}`)
  await expect(page.getByTestId('timeline-clip')).toHaveCount(1)
  await openTool(page, 'transcript')
  const words = page.getByTestId('transcript-word')
  await expect(words).toHaveCount(6)
  await page.getByTestId('transcript-remove-fillers').click()
  await expect(words).toHaveCount(5)
  await words.nth(1).click() // "this"
  await words.nth(2).click() // "is"
  await page.getByTestId('transcript-delete').click()
  await expect(words).toHaveCount(3)
  await expect(page.getByTestId('sync')).toHaveAttribute('data-status', 'saved')
  const p = await getProject(page)
  expect(p.captions!.words.map((x) => x.text)).toEqual(['So', 'HUGE', 'right'])
  const total = mainOf(p).reduce((n, c) => n + c.duration, 0)
  expect(total).toBeLessThan(3_000_000 - 600_000)
})

test('export → share step with the post kit and the cover', async ({ pairedPage: page }) => {
  test.slow()
  await page.goto(`/p/${projectId}`)
  await page.getByTestId('export-open').click()
  await page.getByTestId('export-start').click()
  await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 150_000 })
  const link = page.getByTestId('export-download')
  const video = await page.request.get((await link.getAttribute('href'))!)
  expect(video.status()).toBe(200)
  expect((await video.body()).subarray(4, 8).toString('latin1')).toBe('ftyp')
  await expect(page.getByTestId('share-kit')).toBeVisible()
  const cover = page.getByTestId('share-cover-download')
  await expect(cover).toBeVisible({ timeout: 60_000 })
  const img = await page.request.get((await cover.getAttribute('href'))!)
  expect(img.headers()['content-disposition']).toMatch(/attachment;.*cover\.jpg/)
})
