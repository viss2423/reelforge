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
  /** Files and pieces decoded, or why not. */
  decoded: string[]
  /** Sounding pieces: when they start (context seconds) and from where in their buffer. */
  starts: { when: number; offset: number }[]
}
type Probed = typeof globalThis & {
  rfAudio: Probe
  __rfPreviewStats?: {
    time: number
    waiting: boolean
    frameExact: boolean
    framesComposited: number
  }
}

/** Notes what is asked of Web Audio; must run before the app. */
const watchAudio = (page: Page) =>
  page.addInitScript(() => {
    const g = globalThis as Probed
    const probe: Probe = { made: [], decoded: [], starts: [] }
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
    const decode = Reflect.get(BaseAudioContext.prototype, 'decodeAudioData') as (
      this: BaseAudioContext,
      data: ArrayBuffer,
    ) => Promise<AudioBuffer>
    BaseAudioContext.prototype.decodeAudioData = async function (data: ArrayBuffer) {
      const what = `${this.constructor.name} ${data.byteLength} bytes`
      try {
        const buffer = await decode.call(this, data)
        probe.decoded.push(`${what}: ${buffer.duration.toFixed(2)} s`)
        return buffer
      } catch (err) {
        probe.decoded.push(`${what}: ${String(err)}`)
        throw err
      }
    }
    const start = Reflect.get(AudioBufferSourceNode.prototype, 'start') as (
      this: AudioBufferSourceNode,
      ...args: (number | undefined)[]
    ) => void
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
  const lit = async () => brightFraction(await grayPng(await canvas.screenshot(), 90, 160), 48, 112)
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
  // The sound is ready before anybody asks for it, and only once: it waits for the tap.
  const decoded = () => page.evaluate(() => (globalThis as Probed).rfAudio.decoded)
  await expect.poll(decoded).toEqual([expect.stringMatching(/: \d+\.\d+ s$/)])
  // Looking around the reel needs no audio device.
  await page.getByTestId('editor').click({ position: { x: 5, y: 5 }, force: true })
  expect(await page.evaluate(() => (globalThis as Probed).rfAudio.made)).toEqual([])

  const play = page.getByTestId('play-toggle')
  /** Plays, checks that what is heard belongs to the picture, and pauses. */
  const playing = async () => {
    await play.click()
    // A test machine without a sound card can take seconds to start its stand-in for one.
    await expect
      .poll(() => page.evaluate(() => (globalThis as Probed).rfAudio.ctx?.currentTime ?? 0))
      .toBeGreaterThan(0)
    // The clip is short: let it end and play from the start rather than measure its last frames.
    if ((await stats(page))!.time > 2_000_000) {
      await expect(play).toHaveAccessibleName('Play')
      await play.click()
    }
    const drift = await page.evaluate(
      () =>
        new Promise<number[]>((resolve) => {
          const { rfAudio } = globalThis as Probed
          const seen: number[] = []
          const until = performance.now() + 10_000
          // The picture may have been drawn just after this callback in the frame before.
          let before = 0
          let drawn = -1
          const look = (frame: number) => {
            const ctx = rfAudio.ctx!
            const out = ctx.getOutputTimestamp()
            // Not reported before the device has played for a moment, and wrong in some WebKits.
            const now =
              out.performanceTime && out.performanceTime <= frame + 100
                ? out.contextTime! + (frame - out.performanceTime) / 1000
                : ctx.currentTime - ctx.outputLatency
            const { time, waiting } = (globalThis as Probed).__rfPreviewStats!
            // A machine too slow for the video draws few frames, and holds both for a moment.
            if (!waiting && time !== drawn && drawn >= 0) {
              const ahead = [before, now].flatMap((at) => {
                const piece = rfAudio.starts.findLast((s) => s.when <= at)
                return piece ? [piece.offset + at - piece.when - time / 1e6] : []
              })
              const nearest = ahead.toSorted((a, b) => Math.abs(a) - Math.abs(b))[0]
              if (nearest !== undefined) seen.push(nearest)
            }
            drawn = time
            before = now
            if (seen.length < 20 && performance.now() < until) requestAnimationFrame(look)
            else resolve(seen.map((d) => Math.round(d * 1000)))
          }
          requestAnimationFrame(look)
        }),
    )
    // On a busy machine single frames are late; sound out of step would be so in all of them.
    const state = await page.evaluate(() => {
      const { rfAudio, __rfPreviewStats: s } = globalThis as Probed
      const { ctx, starts, decoded } = rfAudio
      const out = ctx?.getOutputTimestamp()
      return JSON.stringify({
        ctx: [ctx?.state, ctx?.currentTime, ctx?.outputLatency],
        out: [out?.contextTime, out?.performanceTime, performance.now()],
        starts,
        decoded,
        preview: [s?.time, s?.waiting],
      })
    })
    const typical = drift.map(Math.abs).toSorted((x, y) => x - y)[drift.length >> 2]
    expect(
      typical ?? Number.NaN,
      `sound ahead of the picture (ms): ${drift.join(' ')}\n${state}`,
    ).toBeLessThan(80)
    await play.click()
    await expect(play).toHaveAccessibleName('Play')
  }
  await playing()
  expect(await page.evaluate(() => (globalThis as Probed).rfAudio.made)).toEqual([true])
  await playing()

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
  await playing()
  expect(await page.evaluate(() => (globalThis as Probed).rfAudio.made)).toEqual([true])
})
