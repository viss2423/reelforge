/**
 * Opening a reel and the first Play: the poster is there while the video is still loading, no
 * audio device is opened before the tap that wants sound, and that first sound is in step with
 * the picture, as is the next one and the one after the app was in the background.
 */
import type { Page } from '@playwright/test'
import { FLOW_MEDIA } from './env.ts'
import { createProject, expect, isDesktop, openMediaLibrary, test } from './fixtures.ts'
import { mp4Fixture } from './media-fixture.ts'
import { brightFraction, grayPng } from './media.ts'

test.use({ serviceWorkers: 'block' })

interface Probe {
  /** AudioContexts made, and whether each was made during a user gesture. */
  made: boolean[]
  ctx?: AudioContext
  /** Sounding pieces: when they start (context seconds) and from where in their buffer. */
  starts: { when: number; offset: number }[]
}
type Probed = typeof globalThis & {
  rfAudio: Probe
  __rfPreviewStats?: { time: number; frameExact: boolean; framesComposited: number }
}

/** Notes what is asked of Web Audio; must run before the app. */
const watchAudio = (page: Page) =>
  page.addInitScript(() => {
    const g = globalThis as Probed
    const probe: Probe = { made: [], starts: [] }
    g.rfAudio = probe
    if (typeof AudioContext === 'undefined') return
    const Real = AudioContext
    globalThis.AudioContext = class extends Real {
      constructor(o?: AudioContextOptions) {
        super(o)
        // Inside the handler of the tap, not merely some time after one.
        probe.made.push(['click', 'keydown'].includes(window.event?.type ?? ''))
        probe.ctx = this
      }
    }
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, ...rest) {
      if (this.buffer && this.buffer.length > 1) probe.starts.push({ when, offset })
      start.call(this, when, offset, ...rest)
    }
  })

const stats = (page: Page) => page.evaluate(() => (globalThis as Probed).__rfPreviewStats)

/** A project with one 4 s clip (picture and tone), ready to play. */
const reel = async (page: Page, name: string) => {
  const id = await createProject(page)
  const file = await mp4Fixture(FLOW_MEDIA.clipA, name)
  const library = await openMediaLibrary(page)
  await library.getByTestId('library-upload').setInputFiles(file)
  const tile = library.getByRole('button', { name: `Add ${name} to timeline` })
  await expect(tile).toHaveAttribute('data-ready', 'true', { timeout: 60_000 })
  await tile.click()
  if (!isDesktop(page)) await expect(library).toBeHidden()
  await expect(page.getByTestId('sync')).toHaveAttribute('data-status', 'saved')
  const project = (await (await page.request.get(`/api/projects/${id}`)).json()) as {
    tracks: { kind: string; clips: { assetId: string }[] }[]
  }
  const assetId = project.tracks.find((t) => t.kind === 'main')!.clips[0]!.assetId
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/assets/${assetId}`)).json()) as { proxy: string })
          .proxy,
      { timeout: 90_000 },
    )
    .toBe('ready')
  return assetId
}

test('the poster is there while the video still loads', async ({ pairedPage: page }, info) => {
  const assetId = await reel(page, `poster-${info.project.name}-r${info.retry}.mp4`)
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**/api/assets/${assetId}/proxy*`, async (route) => {
    await gate
    await route.continue()
  })
  await page.reload()
  await expect.poll(async () => (await stats(page))?.framesComposited ?? 0).toBeGreaterThan(0)
  expect(await stats(page)).toMatchObject({ frameExact: false, time: 0 })
  const canvas = page.getByTestId('preview-canvas')
  const lit = async () =>
    brightFraction(await grayPng(await canvas.screenshot(), 90, 160), 0.3, 0.7)
  expect(await lit()).toBeGreaterThan(0.3)
  release()
})

test('the first Play opens the sound in the tap and in step, and so do the next ones', async ({
  pairedPage: page,
}, info) => {
  await watchAudio(page)
  await reel(page, `play-${info.project.name}-r${info.retry}.mp4`)
  await page.reload()
  test.skip(
    !(await page.evaluate(() => typeof AudioContext !== 'undefined')),
    "Playwright's WebKit for Windows has no Web Audio",
  )
  await expect.poll(async () => (await stats(page))?.frameExact).toBe(true)
  // Looking around the reel needs no audio device.
  await page.getByTestId('editor').click({ position: { x: 5, y: 5 }, force: true })
  expect(await page.evaluate(() => (globalThis as Probed).rfAudio.made)).toEqual([])

  const play = page.getByTestId('play-toggle')
  /** How far the sound being heard is from the picture's time (s), and what it began with. */
  const playing = async (from: number) => {
    await page.evaluate(() => void ((globalThis as Probed).rfAudio.starts = []))
    await play.click()
    await expect
      .poll(async () => (await stats(page))!.time, { intervals: [50] })
      .toBeGreaterThan(from + 300_000)
    // Nothing of the sound was left out…
    const first = await page.evaluate(() => (globalThis as Probed).rfAudio.starts[0]!.offset)
    expect(first).toBeCloseTo(from / 1e6, 1)
    // …and it is where the picture is (a slow machine may hold and restart both).
    const drift = () =>
      page.evaluate(
        () =>
          new Promise<number>((resolve) =>
            requestAnimationFrame(() => {
              const { rfAudio, __rfPreviewStats } = globalThis as Probed
              const out = rfAudio.ctx!.getOutputTimestamp()
              const now = out.contextTime! + (performance.now() - out.performanceTime!) / 1000
              const piece = rfAudio.starts.findLast((s) => s.when <= now)
              if (!piece) return resolve(Number.POSITIVE_INFINITY)
              resolve(Math.abs(piece.offset + now - piece.when - __rfPreviewStats!.time / 1e6))
            }),
          ),
      )
    await expect.poll(drift, { intervals: [50], timeout: 2_000 }).toBeLessThan(0.08)
    await play.click()
    await expect(play).toHaveAccessibleName('Play')
    return (await stats(page))!.time
  }
  const second = await playing(0)
  expect(await page.evaluate(() => (globalThis as Probed).rfAudio.made)).toEqual([true])
  const third = await playing(second)

  // To another app and back: paused where it was, then sound on the same output.
  const show = (hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: h })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await show(true)
  await page.waitForTimeout(500)
  await show(false)
  await expect.poll(async () => (await stats(page))?.frameExact).toBe(true)
  await playing(third)
  expect(await page.evaluate(() => (globalThis as Probed).rfAudio.made)).toEqual([true])
})
